import { CalendarClock, ClipboardCheck, Pill, TriangleAlert } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { ExpiringPanel, LowStockPanel, Panel, ROWS, StockCharts, lowStockOf, more } from '../components/DashboardParts'
import { TransferActionButtons } from '../components/TransferActions'
import { Card, EmptyState, ErrorState, PageHeader, PageSkeleton, SimulatedTag, StatCard } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import { fmtNum, timeAgo } from '../utils/format'

/**
 * Hospital Administrator home: what is running low, what is expiring, what needs a decision.
 * Everything comes from endpoints the server already limits to the administrator's own hospital.
 */
export default function AdminDashboard() {
  const { user } = useAuth()
  const nav = useNavigate()
  const preds = useQuery(() => api.predictions(), [])
  const expiry = useQuery(() => api.expiry(), [])
  const transfers = useQuery(() => api.transfers(), [])
  const orders = useQuery(() => api.orders({ status: 'PENDING_APPROVAL' }), [])
  const audit = useQuery(() => api.auditLogs({ limit: 100 }), [])
  const trend = useQuery(() => api.dashboard(), [])   // chart data; the page does not wait for it

  const core = [preds, expiry, transfers, orders]
  const reload = () => { [...core, audit, trend].forEach((q) => q.reload()) }
  const header = <PageHeader title="Dashboard" />

  if (core.some((q) => q.loading && !q.data)) return <>{header}<PageSkeleton /></>
  const failed = core.find((q) => !q.data)
  if (failed) return <Card>{header}<ErrorState message={failed.error ?? 'No data returned.'} onRetry={reload} /></Card>

  const medicines = preds.data!.items
  const critical = medicines.filter((p) => p.risk === 'CRITICAL')
  const low = lowStockOf(medicines)

  const atRisk = expiry.data!.items.filter((b) => b.bucket !== 'SAFE').sort((a, b) => a.days_to_expiry - b.days_to_expiry)
  const expiringSoon = atRisk.filter((b) => b.bucket !== 'EXPIRED')
  const expiringMedicines = new Set(expiringSoon.map((b) => b.medicine_id)).size
  const expired = atRisk.length - expiringSoon.length

  const own = user?.hospital_id
  const all = transfers.data!.items
  const toApprove = all.filter((t) => t.actions.includes('approve'))
  const toDispatch = all.filter((t) => t.actions.includes('dispatch')).length
  const toReceive = all.filter((t) => t.actions.includes('receive')).length
  const waitingOnOthers = all.filter((t) => t.status === 'PENDING' && t.destination.id === own).length
  const purchases = orders.data!.items.filter((p) => p.actions.includes('approve'))
  const approvals = toApprove.length + purchases.length

  // Sign-ins are noise on an activity list.
  const activity = (audit.data?.items ?? []).filter((a) => !/^LOGIN/i.test(a.action) && !/signed in/i.test(a.summary))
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
        <StatCard label="Critical stock" value={fmtNum(critical.length)} hint="empty or out within 3 days" icon={TriangleAlert} tone={critical.length ? 'red' : 'green'} onClick={() => nav('/predictions')} />
        <StatCard label="Expiring medicines" value={fmtNum(expiringMedicines)} hint={`within 60 days${expired ? `, plus ${expired} expired ${expired === 1 ? 'batch' : 'batches'}` : ''}`} icon={CalendarClock} tone={expiringMedicines || expired ? 'amber' : 'green'} onClick={() => nav('/expiry')} />
        <StatCard label="Pending approvals" value={fmtNum(approvals)} hint={`${toApprove.length} ${toApprove.length === 1 ? 'transfer' : 'transfers'}, ${purchases.length} ${purchases.length === 1 ? 'purchase' : 'purchases'}`} icon={ClipboardCheck} tone={approvals ? 'amber' : 'green'}
          onClick={() => nav(!toApprove.length && purchases.length ? '/procurement?tab=orders' : '/transfers')} />
      </div>

      <StockCharts medicines={medicines} trend={trend} />

      <div className="grid gap-4 lg:grid-cols-2">
        <LowStockPanel title="Low-stock medicines" rows={low} />
        <ExpiringPanel title="Expiring medicines" rows={atRisk} />

        <Panel title="Pending transfer requests" action={more('/transfers', 'All transfers')}>
          {toApprove.length === 0 ? <EmptyState title="Nothing to approve" description="Requests to send your stock to another hospital will appear here." icon={<ClipboardCheck className="h-5 w-5" />} /> : (
            <ul className="-my-2 divide-y divide-line">
              {toApprove.slice(0, ROWS).map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <div className="min-w-0">
                    <Link to={`/transfers/${t.id}`} className="text-sm font-medium text-ink hover:text-brand-700">{t.medicine.name}: {fmtNum(t.quantity)} {t.medicine.unit}</Link>
                    <p className="text-xs text-muted">To {t.destination.name} - {t.reference}</p>
                  </div>
                  <TransferActionButtons transfer={t} onDone={reload} />
                </li>
              ))}
            </ul>
          )}
          {(purchases.length > 0 || toDispatch > 0 || toReceive > 0 || waitingOnOthers > 0) && (
            <ul className="mt-3 space-y-1.5 border-t border-line pt-3 text-sm text-slate-600">
              {purchases.length > 0 && <li>{purchases.length} purchase {purchases.length === 1 ? 'request needs' : 'requests need'} your approval. {more('/procurement?tab=orders', 'Review')}</li>}
              {toDispatch > 0 && <li>{toDispatch} approved {toDispatch === 1 ? 'transfer is' : 'transfers are'} ready to dispatch. {more('/transfers?view=outgoing', 'Open')}</li>}
              {toReceive > 0 && <li>{toReceive} incoming {toReceive === 1 ? 'transfer is' : 'transfers are'} on the way. {more('/transfers?view=incoming', 'Confirm receipt')}</li>}
              {waitingOnOthers > 0 && <li>{waitingOnOthers} incoming {waitingOnOthers === 1 ? 'request is' : 'requests are'} waiting for the sending hospital. {more('/transfers?view=incoming', 'View')}</li>}
            </ul>
          )}
        </Panel>

        <Panel title="Recent activities" action={more('/settings?tab=audit', 'Full history')}>
          {activity.length === 0 ? <EmptyState title="No recent activity" description="Changes made at your hospital will be listed here." /> : (
            <ul className="-my-2 divide-y divide-line">
              {activity.slice(0, ROWS).map((a) => (
                <li key={a.id} className="py-2.5">
                  <p className="text-sm text-ink">{a.summary}</p>
                  <p className="mt-0.5 text-xs text-muted">{a.user} - {timeAgo(a.created_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  )
}
