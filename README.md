# StateSync

**The website that resumes itself.**

Build a small dashboard, then pull the plug, close the browser or pick up your phone: the half-typed word, the open panel, the selected chart and the exact step of the workflow are waiting where you left them, on any of your devices, with or without internet.

**Live:** [statesync-web.statesync-web.workers.dev](https://statesync-web.statesync-web.workers.dev/home) (opens at the start page every time; Ctrl+click or ⌘+click to keep this page open)

---

## Contents

- [Why it exists](#why-it-exists)
- [Features](#features)
- [How it works](#how-it-works)
- [Tech stack](#tech-stack)
- [Project structure](#project-structure)
- [Getting started](#getting-started)
- [Testing](#testing)
- [Deployment](#deployment)
- [Security and privacy](#security-and-privacy)
- [Limits](#limits)
- [Roadmap](#roadmap)

---

## Why it exists

Most web apps save your **data**. Very few save your **moment**: where you were, what you were halfway through, which panel was open, the sum you had not finished typing. Close the tab, lose the network or switch device, and that moment is gone.

StateSync keeps it. Every change is recorded on the device before anything else happens, shared between your devices when there is a connection, and handed over by screen and camera when there is not. When you come back, on the same device or another one, the app rebuilds the moment and shows you exactly what it restored.

## Features

### Resuming work

| Feature | What it does |
|---|---|
| **Crash-proof saving** | Every edit is written to the device first. In tests, the browser was killed repeatedly mid-typing: everything older than 0.4 s came back, every time |
| **Resume card** | Opening another device offers *"You were in Design, typing the title of "Revenue""* with the unfinished text and caret, one tap to continue |
| **Fidelity receipt** | After restoring, the screen is read again and compared: *"8 of 8 restored. Fingerprints match."* Eight kinds of state: place, text and caret, step, selection, calculations, open screens, permissions and unfinished actions |
| **While you were away** | Coming back shows what other devices changed in the meantime, in plain words |
| **Offline-first** | After the first visit the app opens and works without internet. Edits wait on the device and are sent when the connection returns |

### Working across devices

| Feature | What it does |
|---|---|
| **Pairing** | *Add my device* shows a code to scan. Both screens then show the same 6 digits, and the device is let in only after you confirm |
| **Light Beam** | Hands unsent work from an offline laptop to a phone through an animated QR code, with no network at all. Encrypted and signed |
| **Honest conflicts** | When two devices change the same thing, nothing is silently dropped: the original, yours and theirs are shown side by side, and you choose or write a third |
| **Roles** | Owner, editor and viewer. Edits from a device whose access was reduced are held for the owner to accept or reject |
| **Several workspaces** | The logo opens *Your workspaces*: switch between them or start a new one, each opening where you left it |
| **Recovery code** | A one-time code that brings the workspace back on a new device if all others are lost |

### Building the dashboard

| Feature | What it does |
|---|---|
| **Four-step workflow** | Data → Design → Review → Publish |
| **Your own data** | Upload a CSV file (comma, semicolon or tab separated; `1,250`, `$12` and `12%` understood), or start from one of seven sample tables |
| **Widgets** | Bars, lines, numbers and tables, moved and resized by mouse, touch or keyboard |
| **Calculator** | Formulas such as `sum(Revenue) - sum(Cost)` or `avg([Avg °C])`, with Total, Average, Lowest, Highest and Count buttons, and plain explanations when a formula does not fit |
| **Exactly-once publishing** | Publish creates a public read-only page. Interrupt it at any step, even by killing the browser, continue on another device, and there is still exactly one page |
| **Chaos panel** | Open the site with `?chaos` to cut the network, lose, double or reorder messages, crash the tab or skew the clock, and then ask the server whether anything was lost |

## How it works

```mermaid
flowchart LR
  subgraph A[Laptop]
    UI1[React UI] --> L1[Operation log]
    L1 --> DB1[(IndexedDB)]
  end
  subgraph B[Phone]
    UI2[React UI] --> L2[Operation log]
    L2 --> DB2[(IndexedDB)]
  end
  subgraph CF[Cloudflare]
    W[Worker: files, sign-in, limits] --> DO[Durable Object per workspace]
    DO --> SQ[(SQLite: log, conflicts, devices)]
  end
  L1 <-->|WebSocket, HTTP fallback| W
  L2 <-->|WebSocket, HTTP fallback| W
  L1 -.->|Light Beam: screen and camera, no network| L2
```

- **Two kinds of state.** *Shared state* (data, widgets, titles, the workflow step) changes only through small, typed operations that the server puts in one order. *Session state* (scroll position, selection, caret, open panels, calculator) is a "moment" that each device writes for itself, so moments never conflict.
- **One set of rules.** `src/engine` decides what every operation does, and the same code runs in the browser and on the server, so the two can never disagree.
- **Conflicts by design.** Each edit names the last edit its author saw. If something else changed in between, the server keeps the current value and records a conflict instead of overwriting.
- **Correctness never depends on clocks.** Device times are used for display only.

## Tech stack

| Layer | Choice |
|---|---|
| Interface | React 19.3, TypeScript 7.0, Tailwind CSS 4.3 |
| Build | Vite 8.4 |
| Offline | vite-plugin-pwa 2.0 (service worker), IndexedDB through `idb` 8.0 |
| QR codes | `qrcode` 1.5 to draw, `zxing-wasm` 3.1 to read |
| Cryptography | The browser's own WebCrypto (ECDSA P-256, AES-GCM) |
| Server | Cloudflare Worker with SQLite Durable Objects, deployed with Wrangler 4.169 |
| Tests | Vitest 5.1, Playwright 1.65, axe-core 4.14, a seeded random simulator |

Every version is pinned exactly in `package.json`.

## Project structure

```
├── Others/            configuration and package files (see Getting started)
│   ├── package.json, package-lock.json
│   ├── index.html, vite.config.ts, tsconfig.json
│   ├── wrangler.jsonc
│   └── .gitignore, .gitattributes
├── public/            icon and response headers
├── src/
│   ├── app/           the screens: landing page, studio, panels, charts, Light Beam, workspaces
│   ├── engine/        the shared rules: operations, state, conflicts, formulas, local storage
│   └── sync/          identity, sessions, moments, live connection, Light Beam parcels
├── worker/            the server: Worker routes and the Durable Objects
└── tests/
    ├── unit/          fast checks, run by Vitest
    ├── e2e/           real browsers against a running server
    └── tools/         a throwaway local server, the random simulator and the mutation tester
```

## Getting started

**Requirements:** Node.js 26 and npm 11 (other recent versions will likely work), and Google Chrome for the browser tests.

The configuration files are kept in `Others/`. The tools expect them at the top level, so copy them there first:

```bash
cp -r Others/. .
```

On Windows PowerShell:

```powershell
Copy-Item -Path Others\* -Destination . -Force
```

Then install and run:

```bash
npm install
npm run dev        # builds, then serves the app and API on http://localhost:8787
```

The local server keeps its data in `.wrangler/`, separate from the live site.

## Testing

```bash
npx vitest run                                         # unit tests
node tests/tools/with-server.mjs tests/e2e/studio.mjs  # one browser suite against a throwaway local server
node tests/e2e/resume.mjs https://statesync-web.statesync-web.workers.dev   # a suite against the live site
```

| Suite | What it proves |
|---|---|
| `unit/` | Operations, conflicts, formulas, CSV reading, Light Beam encoding, server rules on a real SQLite |
| `tools/sim.ts` | 10,000 random schedules of drops, duplicates, reorders and crashes: every device ends in the same state and no accepted edit is lost |
| `tools/mutate.mjs` | Breaks the engine on purpose 45 ways and checks that the tests notice every one |
| `e2e/crash.mjs` | Kills the browser while it saves: nothing reported as saved is lost or doubled |
| `e2e/resume.mjs` | Kill the laptop mid-word, continue on a phone: 8 of 8 restored with matching fingerprints |
| `e2e/sync.mjs` | Two devices, the network cut and restored, the server restarted: they converge |
| `e2e/lightbeam.mjs` | Laptop offline to phone by camera, then the laptop reconnects: every edit exactly once |
| `e2e/publish.mjs` | Publishing interrupted at every step produces exactly one page |
| `e2e/attack.mjs`, `e2e/security.mjs` | Forged cookies, other sites, floods, oversized messages, stolen pairing codes |
| `e2e/workspaces.mjs` | Several workspaces in one browser: switching, inviting into one, deleting one |
| `e2e/studio.mjs`, `e2e/polish.mjs` | The whole workflow by mouse, keyboard and touch, with an accessibility audit at every step, plus high contrast, reduced motion, slow networks and errors |
| `e2e/demo.mjs` | The demonstration, start to finish, many times in a row |

## Deployment

The app is one Cloudflare Worker that serves the static files, the API and the live connections from a single address.

```bash
npx wrangler login     # once, in your own Cloudflare account
npm run deploy         # unit tests, build, then deploy
```

Releases are tagged in git as `live-<date>`.

## Security and privacy

- **No sign-up, no tracking, no ads.** The only cookie is the device's own sign-in: `HttpOnly`, `Secure`, `SameSite=Strict`, one per workspace, never readable by page scripts.
- **Every request is checked.** 128-bit random identifiers, a membership check on every request, and a cookie that opens only the workspace it was issued for.
- **Other sites are refused.** Writes and live connections must come from the site's own origin. A strict Content Security Policy allows no outside scripts, styles or connections.
- **Pairing cannot be hijacked by a photo.** Invites work once and for 60 seconds, and the 6 digits must match on both screens.
- **Light Beam is private.** Codes are encrypted with a key only your own devices share, and signed by the sending device.
- **Limits against abuse.** 30 new workspaces or joins per minute and 1,500 requests per minute from one address, 64 KB per message, 20 devices per workspace.
- **Deletion is real.** An owner can delete a workspace for everyone; the server forgets it and every device is signed out.

## Limits

Stated openly, because they are real:

- Edits on a laptop that is offline **and** switched off stay on it until it is back.
- A device that has never opened the site needs the internet once. After that it works offline.
- The server can read workspace content, because it checks permissions and conflicts. Light Beam contents are encrypted in transit; this is not an end-to-end encrypted product.
- It restores the state the app declares. It does not freeze arbitrary JavaScript, and it is not a plug-in for other websites.
- Tested on Chrome on Windows and Android. Not yet tested on a real iPhone.
- A table holds up to 50 rows and 10 number columns; one browser holds up to 10 workspaces.

## Roadmap

- **Time scrubber:** replay the history of a dashboard.
- **Excel files:** read `.xlsx` directly, not only CSV.
- **iPhone:** a full test on real iOS Safari.

---

Made by [AtharvaError](https://github.com/AtharvaError).
