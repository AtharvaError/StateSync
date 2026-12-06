// Carries requests to the server: WebSocket first, plain HTTP when sockets are blocked, patience when offline.
import { api } from './identity.ts'
import { VERSION, type Reply, type Request } from './protocol.ts'

export type LinkState = 'connecting' | 'live' | 'http' | 'offline' | 'signed-out'

type Hooks = {
  /** What to send now. Called again after every reply. */
  ask: () => { rev: number; ops: Request['ops'] }
  /** Returns true when there is more to send or fetch. Replies are handled strictly one at a time. */
  reply: (r: Reply) => Promise<boolean>
  state: (s: LinkState) => void
  /** The login was lost. Try to earn a new one; false if this device really has no access. */
  signIn: () => Promise<boolean>
}

const REPLY_MS = 8_000
const PING_MS = 20_000
const RETRY_SOCKET_MS = 60_000
const jitter = (ms: number) => ms * (0.7 + Math.random() * 0.6)

export class Link {
  private hooks: Hooks
  private ws: WebSocket | null = null
  private n = 0
  private waiting = 0 // number of the question in flight, 0 for none
  private again = false // something changed while a question was in flight
  private lastHeard = 0
  private replyTimer = 0
  private timer = 0
  private ping = 0
  private tries = 0
  private socketBad = 0 // when sockets last failed on a network where HTTP works
  private busy: Promise<unknown> = Promise.resolve()
  private stopped = false
  private active = 0

  constructor(hooks: Hooks) {
    this.hooks = hooks
    addEventListener('online', this.wake)
    addEventListener('offline', this.lost)
    document.addEventListener('visibilitychange', this.wake)
    this.hooks.state('connecting')
    this.connect()
  }

  stop() {
    this.stopped = true
    removeEventListener('online', this.wake)
    removeEventListener('offline', this.lost)
    document.removeEventListener('visibilitychange', this.wake)
    this.drop()
  }

  /** Call when there is something new to send. */
  kick() {
    this.active = Date.now()
    if (this.ws?.readyState === WebSocket.OPEN) this.send()
    else if (this.socketBad && !this.waiting) this.schedule(0)
  }

  private wake = () => {
    if (this.stopped || document.visibilityState === 'hidden') return
    if (this.ws?.readyState === WebSocket.OPEN) {
      // The phone may have slept: a socket that looks open can be dead. Ask, and notice if nothing comes back.
      if (Date.now() - this.lastHeard > 5_000) this.send()
      return
    }
    if (this.ws) return // already connecting
    this.tries = 0
    this.schedule(0)
  }

  private lost = () => {
    if (this.stopped) return
    this.drop()
    this.hooks.state('offline')
    this.schedule(this.backoff()) // "offline" events can be wrong, so keep trying quietly
  }

  private drop() {
    const ws = this.ws
    this.ws = null
    this.waiting = 0
    this.again = false
    clearTimeout(this.replyTimer)
    clearTimeout(this.timer)
    clearInterval(this.ping)
    if (ws) {
      ws.onopen = ws.onclose = ws.onmessage = ws.onerror = null
      ws.close()
    }
  }

  private backoff() {
    return jitter(Math.min(15_000, 500 * 2 ** Math.min(this.tries++, 6)))
  }

  private schedule(ms: number) {
    clearTimeout(this.timer)
    if (this.stopped) return
    this.timer = setTimeout(() => {
      if (this.socketBad && Date.now() - this.socketBad < RETRY_SOCKET_MS) void this.poll()
      else this.connect()
    }, ms) as unknown as number
  }

  // --- WebSocket ------------------------------------------------------------

  private connect() {
    if (this.stopped) return
    this.drop()
    let ws: WebSocket
    try {
      ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}${api('/api/live')}`)
    } catch {
      void this.poll(true)
      return
    }
    this.ws = ws
    let answered = false
    const failed = () => {
      if (this.ws !== ws) return
      this.drop()
      // Never answered: perhaps sockets are blocked here. See whether plain HTTP gets through.
      if (!answered) void this.poll(true)
      else {
        this.hooks.state('connecting')
        this.schedule(this.backoff())
      }
    }
    this.replyTimer = setTimeout(failed, REPLY_MS) as unknown as number
    ws.onopen = () => {
      this.lastHeard = Date.now()
      this.send()
      this.ping = setInterval(() => {
        if (Date.now() - this.lastHeard > PING_MS + REPLY_MS) failed()
        else ws.send('ping')
      }, PING_MS) as unknown as number
    }
    ws.onclose = failed
    ws.onerror = failed
    ws.onmessage = ({ data }) => {
      this.lastHeard = Date.now()
      if (data === 'pong') return
      const r = JSON.parse(data as string) as Reply
      if (!answered) {
        answered = true
        this.socketBad = 0
        this.tries = 0
        this.hooks.state('live')
      }
      const mine = r.n !== undefined && r.n === this.waiting
      if (mine) clearTimeout(this.replyTimer)
      this.queue(r, () => {
        if (this.ws !== ws) return false
        if (mine) this.waiting = 0
        return true
      }, () => this.send(), r.refused === 'slow' ? 2_000 : 0)
    }
  }

  private send() {
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (this.waiting) {
      this.again = true
      return
    }
    this.again = false
    this.waiting = ++this.n
    ws.send(JSON.stringify({ v: VERSION, n: this.waiting, ...this.hooks.ask() } satisfies Request))
    clearTimeout(this.replyTimer)
    this.replyTimer = setTimeout(() => ws.onclose?.(new CloseEvent('close')), REPLY_MS) as unknown as number
  }

  // --- plain HTTP -----------------------------------------------------------

  private async poll(afterSocketFailure = false) {
    if (this.stopped) return
    this.waiting = ++this.n
    const n = this.n
    try {
      const res = await fetch(api('/api/sync'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ v: VERSION, n, ...this.hooks.ask() } satisfies Request),
        signal: AbortSignal.timeout(REPLY_MS),
        cache: 'no-store',
      })
      if (this.stopped || this.ws) return
      if (res.status === 401) {
        this.waiting = 0
        if (await this.hooks.signIn()) {
          if (!this.stopped) this.connect()
        } else this.hooks.state('signed-out')
        return
      }
      if (!res.ok) throw new Error(String(res.status))
      const r = (await res.json()) as Reply
      if (this.stopped || this.ws) return
      if (afterSocketFailure || this.socketBad === 0) this.socketBad = Date.now()
      this.tries = 0
      this.hooks.state('http')
      this.queue(r, () => {
        this.waiting = 0
        return !this.ws
      }, () => this.schedule(0), r.refused === 'slow' ? 2_000 : 0, () => this.schedule(this.pollDelay()))
    } catch {
      if (this.stopped || this.ws) return
      this.waiting = 0
      this.socketBad = 0 // nothing works, so next time try the better transport first
      this.hooks.state('offline')
      this.schedule(this.backoff())
    }
  }

  private pollDelay() {
    if (document.visibilityState === 'hidden') return 30_000
    return jitter(Date.now() - this.active < 30_000 ? 1_500 : 5_000)
  }

  /** Handles replies in order. Saving to disk is slow, and two at once could apply them out of order. */
  private queue(r: Reply, current: () => boolean, more: () => void, wait: number, idle?: () => void) {
    this.busy = this.busy.then(async () => {
      let hungry = false
      try {
        hungry = await this.hooks.reply(r)
      } catch (e) {
        console.error(e)
      }
      if (this.stopped || !current()) return
      if (hungry || this.again) {
        if (wait) setTimeout(() => !this.stopped && more(), wait)
        else more()
      } else idle?.()
    })
  }
}
