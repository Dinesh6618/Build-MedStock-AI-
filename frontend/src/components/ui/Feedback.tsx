import clsx from 'clsx'
import { AlertTriangle, CheckCircle2, Inbox, Info, Loader2, RefreshCw, TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from './Button'

export function Spinner({ label = 'Loading...' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted" role="status">
      <Loader2 className="h-4 w-4 animate-spin" /> {label}
    </div>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('skeleton h-4 w-full', className)} />
}

export function PageSkeleton() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading page">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-[88px] rounded-lg" />)}</div>
      <Skeleton className="h-72 rounded-lg" />
    </div>
  )
}

export function EmptyState({ title, description, action, icon }: { title: string; description?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-slate-100 text-slate-500">{icon ?? <Inbox className="h-5 w-5" />}</span>
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {description && <p className="mt-1 max-w-sm text-sm text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center" role="alert">
      <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-crit-50 text-crit-500"><AlertTriangle className="h-5 w-5" /></span>
      <h3 className="text-sm font-semibold text-ink">Could not load this data</h3>
      <p className="mt-1 max-w-md text-sm text-muted">{message}</p>
      {onRetry && <Button variant="secondary" size="sm" className="mt-4" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={onRetry}>Try again</Button>}
    </div>
  )
}

export function Notice({ tone = 'info', children, className, title }: { tone?: 'info' | 'warn' | 'danger' | 'ok'; children: ReactNode; className?: string; title?: string }) {
  const tones = {
    info: { box: 'border-brand-200 bg-brand-50 text-navy-900', icon: <Info className="h-4 w-4 text-brand-600" /> },
    warn: { box: 'border-warn-500/30 bg-warn-50 text-warn-700', icon: <TriangleAlert className="h-4 w-4 text-warn-500" /> },
    danger: { box: 'border-crit-500/30 bg-crit-50 text-crit-700', icon: <AlertTriangle className="h-4 w-4 text-crit-500" /> },
    ok: { box: 'border-ok-500/30 bg-ok-50 text-ok-700', icon: <CheckCircle2 className="h-4 w-4 text-ok-500" /> },
  }[tone]
  return (
    <div className={clsx('flex gap-2.5 rounded-md border px-3.5 py-2.5 text-sm leading-relaxed', tones.box, className)}>
      <span className="mt-0.5 shrink-0">{tones.icon}</span>
      <div className="min-w-0">{title && <p className="font-medium">{title}</p>}{children}</div>
    </div>
  )
}
