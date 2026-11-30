// Letting a new device in. A person compares six digits first, so a photographed invite code is worth nothing.
import { useEffect, useState } from 'react'
import type { Role } from '../engine/op'
import { myPairCode } from '../sync/identity'
import { pairCode, type Asking } from '../sync/protocol'
import { act, useModel, useSession } from './model'

/** On the device that invited. */
export function Pairing() {
  const session = useSession()
  useModel()
  if (session.status.access !== 'owner') return null
  const answered = (id: string) => session.replica!.state.roles.has(id) || session.replica!.pending.some((o) => o.kind === 'role' && o.member === id)
  return <>{session.asking.filter((a) => !answered(a.id)).map((a) => <Ask key={a.id} a={a} />)}</>
}

function Ask({ a }: { a: Asking }) {
  const session = useSession()
  const [code, setCode] = useState('')
  const [role, setRole] = useState<Role>('editor')
  useEffect(() => {
    void pairCode(session.me.ws, a.id, a.key).then(setCode)
  }, [session, a.id, a.key])
  const what = a.name || 'A device'
  return (
    <section role="alertdialog" onMouseDown={(e) => (e.target as HTMLElement).closest('button') && e.preventDefault()} aria-label="A device wants to join" data-testid="asking" data-code={code} className="mt-4 border-2 border-ink bg-white p-4">
      <h2 className="text-lg font-semibold">{what} wants to join{a.own ? ' as your own device' : ''}. Does it show this number?</h2>
      <p className="my-2 text-4xl font-semibold tracking-wide">{code}</p>
      <p className="text-sm text-dim">{a.own ? 'Your own devices see your unfinished text.' : 'Someone else’s device shares the dashboard, but never sees your unfinished text.'} If the device in your hand shows another number, or none, somebody else used your code: refuse it.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <select aria-label={`What ${what} may do`} className="min-h-11 border border-line bg-white px-2" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          <option value="editor">Can edit</option>
          <option value="viewer">Can view</option>
          <option value="owner">Owner</option>
        </select>
        <button className="btn btn-solid" disabled={!code} onClick={() => act(() => session.setRole(a.id, role))}>Same number, let it in</button>
        <button className="btn" onClick={() => act(() => session.setRole(a.id, 'revoked'))}>Refuse</button>
      </div>
    </section>
  )
}

/** On the device that wants in. */
export function Waiting() {
  const session = useSession()
  useModel()
  const [code, setCode] = useState('')
  useEffect(() => {
    void myPairCode(session.me).then(setCode)
  }, [session])
  if (session.status.access === 'revoked')
    return (
      <div className="py-16 text-center">
        <p className="text-lg font-semibold">This device was not let in.</p>
        <p className="mt-2 text-dim">If that was a mistake, make a new invite code on the other device and scan it again.</p>
      </div>
    )
  if (session.status.link === 'signed-out')
    return (
      <div className="py-16 text-center">
        <p className="text-lg font-semibold">Nobody let this device in within ten minutes.</p>
        <p className="mt-2 text-dim">Make a new invite code on the other device and scan it again.</p>
      </div>
    )
  return (
    <div className="py-16 text-center">
      <p className="text-lg">Compare this number with the one on the other device, and let this one in there.</p>
      <p className="mt-4 text-6xl font-semibold tracking-wide" data-testid="code">{code}</p>
      <p className="mt-4 text-dim">Keep the dashboard open on the other device.</p>
    </div>
  )
}
