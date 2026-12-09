import clsx from 'clsx'
import { Check, ChevronDown, Info, X as XIcon, type LucideIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

export function Card({ children, className, pad = true }: { children: ReactNode; className?: string; pad?: boolean }) {
  return <section className={clsx('card', pad && 'p-5', className)}>{children}</section>
}

export function CardHeader({ title, subtitle, action, className }: { title: ReactNode; subtitle?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={clsx('mb-4 flex flex-wrap items-start justify-between gap-2', className)}>
      <div>
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
      </div>
      {action}
    </div>
  )
}

/**
 * Slim intro row under the top bar. The page title itself is shown in the top bar (with the breadcrumb),
 * so here we only show a one-line description and the page's primary actions.
 */
export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode; icon?: LucideIcon }) {
  useEffect(() => { document.title = `${title} - MedStock AI` }, [title])
  if (!description && !actions) return null
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <p className="max-w-3xl text-sm text-muted">{description}</p>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

type Tone = 'navy' | 'red' | 'amber' | 'green' | 'blue' | 'grey'
const TONES: Record<Tone, string> = {
  navy: 'bg-navy-900/8 text-navy-900', red: 'bg-crit-50 text-crit-500', amber: 'bg-warn-50 text-warn-500',
  green: 'bg-ok-50 text-ok-500', blue: 'bg-brand-50 text-brand-600', grey: 'bg-slate-100 text-slate-500',
}

export function StatCard({ label, value, hint, icon: Icon, tone = 'blue', onClick }: {
  label: string; value: ReactNode; hint?: ReactNode; icon: LucideIcon; tone?: Tone; onClick?: () => void
}) {
  const body = (
    <>
      <span className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted">{label}</span>
        <span className={clsx('flex h-7 w-7 items-center justify-center rounded-md', TONES[tone])}><Icon className="h-4 w-4" /></span>
      </span>
      <span className="mt-2 block text-2xl font-semibold leading-none text-ink tabular-nums">{value}</span>
      {hint && <span className="mt-1.5 block text-xs text-muted">{hint}</span>}
    </>
  )
  const cls = 'card block w-full p-4 text-left'
  return onClick
    ? <button onClick={onClick} className={clsx(cls, 'transition-colors hover:border-brand-300')}>{body}</button>
    : <div className={cls}>{body}</div>
}

/** Page-level tabs (underline style). */
export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { key: T; label: string; count?: number }[]; value: T; onChange: (k: T) => void }) {
  return (
    <div className="scroll-thin mb-4 flex gap-5 overflow-x-auto shadow-[inset_0_-1px_0_var(--color-line)]" role="tablist">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)}
          className={clsx('flex items-center gap-1.5 whitespace-nowrap border-b-2 px-0.5 pb-2.5 pt-1 text-sm font-medium transition-colors',
            value === t.key ? 'border-brand-600 text-brand-700' : 'border-transparent text-muted hover:text-ink')}>
          {t.label}
          {t.count !== undefined && <span className={clsx('rounded px-1.5 text-[11px] tabular-nums', value === t.key ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-500')}>{t.count}</span>}
        </button>
      ))}
    </div>
  )
}

/** Compact filter control (segmented buttons), e.g. All / Critical / High. */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: { key: T; label: string; count?: number }[]; value: T; onChange: (k: T) => void; label?: string }) {
  return (
    <div className="inline-flex flex-wrap rounded-md border border-line-strong bg-white p-0.5" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.key} aria-pressed={value === o.key} onClick={() => onChange(o.key)}
          className={clsx('flex h-7 items-center gap-1.5 whitespace-nowrap rounded px-2.5 text-xs font-medium transition-colors',
            value === o.key ? 'bg-navy-900 text-white' : 'text-muted hover:bg-surface hover:text-ink')}>
          {o.label}
          {o.count !== undefined && <span className={clsx('tabular-nums', value === o.key ? 'text-white/70' : 'text-slate-400')}>{o.count}</span>}
        </button>
      ))}
    </div>
  )
}

/** Row of search / filter controls above a table. */
export function FilterBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx('flex flex-wrap items-center gap-2', className)}>{children}</div>
}

export function Disclosure({ title, children, defaultOpen = false }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="group rounded-md border border-line bg-white">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-sm font-medium text-ink [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown className="h-4 w-4 text-muted transition group-open:rotate-180" />
      </summary>
      <div className="border-t border-line px-4 py-3 text-sm">{children}</div>
    </details>
  )
}

/**
 * Small "i" icon with a hover / focus tooltip. Use next to labels that need a short explanation.
 * The tooltip is fixed-positioned and only rendered while shown, so it is never clipped by (or widens) a scrolling table.
 */
export function Hint({ text, className }: { text: ReactNode; className?: string }) {
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
  const show = () => {
    const r = ref.current?.getBoundingClientRect()
    if (r) setPos({ x: r.left + r.width / 2, y: r.top })
  }
  const left = pos ? Math.min(Math.max(pos.x, 136), window.innerWidth - 136) : 0
  return (
    <span className={clsx('inline-flex align-middle', className)}>
      <span ref={ref} tabIndex={0} onMouseEnter={show} onMouseLeave={() => setPos(null)} onFocus={show} onBlur={() => setPos(null)}
        className="inline-flex cursor-help rounded-full text-slate-400 outline-offset-2 hover:text-brand-600 focus-visible:text-brand-600" aria-label="More information">
        <Info className="h-3.5 w-3.5" />
      </span>
      {pos && (
        <span role="tooltip" style={{ left, top: pos.y - 8 }}
          className="pointer-events-none fixed z-[70] w-60 -translate-x-1/2 -translate-y-full rounded-md bg-navy-900 px-2.5 py-1.5 text-left text-xs font-normal normal-case leading-snug text-white shadow-pop">
          {text}
        </span>
      )}
    </span>
  )
}

/** Label / value pairs for detail views. */
export function KeyValue({ items, cols = 2 }: { items: { label: ReactNode; value: ReactNode }[]; cols?: 1 | 2 | 3 }) {
  return (
    <dl className={clsx('grid gap-x-8 gap-y-3', cols === 2 && 'sm:grid-cols-2', cols === 3 && 'sm:grid-cols-2 lg:grid-cols-3')}>
      {items.map((it, i) => (
        <div key={i} className="min-w-0">
          <dt className="text-xs text-muted">{it.label}</dt>
          <dd className="mt-0.5 break-words text-sm text-ink">{it.value ?? '-'}</dd>
        </div>
      ))}
    </dl>
  )
}

export interface TimelineItem {
  key: string
  title: string
  time?: ReactNode
  detail?: ReactNode
  state: 'done' | 'current' | 'upcoming' | 'rejected'
}

/** Vertical activity timeline (used for the transfer lifecycle). */
export function Timeline({ items }: { items: TimelineItem[] }) {
  return (
    <ol className="relative">
      {items.map((it, i) => {
        const last = i === items.length - 1
        return (
          <li key={it.key} className="relative flex gap-3 pb-6 last:pb-0">
            {!last && <span className={clsx('absolute left-[11px] top-6 h-[calc(100%-1.5rem)] w-px', it.state === 'done' ? 'bg-ok-500/50' : 'bg-line-strong')} aria-hidden />}
            <span className={clsx('relative z-10 mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 bg-white',
              it.state === 'done' && 'border-ok-500 bg-ok-500 text-white',
              it.state === 'current' && 'border-brand-600',
              it.state === 'upcoming' && 'border-line-strong',
              it.state === 'rejected' && 'border-crit-500 bg-crit-500 text-white')}>
              {it.state === 'done' && <Check className="h-3.5 w-3.5" />}
              {it.state === 'rejected' && <XIcon className="h-3.5 w-3.5" />}
              {it.state === 'current' && <span className="h-2 w-2 rounded-full bg-brand-600" />}
            </span>
            <div className="min-w-0">
              <p className={clsx('text-sm font-medium', it.state === 'upcoming' ? 'text-muted' : 'text-ink')}>{it.title}</p>
              {it.time && <p className="text-xs text-muted">{it.time}</p>}
              {it.detail && <div className="mt-1 text-sm text-slate-600">{it.detail}</div>}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
