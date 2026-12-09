import clsx from 'clsx'
import { CalendarClock, CheckCircle2, ChevronRight, Clock, PackageMinus, Pill } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { ExpiringPanel, LowStockPanel, Panel, ROWS, StockCharts, lowStockOf, more } from '../components/DashboardParts'
import { Card, EmptyState, ErrorState, PageHeader, PageSkeleton, Pill as Tag, SimulatedTag, StatCard } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import { MOVEMENT_LABEL, fmtNum, timeAgo } from '../utils/format'

const plural = (n: number, one: string, many = `${one}s`) => `${fmtNum(n)} ${n === 1 ? one : many}`

/**
 * Inventory Manager home: what is in stock, what is running low, what is expiring and what to do next.
 * Everything comes from endpoints the server already limits to the manager's own hospital.
 */
export default function ManagerDashboard() {
  const { user } = useAuth()
  const nav = useNavigate()
  const preds = useQuery(() => api.predictions(), [])
  const expiry = useQuery(() => api.expiry(), [])
  const transfers = useQuery(() => api.transfers(), [])
  const orders = useQuery(() => api.orders(), [])
  const moves = useQuery(() => api.movements({ limit: ROWS }), [])
  const advice = useQuery(() => api.procurement(), [])
  const trend = useQuery(() => api.dashboard(), [])   // chart data; the page does not wait for it

  const core = [preds, expiry, transfers, orders]
  const reload = () => { [...core, moves, advice, trend].forEach((q) => q.reload()) }
  const header = <PageHeader title="Dashboard" />

  if (core.some((q) => q.loading && !q.data)) return <>{header}<PageSkeleton /></>
  const failed = core.find((q) => !q.data)
  if (failed) return <Card>{header}<ErrorState message={failed.error ?? 'No data returned.'} onRetry={reload} /></Card>

  const medicines = preds.data!.items
  const low = lowStockOf(medicines)

  const atRisk = expiry.data!.items.filter((b) => b.bucket !== 'SAFE').sort((a, b) => a.days_to_expiry - b.days_to_expiry)
  const expiringSoon = atRisk.filter((b) => b.bucket !== 'EXPIRED')
  const expiringMedicines = new Set(expiringSoon.map((b) => b.medicine_id)).size
  const expired = atRisk.filter((b) => b.bucket === 'EXPIRED')

  const own = user?.hospital_id
  const all = transfers.data!.items
  const pendingTransfers = all.filter((t) => t.status === 'PENDING')
  const pendingOrders = orders.data!.items.filter((p) => p.status === 'PENDING_APPROVAL')
  const pending = pendingTransfers.length + pendingOrders.length

  const requests = [
    ...pendingTransfers.map((t) => ({
      key: `t${t.id}`, kind: 'Transfer', created: t.created_at, to: `/transfers/${t.id}`,
      title: `${t.medicine.name}: ${fmtNum(t.quantity)} ${t.medicine.unit}`,
      sub: `${t.source.id === own ? `To ${t.destination.name}` : `From ${t.source.name}`} - ${t.reference}`,
    })),
    ...pendingOrders.map((p) => ({
      key: `p${p.id}`, kind: 'Purchase', created: p.created_at, to: '/procurement?tab=orders',
      title: `${p.medicine.name}: ${fmtNum(p.quantity)} ${p.medicine.unit}`,
      sub: p.po_number,
    })),
  ].sort((a, b) => b.created.localeCompare(a.created))

  // The jobs only the store keeper can finish, most time-critical first.
  const count = (action: string) => all.filter((t) => t.actions.includes(action)).length
  const toWriteOff = expired.filter((b) => b.quantity > b.reserved).length
  const toOrder = (advice.data?.items ?? []).filter((r) => r.order_now && r.status !== 'DEFERRED_TO_REDISTRIBUTION' && r.recommended_quantity > 0 && r.open_purchase_orders.length === 0).length
  const jobs = [
    { n: count('dispatch'), text: (n: number) => `Send ${plural(n, 'approved transfer')}`, to: '/transfers?view=outgoing' },
    { n: count('receive'), text: (n: number) => `Receive ${plural(n, 'incoming transfer')}`, to: '/transfers?view=incoming' },
    { n: toWriteOff, text: (n: number) => `Write off ${plural(n, 'expired batch', 'expired batches')}`, to: '/expiry?window=expired' },
    { n: toOrder, text: (n: number) => `Request a purchase for ${plural(n, 'medicine')} due now`, to: '/procurement' },
    { n: orders.data!.items.filter((p) => p.actions.includes('receive')).length, text: (n: number) => `Check in ${plural(n, 'approved purchase')} when delivered`, to: '/procurement?tab=orders' },
  ].filter((j) => j.n > 0)

  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

  return (
    <div className="space-y-5">
      {header}
      <div>
        <h2 className="text-lg font-semibold text-ink">{user?.hospital_name}</h2>
        <p className="mt-0.5 text-sm text-muted">{today} <SimulatedTag className="ml-2" /></p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Total medicines" value={fmtNum(medicines.length)} hint="stocked at your hospital" icon={Pill} tone="blue" onClick={() => nav('/inventory')} />
        <StatCard label="Low stock medicines" value={fmtNum(low.length)} hint="below minimum or about to run out" icon={PackageMinus} tone={low.length ? 'red' : 'green'} onClick={() => nav('/predictions')} />
        <StatCard label="Expiring medicines" value={fmtNum(expiringMedicines)} hint={`within 60 days${expired.length ? `, plus ${plural(expired.length, 'expired batch', 'expired batches')}` : ''}`} icon={CalendarClock} tone={expiringMedicines || expired.length ? 'amber' : 'green'} onClick={() => nav('/expiry')} />
        <StatCard label="Pending requests" value={fmtNum(pending)} hint={`${plural(pendingTransfers.length, 'transfer')}, ${plural(pendingOrders.length, 'purchase')}`} icon={Clock} tone={pending ? 'amber' : 'green'}
          onClick={() => nav(!pendingTransfers.length && pendingOrders.length ? '/procurement?tab=orders' : '/transfers?view=pending')} />
      </div>

      <Panel title="Your tasks">
        {jobs.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-ok-700"><CheckCircle2 className="h-4 w-4" /> Nothing is waiting for you right now.</p>
        ) : (
          <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {jobs.map((j) => (
              <li key={j.to + j.text(j.n)}>
                <Link to={j.to} className="flex h-full items-center justify-between gap-2 rounded-md border border-line px-3 py-2.5 text-sm font-medium text-ink hover:border-brand-300 hover:bg-surface">
                  {j.text(j.n)} <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <StockCharts medicines={medicines} trend={trend} />

      <div className="grid gap-4 lg:grid-cols-2">
        <LowStockPanel title="Low-stock medicine alerts" rows={low} />
        <ExpiringPanel title="Expiring medicine alerts" rows={atRisk} />

        <Panel title="Recent stock updates" action={more('/inventory?tab=movements', 'Full history')}>
          {!moves.data ? (moves.error ? <ErrorState message={moves.error} onRetry={moves.reload} /> : <div className="h-40" />)
            : moves.data.items.length === 0 ? <EmptyState title="No stock updates yet" description="Receipts, dispensing and transfers will be listed here." /> : (
              <ul className="-my-2 divide-y divide-line">
                {moves.data.items.map((m) => (
                  <li key={m.id} className="flex items-start justify-between gap-3 py-2.5">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-ink">{m.medicine_name}</p>
                      <p className="text-xs text-muted">{MOVEMENT_LABEL[m.movement_type] ?? m.movement_type} - {m.user} - {timeAgo(m.created_at)}</p>
                    </div>
                    <span className={clsx('text-sm font-semibold tabular-nums', m.quantity_change < 0 ? 'text-crit-700' : 'text-ok-700')}>
                      {m.quantity_change > 0 ? '+' : ''}{fmtNum(m.quantity_change)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
        </Panel>

        <Panel title="Pending transfer and purchase requests" action={more('/transfers?view=pending', 'All transfers')}>
          {requests.length === 0 ? <EmptyState title="No pending requests" description="Requests waiting for approval will appear here." /> : (
            <ul className="-my-2 divide-y divide-line">
              {requests.slice(0, ROWS).map((r) => (
                <li key={r.key} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <Link to={r.to} className="text-sm font-medium text-ink hover:text-brand-700">{r.title}</Link>
                    <p className="text-xs text-muted">{r.kind} - {r.sub}</p>
                  </div>
                  <Tag className="bg-warn-50 text-warn-700">Waiting for approval</Tag>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-3 border-t border-line pt-3 text-xs text-muted">Your Hospital Administrator approves purchases. The sending hospital's administrator approves transfers.</p>
        </Panel>
      </div>
    </div>
  )
}
