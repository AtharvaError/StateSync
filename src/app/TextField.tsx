// A text box whose unfinished text is kept in the screen's memory, together with what was there when typing began.
import { useId, type FocusEvent, type KeyboardEvent, type Ref } from 'react'
import type { Value } from '../engine/op'
import { act, useSession } from './model'
import { getUi, setDraft, useUi } from './ui'

type Parsed = { ok: true; value: Value } | { ok: false; error: string }
type Props = {
  entity: string
  field: string
  label: string
  hideLabel?: boolean
  max: number
  parse?: (text: string) => Parsed
  show?: (value: Value | undefined) => string
  className?: string
  /** No box of its own: it sits in a table cell or stands as a heading. */
  bare?: boolean
  inputMode?: 'text' | 'decimal'
  placeholder?: string
  multiline?: boolean
  /** Extra message under the field, for example a formula error. */
  note?: string
  inputRef?: Ref<HTMLInputElement & HTMLTextAreaElement>
  onEnter?: () => void
}

const asText = (text: string): Parsed => ({ ok: true, value: text })

export function TextField({ entity, field, label, hideLabel, max, parse = asText, show = (v) => String(v ?? ''), className = '', bare, inputMode, placeholder, multiline, note, inputRef, onEnter }: Props) {
  const session = useSession()
  const key = `${entity}/${field}`
  const draft = useUi().drafts[key]
  const noteId = useId()
  const shown = show(session.get(entity, field))
  const parsed = draft ? parse(draft.text) : null
  const invalid = parsed && !parsed.ok ? parsed.error : ''
  // Someone else changed this field after the typing began. Saving will ask which to keep; nothing is overwritten.
  const moved = draft !== undefined && session.replica !== null && session.look(entity, field).base !== draft.from.base && shown !== draft.text

  function commit() {
    const d = getUi().drafts[key] // newest, in case several events arrive together
    if (!d) return
    const p = parse(d.text)
    if (!p.ok) return // stays as unfinished text
    setDraft(key, null)
    if (show(p.value) !== show(session.get(entity, field))) act(() => session.edit(entity, field, p.value, undefined, d.from))
  }

  const message = invalid || (moved ? `Changed elsewhere to “${shown.slice(0, 40)}” while you were typing.` : '') || note || ''
  const props = {
    ref: inputRef,
    className: `block min-h-11 w-full px-3 ${bare ? 'border border-transparent bg-transparent hover:border-line' : 'border border-line bg-white'} ${className}`,
    'aria-label': hideLabel ? label : undefined,
    'aria-invalid': invalid ? true : undefined,
    'aria-describedby': message ? noteId : undefined,
    value: draft?.text ?? shown,
    maxLength: max,
    inputMode,
    placeholder,
    'data-field': key,
    onChange: (e: { target: { value: string } }) => setDraft(key, { text: e.target.value, from: getUi().drafts[key]?.from ?? session.look(entity, field) }),
    onBlur: (e: FocusEvent<HTMLElement>) => {
      // Switching windows or locking the phone also "blurs". That is not finishing: the text stays half typed.
      if (document.activeElement === e.currentTarget || !document.hasFocus() || document.querySelector('dialog[open]')) return
      commit()
    },
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey) {
        e.preventDefault()
        commit()
        onEnter?.()
      } else if (e.key === 'Escape' && draft) {
        e.stopPropagation()
        setDraft(key, null)
      }
    },
  }
  return (
    <label className="block">
      {!hideLabel && <span className="mb-1 block text-sm font-semibold">{label}</span>}
      {multiline ? <textarea {...props} rows={2} className={`${props.className} py-2`} /> : <input {...props} autoComplete="off" />}
      {message && !(hideLabel && !invalid && !moved) && (
        <span id={noteId} className={`mt-1 block text-sm break-words ${invalid || moved ? 'font-semibold text-signal' : 'text-dim'}`}>
          {message}
        </span>
      )}
    </label>
  )
}

export function parseNumber(text: string): Parsed {
  const t = text.trim().replace(/[,\s ]/g, '')
  if (t === '') return { ok: true, value: '' }
  if (!/^[-+]?(\d+\.?\d*|\.\d+)$/.test(t)) return { ok: false, error: 'Numbers only.' }
  const n = Number(t)
  return Math.abs(n) <= 1e12 ? { ok: true, value: Object.is(n, -0) ? 0 : n } : { ok: false, error: 'Too large.' }
}
