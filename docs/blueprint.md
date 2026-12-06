# StateSync Web: research and build blueprint

Problem statement 01SNH-WD-01.

**Status, 6 December 2026.** Phases 0 to 9 are built, and each gate passed. Live at https://statesync-web.statesync-web.workers.dev (tag `live-2026-12-06-5`). All seven must-haves in 4.2 are built. Of the should-haves, the device list with revoke, the "that device is not connected now" notice and the "what changed while you were away" summary are built; the time scrubber is not. Added after the plan: a landing page, CSV upload on the Data step, seven sample tables, and a calculator that asks for a calculation when given a whole column. Tested on a Windows laptop and an Android phone. Not tested: a real iPhone and the venue network. What each check covers is in [security.md](security.md), and the demo is in [demo.md](demo.md). Sections below are the plan as written before the build.

Labels used below: **[source]** links to a page that was read or found in search, **[tested]** was run on this machine, **[design]** is a proposal that has not been built yet.

---

## 1. The idea in one paragraph

A dashboard-building web app that never loses your place. Close the tab, crash the browser, lose the internet, switch to a phone, or come back a week later, and it rebuilds the working moment: the same step, the same selected widget, the half-typed title with the caret in place, the half-finished calculation, and a publish that stopped at step 2 of 4.

The headline feature is **Light Beam**. If the laptop is offline with unsent work, it shows a short QR animation. The phone scans it and continues with that work. No internet is needed on the laptop.

## 2. Corrections to my first recommendation

Choosing PS 01 still holds. These parts of my first answer were wrong:

| I said | What is true | Change |
|---|---|---|
| Pull the WiFi, open the phone, and unsaved changes appear | Impossible over the network. Edits made after the cut exist only on the laptop | Light Beam moves them by screen and camera |
| Yjs makes conflict resolution work | For two offline edits to the same field, Yjs silently picks one. The later edit was discarded in **987 of 2,000 runs (49.4%) [tested]** | Own operation log that detects and shows conflicts |
| Yjs is safe for this problem | The PS requires permissions. Yjs's own [threat model](https://github.com/yjs/yjs/blob/main/THREAT_MODEL.md) says server-side filtering of updates is not a reliable security boundary **[source]** | Plain typed operations, each checked by the server |
| Railway or Render free tier is fine | [Render free](https://render.com/docs/free) sleeps after 15 idle minutes and takes about one minute to wake. [Railway free](https://docs.railway.com/reference/pricing/plans) gives $1 of usage per month **[source]** | Cloudflare Workers + Durable Objects |
| Vercel + a separate socket server + Neon | Three services, three things to fail. Vercel sockets close at [300 s on Hobby](https://vercel.com/kb/guide/do-vercel-serverless-functions-support-websocket-connections) and reconnects can land on a different instance **[source]** | One service, one URL |
| "With the right stack it always works" | Nothing does. What we can do is make every failure recoverable and test for it | Sections 8 and 10 |

## 3. What exists today, and the gap

| Solution | What it does well | What it does not do |
|---|---|---|
| [Figma offline](https://help.figma.com/hc/en-us/articles/360040328553-What-can-I-do-offline-in-Figma) | Stores offline edits locally and syncs later | Its help page says those changes "can't be accessed from another computer or device" |
| Google Docs, Notion | Sync of saved content | Built around documents, not workflow step, selection, or half-finished actions |
| [Apple Handoff](https://support.apple.com/et-ee/guide/security-pdf/handoff-security-secf78dbe639/web) | Smooth device switch | Apple devices only |
| [Android 17 Continue On](https://developer.android.com/develop/better-together/continue-on) (2026) | App or URL handoff | Android; launched with phone-to-tablet; the app must rebuild its own state |
| Chrome tab sync, bfcache | Reopens a page | A URL is not a working state |
| Yjs, Automerge, Liveblocks | Merging shared documents | Data layer only: no workflow stage, partial actions, or permissions |
| Firebase, Supabase | Hosted data and realtime | Supabase free [pauses after a week of low activity](https://supabase.com/docs/guides/platform/free-project-pausing) |
| XState, Redux Persist | Saves one app's state | One device; no conflicts |
| Temporal and similar | Resumable server workflows | No UI state |
| Research: [Imagen 2013](https://dl.acm.org/doi/10.1145/2488388.2488459), [snapshot migration 2015](https://dl.acm.org/doi/10.1145/2731186.2731197), [closure reconstruction 2017](https://dl.acm.org/doi/10.1145/3038912.3052572) | Serialises a whole running page | Closures and event handlers are hard to serialise; not aimed at offline conflicts |
| [LightDrop](https://lightdrop.dev/how-it-works/), [qbeam](https://github.com/qbeam/qbeam), RaptorQR | Files over animated QR | Files, not live application state |

**The gap:** in what I found, nothing combines (a) full working state, (b) visible conflicts, (c) resumable actions, (d) current-permission checks, and (e) handoff while the source device is offline.

**What not to claim:** animated QR is not new, and cross-device sync is not new. Say: *"We apply optical transfer to signed, mergeable application state."* A judge can disprove "first in the world"; they cannot disprove that.

## 4. Features

### 4.1 Required by the PS

| Required state | How it is captured |
|---|---|
| UI position | Semantic anchor ("widget 7 centred, 80% zoom"), not pixels, so it works from laptop to phone |
| Unsaved work | Draft text plus caret and selection, kept separate from committed values |
| Workflow stage | Data → Design → Review → Publish state machine |
| Selected components | Stable widget IDs |
| Temporary calculations | Formula builder input and tape, including the unfinished expression |
| Navigation state | Route, open panels, back stack |
| Permissions | Never restored from a snapshot. Always re-read from the server |
| Partially completed actions | Step ledger on the server with one key per action |

### 4.2 Features that set it apart

**Must have (the demo depends on these)**

1. **Light Beam.** Offline handoff by QR. The phone acts as a *courier*: it uploads edits signed by the laptop and cannot alter them. When the laptop reconnects and resends, duplicates are ignored.
2. **Resume card.** "You were in Design, editing the title of *Revenue by region*, 3 uncommitted changes, 12 minutes ago on Laptop." Built from the log, so no AI can invent anything.
3. **Fidelity receipt.** Each device hashes the restored state. The screen shows "8 of 8 facets restored, hash match". This turns "exact" into something measurable.
4. **Honest conflicts.** Base, yours and theirs side by side. Non-overlapping edits merge on their own. Nothing is dropped.
5. **Exactly-once publish.** Kill the tab at step 2, resume on the phone, continue at step 3, get one published page rather than two.
6. **Permission-aware recovery.** Downgraded to viewer while offline? Your edits go to quarantine for the owner to accept or reject. They are neither applied nor lost.
7. **Chaos panel.** Buttons for judges: cut network, crash tab, duplicate packets, reorder packets, skew the clock by a day. Invite them to break it.

**Should have:** time scrubber (replay the session), "what changed while you were away", "laptop went dark 2 min ago and may hold unsent edits" notice, device list with revoke, **CSV import** (a file of your own in place of hand entry).

**CSV import (built).** The Data stage takes a `.csv`, `.tsv` or `.txt` file up to ~1 MB: first column labels, up to four columns of numbers. The file is untrusted, so every cell is validated and clipped to the workspace limits (50 rows, 4 columns, names to 30/60 chars); it reads `,` `;` and tab separators, strips `$ € £ ₹ ¥` and `%` and thousands separators, drops the Excel BOM, and shows a note for anything trimmed or left empty. Spreadsheet files (`.xlsx`, `.ods`, `.numbers`) are refused with a "save as CSV first" message. This is lenient about formatting but strict about size, and keeps the product about preserving a small dashboard's working state rather than bulk data loading.

**Deliberately excluded:** AI features, rich-text co-editing, chat, native apps, plugins. Each adds failure modes and none earns marks against this PS.

## 5. Tech stack

| Layer | Choice | Why | Rejected |
|---|---|---|---|
| UI | React 19 + TypeScript | Well known, strong typing for operations | Next.js: server rendering is no help to an offline-first app |
| Build | Vite 8 | Fast, static output | Webpack |
| Styling | Tailwind 4 + CSS variables | One set of design tokens | Component kits that look generic |
| State | Own operation log with React's `useSyncExternalStore` | The log *is* the product; about 500 lines | Redux, Zustand, Yjs |
| Local storage | IndexedDB through `idb` | Survives crash and restart | localStorage: small and blocking |
| Offline shell | `vite-plugin-pwa` | Opens with no internet after the first visit | Hand-written service worker |
| QR create / scan | `qrcode` / `zxing-wasm` | iOS lacks a [native barcode API](https://caniuse.com/mdn-api_barcodedetector), so a WASM decoder is needed | BarcodeDetector alone |
| API + sockets | Cloudflare Worker | Static files, API and sockets on one URL | Vercel + Render + Neon |
| Coordinator + database | One SQLite Durable Object per workspace | Orders every edit in one place, so there are no races | Postgres + Redis |
| Crypto | Browser WebCrypto | Built in | Crypto libraries |
| Tests | Vitest, seeded simulator, Playwright | Unit, random-schedule (own seeded simulator instead of `fast-check`, so every failure replays from its seed), and real multi-device tests | Manual testing only |

Versions checked on npm today: React 19.3.1, Vite 8.4.0, Tailwind 4.3.5, zxing-wasm 3.1.8, Playwright 1.65.1. The machine has Node 26.13.1, npm 11 and Git.

### Will free hosting hold?

[Cloudflare free limits](https://developers.cloudflare.com/durable-objects/platform/pricing/): 100,000 Durable Object requests a day (20 incoming socket messages count as 1), 100,000 rows written a day, 5 GB stored, 13,000 GB-s a day. Sockets can stay connected [while the object hibernates](https://developers.cloudflare.com/durable-objects/best-practices/websockets). Static files are free and unlimited **[source]**.

Row writes are the tight one. We batch edits into one row and write UI position at most once a second. At roughly 2 rows a second per active user, the free limit covers about **14 user-hours of continuous editing per day** (estimate, to be measured). Past a limit, operations fail, though the app keeps working locally. For demo day the [$5/month paid plan](https://developers.cloudflare.com/workers/platform/pricing/) removes that worry. Optional, your call.

## 6. Architecture

```mermaid
flowchart LR
  subgraph A[Laptop]
    UI1[React UI] --> L1[Operation log]
    L1 --> DB1[(IndexedDB)]
  end
  subgraph B[Phone or tablet]
    UI2[React UI] --> L2[Operation log]
    L2 --> DB2[(IndexedDB)]
  end
  subgraph CF[Cloudflare, one URL]
    W[Worker: static files, auth, rate limit] --> DO[Durable Object per workspace]
    DO --> SQ[(SQLite: log, fields, conflicts, actions)]
  end
  L1 <-->|WebSocket, HTTP fallback| W
  L2 <-->|WebSocket, HTTP fallback| W
  L1 -.->|Light Beam: QR and camera, no network| L2
```

### 6.1 Two kinds of state

- **Shared state** (widgets, titles, data, stage): every change is an operation, ordered and checked by the server.
- **Session state** (scroll, selection, caret, open panels, calculator): one *lane* per device. Only that device writes its lane, so lanes can never conflict. Resuming means reading the newest lane.

### 6.2 An operation

```ts
type Op = {
  id: string          // random; a repeat is ignored
  device: string
  seq: number         // gap = something missing, so ask for it
  entity: string      // e.g. widget id
  field: string       // e.g. "title"
  base: string | null // id of the last op the author saw on this field
  value: unknown      // validated against a schema per field
}
```

Correctness never depends on device clocks. Time is for display only.

### 6.3 Server rule for each operation

```
already seen this id?             -> acknowledge, do nothing
bad signature or invalid value?   -> reject
role does not allow it now?       -> quarantine
base is the current op on field?  -> apply
same value as current?            -> apply, no conflict
otherwise                         -> keep current, store conflict {base, yours, theirs}
```

Because `base` is an operation ID, a chain of offline edits to one field stays one conflict rather than ten. "Deleted there, edited here" is handled as a conflict as well.

### 6.4 Light Beam

1. The laptop takes its unacknowledged operations, compresses, signs (ECDSA P-256), encrypts (AES-GCM), and splits them into frames.
2. Small handoffs show as **one still QR code**. Larger ones loop as several, and missed frames come round again. No fountain code is needed at this size.
3. The phone scans until complete, verifies the hash and signature, applies locally, and uploads when it has internet.
4. The laptop later resends the same operations; the server ignores the repeats.

**Feasibility [tested]** with random sample edits, every frame generated and decoded back byte for byte. Encryption was not included; it adds about 28 bytes.

| Offline edits | Raw | Compressed + signed | QR frames | One loop at 3 fps |
|---|---|---|---|---|
| 10 | 966 B | 478 B | 1 | 0.3 s |
| 50 | 4,882 B | 1,592 B | 4 | 1.3 s |
| 200 | 19,751 B | 5,510 B | 12 | 4.0 s |

This was decoded from generated pixels, **not through a real camera**. Glare, focus and motion will slow it. A real-phone test is an early gate in section 9. Fallbacks: slower frames, larger codes, then a downloadable encrypted file.

## 7. Frontend

**Screens**

1. **Landing:** one line, one button. A guest workspace is created instantly, with no sign-up in front of judges.
2. **Studio:** stage bar, canvas, inspector, calculator. On phones the inspector becomes a bottom sheet. The Data stage offers sample data, an empty table, or a CSV upload of your own.
3. **Resume card:** shown on open when there is something to resume, with the receipt.
4. **Conflicts:** base, yours, theirs. Keep one or type a third.
5. **Light Beam:** send and receive.
6. **Devices and roles:** pair, revoke, change role, quarantine review.
7. **Chaos panel:** for judges, shown with `?chaos`.
8. **Published page:** public read-only dashboard, proof that publish really happened.

**Visual direction:** an instrument, not a marketing page. Neutral canvas, one signal colour reserved for sync state, tabular figures, hairline dividers. No gradients, glass, or stock illustrations. Sync state is always visible in words ("Saved on this device, 3 waiting"), never colour alone. Keyboard operable, WCAG AA contrast, reduced-motion respected. The QR animation stays at 3 changes per second (WCAG 2.3.1 allows at most three flashes a second), with a pause control and the file fallback.

## 8. Vulnerabilities and fixes

### Security

| Risk | Fix |
|---|---|
| Stolen pairing QR ([QRLjacking](https://github.com/OWASP/QRLJacking/wiki/Recommendations-and-Mitigations)) | One use, 60-second life, confirm a matching 6-digit code on the already-paired device |
| Someone films the Light Beam | AES-GCM with a workspace key shared only at pairing; replaced when a device is revoked |
| Courier phone alters edits | Laptop signature checked by the server against its registered key |
| Replay or duplicates | Operation IDs and per-device sequence |
| Stale permissions restored | Roles are never in snapshots; the server checks at apply time |
| Revoked device comes back with edits | Goes to quarantine, never auto-applied |
| XSS via widget titles | React escaping, no raw HTML, strict Content Security Policy |
| Formula injection | Own small parser; no `eval` or `Function` |
| Another user's workspace | 128-bit random IDs plus membership check on every request; tests for it |
| Session theft | `HttpOnly`, `Secure`, `SameSite=Strict` cookie; origin check on sockets |
| Flooding to burn the free quota | Rate limit per IP and per device, 64 KB message cap, workspace size cap |
| Bad dependency | Few packages, lockfile, exact versions |
| Sensitive data in captured state | Opt-in capture by field. Passwords and secrets are never captured |

### Reliability

| Risk | Fix |
|---|---|
| Crash in the middle of typing | Write to IndexedDB 150 ms after a change and when the page is hidden. Measured: everything older than 0.4 s survived every kill |
| Safari deletes site storage [after 7 days of use without interaction](https://openpwa.net/reference/storage/safari-seven-day-cap) | Server copy rebuilds everything that was synced; prompt to install; request persistent storage |
| iOS has no Background Sync | Sync on open, on visible, on reconnect |
| `zxing-wasm` loads its file [from a CDN by default](https://www.npmjs.com/package/zxing-wasm), which breaks offline | Serve it from our own origin and precache it |
| Venue blocks sockets | Automatic HTTP fallback using the same operations |
| Venue or ISP blocks `workers.dev` ([reported on some networks](https://community.cloudflare.com/t/workers-dev-returns-dns-probe-finished-nxdomain/971131.md)) | Test on venue WiFi and mobile data; optional custom domain; phone hotspot |
| Two tabs on one device | Web Locks elect one writer; BroadcastChannel keeps the other in step |
| Deploy drops sockets | Reconnect with jitter; code freeze before judging |
| Old app version after an update | Version on every operation; prompt to reload, never mid-edit |
| Storage full | Detect, warn, offer export |
| All devices lost | One-time recovery code shown at setup |

### Limits to state openly

- Edits on a laptop that is offline **and** switched off cannot be recovered elsewhere until it is back.
- A phone that has never opened the site needs internet once. After that it works offline, and it must be paired first.
- The server can read workspace content, because it has to check permissions and conflicts. Beam contents are encrypted in transit; this is not an end-to-end encrypted product.
- It restores state the app declares. It does not freeze arbitrary JavaScript, and it is not a plug-in for any website.
- Private browsing may lose local data on close.

## 9. Build flow

Each phase ends with a gate. I do not start the next until the gate passes, and I will show you the result.

| # | Phase | What gets built | Gate |
|---|---|---|---|
| 0 | **Live skeleton** | Project, Worker, Durable Object, PWA shell, deployed | Public URL opens on your laptop and phone |
| 1 | **Riskiest part first** | Bare Light Beam: text from laptop screen to phone camera | 10 of 10 scans on your actual phone, or switch to the file fallback now |
| 2 | **Engine** | Operation log, IndexedDB, server rule, conflicts, dedupe | 10,000 random schedules (reorder, duplicate, drop, crash): all replicas agree, no accepted edit lost |
| 3 | **Sync** | Sockets, HTTP fallback, reconnect, multi-tab | Two real devices, network cut and restored, converge |
| 4 | **Studio** | Four stages, canvas, inspector, calculator | Full workflow usable at laptop, tablet and phone sizes |
| 5 | **Resume** | Session lanes, resume card, fidelity receipt | Kill the browser mid-word; phone restores 8 of 8 with hash match |
| 6 | **Conflicts, roles, publish** | Conflict screen, quarantine, step ledger | Publish interrupted at every step produces exactly one page |
| 7 | **Light Beam complete** | Signing, encryption, courier, dedupe | Airplane-mode laptop to phone to server, then laptop reconnects: no duplicates |
| 8 | **Security and chaos** | Pairing, revoke, limits, CSP, chaos panel | Every row of the security table has a test or a recorded check |
| 9 | **Polish and rehearsal** | Accessibility, performance, empty and error states | Demo script passes 10 times in a row on the live URL |

**If time runs short, cut in this order:** time scrubber, "while you were away", device-dark notice, calculator tape styling. Never cut: engine tests, resume card, conflicts, Light Beam.

**Folder layout**

```
src/engine/   operations, log, merge, hashing   (no React, fully tested)
src/sync/     socket, HTTP fallback, beam
src/app/      screens and components
worker/       Worker and Durable Object
tests/        random schedules and Playwright multi-device
```

`src/engine` is shared by browser and server, so the two cannot disagree on the rules.

## 10. Proving it works

- **Random schedules:** thousands of generated orders of edits, drops, duplicates and crashes.
- **Real multi-device:** Playwright drives separate browser profiles against the real Worker.
- **Every PS output has a named test:** capture, sync, conflict, cross-device recovery, offline/online, unfinished workflow.
- **Device check:** Chrome on Windows, plus your phone. iPhone Safari needs a real iPhone, since desktop WebKit does not reproduce its storage or camera behaviour.

## 11. Four-minute demo

1. **0:00** Laptop: build a widget, start typing a title, leave the calculation unfinished.
2. **0:40** Kill the browser. Open the phone: resume card, 8 of 8, hash match, caret mid-word.
3. **1:20** Laptop to airplane mode, edit further. "In Figma, by its own help page, these edits would be trapped on this laptop." Light Beam to the phone.
4. **2:10** Both devices offline, edit the same title, reconnect. Conflict screen; nothing lost.
5. **2:45** Publish, kill at step 2, resume on the other device, one page published.
6. **3:15** Hand a judge the chaos panel.
7. **3:45** Close: "Other apps save your data. We save your moment."

**Backup:** second laptop logged in, phone hotspot, recorded video, seeded workspace with one-click reset.

### Likely judge questions

- **Why not Yjs?** It silently discards one of two concurrent edits to the same field (49.4% of the time it was the later one in our test), and cannot enforce permissions per edit.
- **Isn't the server a single point of failure?** For convergence, yes. Editing, crash recovery and Light Beam all work without it.
- **Does it scale?** One Durable Object per workspace, so load spreads by workspace. One very busy workspace is the ceiling.
- **What can't it do?** Read out the list in section 8. Candour there is worth marks.

## 11b. Agreed fallbacks

| Area | Main choice | Fallback | Switch when |
|---|---|---|---|
| Offline edits | QR Light Beam | Encrypted file (AirDrop, Quick Share, USB) | Phase 1 gate fails |
| Conflicts | Own operation log | Automerge (kept both values in 500 of 500 test runs) | Phase 2 gate fails |
| Hosting | Cloudflare | Vercel + Neon, polling over HTTP | Phase 0 gate fails |
| Connection | WebSocket | HTTP | Automatic |

Only one host runs at a time. Two live databases could disagree. Phases 0 and 1 share one deploy, because the phone camera needs the live HTTPS URL.

## 12. Needed from you

1. **Approval** of this plan.
2. **A free Cloudflare account.** You create it and log in yourself; I run the deploy after your go-ahead.
3. **Your phone** for phase 1, and whether it is Android or iPhone.
4. **Deadline, team size and judging criteria**, if you have them. They change what gets cut, not the design.

Assumed unless you say otherwise: English only, free hosting, name "StateSync", no sign-up for judges.
