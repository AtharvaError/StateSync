// The mark: an S drawn as two arrows going opposite ways (sync between devices), followed by a caret (the moment you were typing).
import { useId } from 'react'

export function Logo({ className = 'size-9', blink = false }: { className?: string; blink?: boolean }) {
  const id = useId()
  return (
    <svg viewBox="0 0 64 64" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#5b3ff0" />
          <stop offset=".55" stopColor="#7a5cff" />
          <stop offset="1" stopColor="#14c9c0" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="15" fill={`url(#${id})`} />
      <g transform="translate(2 0)">
        <path d="M32.3 21.33A7.5 7.5 0 1 0 25.5 32A7.5 7.5 0 1 1 18.7 42.67" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" />
        <g fill="#fff" stroke="#fff" strokeWidth="1.5" strokeLinejoin="round">
          <path d="M34.62 26.31 27.92 22.82 36.26 18.93z" />
          <path d="M16.38 37.69 23.08 41.18 14.74 45.07z" />
        </g>
        <rect x="40.5" y="16" width="5" height="32" rx="2.5" fill="#c4f26c" className={blink ? 'animate-caret' : undefined} />
      </g>
    </svg>
  )
}

/** Mark and name together, for places that introduce the product. */
export const Wordmark = ({ blink = false, light = false }: { blink?: boolean; light?: boolean }) => (
  <span className="inline-flex items-center gap-2.5">
    <Logo className="size-9 shadow-md shadow-violet/25 rounded-[0.6rem]" blink={blink} />
    <span className="font-display text-xl font-bold tracking-tight">State<span className={light ? 'text-lime' : 'text-violet'}>Sync</span></span>
  </span>
)
