import { useSyncExternalStore } from 'react'

type Toast = { id: number; text: string; action?: { label: string; run: () => void } }
let current: Toast | null = null
let timer = 0
let n = 0
const listeners = new Set<() => void>()
const show = (t: Toast | null) => {
  current = t
  for (const f of listeners) f()
}

/** One message at a time. Long enough to read and to reach the button. */
export function toast(text: string, action?: Toast['action']) {
  clearTimeout(timer)
  show({ id: ++n, text, action })
  timer = setTimeout(() => show(null), action ? 10_000 : 6_000) as unknown as number
}

export function Toasts() {
  const t = useSyncExternalStore((f) => (listeners.add(f), () => void listeners.delete(f)), () => current)
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center p-4">
      {t && (
        <p key={t.id} className="pointer-events-auto flex max-w-full animate-toast items-center gap-4 rounded-2xl bg-night py-1 pr-1 pl-4 text-white shadow-2xl shadow-violet/30 ring-1 ring-white/10">
          <span className="py-2 break-words">{t.text}</span>
          {t.action && (
            <button
              className="min-h-11 shrink-0 px-3 font-semibold underline underline-offset-4 text-lime outline-offset-[-4px] focus-visible:outline-white"
              onClick={() => {
                t.action!.run()
                show(null)
              }}
            >
              {t.action.label}
            </button>
          )}
        </p>
      )}
    </div>
  )
}
