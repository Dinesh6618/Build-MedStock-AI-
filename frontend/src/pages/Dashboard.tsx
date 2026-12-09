import { AlertTriangle, ArrowRight, CalendarClock, ClipboardCheck, Package, PackageMinus, Pill, Shuffle, TrendingDown } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ChartTooltip, axisLine, axisStyle, gridProps } from '../charts/theme'
import {
  Button, Card, CardHeader, EmptyState, ErrorState, PageHeader, PageSkeleton, RiskBadge, SimulatedTag, StatCard, TransferBadge,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { Prediction, Risk } from '../types'
import AdminDashboard from './AdminDashboard'
import ManagerDashboard from './ManagerDashboard'
import { CHART, RISK_STYLE, fmtDate, fmtNum, fmtShortDate, timeAgo } from '../utils/format'

const greeting = () => {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

const shorten = (s: string, n = 22) => (s.length > n ? `${s.slice(0, n - 1)}...` : s)

function ChartCard({ title, subtitle, children, empty }: { title: string; subtitle?: string; children: React.ReactNode; empty?: boolean }) {
  return (
    <Card>
      <CardHeader title={title} subtitle={subtitle} />
      {empty ? <EmptyState title="No data yet" description="This chart fills in once consumption or stock is recorded." /> : <div className="h-60">{children}</div>}
    </Card>
  )
}

export default function Dashboard() {
  const { isHospitalAdmin, isManager } = useAuth()
  if (isHospitalAdmin) return <AdminDashboard />
  return isManager ? <ManagerDashboard /> : <NetworkDashboard />
}

function NetworkDashboard() {
  const { user, isAdmin } = useAuth()
  const nav = useNavigate()
  const dash = useQuery(() => api.dashboard(), [])
  const preds = useQuery(() => api.predictions(), [])
  const pending = useQuery(() => api.transfers({ status: 'PENDING' }), [])
  // Admins can read the audit trail; it lets us skip past sign-in events to the operational activity.
  const audit = useQuery(() => (isAdmin ? api.auditLogs({ limit: 100 }) : Promise.resolve(null)), [isAdmin])

  if (dash.loading && !dash.data) return <PageSkeleton />
  if (dash.error || !dash.data) return <Card><ErrorState message={dash.error ?? 'No data returned.'} onRetry={dash.reload} /></Card>
  const d = dash.data
  const k = d.kpis
  const first = user?.full_name.split(' ')[0] ?? ''
  const today = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const networkView = d.scope === 'NETWORK'
  // Days after the last recorded consumption have no data yet; plotting them would draw a false drop to zero.
  const consumption = d.data_through ? d.consumption_trend.filter((p) => p.date <= d.data_through!) : d.consumption_trend
  // Sign-in events are noise on an operational activity feed.
  const activity = (audit.data?.items ?? d.recent_activity).filter((a) => !/^LOGIN$/i.test(a.action) && !/signed in/i.test(a.summary))

  // Shortage prediction chart: items that will run out soonest (forecast based, up to 90 days ahead).
  const shortage = (preds.data?.items ?? [])
    .filter((p: Prediction) => p.days_to_stockout !== null && p.risk !== 'SAFE')
    .sort((a, b) => (a.days_to_stockout ?? 0) - (b.days_to_stockout ?? 0))
    .slice(0, 8)
    .map((p) => ({
      label: networkView ? `${shorten(p.medicine_name, 22)} - ${p.hospital_name.split(' ')[0]}` : p.medicine_name,
      days: Math.round((p.days_to_stockout ?? 0) * 10) / 10,
      risk: p.risk as Risk,
    }))

  const compare = networkView
    ? d.by_hospital.map((h) => ({ name: h.hospital, units: h.units, low: h.low_stock, risk: h.at_risk }))
    : d.by_category.slice(0, 8).map((c) => ({ name: c.category, units: c.units, low: 0, risk: 0 }))

  const criticalAlerts = d.alerts.filter((a) => a.priority === 'CRITICAL' || a.priority === 'HIGH').slice(0, 4)
  const quick = isAdmin
    ? { label: 'Review transfer suggestions', to: '/redistribution', icon: <Shuffle className="h-4 w-4" /> }
    : { label: 'Update stock', to: '/inventory', icon: <Package className="h-4 w-4" /> }

  return (
    <div className="space-y-5">
      <PageHeader title="Dashboard" />

      {/* Welcome */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-ink">{greeting()}, {first}</h2>
          <p className="mt-0.5 text-sm text-muted">
            {user?.hospital_name ?? 'All hospitals in the network'} <span className="mx-1.5 text-slate-300">|</span> {today}
            <SimulatedTag className="ml-2" />
          </p>
        </div>
        <Button icon={quick.icon} onClick={() => nav(quick.to)}>{quick.label}</Button>
      </div>

      {/* Statistics */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <StatCard label="Total medicines" value={fmtNum(k.medicines_tracked)} hint={`${k.medicine_categories} categories`} icon={Pill} tone="blue" onClick={() => nav('/inventory')} />
        <StatCard label="Available stock" value={fmtNum(k.total_units)} hint="units, not expired" icon={Package} tone="navy" onClick={() => nav('/inventory')} />
        <StatCard label="Low stock medicines" value={fmtNum(k.low_stock)} hint="below minimum level" icon={PackageMinus} tone="amber" onClick={() => nav('/inventory')} />
        <StatCard label="Predicted stockouts" value={fmtNum(k.predicted_stockouts)} hint={`${k.critical_risks} critical, next 30 days`} icon={TrendingDown} tone="red" onClick={() => nav('/predictions')} />
        <StatCard label="Expiring medicines" value={fmtNum(k.expiring_30d_batches)} hint={`${fmtNum(k.expiring_30d_units)} units within 30 days`} icon={CalendarClock} tone="amber" onClick={() => nav('/expiry')} />
        <StatCard label="Pending transfers" value={fmtNum(k.pending_transfers)} hint="waiting for approval" icon={ClipboardCheck} tone="blue" onClick={() => nav('/transfers')} />
      </div>

      {/* Charts */}
      <div className="grid gap-4 lg:grid-cols-2">
        <ChartCard title="Medicine consumption" subtitle="Units dispensed per day, last 60 days" empty={!consumption.length}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={consumption} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis dataKey="date" tickFormatter={fmtShortDate} tick={axisStyle} axisLine={axisLine} tickLine={false} minTickGap={36} />
              <YAxis tick={axisStyle} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => fmtNum(v)} />
              <Tooltip content={<ChartTooltip labelFormatter={(l) => fmtDate(String(l))} valueFormatter={(v) => `${fmtNum(Number(v))} units`} />} />
              <Area type="monotone" dataKey="quantity" name="Dispensed" stroke={CHART.blue} fill={CHART.blue} fillOpacity={0.1} strokeWidth={2} dot={false} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <ChartCard title="Stock availability" subtitle={`Units held in ${networkView ? 'all stores' : 'your store'}, last 60 days (includes expired stock not yet removed)`} empty={!d.stock_trend.length}>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={d.stock_trend} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid {...gridProps} />
              <XAxis dataKey="date" tickFormatter={fmtShortDate} tick={axisStyle} axisLine={axisLine} tickLine={false} minTickGap={36} />
              <YAxis tick={axisStyle} axisLine={false} tickLine={false} width={52} tickFormatter={(v) => fmtNum(v)} />
              <Tooltip content={<ChartTooltip labelFormatter={(l) => fmtDate(String(l))} valueFormatter={(v) => `${fmtNum(Number(v))} units`} />} />
              <Area type="monotone" dataKey="units" name="In stock" stroke={CHART.navy} fill={CHART.navy} fillOpacity={0.08} strokeWidth={2} dot={false} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </ChartCard>

        <Card>
          <CardHeader title="Shortage prediction" subtitle="Days until stock runs out, soonest first (forecast estimate)"
            action={<Link to="/predictions" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">All predictions <ArrowRight className="h-3 w-3" /></Link>} />
          {preds.loading && !preds.data ? <div className="h-60" />
            : shortage.length === 0 ? <EmptyState title="No predicted shortages" description="No medicine is forecast to run out within the next 90 days." />
              : (
                <div className="h-60">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={shortage} layout="vertical" margin={{ top: 0, right: 24, left: 0, bottom: 0 }}>
                      <CartesianGrid {...gridProps} horizontal={false} vertical />
                      <XAxis type="number" tick={axisStyle} axisLine={axisLine} tickLine={false} unit=" d" />
                      <YAxis type="category" dataKey="label" width={190} tick={axisStyle} axisLine={false} tickLine={false} />
                      <Tooltip cursor={{ fill: '#f5f7fa' }} content={<ChartTooltip valueFormatter={(v) => `${v} days`} />} />
                      <Bar dataKey="days" name="Days left" radius={[0, 3, 3, 0]} barSize={14} isAnimationActive={false}>
                        {shortage.map((s, i) => <Cell key={i} fill={RISK_STYLE[s.risk].hex} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
        </Card>

        <ChartCard title={networkView ? 'Hospital inventory comparison' : 'Stock by category'} subtitle={networkView ? 'Unexpired units held by each hospital' : 'Unexpired units held in each medicine category'} empty={!compare.length}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={compare} layout="vertical" margin={{ top: 0, right: 24, left: 0, bottom: 0 }}>
              <CartesianGrid {...gridProps} horizontal={false} vertical />
              <XAxis type="number" tick={axisStyle} axisLine={axisLine} tickLine={false} tickFormatter={(v) => fmtNum(v)} />
              <YAxis type="category" dataKey="name" width={190} tick={axisStyle} axisLine={false} tickLine={false} />
              <Tooltip cursor={{ fill: '#f5f7fa' }} content={<ChartTooltip valueFormatter={(v) => `${fmtNum(Number(v))} units`} />} />
              <Bar dataKey="units" name="Units in stock" fill={CHART.blue} radius={[0, 3, 3, 0]} barSize={14} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </ChartCard>
      </div>

      {/* Bottom row */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="Critical medicine alerts" action={<Link to="/notifications" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">All alerts <ArrowRight className="h-3 w-3" /></Link>} />
          {criticalAlerts.length === 0 ? <EmptyState title="No critical alerts" description="Nothing needs urgent attention right now." icon={<AlertTriangle className="h-5 w-5" />} /> : (
            <ul className="-my-2 divide-y divide-line">
              {criticalAlerts.map((a) => (
                <li key={a.id}>
                  <Link to={a.link || '/notifications'} className="block py-2.5 hover:bg-surface/60">
                    <div className="flex items-start justify-between gap-2">
                      <p className="line-clamp-2 text-sm font-medium text-ink">{a.title}</p>
                      <RiskBadge risk={a.priority} />
                    </div>
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted">{a.message}</p>
                    <p className="mt-1 text-xs text-slate-400">{timeAgo(a.created_at)}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <CardHeader title="Pending transfer requests" action={<Link to="/transfers" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">All transfers <ArrowRight className="h-3 w-3" /></Link>} />
          {pending.loading && !pending.data ? <div className="h-24" />
            : !pending.data?.items.length ? <EmptyState title="No pending requests" description="Transfers waiting for approval will be listed here." icon={<ClipboardCheck className="h-5 w-5" />} /> : (
              <ul className="-my-2 divide-y divide-line">
                {pending.data.items.slice(0, 5).map((t) => (
                  <li key={t.id}>
                    <Link to={`/transfers/${t.id}`} className="block py-2.5 hover:bg-surface/60">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-medium text-ink">{t.medicine.name} <span className="font-normal text-muted">x {fmtNum(t.quantity)}</span></p>
                        <TransferBadge status={t.status} />
                      </div>
                      <p className="mt-0.5 text-xs text-muted">{t.source.name} to {t.destination.name}</p>
                      <p className="mt-1 text-xs text-slate-400">{t.reference} - {timeAgo(t.created_at)}</p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
        </Card>

        <Card>
          <CardHeader title="Recent activity" />
          {activity.length === 0 ? <EmptyState title="No recent activity" description="Actions taken in the system will be listed here." /> : (
            <ul className="-my-2 divide-y divide-line">
              {activity.slice(0, 6).map((a) => (
                <li key={a.id} className="py-2.5">
                  <p className="text-sm text-ink">{a.summary}</p>
                  <p className="mt-0.5 text-xs text-muted">{a.user} - {timeAgo(a.created_at)}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  )
}
