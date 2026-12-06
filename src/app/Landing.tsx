// The start page: a dark stage with a replay of what the app is for, then what it does differently.
import { useEffect, useState } from 'react'
import { Wordmark } from './Logo'
import { SAMPLES } from './model'

export function Landing({ busy, error, onCreate }: { busy: boolean; error: string; onCreate: () => void }) {
  // Whoever asked the system for less motion gets a still demo. ponytail: no pause button (removed on request), so WCAG 2.2.2 is met only for them; add one back if that matters.
  const [still] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
  return (
    <div id="top">
      <section className="on-dark relative isolate overflow-hidden rounded-b-[2.5rem] deep-space text-white">
        <header className="mx-auto max-w-6xl px-4 pt-6">
          <p><Wordmark blink light /></p>
        </header>

        <main className="mx-auto grid max-w-6xl items-center gap-14 px-4 pt-12 pb-16 sm:pt-20 lg:grid-cols-[1.05fr_1fr] lg:gap-10">
          <div>
            <p className="inline-flex animate-reveal items-center gap-2.5 font-mono text-xs tracking-[0.2em] text-mist uppercase">
              <span aria-hidden="true" className="size-2 animate-beat rounded-full bg-lime" />
              Crash-proof · Offline-first · Any device
            </p>
            <h1 className="mt-6 animate-reveal text-[clamp(2.9rem,7.5vw,5.6rem)] leading-[0.95] font-extrabold tracking-[-0.035em] [animation-delay:80ms]">
              Pull the plug.<br />
              <span className="text-dawn">Pick up mid&#8209;word.</span>
            </h1>
            <p className="mt-7 max-w-xl animate-reveal text-lg text-mist [animation-delay:160ms] sm:text-xl">
              Other apps save your data. StateSync saves your <em className="font-semibold text-white not-italic">moment</em>: the half-typed word, the open panel and the exact step, on any device, even offline.
            </p>
            <div className="mt-10 animate-reveal [animation-delay:240ms]">
              <button className="btn btn-bright min-h-14 gap-3 px-8 text-lg" disabled={busy} onClick={onCreate}>
                Create a workspace <span aria-hidden="true">→</span>
              </button>
              <p className="mt-4 text-sm text-mist">No sign-up. To join an existing workspace, scan its invite code with your camera.</p>
              {error && <p role="alert" className="mt-4 font-semibold text-ember">{error}</p>}
            </div>
          </div>
          <Replay still={still} />
        </main>

        <div aria-hidden="true" className="overflow-hidden border-t border-white/10 py-6 [mask-image:linear-gradient(90deg,transparent,#000_10%,#000_90%,transparent)]">
          <div className="flex w-max animate-marquee">
            {[...LOST, ...LOST].map((x, i) => (
              <span key={i} className="flex items-center gap-8 pr-8 font-display text-2xl font-semibold whitespace-nowrap text-white/75 sm:text-3xl">
                {x}<span className="text-lime">✦</span>
              </span>
            ))}
          </div>
        </div>
      </section>

      <section aria-labelledby="diff" className="mx-auto max-w-6xl px-4 pt-24">
        <p className="font-mono text-xs tracking-[0.2em] text-teal uppercase">The difference</p>
        <h2 id="diff" className="mt-4 max-w-3xl text-4xl leading-tight font-bold sm:text-5xl">Everywhere else, this is where you start over.</h2>
        <div aria-hidden="true" className="mt-12 hidden grid-cols-[1fr_1fr_1.3fr] gap-8 pb-3 font-mono text-xs tracking-widest text-dim uppercase sm:grid">
          <span>When</span><span>Elsewhere</span><span>StateSync</span>
        </div>
        <ul className="mt-6 divide-y divide-line border-y border-line sm:mt-0">
          {ROWS.map((r) => (
            <li key={r.when} className="grid gap-1 py-6 sm:grid-cols-[1fr_1fr_1.3fr] sm:items-baseline sm:gap-8">
              <h3 className="text-xl font-semibold">{r.when}</h3>
              <p className="text-dim"><span className="sr-only">Elsewhere: </span><s className="decoration-signal/50 decoration-2">{r.there}</s></p>
              <p className="font-medium"><span className="sr-only">Here: </span><span aria-hidden="true" className="mr-2 text-teal">→</span>{r.here}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="how" className="mx-auto max-w-6xl px-4 py-24">
        <p id="how" className="font-mono text-xs tracking-[0.2em] text-teal uppercase">How it works</p>
        <ol className="mt-8 grid gap-10 sm:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <p aria-hidden="true" className="text-outline font-display text-7xl leading-none font-extrabold">0{i + 1}</p>
              <h3 className="mt-4 text-2xl font-semibold">{s.title}</h3>
              <p className="mt-2 text-hush">{s.text}</p>
            </li>
          ))}
        </ol>
      </section>

      <Footer />
    </div>
  )
}

const REPO = 'https://github.com/AtharvaError/WEB-Hack'
const link = 'inline-flex min-h-11 items-center text-mist transition-colors hover:text-white'

const Footer = () => (
  <footer className="on-dark deep-space rounded-t-[2.5rem] text-mist">
    <div className="mx-auto grid max-w-6xl gap-10 px-4 pt-16 pb-10 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1.4fr]">
      <div>
        <p><Wordmark light /></p>
        <p className="mt-4 max-w-xs">The website that resumes itself. Crash it, cut the network, switch devices: your moment waits where you left it.</p>
      </div>
      <nav aria-labelledby="f-product">
        <h2 id="f-product" className="font-mono text-xs tracking-[0.2em] text-white uppercase">Product</h2>
        <ul className="mt-3">
          <li><a className={link} href="#diff">The difference</a></li>
          <li><a className={link} href="#how">How it works</a></li>
          <li><a className={link} href="#top">Create a workspace</a></li>
        </ul>
      </nav>
      <nav aria-labelledby="f-project">
        <h2 id="f-project" className="font-mono text-xs tracking-[0.2em] text-white uppercase">Project</h2>
        <ul className="mt-3">
          <li><a className={link} href={REPO}>Source code on GitHub</a></li>
          <li><a className={link} href={`${REPO}/blob/main/SECURITY.md`}>Security record</a></li>
          <li><a className={link} href={`${REPO}/blob/main/DEMO.md`}>Demo script</a></li>
          <li><a className={link} href={`${REPO}/blob/main/BLUEPRINT.md`}>Blueprint</a></li>
        </ul>
      </nav>
      <div>
        <h2 className="font-mono text-xs tracking-[0.2em] text-white uppercase">Privacy</h2>
        <p className="mt-3">No sign-up, no tracking, no ads. One cookie only: this device's own sign-in, which page scripts cannot read. An owner can delete a workspace for good under Devices.</p>
      </div>
    </div>
    <div className="border-t border-white/10">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-6 px-4 py-4 text-sm">
        <p>© 2026 StateSync. Built for SNH’26 Web Dev, problem statement 01.</p>
        <a className={link} href="#top">Back to top <span aria-hidden="true" className="ml-1.5">↑</span></a>
      </div>
    </div>
  </footer>
)

const WORD = 'Quarterly revenue'
const CUT = 14 // the tab dies after "Quarterly reve"
type Phase = 'type' | 'crash' | 'gone' | 'back'
/** [letters shown, phase, how long this frame stays] */
const FRAMES: [number, Phase, number][] = [
  ...Array.from({ length: CUT + 1 }, (_, i): [number, Phase, number] => [i, 'type', i ? 95 : 1000]),
  [CUT, 'type', 500],
  [CUT, 'crash', 450],
  [CUT, 'gone', 1500],
  [CUT, 'back', 1000],
  ...Array.from({ length: WORD.length - CUT }, (_, i): [number, Phase, number] => [CUT + i + 1, 'back', 110]),
  [WORD.length, 'back', 3400],
]
const BARS = SAMPLES.sales.rows.map((r) => (r[1] / 81500) * 100)

/** The app in one loop: typing, the tab dies, it comes back on the same letter. Decoration: the text beside it says the same. */
function Replay({ still }: { still: boolean }) {
  const [f, setF] = useState(0)
  useEffect(() => {
    if (still) return
    const t = setTimeout(() => setF((x) => (x + 1) % FRAMES.length), FRAMES[f]![2])
    return () => clearTimeout(t)
  }, [f, still])
  const [n, phase] = FRAMES[still ? FRAMES.length - 1 : f]!
  const step = phase === 'type' ? 0 : phase === 'back' ? 2 : 1
  return (
    <div aria-hidden="true" className="relative animate-reveal [animation-delay:300ms] lg:pl-6">
      <div className="relative rounded-[1.4rem] border border-white/12 bg-white/[0.06] p-2 shadow-2xl shadow-black/50 backdrop-blur-md">
        <div className="flex items-center gap-1.5 px-2 pt-1 pb-2.5">
          <span className="size-2.5 rounded-full bg-white/20" /><span className="size-2.5 rounded-full bg-white/20" /><span className="size-2.5 rounded-full bg-white/20" />
          <span className="ml-3 truncate rounded-md bg-white/8 px-3 py-0.5 font-mono text-xs text-mist">statesync · Yearly sales</span>
        </div>
        <div className="relative overflow-hidden rounded-2xl">
          <div className={`bg-paper p-5 text-ink ${phase === 'crash' ? 'animate-glitch' : ''}`}>
            <p className="font-mono text-[11px] tracking-widest text-dim uppercase">Widget title</p>
            <p className="mt-1.5 flex min-h-12 items-center rounded-xl border-2 border-violet bg-white px-3 font-display text-xl font-semibold">
              {WORD.slice(0, n)}<span className="ml-0.5 inline-block h-6 w-0.5 animate-caret bg-violet" />
            </p>
            <div key={phase === 'gone' ? 'off' : 'on'} className="mt-5 flex h-32 items-end gap-1.5 rounded-xl bg-white p-3 shadow-sm">
              {BARS.map((h, i) => (
                <span key={i} className="flex-1 origin-bottom animate-grow rounded-t-md bg-linear-to-t from-violet to-iris" style={{ height: `${h}%`, animationDelay: `${i * 35}ms` }} />
              ))}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <p className="rounded-xl bg-white p-3 shadow-sm"><span className="block text-xs text-dim">Revenue</span><span className="font-display text-2xl font-bold">713.5k</span></p>
              <p className="rounded-xl bg-white p-3 shadow-sm"><span className="block text-xs text-dim">Orders</span><span className="font-display text-2xl font-bold">5,419</span></p>
            </div>
          </div>
          {phase === 'gone' && (
            <div className="absolute inset-0 grid place-items-center bg-[#08070f] text-center">
              <div>
                <p className="font-display text-2xl font-bold text-white">Tab closed.</p>
                <p className="mt-1 font-mono text-xs tracking-widest text-mist uppercase">Nothing was saved by hand</p>
              </div>
            </div>
          )}
        </div>
        {phase === 'back' && (
          <p className="absolute -bottom-5 left-6 animate-reveal rounded-full bg-lime px-4 py-2 text-sm font-semibold text-ink shadow-lg shadow-lime/30">
            ↺ Resumed on the same letter
          </p>
        )}
      </div>
      <ol className="mt-12 flex justify-between gap-2 font-mono text-xs tracking-widest uppercase">
        {['1 Typing', '2 Tab closed', '3 Resumed'].map((s, i) => (
          <li key={s} className={`flex-1 border-t-2 pt-3 transition-colors ${i === step ? 'border-lime text-lime' : 'border-white/15 text-mist'}`}>{s}</li>
        ))}
      </ol>
    </div>
  )
}

const LOST = ['Tab closed', 'Battery died', 'Wi-Fi dropped', 'Browser crashed', 'Laptop lid shut', 'Switched to the phone', 'Train went into a tunnel']
const ROWS = [
  { when: 'The browser crashes', there: 'A blank form', here: 'The half-typed word, caret and all' },
  { when: 'The Wi-Fi drops', there: 'A spinner, then an error', here: 'Keeps working, and sends it all when the network is back' },
  { when: 'You switch to your phone', there: 'The home screen', here: 'The same step, with the same panel open' },
  { when: 'Two devices edit one thing', there: 'The last one wins, silently', here: 'Both are kept, and you choose' },
  { when: 'No network at all', there: 'Nothing moves', here: 'Light Beam: an animated code carries the work to your phone' },
]
const STEPS = [
  { title: 'Build', text: 'Start from sample data or an empty table, then add bars, lines, numbers and tables.' },
  { title: 'Lose it', text: 'Close the tab, cut the network, drop the laptop into sleep. Nothing waits for a save button.' },
  { title: 'Carry on', text: 'Open it anywhere. A card shows where you were and what was unfinished, and one tap puts you back.' },
]
