// This browser's workspaces: switch between them or start a new one. Each keeps its own data, devices and place.
import { useEffect, useRef, useState } from 'react'
import { createWorkspace, MAX_WORKSPACES, switchTo, temporary, workspaces } from '../sync/identity'
import type { Me } from '../sync/protocol'
import { Logo } from './Logo'
import { useModel, useSession } from './model'

/** A workspace's name as it was when it was last open here, so the list can show it without opening each one. */
const LABEL = (ws: string) => `ss-label-${ws}`
const labelOf = (ws: string) => {
  try {
    return localStorage.getItem(LABEL(ws)) ?? ''
  } catch {
    return ''
  }
}

export function Workspaces() {
  const session = useSession()
  const m = useModel()
  const box = useRef<HTMLDialogElement>(null)
  const [list, setList] = useState<Me[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const here = session.me.ws

  useEffect(() => {
    try {
      localStorage.setItem(LABEL(here), m.name)
    } catch {
      // storage full or blocked: the list then shows "Untitled"
    }
  }, [m.name, here])

  const open = () => {
    setError('')
    void workspaces().then(setList)
    box.current?.showModal()
  }
  // Opening the app again on another workspace: the page records where it was on the way out, and the other one restores its own place.
  const go = async (ws: string) => {
    setBusy(true)
    await switchTo(ws)
    location.replace('/')
  }
  const create = async () => {
    setBusy(true)
    setError('')
    try {
      await createWorkspace()
      location.replace('/')
    } catch (e) {
      setBusy(false)
      setError(temporary(e) ? 'A new workspace needs internet. Check the connection and try again.' : e instanceof Error ? e.message : 'Something went wrong.')
    }
  }
  const full = list.length >= MAX_WORKSPACES

  return (
    <>
      <button className="-m-1 grid min-h-11 min-w-11 shrink-0 place-items-center rounded-xl p-1 transition hover:bg-paper" aria-haspopup="dialog" aria-label="Your workspaces" onClick={open}>
        <span className="flex items-center gap-1">
          <Logo className="size-9 rounded-[0.6rem] shadow-md shadow-violet/25" />
          <svg aria-hidden="true" viewBox="0 0 12 12" className="size-3 text-dim"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
      </button>
      <dialog ref={box} aria-labelledby="ws-title" className="m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl border border-line bg-white p-0 text-ink shadow-2xl backdrop:bg-ink/40" data-testid="workspaces">
        <div className="p-5">
          <div className="flex items-start justify-between gap-3">
            <h2 id="ws-title" className="text-xl font-semibold">Your workspaces</h2>
            <button className="-mt-2 -mr-2 min-h-11 min-w-11 text-xl text-dim" aria-label="Close" onClick={() => box.current?.close()}>×</button>
          </div>
          <p className="mt-1 text-sm text-dim">Each has its own data, devices and place. Switching keeps your place here.</p>
          <ul className="mt-4 flex flex-col gap-2">
            {list.map((w) => {
              const now = w.ws === here
              const name = (now ? m.name : labelOf(w.ws)) || 'Untitled dashboard'
              return (
                <li key={w.ws}>
                  <button
                    className={`choice flex items-center justify-between gap-3 ${now ? 'border-violet ring-1 ring-violet' : ''}`}
                    aria-current={now ? 'true' : undefined}
                    disabled={busy}
                    onClick={() => (now ? box.current?.close() : void go(w.ws))}
                  >
                    <span className="min-w-0 truncate font-semibold">{name}</span>
                    <span className="shrink-0 text-sm text-dim">{now ? 'Open now' : 'Switch'}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          <button className="btn btn-solid mt-4 w-full" disabled={busy || full} onClick={() => void create()}>New workspace</button>
          {full && <p className="mt-2 text-sm text-dim">This browser holds {MAX_WORKSPACES} workspaces, the most it can. Delete one under Devices to make room.</p>}
          {error && <p role="alert" className="mt-3 font-semibold text-signal">{error}</p>}
          <a href="/home" className="mt-3 inline-flex min-h-11 items-center text-sm underline underline-offset-4">StateSync home page</a>
        </div>
      </dialog>
    </>
  )
}
