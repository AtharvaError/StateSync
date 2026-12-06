import { MAX_BODY } from '../src/sync/parcel.ts'
import { MAX_MESSAGE, parseCommand } from '../src/sync/protocol.ts'
import type { Page } from './page.ts'
import type { Workspace } from './workspace.ts'

export { Page } from './page.ts'
export { Workspace } from './workspace.ts'

export interface Env {
  WORKSPACE: DurableObjectNamespace<Workspace>
  PAGE: DurableObjectNamespace<Page>
  NEWCOMERS: RateLimit
  READERS: RateLimit
  EVERYONE: RateLimit
}

const random = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('')
const no = (status: number, error: string) => Response.json({ error }, { status })
const HEX32 = /^[0-9a-f]{32}$/
const isKey = (k: unknown): k is string => typeof k === 'string' && /^[A-Za-z0-9_-]{87}$/.test(k) // raw P-256 point
const nameOf = (n: unknown) => (typeof n === 'string' ? n.replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40) : '')
const isSig = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{86}$/.test(s)

/**
 * Who is calling: workspace, device and that device's secret, from cookies scripts cannot read.
 * One browser can belong to several workspaces, one cookie each (`ss_<ws>`); a request names its workspace with `?ws=`.
 * The single `ss` cookie of earlier versions still counts, for the workspace it names.
 */
function caller(request: Request, url: URL) {
  const cookie = request.headers.get('Cookie') ?? ''
  const valid = (ws: string, device?: string, secret?: string) => (device && secret && HEX32.test(ws) && HEX32.test(device) && HEX32.test(secret) ? { ws, device, secret } : null)
  const legacy = () => {
    const [ws = '', device, secret] = (/(?:^|;\s*)ss=([^;]+)/.exec(cookie)?.[1] ?? '').split('.')
    return valid(ws, device, secret)
  }
  const want = url.searchParams.get('ws')
  if (want === null) {
    // Older pages, and a browser that lost track of its workspaces: the first one it has a cookie for.
    const first = /(?:^|;\s*)ss_([0-9a-f]{32})=([0-9a-f]{32})\.([0-9a-f]{32})(?:;|$)/.exec(cookie)
    return legacy() ?? (first ? valid(first[1]!, first[2], first[3]) : null)
  }
  if (!HEX32.test(want)) return null
  const own = new RegExp(`(?:^|;\\s*)ss_${want}=([^;]+)`).exec(cookie)?.[1]
  if (own) {
    const [device, secret] = own.split('.')
    return valid(want, device, secret)
  }
  const old = legacy()
  return old?.ws === want ? old : null
}
const cookieOf = (ws: string, value: string, age = 34560000) => `ss_${ws}=${value}; Path=/api; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`
const signIn = (body: object, ws: string, device: string, secret: string) =>
  Response.json(body, { headers: { 'Set-Cookie': cookieOf(ws, `${device}.${secret}`), 'Cache-Control': 'no-store' } })

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url)
  const at = (ws: string) => env.WORKSPACE.get(env.WORKSPACE.idFromName(ws))
  const get = request.method === 'GET'

  // Browsers always send Origin on sockets and posts. Refuse other sites.
  const socket = url.pathname === '/api/ws' || url.pathname === '/api/live'
  if (socket && request.headers.get('Upgrade') !== 'websocket') return no(426, 'expected websocket')
  if ((socket || !get) && request.headers.get('Origin') !== url.origin) return no(403, 'bad origin')

  // Before anything wakes up: one address can only ask so much. Generous, because a whole venue may share one.
  const from = request.headers.get('CF-Connecting-IP') ?? 'local'
  if (!(await env.EVERYONE.limit({ key: from })).success) return no(429, 'too many, wait a minute')

  switch (`${request.method} ${url.pathname}`) {
    case 'GET /api/health':
    case 'GET /api/ws':
      return at('preflight').fetch(request)

    case 'POST /api/workspace': {
      if (!(await env.NEWCOMERS.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success) return no(429, 'too many, wait a minute')
      const body = (await readJson(request)) as { key?: unknown; name?: unknown } | null
      if (!(await at('preflight').admit())) return no(503, 'too many new workspaces today')
      const [ws, device, secret] = [random(16), random(16), random(16)]
      await at(ws).create(device, secret, isKey(body?.key) ? body.key : '', nameOf(body?.name))
      return signIn({ ws, device, owner: device, lastSeq: 0 }, ws, device, secret)
    }

    case 'POST /api/join': {
      if (!(await env.NEWCOMERS.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success) return no(429, 'too many, wait a minute')
      const body = (await readJson(request)) as { ws?: unknown; token?: unknown; key?: unknown; name?: unknown } | null
      if (typeof body?.ws !== 'string' || typeof body.token !== 'string' || !HEX32.test(body.ws) || !HEX32.test(body.token)) return no(400, 'bad invite')
      const [device, secret] = [random(16), random(16)]
      if (!(await at(body.ws).join(body.token, device, secret, isKey(body.key) ? body.key : '', nameOf(body.name)))) return no(410, 'invite used or expired')
      const me = await at(body.ws).me(body.ws, device, secret)
      return signIn(me!, body.ws, device, secret)
    }

    case 'POST /api/recover': {
      if (!(await env.NEWCOMERS.limit({ key: from })).success) return no(429, 'too many, wait a minute')
      const body = (await readJson(request)) as { ws?: unknown; code?: unknown; key?: unknown; name?: unknown; claim?: unknown } | null
      if (typeof body?.ws !== 'string' || typeof body.code !== 'string' || !HEX32.test(body.ws) || !HEX32.test(body.code) || !isKey(body.key)) return no(400, 'bad code')
      const secret = random(16)
      const device = await at(body.ws).recover(body.code, secret, body.key, nameOf(body.name), typeof body.claim === 'string' && HEX32.test(body.claim) ? body.claim : '')
      if (!device) return no(410, 'code used or wrong')
      return signIn((await at(body.ws).me(body.ws, device, secret))!, body.ws, device, secret)
    }

    case 'POST /api/challenge':
    case 'POST /api/renew': {
      if (!(await env.NEWCOMERS.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success) return no(429, 'too many, wait a minute')
      const body = (await readJson(request)) as { ws?: unknown; device?: unknown; sig?: unknown } | null
      if (typeof body?.ws !== 'string' || typeof body.device !== 'string' || !HEX32.test(body.ws) || !HEX32.test(body.device)) return no(400, 'bad request')
      const home = at(body.ws)
      if (url.pathname === '/api/challenge') return Response.json({ nonce: await home.challenge(body.device) }, { headers: { 'Cache-Control': 'no-store' } })
      const secret = random(16)
      if (!isSig(body.sig) || !(await home.renew(body.ws, body.device, body.sig, secret))) return no(401, 'signed out')
      return signIn({ ok: true }, body.ws, body.device, secret)
    }
  }

  // Published pages are for everybody who has the address. Reading one changes nothing.
  const page = /^\/api\/page\/([0-9a-f]{32})$/.exec(url.pathname)
  if (page) {
    if (!get) return no(405, 'method not allowed')
    if (!(await env.READERS.limit({ key: request.headers.get('CF-Connecting-IP') ?? 'local' })).success) return no(429, 'too many, wait a minute')
    const found = await env.PAGE.get(env.PAGE.idFromName(page[1]!)).read()
    return found ? Response.json(found, { headers: { 'Cache-Control': 'no-store' } }) : no(404, 'nothing is published here')
  }

  const c = caller(request, url)
  const known = ['GET /api/me', 'POST /api/invite', 'POST /api/sync', 'POST /api/key', 'POST /api/publish', 'POST /api/name', 'POST /api/deliver', 'POST /api/recovery', 'POST /api/erase', 'GET /api/live'].includes(`${request.method} ${url.pathname}`)
  if (!known) return no(['/api/health', '/api/ws', '/api/me', '/api/live', '/api/workspace', '/api/join', '/api/invite', '/api/sync', '/api/key', '/api/publish', '/api/name', '/api/deliver', '/api/recovery', '/api/erase', '/api/recover', '/api/challenge', '/api/renew'].includes(url.pathname) ? 405 : 404, 'not found')
  // A first visit is not an error.
  if (!c && url.pathname === '/api/me') return Response.json(null, { headers: { 'Cache-Control': 'no-store' } })
  if (!c) return no(401, 'signed out')
  const home = at(c.ws)

  if (url.pathname === '/api/me') {
    const me = await home.me(c.ws, c.device, c.secret)
    return me ? Response.json(me, { headers: { 'Cache-Control': 'no-store' } }) : no(401, 'signed out')
  }
  if (url.pathname === '/api/invite') {
    const token = random(16)
    const own = ((await readJson(request)) as { own?: unknown } | null)?.own === true
    return (await home.invite(c.device, c.secret, token, own)) ? Response.json({ ws: c.ws, token }, { headers: { 'Cache-Control': 'no-store' } }) : no(403, 'only an owner can invite')
  }
  if (url.pathname === '/api/erase') {
    if (!(await home.erase(c.device, c.secret))) return no(403, 'only an owner can')
    // Forget this workspace's cookie, and the old single one if that was it. Other workspaces' cookies stay.
    const headers = new Headers({ 'Cache-Control': 'no-store' })
    headers.append('Set-Cookie', cookieOf(c.ws, '', 0))
    if (/(?:^|;\s*)ss=([0-9a-f]{32})\./.exec(request.headers.get('Cookie') ?? '')?.[1] === c.ws) headers.append('Set-Cookie', 'ss=; Path=/api; Max-Age=0; HttpOnly; Secure; SameSite=Strict')
    return Response.json({ ok: true }, { headers })
  }
  if (url.pathname === '/api/recovery') {
    const code = random(16)
    return (await home.makeRecovery(c.device, c.secret, code)) ? Response.json({ ws: c.ws, code }, { headers: { 'Cache-Control': 'no-store' } }) : no(403, 'only an owner can')
  }
  if (url.pathname === '/api/name') return (await home.rename(c.device, c.secret, nameOf(((await readJson(request)) as { name?: unknown } | null)?.name))) ? Response.json({ ok: true }) : no(401, 'signed out')
  if (url.pathname === '/api/publish') {
    const command = parseCommand(await readJson(request))
    if (!command) return no(400, 'bad request')
    const r = await home.publish(c.device, c.secret, command)
    return r === null ? no(401, 'signed out') : r === 'forbidden' ? no(403, 'not allowed') : r === 'slow' ? no(429, 'too fast') : Response.json(r, { headers: { 'Cache-Control': 'no-store' } })
  }
  if (url.pathname === '/api/deliver') {
    // The body travels as text inside JSON, so quotes take two characters.
    const p = (await readJson(request, 2 * MAX_BODY + 1024)) as { body?: unknown; sig?: unknown } | null
    if (typeof p?.body !== 'string' || !isSig(p.sig)) return no(400, 'bad request')
    const r = await home.deliver(c.ws, c.device, c.secret, p.body, p.sig)
    return r === null ? no(401, 'signed out') : r === 'forbidden' ? no(403, 'not allowed') : r === 'slow' ? no(429, 'too fast') : Response.json(r, { headers: { 'Cache-Control': 'no-store' } })
  }
  if (url.pathname === '/api/key') {
    const key = ((await readJson(request)) as { key?: unknown } | null)?.key
    return isKey(key) && (await home.setKey(c.device, c.secret, key)) ? Response.json({ ok: true }) : no(409, 'not changed')
  }
  if (url.pathname === '/api/sync') {
    const text = await readText(request)
    if (text === null) return no(413, 'too large')
    const reply = await home.sync(c.device, c.secret, text)
    return reply ? Response.json(reply, { headers: { 'Cache-Control': 'no-store' } }) : no(401, 'signed out')
  }
  // Pass identity on by header, replacing anything the client may have put there.
  const headers = new Headers(request.headers)
  headers.set('x-device', c.device)
  headers.set('x-secret', c.secret)
  return home.fetch(new Request(request, { headers }))
}

/** Reads at most `limit` bytes, whatever Content-Length claims. */
async function readText(request: Request, limit = MAX_MESSAGE): Promise<string | null> {
  if (!request.body) return ''
  const reader = request.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
}
async function readJson(request: Request, limit?: number): Promise<unknown> {
  try {
    return JSON.parse((await readText(request, limit)) ?? '')
  } catch {
    return null
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    try {
      const r = await route(request, env)
      if (r.status === 101) return r
      const out = new Response(r.body, r)
      out.headers.set('X-Content-Type-Options', 'nosniff')
      out.headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
      return out
    } catch (e) {
      console.error(e)
      return no(503, 'try again')
    }
  },
} satisfies ExportedHandler<Env>
