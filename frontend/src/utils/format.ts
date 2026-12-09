import type { Priority, Risk, Role, StockStatus, TransferStatus, POStatus } from '../types'

export const fmtNum = (n: number | null | undefined, digits = 0) =>
  n === null || n === undefined ? '-' : n.toLocaleString('en-IN', { maximumFractionDigits: digits, minimumFractionDigits: 0 })

export const fmtInr = (n: number | null | undefined, compact = false) => {
  if (n === null || n === undefined) return '-'
  if (compact && Math.abs(n) >= 1000) {
    if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`
    if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`
    return `₹${(n / 1e3).toFixed(1)}K`
  }
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
}

export const fmtDate = (d: string | null | undefined) => {
  if (!d) return '-'
  const date = new Date(d.length === 10 ? `${d}T00:00:00` : d)
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}

export const fmtShortDate = (d: string) => {
  const date = new Date(d.length === 10 ? `${d}T00:00:00` : d)
  return date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })
}

export const fmtDateTime = (d: string | null | undefined) => {
  if (!d) return '-'
  // backend timestamps are naive UTC
  const date = new Date(/Z|[+-]\d\d:\d\d$/.test(d) ? d : `${d}Z`)
  return date.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

export const timeAgo = (d: string) => {
  const date = new Date(/Z|[+-]\d\d:\d\d$/.test(d) ? d : `${d}Z`)
  const s = Math.max(0, (Date.now() - date.getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 86400 * 14) return `${Math.floor(s / 86400)} d ago`
  return fmtDate(d)
}

export const fmtDays = (d: number | null | undefined) => (d === null || d === undefined ? '-' : `${d.toFixed(1)} d`)

export const ROLE_LABEL: Record<Role, string> = {
  SUPER_ADMIN: 'Super Admin', HOSPITAL_ADMIN: 'Hospital Administrator', INVENTORY_MANAGER: 'Inventory Manager',
}

export const RISK_ORDER: Risk[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'SAFE']

export const RISK_STYLE: Record<Risk | Priority, { bg: string; text: string; dot: string; hex: string; label: string }> = {
  CRITICAL: { bg: 'bg-crit-50', text: 'text-crit-700', dot: 'bg-crit-500', hex: '#d65b5b', label: 'Critical' },
  HIGH: { bg: 'bg-high-50', text: 'text-high-700', dot: 'bg-high-500', hex: '#cc7a3e', label: 'High' },
  MEDIUM: { bg: 'bg-warn-50', text: 'text-warn-700', dot: 'bg-warn-500', hex: '#d99a35', label: 'Medium' },
  LOW: { bg: 'bg-brand-50', text: 'text-brand-700', dot: 'bg-brand-600', hex: '#3977b8', label: 'Low' },
  SAFE: { bg: 'bg-ok-50', text: 'text-ok-700', dot: 'bg-ok-500', hex: '#32856a', label: 'Safe' },
  INFO: { bg: 'bg-slate-100', text: 'text-slate-600', dot: 'bg-slate-400', hex: '#778397', label: 'Info' },
}

export const STOCK_STATUS_STYLE: Record<StockStatus, { cls: string; label: string }> = {
  OUT_OF_STOCK: { cls: 'bg-crit-50 text-crit-700', label: 'Out of stock' },
  BELOW_MIN: { cls: 'bg-warn-50 text-warn-700', label: 'Below minimum' },
  NORMAL: { cls: 'bg-ok-50 text-ok-700', label: 'Normal' },
  OVERSTOCK: { cls: 'bg-brand-50 text-brand-700', label: 'Overstock' },
}

export const TRANSFER_STYLE: Record<TransferStatus, { cls: string; label: string }> = {
  PENDING: { cls: 'bg-warn-50 text-warn-700', label: 'Pending' },
  APPROVED: { cls: 'bg-brand-50 text-brand-700', label: 'Approved' },
  DISPATCHED: { cls: 'bg-navy-900/10 text-navy-900', label: 'Dispatched' },
  RECEIVED: { cls: 'bg-ok-50 text-ok-700', label: 'Received' },
  REJECTED: { cls: 'bg-crit-50 text-crit-700', label: 'Rejected' },
}

export const PO_STYLE: Record<POStatus, { cls: string; label: string }> = {
  PENDING_APPROVAL: { cls: 'bg-warn-50 text-warn-700', label: 'Pending approval' },
  APPROVED: { cls: 'bg-brand-50 text-brand-700', label: 'Approved' },
  RECEIVED: { cls: 'bg-ok-50 text-ok-700', label: 'Received' },
  REJECTED: { cls: 'bg-crit-50 text-crit-700', label: 'Rejected' },
}

/** Plain names for stock movement types, used by the movement history and the manager's recent updates. */
export const MOVEMENT_LABEL: Record<string, string> = {
  RECEIPT: 'Stock received', IMPORT: 'CSV import', ADJUSTMENT: 'Stock correction', CONSUMPTION: 'Dispensed', TRANSFER_OUT: 'Transfer out',
  TRANSFER_IN: 'Transfer in', WRITE_OFF: 'Write-off', DEACTIVATE: 'Batch deactivated', REACTIVATE: 'Batch reactivated',
}

/** Chart palette: restrained, matches the app palette. */
export const CHART = {
  navy: '#183153', blue: '#3977b8', sky: '#8fb4db', teal: '#32856a', amber: '#d99a35',
  orange: '#cc7a3e', red: '#d65b5b', grid: '#e4e9ef', axis: '#778397',
  series: ['#183153', '#3977b8', '#8fb4db', '#32856a', '#d99a35', '#cc7a3e', '#d65b5b', '#778397'],
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong')
