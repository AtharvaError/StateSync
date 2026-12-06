// What opens beside the dashboard: widget settings, calculator, devices, and decisions about conflicts.
import { useEffect, useRef, useState } from 'react'
import { evaluate, FUNCTIONS, quote } from '../engine/formula'
import { COLUMNS, validValue, type Role, type Value } from '../engine/op'
import type { Conflict } from '../engine/state'
import { erase, invite, makeRecovery } from '../sync/identity'
import { INVITE_MS } from '../sync/protocol'
import { fit } from './Canvas'
import { exact } from './Chart'
import { act, addWidget, COLORS, headline, heldGroups, nameOf, remove, TYPES, useModel, useSession, type Model, type Pos, type Widget } from './model'
import { BeamButton } from './LightBeam'
import { Qr } from './Qr'
import { ago, fieldName, sentence, type Resume } from './resume'
import { TextField } from './TextField'
import { getUi, setDraft, setUi, useUi, type Panel, type Ui } from './ui'

/** Settings make sense only while designing, and only for a widget that exists. */
export const shownPanel = (ui: Ui, m: Model): Panel =>
  ui.panel === 'widget' && ((ui.view ?? m.stage) !== 'design' || !m.widgets.some((w) => w.id === ui.selected)) ? null : ui.panel

export function Side({ resume }: { resume: Resume }) {
  const m = useModel()
  const ui = useUi()
  const show = shownPanel(ui, m)
  const widget = m.widgets.find((w) => w.id === ui.selected)
  const [origin, setOrigin] = useState<Element | null>(null)
  // Where keyboard focus goes when the panel closes. Checked again once it is gone: focus left on the bare page loses a keyboard user's place.
  const back = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (show) setOrigin((o) => o ?? document.activeElement)
    else {
      setOrigin(null)
      const to = back.current
      back.current = null
      if (to?.isConnected && (document.activeElement === document.body || !document.activeElement?.isConnected)) to.focus()
    }
  }, [show])
  // Escape closes it from anywhere, except while a field uses Escape to restore its text.
  useEffect(() => {
    if (!show) return
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('dialog[open]') && closeRef.current()
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [show])
  const closeRef = useRef(() => {})
  closeRef.current = () => {
    // The element that opened it, unless that is gone or inside the panel itself; then the widget being edited.
    const usable = (e: Element | null) => (e instanceof HTMLElement && e.isConnected && !e.closest('[data-testid=panel]') ? e : null)
    back.current = usable(origin) ?? (show === 'widget' && ui.selected ? usable(document.querySelector(`[data-widget="${CSS.escape(ui.selected)}"] article`)) : null)
    setUi({ panel: null })
    back.current?.focus()
  }
  if (!show) return null
  const title = { widget: 'Widget', calc: 'Calculator', devices: 'Devices', conflicts: 'Your decision', drafts: 'Not finished' }[show]
  const close = () => closeRef.current()
  return (
    <aside
      aria-label={title}
      data-testid="panel"
      data-panel={show}
      className="fixed inset-x-0 bottom-0 z-30 flex max-h-[62dvh] flex-col animate-fade rounded-t-2xl border-t border-line bg-paper pb-[env(safe-area-inset-bottom)] shadow-[0_-12px_40px_-12px_rgb(23_20_43/0.25)] lg:static lg:z-auto lg:max-h-none lg:w-80 lg:shrink-0 lg:self-start lg:rounded-2xl lg:border lg:bg-white/85 lg:shadow-sm"
    >
      <div className="flex items-center justify-between border-b border-line pl-4">
        <h2 className="text-lg font-semibold">{title}</h2>
        <button className="min-h-11 min-w-11" aria-label={`Close ${title.toLowerCase()}`} onClick={close}>×</button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {show === 'widget' && <Inspector key={widget!.id} widget={widget!} model={m} />}
        {show === 'calc' && <Calculator model={m} />}
        {show === 'devices' && <Devices resume={resume} />}
        {show === 'drafts' && <Drafts />}
        {show === 'conflicts' && <Conflicts />}
      </div>
    </aside>
  )
}

/** Puts text into a formula draft, as if it had been typed at the end. */
function insert(entity: string, text: string, session: ReturnType<typeof useSession>) {
  const key = `${entity}/formula`
  const d = getUi().drafts[key]
  const now = d?.text ?? String(session.get(entity, 'formula') ?? '')
  setDraft(key, { text: `${now}${now && !/[\s(]$/.test(now) ? ' ' : ''}${text}`.slice(0, 500), from: d?.from ?? session.look(entity, 'formula') })
  document.querySelector<HTMLElement>(`[data-field="${key}"]`)?.focus()
}

function Inspector({ widget: w, model: m }: { widget: Widget; model: Model }) {
  const session = useSession()
  const draft = useUi().drafts[`${w.id}/formula`]
  const formula = draft?.text ?? w.formula
  const r = evaluate(formula, m.table)
  const set = (field: string, value: Value) => act(() => session.edit(w.id, field, value))
  const note = !r.ok ? r.error : r.kind === 'one' ? `= ${exact(r.value)}` : w.type === 'stat' ? `= ${exact(headline(r))} (rows added up)` : `${r.values.length} values`
  const step = (k: keyof Pos, d: number) => set('pos', fit({ ...w.pos, [k]: w.pos[k] + d }))
  const PLACE: [keyof Pos, string, string, string][] = [['x', 'Column', 'Move left', 'Move right'], ['y', 'Row', 'Move up', 'Move down'], ['w', 'Width', 'Narrower', 'Wider'], ['h', 'Height', 'Shorter', 'Taller']]
  return (
    <div className="flex flex-col gap-5">
      <TextField entity={w.id} field="title" label="Title" max={200} />
      <fieldset>
        <legend className="mb-1 text-sm font-semibold">Show as</legend>
        <div className="grid grid-cols-2 gap-2">
          {TYPES.map((t) => (
            <Choice key={t.id} name={`type-${w.id}`} label={t.name} checked={w.type === t.id} pick={() => set('type', t.id)} />
          ))}
        </div>
      </fieldset>
      <div>
        <TextField entity={w.id} field="formula" label="Formula" max={500} multiline note={note} placeholder="sum(Revenue)" />
        <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label="Insert into the formula">
          {m.columns.map((c) => <button key={c.key} className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(w.id, quote(c.name), session)}>{c.name}</button>)}
          {FUNCTIONS.slice(0, 5).map((f) => <button key={f} className="chip" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(w.id, `${f}(`, session)}>{f}( )</button>)}
        </div>
      </div>
      <fieldset>
        <legend className="mb-1 text-sm font-semibold">Color</legend>
        <div className="grid grid-cols-2 gap-2">
          {Object.entries(COLORS).map(([id, c]) => (
            <Choice key={id} name={`color-${w.id}`} label={c.name} swatch={c.hex} checked={w.color === id} pick={() => set('color', id)} />
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1 text-sm font-semibold">Place and size</legend>
        {PLACE.map(([k, name, less, more]) => (
          <div key={k} className="flex items-center justify-between border-t border-line">
            <span className="text-sm">{name}</span>
            <span className="flex items-center">
              <button className="min-h-11 min-w-11" aria-label={less} onClick={() => step(k, -1)}>−</button>
              <span className="w-8 text-center" data-testid={`place-${k}`}>{k === 'x' || k === 'y' ? w.pos[k] + 1 : w.pos[k]}</span>
              <button className="min-h-11 min-w-11" aria-label={more} onClick={() => step(k, 1)}>+</button>
            </span>
          </div>
        ))}
      </fieldset>
      <button
        className="btn"
        onClick={() => {
          remove(session, w.id, w.title || 'Widget')
          setUi({ selected: null, panel: null })
        }}
      >
        Delete widget
      </button>
    </div>
  )
}

function Choice({ name, label, checked, pick, swatch }: { name: string; label: string; checked: boolean; pick: () => void; swatch?: string }) {
  return (
    <label className={`flex min-h-11 cursor-pointer items-center gap-2 border px-3 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink ${checked ? 'border-ink bg-ink text-paper' : 'border-line bg-white'}`}>
      <input type="radio" name={name} className="sr-only" checked={checked} onChange={pick} />
      {swatch && <span className={`size-4 shrink-0 ${checked ? 'ring-1 ring-paper' : ''}`} data-swatch="" style={{ background: swatch }} aria-hidden="true" />}
      {label}
    </label>
  )
}

/** What a column can be summed up with, in the words people use. */
const CALCS = [['sum', 'Total'], ['avg', 'Average'], ['min', 'Lowest'], ['max', 'Highest'], ['count', 'Count']] as const

function Calculator({ model: m }: { model: Model }) {
  const session = useSession()
  const { calc, selected } = useUi()
  const r = calc.input.trim() ? evaluate(calc.input, m.table) : null
  // A whole column is not one answer. Instead of guessing a calculation, it asks for one.
  const column = r?.ok === true && r.kind === 'rows' ? r.values.length : null
  const out = !r ? '' : !r.ok ? r.error : r.kind === 'one' ? exact(r.value) : ''
  const widget = m.widgets.find((w) => w.id === selected)
  const keep = () => {
    if (r?.ok && column === null) setUi({ calc: { input: '', tape: [...calc.tape, { src: calc.input.trim(), out }].slice(-20) } })
  }
  const write = (text: string) => {
    setUi({ calc: { ...calc, input: text.slice(0, 500) } })
    document.querySelector<HTMLElement>('[data-field="calc"]')?.focus()
  }
  // On a whole column the calculation wraps it; otherwise it is typed in where the input ends.
  const apply = (f: string) => write(column !== null ? `${f}(${calc.input.trim()})` : `${calc.input}${f}(`)
  const use = (src: string) => {
    if (widget) act(() => session.edit(widget.id, 'formula', src))
    else setUi({ selected: addWidget(session, m, 'stat', src), panel: 'widget' })
  }
  return (
    <div className="flex flex-col gap-4">
      <label className="block">
        <span className="mb-1 block text-sm font-semibold">Work something out</span>
        <input
          className="block min-h-11 w-full border border-line bg-white px-3"
          value={calc.input}
          maxLength={500}
          autoComplete="off"
          data-field="calc"
          placeholder="sum(Revenue) - sum(Cost)"
          onChange={(e) => setUi({ calc: { ...calc, input: e.target.value } })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              keep()
            }
          }}
        />
      </label>
      <p className="min-h-6 break-words" aria-live="polite" data-testid="calc-out">
        {r && r.ok && column === null && <strong>= {out}</strong>}
        {column !== null && <span className="font-medium">That is a whole column of {column} {column === 1 ? 'value' : 'values'}, not one answer. Choose a calculation below: Total, Average, Lowest, Highest or Count.</span>}
        {r && !r.ok && <span className="font-medium"><span aria-hidden="true" className="mr-1.5 font-bold text-teal">!</span>{out}</span>}
      </p>
      <div className="flex flex-wrap gap-2">
        <button className="btn" disabled={!r?.ok || column !== null} onClick={keep}>Keep result</button>
        <button className="btn" disabled={!r?.ok} onClick={() => use(calc.input.trim())}>{widget ? 'Use in widget' : 'Make a widget'}</button>
      </div>
      <div>
        <p id="calc-fns" className="mb-1.5 text-sm font-semibold">Calculations</p>
        <div className="flex flex-wrap gap-2" role="group" aria-labelledby="calc-fns">
          {CALCS.map(([f, name]) => (
            <button key={f} className={`chip ${column !== null ? 'border-violet ring-1 ring-violet' : ''}`} onClick={() => apply(f)}>{name}</button>
          ))}
        </div>
      </div>
      <div>
        <p id="calc-cols" className="mb-1.5 text-sm font-semibold">Columns</p>
        <div className="flex flex-wrap gap-2" role="group" aria-labelledby="calc-cols">
          {m.columns.map((c) => (
            <button key={c.key} className="chip" onClick={() => write(`${calc.input}${quote(c.name)}`)}>{c.name}</button>
          ))}
        </div>
      </div>
      {calc.tape.length > 0 && (
        <div>
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">Kept results</h3>
            <button className="min-h-11 px-2 text-sm underline underline-offset-4" onClick={() => setUi({ calc: { ...calc, tape: [] } })}>Clear</button>
          </div>
          <ol className="border-t border-line" data-testid="tape">
            {calc.tape.map((t, i) => (
              <li key={i} data-src={t.src} data-out={t.out} className="border-b border-line">
                <button className="w-full py-2 text-left" onClick={() => setUi({ calc: { ...calc, input: t.src } })}>
                  <span className="block text-sm break-words text-dim">{t.src}</span>
                  <strong className="block break-words">= {t.out}</strong>
                </button>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  )
}

function Devices({ resume }: { resume: Resume }) {
  const session = useSession()
  useModel()
  const [link, setLink] = useState('')
  const [own, setOwn] = useState(true)
  const [error, setError] = useState('')
  const lanes = (session.lanes ?? []).filter((l) => l.device !== session.me.device)
  const ask = (mine: boolean) => {
    setError('')
    setOwn(mine)
    setLink('')
    invite(mine).then(
      ({ ws, token }) => setLink(`${location.origin}/#${ws}.${token}`),
      (e: unknown) => setError(e instanceof TypeError ? 'Adding a device needs internet.' : e instanceof Error ? e.message : 'Something went wrong.'),
    )
  }
  const text = session.replica!.state.canonical()
  const [print, setPrint] = useState('')
  useEffect(() => {
    let live = true
    void crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then((d) => {
      if (live) setPrint(Array.from(new Uint8Array(d).slice(0, 4), (b) => b.toString(16).padStart(2, '0')).join(' '))
    })
    return () => {
      live = false
    }
  }, [text])
  useEffect(() => {
    if (!link) return
    const t = setTimeout(() => setLink(''), INVITE_MS)
    return () => clearTimeout(t)
  }, [link])
  const roles = [...session.replica!.state.roles]
  return (
    <div className="flex flex-col gap-5">
      {lanes.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Your other devices</h3>
          <ul className="mt-1 border-t border-line" data-testid="lanes">
            {lanes.map((l) => (
              <li key={l.device} className="border-b border-line py-2">
                <p><strong>{l.moment.name}</strong> <span className="text-sm text-dim">{ago(l.age)}{l.online ? ', connected' : ', not connected'}</span></p>
                <p className="text-sm break-words">{sentence(session, l.moment)}</p>
                <button className="btn mt-2" onClick={() => void resume.take(l.device)}>Continue here</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <h3 className="text-sm font-semibold">Light Beam</h3>
        <p className="text-sm text-dim">Moves unsent work to another of your devices by screen and camera, without internet.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <BeamButton kind="send">Send by Light Beam</BeamButton>
          <BeamButton kind="receive">Receive by Light Beam</BeamButton>
        </div>
      </div>
      <div>
        <h3 className="text-sm font-semibold">In this workspace</h3>
        <ul className="mt-1 border-t border-line">
          {roles.map(([id, role]) => (
            <li key={id} className="flex min-h-11 items-center justify-between gap-3 border-b border-line">
              <span className="min-w-0 break-words first-letter:uppercase">{nameOf(session, id)}</span>
              {session.status.access === 'owner' && !(id === session.me.device) ? <Rights id={id} role={role} /> : <span className="shrink-0 text-dim">{ROLES[role]}</span>}
            </li>
          ))}
        </ul>
      </div>
      {session.status.access === 'owner' && (
        <div>
          <div className="flex flex-wrap gap-2">
            <button className="btn" onClick={() => ask(true)}>Add my device</button>
            <button className="btn" onClick={() => ask(false)}>Invite someone else</button>
          </div>
          {link && (
            <>
              <div className="mt-3 max-w-64 border border-line">
                <Qr data={link} label="Invite code. Scan it with the other device's camera app." />
              </div>
              <p className="mt-2 text-sm text-dim" data-testid="invite" data-link={link}>{own ? 'For your own device: it can continue your unfinished work.' : 'For someone else: they share the dashboard, but never see your unfinished text.'} Scan with its camera app. Works once, for one minute. Keep this open.</p>
            </>
          )}
          {error && <p role="alert" className="mt-2 font-semibold text-signal">{error}</p>}
        </div>
      )}
      {session.status.access === 'owner' && <Recovery />}
      {session.status.access === 'owner' && <Erase />}
      <div>
        <h3 className="text-sm font-semibold">Fingerprint</h3>
        <p className="text-xl font-semibold" data-testid="print">{print}</p>
        <p className="text-sm text-dim">Revision <span data-testid="rev">{session.replica!.state.rev}</span>. Devices with the same fingerprint hold identical data.</p>
      </div>
      <a className="text-sm underline underline-offset-4" href="/preflight">Connection and camera checks</a>
    </div>
  )
}

/** For the day when every device is lost. Shown once; only the newest works. */
function Recovery() {
  const [link, setLink] = useState('')
  const [note, setNote] = useState('')
  return (
    <div>
      <h3 className="text-sm font-semibold">If all devices are lost</h3>
      {link ? (
        <>
          <p className="mt-1 text-sm break-all" data-testid="recovery">{link}</p>
          <button className="btn mt-2" onClick={() => void navigator.clipboard.writeText(link).then(() => setNote('Copied.'), () => setNote('Could not be copied. Select it and copy it yourself.'))}>Copy</button>
        </>
      ) : (
        <button className="btn mt-1" onClick={() => void makeRecovery().then(({ ws, code }) => setLink(`${location.origin}/#recover.${ws}.${code}`), (e: unknown) => setNote(e instanceof TypeError ? 'This needs internet.' : e instanceof Error ? e.message : 'Something went wrong.'))}>Make a recovery code</button>
      )}
      <p role="status" className="mt-1 text-sm text-dim">{note || 'Opens this workspace from any browser, once. Keep it like a key. A new code replaces the old one.'}</p>
    </div>
  )
}

/** Nothing brings it back, so it takes a deliberate word and not just a click. */
function Erase() {
  const session = useSession()
  const [asking, setAsking] = useState(false)
  const [word, setWord] = useState('')
  const [note, setNote] = useState('')
  if (!asking) return <button className="btn self-start border-signal text-signal" onClick={() => setAsking(true)}>Delete this workspace</button>
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (word !== 'DELETE') return
        setNote('Deleting.')
        erase(session.me).then(
          () => {
            session.close()
            location.replace('/')
          },
          (x: unknown) => setNote(x instanceof TypeError ? (navigator.onLine ? 'No answer, so it is not certain whether it was deleted. Try again.' : 'This needs internet. Nothing was deleted.') : x instanceof Error ? x.message : 'Something went wrong.'),
        )
      }}
    >
      <h3 className="font-semibold text-signal">Delete this workspace</h3>
      <p className="mt-1 text-sm">The dashboard, its history, its published page, the access of every device, and what this browser remembers. Your other devices keep what they had already loaded. This cannot be undone.</p>
      <label className="mt-2 block text-sm">
        Type DELETE to confirm
        <input className="mt-1 block min-h-11 w-full border border-line bg-white px-3" value={word} autoComplete="off" onChange={(e) => setWord(e.target.value)} />
      </label>
      <div className="mt-2 flex flex-wrap gap-2">
        <button className="btn border-signal text-signal" disabled={word !== 'DELETE'}>Delete for ever</button>
        <button type="button" className="btn" onClick={() => setAsking(false)}>Keep it</button>
      </div>
      <p role="status" className="mt-1 text-sm">{note}</p>
    </form>
  )
}

/** Everything half typed, wherever it is, including in things that were deleted meanwhile. */
function Drafts() {
  const session = useSession()
  const m = useModel()
  const { drafts } = useUi()
  const list = Object.entries(drafts)
  if (!list.length) return <p>Nothing is half typed.</p>
  return (
    // Pressing Discard must not first end the typing: leaving a field saves it, the opposite of what was asked.
    <ul className="flex flex-col gap-5" data-testid="unfinished" onMouseDown={(e) => (e.target as HTMLElement).closest('button') && e.preventDefault()}>
      {list.map(([key, d]) => {
        const entity = key.split('/')[0]!
        const gone = entity !== 'app' && session.get(entity, 'alive') !== true
        const go = () => {
          if (entity.startsWith('w:')) setUi({ view: 'design', selected: entity, panel: 'widget' })
          else if (key !== 'app/name') setUi({ view: 'data' })
          requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-field="${CSS.escape(key)}"]`)?.focus()))
        }
        return (
          <li key={key}>
            <p className="text-sm text-dim">{fieldName(session, m, key)}{gone && ', deleted meanwhile'}</p>
            <p className="font-semibold break-words select-text">{d.text || 'empty'}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {!gone && <button className="btn" onClick={go}>Go there</button>}
              <button className="btn" onClick={() => setDraft(key, null)}>Discard</button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

const ROLES: Record<Role, string> = { owner: 'Owner', editor: 'Can edit', viewer: 'Can view', revoked: 'No access' }

/** Choosing and applying are separate: with a keyboard, a list passes through "No access" on the way to something else. */
function Rights({ id, role }: { id: string; role: Role }) {
  const session = useSession()
  const [want, setWant] = useState(role)
  useEffect(() => setWant(role), [role])
  return (
    <form className="flex shrink-0 gap-2 py-1" onSubmit={(e) => {
      e.preventDefault()
      act(() => session.setRole(id, want))
    }}>
      <select aria-label={`What ${nameOf(session, id)} may do`} className="min-h-11 border border-line bg-white px-2" value={want} onChange={(e) => setWant(e.target.value as Role)}>
        {Object.entries(ROLES).map(([r, text]) => <option key={r} value={r}>{text}</option>)}
      </select>
      {want !== role && <button className="btn">Apply</button>}
    </form>
  )
}

const FIELD: Record<string, string> = { alive: 'keep or delete', title: 'title', formula: 'formula', color: 'color', type: 'display', pos: 'place', label: 'label', name: 'name', stage: 'stage', a: 'number', b: 'number', c: 'number', d: 'number' }

function Conflicts() {
  const session = useSession()
  useModel()
  const list = [...session.replica!.state.conflicts.values()]
  const held = [...session.replica!.state.quarantine.values()]
  const owner = session.status.access === 'owner'
  const ours = held.filter((h) => h.device === session.me.device)
  if (!list.length && !(owner ? held : ours).length) return <p>Nothing to decide. Every change was kept.</p>
  const thing = (c: Pick<Conflict, 'entity' | 'field'>) => {
    if (c.entity === 'app') return c.field.startsWith('col-') ? 'Column name' : 'Dashboard'
    const title = session.get(c.entity, c.entity.startsWith('w:') ? 'title' : 'label')
    return `${c.entity.startsWith('w:') ? 'Widget' : 'Row'} “${String(title || 'untitled')}”`
  }
  const show = (c: Pick<Conflict, 'field'>, v: Value | null | undefined) =>
    c.field === 'alive' ? (v ? 'Keep it' : 'Delete it')
      : v === null || v === undefined || v === '' ? 'empty'
        : typeof v === 'object' ? `column ${v.x + 1}, row ${v.y + 1}, ${v.w} × ${v.h}`
          : c.field === 'color' ? (COLORS[String(v)]?.name ?? String(v))
            : c.field === 'type' ? (TYPES.find((t) => t.id === v)?.name ?? String(v))
              : String(v)
  return (
    <>
    {owner && held.length > 0 && <Held thing={thing} show={show} />}
    {!owner && ours.length > 0 && <p className="mb-6">{ours.length === 1 ? 'One edit of yours is' : `${ours.length} edits of yours are`} held until an owner accepts {ours.length === 1 ? 'it' : 'them'}.</p>}
    {list.length > 0 && <ul className="flex flex-col gap-6" data-testid="conflicts">
      {list.map((c) => {
        const now = session.get(c.entity, c.field)
        const gone = c.why === 'edited-after-delete'
        const mine = c.device === session.me.device
        const keep = () => act(() => (gone ? session.edit(c.entity, 'alive', false, c.id) : validValue(c.entity, c.field, now) ? session.edit(c.entity, c.field, now!, c.id) : session.edit(c.entity, c.field, c.theirs, c.id)))
        return (
          <li key={c.id}>
            <h3 className="font-semibold break-words">{thing(c)}: {gone ? 'edited after it was deleted' : c.why === 'deleted-after-edit' ? 'deleted while it was being changed' : `${FIELD[c.field] ?? c.field} changed in two places`}</h3>
            {!gone && c.field !== 'alive' && <p className="mt-1 text-sm break-words text-dim">Before: {show(c, c.base)}</p>}
            <div className="mt-2 flex flex-col gap-2">
              <button className="choice" onClick={keep}>
                <span className="block text-sm text-dim">{gone ? 'Leave it deleted' : 'Now'}</span>
                {!gone && <strong className="block break-words">{show(c, now)}</strong>}
              </button>
              <button className="choice" onClick={() => act(() => session.edit(c.entity, c.field, c.theirs, c.id))}>
                <span className="block text-sm text-dim">{gone ? `Bring it back with this ${FIELD[c.field] ?? c.field}` : mine ? 'From this device' : `From ${nameOf(session, c.device)}`}</span>
                <strong className="block break-words">{show(c, c.theirs)}</strong>
              </button>
              {!gone && (typeof c.theirs === 'string' || typeof c.theirs === 'number') && c.field !== 'color' && c.field !== 'type' && c.field !== 'stage' && <Third conflict={c} />}
            </div>
          </li>
        )
      })}
      <li className="text-sm text-dim">Choosing a value changes nothing else.</li>
    </ul>}
    </>
  )
}

/** Neither of the two: write what it should say. */
function Third({ conflict: c }: { conflict: Conflict }) {
  const session = useSession()
  const [text, setText] = useState('')
  const value = typeof c.theirs === 'number' ? Number(text) : text
  const fits = text.trim() !== '' && validValue(c.entity, c.field, value)
  return (
    <form className="flex gap-2" onSubmit={(e) => {
      e.preventDefault()
      if (fits) act(() => session.edit(c.entity, c.field, value, c.id))
    }}>
      <input aria-label="Or write something else" placeholder="Or write something else" className="min-h-11 min-w-0 flex-1 border border-line bg-white px-3" value={text} maxLength={500} autoComplete="off" onChange={(e) => setText(e.target.value)} />
      <button className="btn" disabled={!fits}>Use</button>
    </form>
  )
}

/** Edits made by someone who was not allowed to at that moment. Kept, not applied, until an owner decides. */
function Held({ thing, show }: { thing: (c: Pick<Conflict, 'entity' | 'field'>) => string; show: (c: Pick<Conflict, 'field'>, v: Value | null | undefined) => string }) {
  const session = useSession()
  return (
    <div className="mb-8">
      <h3 className="mb-3 font-semibold">Held for you</h3>
      <ul className="flex flex-col gap-5" data-testid="held">
        {[...heldGroups(session)].map(([key, ops]) => {
          const h = ops[0]!
          const fresh = key === h.entity
          const part = (f: string) => ops.find((o) => o.field === f)?.value
          const what = fresh ? `New ${h.entity.startsWith('w:') ? 'widget' : 'row'} “${String(part('title') ?? part('label') ?? 'untitled')}”` : `${thing(h)}, ${FIELD[h.field] ?? h.field}`
          const value = fresh ? ops.filter((o) => o.field === 'formula' || (COLUMNS as readonly string[]).includes(o.field)).map((o) => show(o, o.value)).join(', ') : show(h, h.value)
          const decide = (accept: boolean) => act(async () => {
            for (const o of ops) await session.review(o.id, accept)
          })
          return (
            <li key={key} className="border-t border-line pt-3">
              <p className="text-sm text-dim">From {nameOf(session, h.device)}, made without permission at that time</p>
              <p className="break-words">{what}</p>
              {value && <p className="font-semibold break-words">{value}</p>}
              <div className="mt-2 flex gap-2">
                {(!fresh || h.field === 'alive') && <button className="btn" aria-label={`Accept: ${what}`} onClick={() => decide(true)}>Accept</button>}
                <button className="btn" aria-label={`Refuse: ${what}`} onClick={() => decide(false)}>Refuse</button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
