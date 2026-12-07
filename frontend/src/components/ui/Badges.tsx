import clsx from 'clsx'
import type { ReactNode } from 'react'
import type { POStatus, Priority, Risk, StockStatus, TransferStatus } from '../../types'
import { PO_STYLE, RISK_STYLE, STOCK_STATUS_STYLE, TRANSFER_STYLE } from '../../utils/format'

export function Pill({ children, className }: { children: ReactNode; className?: string }) {
  return <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded px-2 py-0.5 text-xs font-medium', className)}>{children}</span>
}

export function RiskBadge({ risk, label }: { risk: Risk | Priority; label?: string }) {
  const s = RISK_STYLE[risk]
  return (
    <Pill className={clsx(s.bg, s.text)}>
      <span className={clsx('h-1.5 w-1.5 rounded-full', s.dot)} />
      {label ?? s.label}
    </Pill>
  )
}

export function StockBadge({ status }: { status: StockStatus }) {
  const s = STOCK_STATUS_STYLE[status]
  return <Pill className={s.cls}>{s.label}</Pill>
}

export function TransferBadge({ status }: { status: TransferStatus }) {
  const s = TRANSFER_STYLE[status]
  return <Pill className={s.cls}>{s.label}</Pill>
}

export function POBadge({ status }: { status: POStatus }) {
  const s = PO_STYLE[status]
  return <Pill className={s.cls}>{s.label}</Pill>
}

export function SimulatedTag({ className }: { className?: string }) {
  return <Pill className={clsx('bg-slate-100 text-slate-500', className)} >Simulated data</Pill>
}

export function ConfidenceBadge({ confidence, fallback }: { confidence: string; fallback?: boolean }) {
  const map: Record<string, string> = {
    HIGH: 'bg-ok-50 text-ok-700', MEDIUM: 'bg-brand-50 text-brand-700',
    LOW: 'bg-warn-50 text-warn-700', VERY_LOW: 'bg-crit-50 text-crit-700',
  }
  const label: Record<string, string> = { HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low', VERY_LOW: 'Very low' }
  return (
    <span className="inline-flex items-center gap-1">
      <Pill className={map[confidence] ?? 'bg-slate-100 text-slate-600'}>{label[confidence] ?? confidence} confidence</Pill>
      {fallback && <Pill className="bg-warn-50 text-warn-700">Fallback estimate</Pill>}
    </span>
  )
}
