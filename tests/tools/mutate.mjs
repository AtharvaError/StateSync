// Proves the simulator is not asleep: breaks one engine rule at a time and expects a failure.
// Usage: node tests/tools/mutate.mjs [schedules]
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const N = process.argv[2] ?? '4000'
const S = 'state.ts'
const R = 'replica.ts'
const mutants = [
  ['CONTROL: unchanged engine must pass', S, 'this.rev++', 'this.rev++'],
  ['ignore conflicts, last write wins', S, "return this.dispute(op, 'both-edited')", 'return this.finish(op, this.write(key, op, op.value))'],
  ['treat a stale base as current', S, "if (current.ops.includes(op.base ?? '')) {\n      if (op.field", "if (current.ops.length) {\n      if (op.field"],
  ['merge any value as if equal', S, 'if (sameValue(current.value, op.value)) {', 'if (true) {'],
  ['delete without checking unseen edits', S, 'if (key.startsWith(`${op.entity}/`) && f.rev > op.seen && f.device !== op.device) return true', ''],
  ['delete check ignores who wrote last', S, ' && f.device !== op.device) return true', ' && f.device === op.device) return true'],
  ['edit a deleted widget in place', S, 'if (alive.value === false) {', 'if (false) {'],
  ['revive without having seen the delete', S, 'op.resolves !== undefined && op.seen >= alive.rev', 'op.resolves !== undefined'],
  ['close a conflict that changed meanwhile', S, 'op.seen >= c.rev', 'true'],
  ['never record folded edits', S, 'own.ops.push(op.id)\n      own.theirs = op.value', 'own.theirs = op.value'],
  ['fold but keep the old value', S, 'own.theirs = op.value\n', ''],
  ['drop the conflict record', S, 'this.conflicts.set(op.id, {', 'new Map<string, unknown>().set(op.id, {'],
  ['let viewers write', S, "if (role !== 'owner' && role !== 'editor') return this.hold(op)", ''],
  ['let revoked devices write', S, "if (role !== 'owner' && role !== 'editor')", "if (role === 'viewer')"],
  ['discard edits made without permission', S, 'this.quarantine.set(op.id, op)', ''],
  ['let anyone act as owner', S, "if (role !== 'owner') return { status: 'rejected', reason: 'Only an owner can do that.' }", ''],
  ['allow losing the last owner', S, "owners.length === 1 && owners[0]![0] === op.member", 'false'],
  ['accept a held edit even when refused', S, 'op.accept ? this.set(held)', 'true ? this.set(held)'],
  ['drop a held edit that still cannot apply', S, "if (!alive) return this.hold(op).status", "if (!alive) return 'quarantined'"],
  ['accept repeats', S, "if (known) return { logged: false, status: known.device === op.device && known.seq === op.seq ? 'duplicate' : 'fork' }\n    if (op.seq <= last) return { logged: false, status: 'fork' }", ''],
  ['accept gaps', S, "if (op.seq > last + 1) return { logged: false, status: 'gap', expected: last + 1 }", ''],
  ['skip revision numbers', S, 'this.rev++', 'this.rev += 2'],
  ['refused ops still move the counter', S, 'const role = this.roles.get(op.device)', 'if (this.ops.has(op.id)) this.rev++\n    const role = this.roles.get(op.device)'],
  ['replica skips missing log lines', R, "if (rev > this.state.rev + 1) return 'gap'", ''],
  ['replica applies old log lines again', R, "if (rev <= this.state.rev) return 'old'", ''],
  ['replica forgets waiting edits early', R, 'this.pending.filter((p) => p.id !== op.id)', '[]'],
  ['replica never clears waiting edits', R, 'this.pending = this.pending.filter((p) => p.id !== op.id)', ''],
  ['replica hides own waiting edits', R, 'return this.waiting(entity, field)?.value ?? this.state', 'return this.state'],
  ['replica loses its counter in a crash', R, 'this.seq = saved.seq', 'this.seq = 0'],
  ['replica loses waiting edits in a crash', R, 'this.pending = [...saved.pending]', 'this.pending = []'],
  ['replica claims to have seen everything', R, '?? null, seen: this.state.rev }', '?? null, seen: 2 ** 39 }'],
  ['compare only part of a position', S, 'if (sameValue(current.value, op.value)) {', "if (sameValue(current.value, op.value) || (typeof op.value === 'object' && typeof current.value === 'object' && op.value.y === current.value.y)) {"],
  ['answer closes a conflict on any widget', S, 'c.entity === op.entity && op.seen >= c.rev', 'op.seen >= c.rev'],
  ['needless conflict on every edit', S, "if (current.ops.includes(op.base ?? '')) {\n      if (op.field", 'if (false) {\n      if (op.field'],
  ['needless conflict when any widget changed', S, 'key.startsWith(`${op.entity}/`) && f.rev', 'f.rev'],
  ['merged edits are not recorded', S, 'current.ops.push(op.id)\n', ''],
  ["fold into another device's conflict", S, 'c.device === op.device && c.entity === op.entity && c.field === op.field && c.ops', 'c.entity === op.entity && c.field === op.field && c.ops'],
  ['fold into a conflict on another field', S, "c.entity === op.entity && c.field === op.field && c.ops.includes(op.base ?? '')", 'true'],
  ['fold without checking the chain', S, "c.field === op.field && c.ops.includes(op.base ?? '')", 'c.field === op.field'],
  ['write stores no revision', S, 'ops: [op.id], rev: this.rev, device: op.device }', 'ops: [op.id], rev: 0, device: op.device }'],
  ['conflict keeps no revision', S, 'own.rev = this.rev', 'own.rev = 0'],
  ['revive forgets to bring the widget back', S, "this.write(keyOf(op.entity, 'alive'), op, true)", ''],
  ['forgets what the author saw when they began typing', R, 'base: from.base,', 'base: this.look(entity, field).base,'],
  ['claims to have seen what arrived while typing', R, 'return { ...draft, seen: from.seen }', 'return { ...draft, seen: this.state.rev }'],
  ['replica uses no base', R, 'this.state.field(entity, field)?.ops.at(-1) ?? null', 'null'],
  ['replica ignores its own waiting edit as base', R, 'base: this.waiting(entity, field)?.id ?? ', 'base: '],
]

const tmp = path.resolve('.mutant') // inside the project so vitest can load it
fs.mkdirSync(tmp, { recursive: true })
let survived = 0
for (const [name, file, from, to] of mutants) {
  for (const f of fs.readdirSync('src/engine')) if (f !== 'store.ts') fs.copyFileSync(`src/engine/${f}`, path.join(tmp, f))
  const target = path.join(tmp, file)
  const code = fs.readFileSync(target, 'utf8').replaceAll('\r\n', '\n')
  if (code.split(from).length !== 2) throw new Error(`mutant "${name}" no longer matches the code exactly once`)
  fs.writeFileSync(target, code.replace(from, () => to))
  const r = spawnSync(process.execPath, ['tests/tools/sim.ts', N, '1', tmp], { encoding: 'utf8', timeout: 180_000 })
  const line = (r.stdout + r.stderr).split('\n').find((l) => /FAILED|^ok|Error/.test(l)) ?? 'no output'
  const broken = /SyntaxError|ReferenceError|TypeError/.test(r.stdout + r.stderr)
  if (broken) throw new Error(`mutant "${name}" does not even run: ${line}`)
  let by = /FAILED/.test(line) ? 'simulator' : ''
  let why = line
  if (!by) {
    const v = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', 'tests/unit/engine.test.ts'], { encoding: 'utf8', env: { ...process.env, ENGINE_DIR: tmp, NO_COLOR: '1' }, timeout: 60_000 })
    const failed = v.stdout.match(/FAIL .*/)?.[0] ?? ''
    if (/Tests .*failed/.test(v.stdout)) [by, why] = ['scenario', failed]
  }
  if (name.startsWith('CONTROL')) {
    if (by) throw new Error('the unchanged engine failed, so these results mean nothing: ' + why)
    console.log('control passed      |', name)
    continue
  }
  if (!by) survived++
  console.log(by ? `caught by ${by.padEnd(9)}` : 'SURVIVED           ', '|', name, '|', why.slice(0, 100))
}
fs.rmSync(tmp, { recursive: true, force: true })
console.log(`${mutants.length - 1 - survived} of ${mutants.length - 1} broken engines caught`)
process.exit(survived ? 1 : 0)
