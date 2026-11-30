// Everything this screen remembers that is not shared data: where you are, what is selected, what is half typed.
// It is one plain object on purpose: phase 5 saves it and rebuilds it on another device.
import { useSyncExternalStore } from 'react'
import type { Look } from '../engine/replica'
import type { Panel, Stage } from '../sync/moment'

export type { Panel, Stage }
/** Text someone has typed but not finished, and what they were looking at when they began. */
export type TextDraft = { text: string; from: Look }
export type Ui = {
  view: Stage | null // null: follow the workflow
  selected: string | null
  panel: Panel
  zoom: number
  calc: { input: string; tape: { src: string; out: string }[] }
  drafts: Record<string, TextDraft>
}

const empty = (): Ui => ({ view: null, selected: null, panel: null, zoom: 1, calc: { input: '', tape: [] }, drafts: {} })

let ui = empty()
const listeners = new Set<() => void>()

export const getUi = () => ui
export function setUi(change: Partial<Ui>) {
  ui = { ...ui, ...change }
  for (const f of listeners) f()
}
export function setDraft(key: string, draft: TextDraft | null) {
  const drafts = { ...ui.drafts }
  if (draft) drafts[key] = draft
  else delete drafts[key]
  setUi({ drafts })
}
export const resetUi = () => setUi(empty())
export const onUi = (f: () => void) => {
  listeners.add(f)
  return () => void listeners.delete(f)
}
export const useUi = () => useSyncExternalStore(onUi, getUi)
