# StateSync

**The website that resumes itself.** Build a small dashboard, then pull the plug, close the browser or pick up your phone: the half-typed word, the open panel and the exact step are waiting where you left them.

**Live:** https://statesync-web.statesync-web.workers.dev

## What it does

- **Crash-proof:** every edit is saved on the device before anything else, so a killed browser loses nothing that was typed.
- **Offline-first:** keep working without internet; edits are sent when the network is back.
- **Any device:** continue on another device from the exact step, with the unfinished text and caret.
- **Light Beam:** hand unsent work to a phone through an animated code, with no network at all.
- **Conflicts shown, never dropped:** when two devices change the same thing, both versions are kept and you choose.
- **While you were away:** on coming back, a card lists what the other devices changed meanwhile.
- **Your own data:** upload a CSV file, or start from one of seven sample tables.
- **Several workspaces:** the logo opens your workspaces; switch between them or start a new one, and each opens where you left it.

## Project layout

```
├── docs/                 blueprint.md (design and decisions), demo.md (demo script), security.md (threats and checks)
├── public/               icon and response headers
├── src/
│   ├── app/              the screens (React): landing page, studio, panels, charts, Light Beam
│   ├── engine/           the rules shared with the server: operations, state, formulas, local storage
│   └── sync/             talking to the server and other devices: identity, sessions, moments, Light Beam codes
├── worker/               the server: a Cloudflare Worker with one Durable Object per workspace
├── tests/
│   ├── unit/             fast checks, run by vitest
│   ├── e2e/              real browsers against a running server
│   └── tools/            a throwaway local server, the random simulator and the mutation tester
├── index.html
├── vite.config.ts
└── wrangler.jsonc
```

## Run it

```
npm install
npm run dev               # builds, then serves on http://localhost:8787
```

## Test it

```
npx vitest run                                                # unit tests
node tests/tools/with-server.mjs tests/e2e/studio.mjs         # one browser suite against a throwaway server
node tests/e2e/resume.mjs https://statesync-web.statesync-web.workers.dev   # a suite against the live site
```

Every suite and what it checks is listed in [docs/security.md](docs/security.md). The demo, step by step, is in [docs/demo.md](docs/demo.md), and the design in [docs/blueprint.md](docs/blueprint.md).

## Built with

React, TypeScript, Tailwind CSS and Vite in the browser; a Cloudflare Worker with SQLite Durable Objects on the server; Playwright and Vitest for the tests.
