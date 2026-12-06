// Attacks the running API from outside, without a browser. Usage: node tests/e2e/attack.mjs [baseUrl]
import assert from 'node:assert/strict'

const BASE = process.argv[2] ?? 'http://localhost:8787'
const WS = BASE.replace(/^http/, 'ws')
const ok = (n) => console.log('ok  ', n)
const post = (path, body, { cookie, origin = BASE, raw } = {}) =>
  fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: raw ?? JSON.stringify(body ?? {}) })
const cookieOf = (res) => res.headers.get('set-cookie').split(';')[0]
/** The secret, from a cookie of either form: `ss_<ws>=<device>.<secret>`, or the older `ss=<ws>.<device>.<secret>`. */
const secretOf = (cookie) => cookie.split('=')[1].split('.').at(-1)
const ask = (ops = [], rev = 0, n = 1) => ({ v: 2, n, rev, ops })
const sync = async (cookie, ops, rev) => (await post('/api/sync', ask(ops, rev), { cookie })).json()
const socket = (path, headers) =>
  new Promise((done) => {
    const w = new WebSocket(WS + path, { headers })
    w.onopen = () => done(w)
    w.onerror = () => done(null)
  })
const next = (w, ms = 4000) =>
  new Promise((done) => {
    const t = setTimeout(() => done('silence'), ms)
    w.onmessage = (e) => (clearTimeout(t), done(e.data))
    w.onclose = (e) => (clearTimeout(t), done(`closed ${e.code}`))
  })
const set = (device, seq, value) => ({ kind: 'set', id: `${device.slice(0, 6)}${seq}`, device, seq, seen: 0, entity: 'app', field: 'name', value, base: null })

const created = await post('/api/workspace')
const A = { ...(await created.json()), cookie: cookieOf(created) }
const flags = created.headers.get('set-cookie')
for (const f of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api']) assert.ok(flags.includes(f), `cookie lacks ${f}`)
assert.ok(!JSON.stringify({ ...A, cookie: '' }).includes(secretOf(A.cookie)), 'the secret is in the response body')
ok('cookie is locked down and the secret never reaches scripts')

for (const p of ['/api/workspace', '/api/join', '/api/invite', '/api/sync', '/api/publish', '/api/name', '/api/key', '/api/deliver', '/api/recovery', '/api/recover', '/api/erase'])
  for (const origin of ['https://evil.example', 'null', null]) assert.equal((await post(p, {}, { cookie: A.cookie, origin })).status, 403, `${p} from ${origin}`)
assert.equal(await socket('/api/live', { Cookie: A.cookie, Origin: 'https://evil.example' }), null)
ok('every write and every socket from another site is refused')

for (const cookie of [undefined, 'ss=', 'ss=a.b.c', `ss=${A.ws}.${A.device}.${'0'.repeat(32)}`, `ss=${'0'.repeat(32)}.${A.device}.${secretOf(A.cookie)}`, `ss=${A.ws}.${A.device}.../../x`]) {
  assert.equal((await post('/api/sync', ask(), { cookie })).status, 401)
  const me = await fetch(`${BASE}/api/me`, { headers: cookie ? { Cookie: cookie } : {} })
  assert.ok(me.status === 401 || (await me.text()) === 'null', 'a stranger was told who someone is')
  assert.equal(await socket('/api/live', { Origin: BASE, ...(cookie ? { Cookie: cookie } : {}) }), null)
}
ok('missing, forged and mismatched cookies are refused on every path')

// Identity headers are set by the Worker. A client must not be able to supply its own.
const other = await post('/api/workspace')
const X = { ...(await other.json()), cookie: cookieOf(other) }
const spoof = await socket('/api/live', { Cookie: X.cookie, Origin: BASE, 'x-device': A.device, 'x-secret': secretOf(A.cookie) })
await sync(A.cookie, [set(A.device, 1, 'private to A')])
spoof.send(JSON.stringify(ask()))
assert.ok(!(await next(spoof)).includes('private to A'), 'identity headers could be spoofed')
spoof.close()
assert.equal((await sync(X.cookie, [])).head, 0)
ok("another workspace's device sees nothing, even with spoofed headers")

// One browser, several workspaces: one cookie each, and a request names its workspace.
assert.ok(A.cookie.startsWith(`ss_${A.ws}=`), `the cookie is not named after its workspace: ${A.cookie.split('=')[0]}`)
const named = (path, ws) => `${path}?ws=${ws}`
const head = async (cookie, ws) => (await post(named('/api/sync', ws), ask(), { cookie })).status
const both = `${A.cookie}; ${X.cookie}`
assert.equal(await head(both, A.ws), 200)
assert.equal(await head(both, X.ws), 200)
assert.equal((await (await fetch(`${BASE}${named('/api/me', X.ws)}`, { headers: { Cookie: both } })).json()).ws, X.ws, 'a request for X was answered as another workspace')
for (const [cookie, ws] of [[A.cookie, X.ws], [`ss_${X.ws}=${A.device}.${secretOf(A.cookie)}`, X.ws], [A.cookie, '../x'], [A.cookie, '0'.repeat(32)], [A.cookie, A.ws.toUpperCase()]])
  assert.equal(await head(cookie, ws), 401, `${cookie.split('=')[0]} for ${ws}`)
assert.equal(await socket(named('/api/live', X.ws), { Cookie: A.cookie, Origin: BASE }), null)
// The single cookie of earlier versions still opens its own workspace, and only that one.
const legacy = `ss=${A.ws}.${A.device}.${secretOf(A.cookie)}`
assert.equal(await head(legacy, A.ws), 200)
assert.equal(await head(legacy, X.ws), 401)
assert.equal((await post('/api/sync', ask(), { cookie: legacy })).status, 200)
ok("each workspace has its own cookie; one workspace's cookie, renamed or not, opens no other")

assert.equal((await sync(X.cookie, [set(A.device, 2, 'forged')])).refused, 'not-yours')
assert.equal((await sync(A.cookie, [])).head, 1)
ok("edits signed with someone else's device id are refused")

const b64 = (b) => Buffer.from(b).toString('base64url')
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
const thief = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
const pub = async (k) => b64(await crypto.subtle.exportKey('raw', k.publicKey))
const signed = async (k, nonce, d = A.device, w = A.ws) => b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.privateKey, new TextEncoder().encode(`statesync renew ${w} ${d} ${nonce}`)))
const challenge = async () => (await (await post('/api/challenge', { ws: A.ws, device: A.device })).json()).nonce
for (const key of [undefined, '', 'x', 5, 'A'.repeat(86), 'A'.repeat(88), '!'.repeat(87)]) assert.equal((await post('/api/key', { key }, { cookie: A.cookie })).status, 409)
assert.equal((await post('/api/key', { key: await pub(kp) })).status, 401)
assert.equal((await post('/api/key', { key: await pub(kp) }, { cookie: A.cookie })).status, 200)
assert.equal((await post('/api/key', { key: await pub(thief) }, { cookie: A.cookie })).status, 409)
for (const sig of [undefined, '', 5, 'A'.repeat(86), await signed(thief, await challenge())]) assert.equal((await post('/api/renew', { ws: A.ws, device: A.device, sig })).status, 401)
assert.equal((await post('/api/renew', { ws: A.ws, device: A.device, sig: await signed(kp, 'guess') })).status, 401)
const nonce = await challenge()
const good = { ws: A.ws, device: A.device, sig: await signed(kp, nonce) }
assert.equal((await post('/api/renew', good, { origin: 'https://evil.example' })).status, 403)
const again = await post('/api/renew', good)
assert.equal(again.status, 200)
for (const f of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(again.headers.get('set-cookie').includes(f))
assert.equal((await post('/api/renew', good)).status, 401)
assert.equal((await post('/api/sync', ask(), { cookie: A.cookie })).status, 401)
A.cookie = cookieOf(again)
assert.equal((await post('/api/sync', ask(), { cookie: A.cookie })).status, 200)
ok('a lost login can be renewed only with the device key, once per challenge; the old login stops working')

const { token } = await (await post('/api/invite', {}, { cookie: A.cookie })).json()
for (const body of [{}, { ws: A.ws }, { ws: A.ws, token: '0'.repeat(32) }, { ws: X.ws, token }, { ws: '../x', token }, { ws: A.ws, token: [token] }]) assert.ok([400, 410].includes((await post('/api/join', body)).status), JSON.stringify(body))
const race = await Promise.all(Array.from({ length: 8 }, () => post('/api/join', { ws: A.ws, token })))
assert.equal(race.filter((r) => r.ok).length, 1, 'one ticket let in more than one device')
ok('wrong tickets fail, and eight devices racing for one ticket: exactly one gets in')

const winner = race.find((r) => r.ok)
const B = { ...(await winner.json()), cookie: cookieOf(winner) }
assert.deepEqual((await sync(B.cookie, [set(B.device, 1, 'too early')])).entries, [])
assert.equal((await post('/api/invite', {}, { cookie: B.cookie })).status, 403)
const live = await socket('/api/live', { Cookie: B.cookie, Origin: BASE })
const heard = next(live, 1500)
await sync(A.cookie, [set(A.device, 2, 'secret while B waits')], 1)
assert.ok(!String(await heard).includes('secret'), 'a waiting device was sent live edits')
ok('a device that is not let in yet reads nothing, live or on request, and cannot invite')

const role = (seq, r) => ({ kind: 'role', id: `role${seq}`, device: A.device, seq, seen: 0, member: B.device, role: r })
await sync(A.cookie, [role(3, 'editor')])
assert.ok((await sync(B.cookie, [])).entries.length >= 3)
const evil = await sync(B.cookie, [{ kind: 'role', id: 'up', device: B.device, seq: 1, seen: 0, member: B.device, role: 'owner' }])
assert.equal(evil.me, 'editor')
ok('an editor cannot promote itself')

// Listen continuously: the close can arrive right after a message.
const told = []
const closed = new Promise((done) => {
  live.onmessage = (e) => told.push(e.data)
  live.onclose = (e) => done(`closed ${e.code}`)
  setTimeout(() => done('still open'), 15_000)
})
await sync(A.cookie, [role(4, 'revoked')])
const cutAt = Date.now()
while (live.readyState === WebSocket.OPEN && Date.now() - cutAt < 1000) await new Promise((r) => setTimeout(r, 5))
assert.notEqual(live.readyState, WebSocket.OPEN, 'still connected a second after being revoked')
await sync(A.cookie, [set(A.device, 5, 'after the revocation')], 4)
assert.equal(await closed, 'closed 4003') // the local runtime takes 10 s to finish the TCP part
// Messages sent while it was still an editor may arrive late. The revocation is line 5: nothing from there on,
// and nothing at all once it has been told.
const replies = told.map((m) => JSON.parse(m))
const notice = replies.findIndex((r) => r.me === 'revoked')
assert.ok(notice >= 0, 'the device was not told that it was revoked')
assert.ok(replies.every((r) => r.entries.every((e) => e.rev < 5)), 'a revoked device was sent edits made after its revocation')
assert.ok(replies.slice(notice).every((r) => r.entries.length === 0 && r.head === 0), 'a device was sent edits after being told it was revoked')
const after = await sync(B.cookie, [])
assert.deepEqual([after.me, after.entries, after.head], ['revoked', [], 0])
ok('revoking cuts the live connection at once and stops all reading')

// Recovery. Guessing is hopeless, and nobody but an owner can make a code.
{
  const key = await pub(kp)
  // This suite alone uses up what one address may do in a minute, so it waits its turn.
  const calm = async (...a) => {
    for (let k = 0; k < 16; k++) {
      const r = await post(...a)
      if (r.status !== 429) return r
      await new Promise((x) => setTimeout(x, 5000))
    }
    throw new Error('never let through')
  }
  for (const c of [undefined, 'ss=x', `ss=${A.ws}.${A.device}.${'0'.repeat(32)}`]) assert.ok([401, 403].includes((await post('/api/recovery', {}, { cookie: c })).status))
  assert.equal((await post('/api/recovery', {}, { cookie: B.cookie })).status, 403)
  for (const body of [null, {}, { ws: A.ws }, { ws: A.ws, code: 'x', key }, { ws: A.ws, code: [A.ws], key }, { ws: '../x', code: A.ws, key }, { ws: A.ws, code: '0'.repeat(32) }, { ws: A.ws, code: '0'.repeat(32), key: 'x' }]) assert.equal((await calm('/api/recover', body)).status, 400, JSON.stringify(body))
  const made = await (await post('/api/recovery', {}, { cookie: X.cookie })).json()
  assert.match(made.code, /^[0-9a-f]{32}$/)
  assert.equal((await calm('/api/recover', { ws: A.ws, code: made.code, key })).status, 410, 'a code worked in another workspace')
  assert.equal((await calm('/api/recover', { ws: X.ws, code: '0'.repeat(32), key })).status, 410)
  const race = await Promise.all(Array.from({ length: 5 }, (_, i) => calm('/api/recover', { ws: X.ws, code: made.code, key, claim: String(i).repeat(32) })))
  assert.equal(race.filter((r) => r.ok).length, 1, 'one code worked more than once')
  assert.equal((await post('/api/sync', ask(), { cookie: X.cookie })).status, 401, 'the old login still works')
  const won = race.find((r) => r.ok)
  // Afterwards the code is worthless, even for somebody who knows the public key of the device.
  for (const claim of [undefined, '', 'x', [], '9'.repeat(32)]) assert.equal((await calm('/api/recover', { ws: X.ws, code: made.code, key, claim })).status, 410, 'a used code worked again')
  for (const f of ['HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(won.headers.get('set-cookie').includes(f))
  X.cookie = cookieOf(won)
  assert.equal((await post('/api/sync', ask(), { cookie: X.cookie })).status, 200)
  ok('recovery: strangers, guesses, other workspaces and five at once: exactly one gets in, the old login ends')
}

// Deleting a workspace.
for (const c of [undefined, 'ss=x', `ss=${A.ws}.${A.device}.${'0'.repeat(32)}`, B.cookie]) assert.ok([401, 403].includes((await post('/api/erase', {}, { cookie: c })).status))
assert.equal((await fetch(`${BASE}/api/erase`, { headers: { Cookie: A.cookie } })).status, 405)
assert.equal((await post('/api/sync', ask(), { cookie: A.cookie })).status, 200)
ok('nobody but an owner can delete a workspace')

// Light Beam. A has a key (kp); nobody else may speak for it.
{
  const body = (o = {}) => JSON.stringify({ v: 1, ws: A.ws, device: A.device, ops: [set(A.device, 6, 'by beam')], ...o })
  const sign = async (k, s) => b64(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k.privateKey, new TextEncoder().encode('statesync beam ' + s)))
  const bring = (cookie, b, sig) => post('/api/deliver', { body: b, sig }, { cookie })
  const good = await sign(kp, body())
  for (const c of [undefined, 'ss=x', `ss=${A.ws}.${A.device}.${'0'.repeat(32)}`]) assert.equal((await bring(c, body(), good)).status, 401)
  assert.equal((await bring(B.cookie, body(), good)).status, 403) // revoked above
  for (const junk of [null, {}, [], 5, { body: 5, sig: good }, { body: body() }, { body: body(), sig: 'x' }, { body: body(), sig: good + 'A' }]) assert.equal((await post('/api/deliver', junk, { cookie: A.cookie })).status, 400, JSON.stringify(junk))
  for (const [b, k] of [[body(), thief], [body({ ops: [set(A.device, 6, 'altered')] }), null], [body({ ws: X.ws }), kp], [body({ device: B.device }), kp], ['{}', kp]])
    assert.equal((await (await bring(A.cookie, b, k ? await sign(k, b) : good)).json()).done, false, b.slice(0, 60))
  assert.equal((await (await bring(X.cookie, body(), good)).json()).done, false, 'another workspace took it')
  assert.equal((await bring(A.cookie, 'x'.repeat(500_000), good)).status, 400)
  const was = (await sync(A.cookie, [], 0)).head
  assert.equal((await (await bring(A.cookie, body(), good)).json()).done, true)
  assert.equal((await (await bring(A.cookie, body(), good)).json()).done, true)
  assert.equal((await sync(A.cookie, [], 0)).head, was + 1)
  const seen = JSON.stringify(await sync(X.cookie, []))
  assert.ok(!seen.includes('"key"'), 'keys are sent to someone who did not ask')
  ok('Light Beam: strangers, forgeries, alterations and oversized deliveries are refused, repeats count once')
}

// Publishing. Workspace X is complete; A's devices have nothing to do with it.
{
  const pub = (cookie, c, o = {}) => post('/api/publish', c, { cookie, ...o })
  let n = 0
  const put = (entity, field, value) => ({ ...set(X.device, ++n, value), entity, field })
  const fill = [['app', 'name', 'Public'], ['app', 'col-a', 'Revenue'], ['r:1', 'alive', true], ['r:1', 'label', 'Jan'], ['r:1', 'a', 5], ['w:1', 'alive', true], ['w:1', 'title', 'Total'], ['w:1', 'formula', 'sum(Revenue)']].map((a) => put(...a))
  assert.equal((await sync(X.cookie, fill)).head, 8)
  const idOf = (k) => String(k).padStart(32, '0')
  for (const junk of [null, {}, [], 'x', 5, { do: 'start' }, { do: 'start', id: 'x', rev: 1 }, { do: 'start', id: idOf(1), rev: 0 }, { do: 'start', id: idOf(1), rev: 1.5 }, { do: 'start', id: idOf(1), rev: '1' }, { do: 'step', id: idOf(1), step: 0 }, { do: 'step', id: idOf(1), step: 5 }, { do: 'step', id: idOf(1), step: '1' }, { do: 'delete', id: idOf(1) }, { do: 'start', id: [idOf(1)], rev: 1 }])
    assert.equal((await pub(X.cookie, junk)).status, 400, JSON.stringify(junk))
  assert.equal((await post('/api/publish', null, { cookie: X.cookie, raw: 'x'.repeat(70_000) })).status, 400)
  for (const cookie of [undefined, `ss=${X.ws}.${X.device}.${'0'.repeat(32)}`, `ss=${X.ws}.${A.device}.${secretOf(A.cookie)}`])
    for (const c of [{ do: 'start', id: idOf(1), rev: 8 }, { do: 'step', id: idOf(1), step: 1 }, { do: 'cancel', id: idOf(1) }, { do: 'unpublish' }]) assert.equal((await pub(cookie, c)).status, 401)
  // B was revoked above, and never belonged to X.
  assert.equal((await pub(B.cookie, { do: 'start', id: idOf(1), rev: 1 })).status, 403)
  assert.equal((await (await pub(X.cookie, { do: 'start', id: idOf(1), rev: 999 })).json()).action, null)
  const run = async (k) => {
    let r = await (await pub(X.cookie, { do: 'start', id: idOf(k), rev: 8 })).json()
    for (let s = 1; s <= 4; s++) r = await (await pub(X.cookie, { do: 'step', id: idOf(k), step: s })).json()
    return r
  }
  const done = await run(1)
  assert.deepEqual([done.action.status, done.page.version], ['done', 1])
  const url = `${BASE}/api/page/${done.page.id}`
  const seen = await (await fetch(url)).text()
  assert.equal(JSON.parse(seen).dashboard.name, 'Public')
  for (const s of [X.ws, X.device, secretOf(X.cookie), idOf(1)]) assert.ok(!seen.includes(s), 'the public page gives away something internal')
  assert.notEqual(done.page.id, X.ws, 'the address is the workspace id')
  for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) assert.equal((await fetch(url, { method: m, headers: { Origin: BASE } })).status, 405, m)
  for (const p of [X.ws, X.device, idOf(7)]) assert.equal((await fetch(`${BASE}/api/page/${p}`)).status, 404)
  for (const p of ['x', '..%2f', done.page.id + '0', done.page.id.slice(1), '']) assert.ok([401, 404, 405].includes((await fetch(`${BASE}/api/page/${p}`)).status), p)
  // The whole publish again, from a recording.
  for (const c of [{ do: 'start', id: idOf(1), rev: 8 }, ...[1, 2, 3, 4].map((step) => ({ do: 'step', id: idOf(1), step })), { do: 'cancel', id: idOf(1) }]) await pub(X.cookie, c)
  assert.equal((await (await fetch(url)).json()).version, 1)
  // Forty at once.
  await Promise.all(Array.from({ length: 40 }, (_, k) => pub(X.cookie, { do: 'start', id: idOf(100 + k), rev: 8 })))
  const ledger = await (await pub(X.cookie, { do: 'cancel', id: idOf(1) })).json()
  for (let s = 1; s <= 4; s++) await Promise.all(Array.from({ length: 5 }, () => pub(X.cookie, { do: 'step', id: ledger.action.id, step: s })))
  assert.equal((await (await fetch(url)).json()).version, 2)
  assert.equal((await pub(A.cookie, { do: 'unpublish' })).status, 200)
  assert.equal((await fetch(url)).status, 200, "another workspace's owner took the page down")
  assert.ok((await Promise.all(Array.from({ length: 150 }, () => pub(X.cookie, { do: 'step', id: idOf(1), step: 1 })))).some((r) => r.status === 429), 'commands are not limited')
  await new Promise((r) => setTimeout(r, 2000))
  assert.equal((await pub(X.cookie, { do: 'unpublish' })).status, 200)
  assert.equal((await fetch(url)).status, 404)
  assert.equal((await post('/api/name', { name: 'x' })).status, 401)
  ok('publishing: strangers, forgeries, junk, recordings and forty at once change nothing; the page gives nothing away')
}

assert.equal((await post('/api/sync', null, { cookie: A.cookie, raw: 'x'.repeat(70_000) })).status, 413)
const big = await socket('/api/live', { Cookie: A.cookie, Origin: BASE })
big.send('x'.repeat(70_000))
assert.equal(await next(big), 'closed 1009')
const bin = await socket('/api/live', { Cookie: A.cookie, Origin: BASE })
bin.send(new Uint8Array(10))
assert.equal(await next(bin), 'closed 1003')
for (const junk of ['', '{', 'null', '[]', '{"v":2,"n":1,"rev":0,"ops":[null]}', '{"v":1}']) {
  const w = await socket('/api/live', { Cookie: A.cookie, Origin: BASE })
  w.send(junk)
  assert.match(String(await next(w)), /"refused":"(malformed|version|not-yours)"/, junk)
  w.close()
}
ok('oversized, binary and garbage messages are refused without harm')

{
  const many = await Promise.all(Array.from({ length: 14 }, () => socket('/api/live', { Cookie: A.cookie, Origin: BASE })))
  await new Promise((r) => setTimeout(r, 1500))
  const opened = many.filter((w) => w?.readyState === WebSocket.OPEN)
  assert.ok(opened.length >= 4 && opened.length <= 8, `${opened.length} sockets for one device`)
  for (const w of opened) w.close()
  await new Promise((r) => setTimeout(r, 1500))
  ok('one device cannot hold many sockets')
}

const flood = await socket('/api/live', { Cookie: A.cookie, Origin: BASE })
let slow = 0
let total = 0
flood.onmessage = (e) => (total++, e.data.includes('"refused":"slow"') && slow++)
for (let i = 1; i <= 300; i++) flood.send(JSON.stringify(ask([], 5, i)))
for (let i = 0; i < 50 && total < 300; i++) await new Promise((r) => setTimeout(r, 100))
assert.ok(slow > 150, `only ${slow} of ${total} flood messages were refused`)
flood.close()
ok('a flood of messages is throttled')

for (const [m, p] of [['GET', '/api/workspace'], ['PUT', '/api/sync'], ['DELETE', '/api/me'], ['GET', '/api/sync'], ['GET', '/api/invite']])
  assert.ok([403, 405].includes((await fetch(BASE + p, { method: m, headers: { Cookie: A.cookie } })).status), `${m} ${p}`)
assert.equal((await fetch(`${BASE}/api/secrets`, { headers: { Cookie: A.cookie } })).status, 404)
ok('unexpected methods and paths are refused')

if (!BASE.includes('localhost')) for (const c of [A.cookie, X.cookie]) await post('/api/erase', {}, { cookie: c }) // leave nothing on the live site

// Only locally: this would leave dozens of empty workspaces behind on the live site.
if (BASE.includes('localhost')) {
  let limited = false
  for (let i = 0; i < 45 && !limited; i++) limited = (await post('/api/workspace')).status === 429
  assert.ok(limited, 'workspaces can be created without limit')
  ok('creating workspaces is limited')
  let stopped = 0
  for (let i = 0; i < 40 && !stopped; i++) stopped = (await Promise.all(Array.from({ length: 60 }, () => fetch(`${BASE}/api/me`)))).filter((r) => r.status === 429).length
  assert.ok(stopped > 0, 'one address can ask without limit')
  ok('one address can only ask so much, whatever it asks')
}
process.exit(0)
