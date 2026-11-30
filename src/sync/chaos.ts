// Faults on purpose, for judges and tests. Only in a tab opened with ?chaos, only for that tab, and only when a switch is pressed.
// It sits between the app and the browser, so the app under test is the real one.
const KEY = 'ss-chaos'
export type Fault = 'cut' | 'lose' | 'twice' | 'shuffle' | 'day' | 'disk'
export const chaosOn = new URLSearchParams(location.search).has('chaos') || sessionStorage.getItem(KEY) !== null

const stored = (): Partial<Record<Fault, boolean>> => {
  try {
    return JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Partial<Record<Fault, boolean>>
  } catch {
    return {}
  }
}
let faults = chaosOn ? stored() : {}
const listeners = new Set<() => void>()
export const onChaos = (f: () => void) => (listeners.add(f), () => void listeners.delete(f))
export const getFaults = () => faults
export function setFault(f: Fault, on: boolean) {
  faults = { ...faults, [f]: on }
  sessionStorage.setItem(KEY, JSON.stringify(faults))
  if (f === 'cut') {
    if (on) for (const s of sockets) s.close()
    dispatchEvent(new Event(on ? 'offline' : 'online'))
  }
  for (const l of listeners) l()
}
export function leaveChaos() {
  sessionStorage.removeItem(KEY)
  location.replace('/')
}

/** The browser's own, never disturbed: for checking what is really true. */
export const trueFetch = window.fetch.bind(window)
const sockets = new Set<WebSocket>()
const bad = () => faults.lose === true && Math.random() < 0.3
const late = (f: () => void) => (faults.shuffle ? setTimeout(f, Math.random() * 1_500) : f())
const REPEATABLE = /\/api\/(sync|publish|deliver)$/

/** Ends the tab the hard way: nothing gets the chance to save itself first. */
export function crash() {
  for (const e of ['pagehide', 'beforeunload']) addEventListener(e, (x) => x.stopImmediatePropagation(), { capture: true })
  crashing = true
  location.reload()
}
let crashing = false

if (chaosOn) {
  sessionStorage.setItem(KEY, JSON.stringify(faults))
  // Registered before the app's own listeners, so it can keep them from hearing the end coming.
  for (const e of ['pagehide', 'beforeunload']) addEventListener(e, (x) => crashing && x.stopImmediatePropagation(), { capture: true })
  document.addEventListener('visibilitychange', (x) => crashing && x.stopImmediatePropagation(), { capture: true })

  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href)
    if (!url.pathname.startsWith('/api/')) return trueFetch(input, init)
    const lost = () => new TypeError('Failed to fetch')
    if (faults.cut || bad()) throw lost()
    if (faults.shuffle) await new Promise((r) => setTimeout(r, Math.random() * 1_500))
    if (faults.twice && REPEATABLE.test(url.pathname)) void trueFetch(input, init).catch(() => {})
    const res = await trueFetch(input, init)
    if (faults.cut || bad()) throw lost() // the server did it, but the answer never arrives
    return res
  }

  const Real = window.WebSocket
  class Socket extends Real {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols)
      sockets.add(this)
      this.addEventListener('close', () => sockets.delete(this))
      if (faults.cut) this.close()
    }
    override send(data: string) {
      if (faults.cut || bad()) return
      const go = () => this.readyState === Real.OPEN && super.send(data)
      late(go)
      if (faults.twice) late(go)
    }
    override set onmessage(f: ((this: WebSocket, e: MessageEvent) => unknown) | null) {
      super.onmessage = f && ((e) => {
        if (faults.cut || bad()) return
        const go = () => this.onmessage && f.call(this, e)
        late(go)
        if (faults.twice) late(go)
      })
    }
    override get onmessage() {
      return super.onmessage
    }
  }
  window.WebSocket = Socket

  const RealDate = Date
  const DAY = 86_400_000
  const skew = () => (faults.day ? DAY : 0)
  window.Date = class extends RealDate {
    constructor(...a: [] | ConstructorParameters<typeof RealDate>) {
      if (a.length) super(...a)
      else super(RealDate.now() + skew())
    }
    static override now() {
      return RealDate.now() + skew()
    }
  } as DateConstructor

  const put = IDBObjectStore.prototype.put
  IDBObjectStore.prototype.put = function (...a) {
    if (faults.disk) throw new DOMException('The disk is full.', 'QuotaExceededError')
    return put.apply(this, a)
  }
}
