# Security and reliability record

Every row of the plan's tables, with the test that checks it or the recorded evidence. Commands run from the project folder.

| Command | What it does |
|---|---|
| `npx vitest run` | unit tests, server on a real SQLite |
| `node tests/tools/with-server.mjs tests/e2e/attack.mjs` | attacks the running API without a browser |
| `node tests/tools/with-server.mjs tests/e2e/security.mjs` | this table in real browsers, and the chaos panel |
| `node tests/tools/with-server.mjs tests/e2e/lightbeam.mjs` | Light Beam, both devices offline |
| `node tests/e2e/publish.mjs` | publishing interrupted at every step |
| `node tests/tools/with-server.mjs tests/e2e/resume.mjs` | restoring the moment |
| `node tests/e2e/sync.mjs`, `node tests/e2e/crash.mjs`, `node tests/tools/sim.ts 10000` | sync, browser kills, random schedules |

## Security

| Risk | Protection | Checked by |
|---|---|---|
| Stolen pairing code | One use, 60 seconds, then a person compares six digits made from the device's own key. Unanswered requests end after ten minutes | security: "stolen code", "the right device"; unit: pairing; attack: "eight devices racing" |
| Someone films the Light Beam | AES-GCM with a key only this person's devices get (stricter than planned: not the whole workspace), replaced when one loses access | unit: parcel (every changed byte, 300 different nonces); lightbeam: "someone else's device cannot open it", "gets a new key at once" |
| Courier alters edits | ECDSA signature, checked by the phone and again by the server against the registered key | unit: "a courier cannot change, invent or reuse anything"; lightbeam: "a courier that changes one word"; attack: Light Beam |
| Replay or duplicates | Operation ids and an unbroken count per device | simulator (10,000 schedules); lightbeam: "taken four times"; publish; chaos: "Send everything twice" |
| Stale permissions restored | Rights are not part of a moment; asked from the server every time | unit: moment; security: "stale permissions"; resume: receipt |
| Revoked device comes back with edits | Held for the owner, never applied | unit: "its late edits are kept for review"; security: "a removed device comes back" |
| XSS | React escaping, no raw HTML anywhere, strict policy | security: "XSS", "the policy blocks"; recorded: no `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `Function` in src and worker |
| Formula injection | Own parser | unit: formula; security: XSS formulas |
| Another user's workspace | 128-bit random ids and a membership check on every request. One browser may hold several workspaces: one cookie each (`ss_<ws>`), every request names its workspace, and a cookie only opens the workspace it was issued for | attack: "another workspace's device sees nothing", forged and mismatched cookies, "each workspace has its own cookie"; workspaces: switching, inviting into one, deleting one |
| Session theft | HttpOnly, Secure, SameSite=Strict; origin check on sockets and posts; device key that cannot be copied out | attack: cookies, "every write and every socket from another site"; security: no readable cookie |
| Flooding | Per address: 1500 requests, 30 new workspaces or joins, 300 page views a minute. Per device: 60 at once then 15 a second, 8 sockets (a ninth closes the oldest). 64 KB messages. Per workspace: 20 devices, 50,000 edits, 20,000 writes a day. All together: 2,000 new workspaces a day | attack: flood, sockets, oversized, workspaces, "one address can only ask so much"; unit: budgets, pairing |
| Bad dependency | Five runtime packages, exact versions, lockfile | recorded 30 Nov 2026: `npm audit --omit=dev` finds 0. With build tools: 4 moderate (glob, minimatch, workbox-build, vite-plugin-pwa), used only while building, never sent to the browser |
| Sensitive data captured | Only fields with `data-field` are captured; there are no passwords in the product | security: "passwords, card numbers and other fields" |

## Reliability

| Risk | Protection | Checked by |
|---|---|---|
| Crash while typing | Written within 150 ms and when hidden | crash, resume, security: three crashes in chaos mode |
| Safari deletes storage | Server copy rebuilds what was synced; persistent storage requested | sync: rebuild. **Not tested on a real iPhone** |
| iOS has no Background Sync | Sync on open, when shown, on reconnect | sync. **Not tested on a real iPhone** |
| Scanner loaded from elsewhere | Served from our own address, kept for offline use | live: "no request left our own origin" |
| Sockets blocked | HTTP fallback | sync |
| workers.dev blocked by a network | **Not testable here.** Check on the venue's network; bring a phone hotspot | recorded |
| Two tabs | One writes, the others follow | sync, resume, lightbeam, crash |
| Deploy drops sockets | Reconnect with random delay | upgrade checks before and after each deploy |
| Old version after an update | Version in every message; asks before reloading | upgrade checks |
| Storage full | Said plainly, a copy can be saved, nothing is missing once there is room | security: "a full disk" |
| All devices lost | Recovery code, used once (if the answer gets lost, the same browser can ask again for ten minutes, nobody else) | security, unit, attack: recovery |

## Known limits

- The six digits protect against a photographed code. They do not protect against a person who presses "let it in" without looking.
- A server that lies could not be detected. The server can read workspace content, because it checks permissions and conflicts.
- The budgets and the rate per device are kept in memory. A determined attacker can still use up the free daily number of requests simply by calling the address; only a paid plan removes that.
- Whoever has a recovery code has the workspace.
- A device that lost access keeps what it had already seen.
- A Light Beam made before a device lost access can still be opened by that device. It gains nothing it did not have.
