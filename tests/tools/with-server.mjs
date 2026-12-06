// Runs a command against a throwaway local server. Usage: node tests/tools/with-server.mjs tests/e2e/attack.mjs
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-'))
const base = 'http://localhost:8791'
const config = process.env.WRANGLER_CONFIG ?? 'wrangler.jsonc'
const child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--config', config, '--port', '8791', '--persist-to', dir, '--show-interactive-dev-session=false'], { stdio: 'ignore' })
let up = false
for (let i = 0; i < 80 && !up; i++) {
  await new Promise((r) => setTimeout(r, 500))
  up = (await fetch(`${base}/api/health`).catch(() => null))?.ok === true
}
const r = up ? spawnSync(process.execPath, [process.argv[2], base, ...process.argv.slice(3)], { stdio: 'inherit', timeout: Number(process.env.LIMIT_MS ?? 300_000) }) : { status: 2 }
if (!up) console.log('server did not start')
if (r.error?.code === 'ETIMEDOUT') console.log('stopped: over the time limit (set LIMIT_MS to allow more)')
spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'])
await new Promise((x) => setTimeout(x, 500))
fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 })
process.exit(r.status ?? 1)
