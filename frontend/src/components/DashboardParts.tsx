import clsx from 'clsx'
import { ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, LabelList, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ChartTooltip, axisLine, axisStyle, gridProps } from '../charts/theme'
import type { Dashboard, ExpiryRow, Prediction } from '../types'
import { CHART, RISK_ORDER, RISK_STYLE, fmtDate, fmtNum, fmtShortDate } from '../utils/format'
import { Card, CardHeader, EmptyState, ErrorState, RiskBadge } from './ui'

/* Building blocks shared by the Hospital Administrator and Inventory Manager dashboards. */

export const ROWS = 5
const CHART_ROWS = 6

const shorten = (s: string, n = 26) => (s.length > n ? `${s.slice(0, n - 1)}...` : s)

export const more = (to: string, label: string) => (
  <Link to={to} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">{label} <ArrowRight className="h-3 w-3" /></Link>
)

const runsOut = (p: Prediction) => {
  if (p.usable_stock <= 0) return 'No usable stock'
  if (p.days_to_stockout === null) return 'Below the minimum level'
  if (p.days_to_stockout < 1) return 'Runs out within a day'
  const days = Math.round(p.days_to_stockout)
  return `Runs out in about ${days} ${days === 1 ? 'day' : 'days'}`
}

export function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card className="min-w-0">
      <CardHeader title={title} action={action} />
      {children}
    </Card>
  )
}

/** Soonest run-outs. Risk is written beside each bar, so it never depends on colour alone. */
function RunOutChart({ medicines }: { medicines: Prediction[] }) {
  const data = medicines
    .filter((p) => p.days_to_stockout !== null)
    .sort((a, b) => (a.days_to_stockout ?? 0) - (b.days_to_stockout ?? 0))
    .slice(0, CHART_ROWS)
    .map((p) => {
      const days = p.days_to_stockout ?? 0
      return {
        name: shorten(p.medicine_name), full: p.medicine_name, days: Math.round(days * 10) / 10, risk: p.risk,
        tag: `${days < 1 ? 'under 1' : Math.round(days)} d - ${RISK_STYLE[p.risk].label}`,
      }
    })

  if (!data.length) return <EmptyState title="No predicted shortages" description="No medicine is forecast to run out within 90 days." />
  return (
    <div className="h-56" role="img" aria-label={`Days of stock left: ${data.map((d) => `${d.full} ${d.tag}`).join('; ')}`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ top: 0, right: 92, left: 0, bottom: 0 }}>
          <CartesianGrid {...gridProps} horizontal={false} vertical />
          <XAxis type="number" tick={axisStyle} axisLine={axisLine} tickLine={false} unit=" d" allowDecimals={false} />
          <YAxis type="category" dataKey="name" width={150} tick={axisStyle} axisLine={false} tickLine={false} interval={0} />
          <Tooltip cursor={{ fill: '#f5f7fa' }} content={<ChartTooltip valueFormatter={(v) => `${v} days`} />} />
          <Bar dataKey="days" name="Days left" radius={[0, 4, 4, 0]} barSize={14} isAnimationActive={false}>
            {data.map((d) => <Cell key={d.full} fill={RISK_STYLE[d.risk].hex} />)}
            <LabelList dataKey="tag" position="right" style={{ fontSize: 11, fill: '#263445' }} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

function DispensedChart({ data }: { data: Dashboard }) {
  // Days after the last recorded use have no data yet; plotting them would draw a false drop to zero.
  const series = data.data_through ? data.consumption_trend.filter((p) => p.date <= data.data_through!) : data.consumption_trend
  if (!series.length) return <EmptyState title="No data yet" description="This fills in once dispensing is recorded." />
  return (
    <div className="h-56">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={series} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
          <CartesianGrid {...gridProps} />
          <XAxis dataKey="date" tickFormatter={fmtShortDate} tick={axisStyle} axisLine={axisLine} tickLine={false} minTickGap={36} />
          <YAxis tick={axisStyle} axisLine={false} tickLine={false} width={48} tickFormatter={(v) => fmtNum(v)} />
          <Tooltip content={<ChartTooltip labelFormatter={(l) => fmtDate(String(l))} valueFormatter={(v) => `${fmtNum(Number(v))} units`} />} />
          <Area type="monotone" dataKey="quantity" name="Given out" stroke={CHART.blue} fill={CHART.blue} fillOpacity={0.1} strokeWidth={2} dot={false} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

/** The two charts side by side. The trend comes from a separate request, so the page does not wait for it. */
export function StockCharts({ medicines, trend }: {
  medicines: Prediction[]; trend: { data: Dashboard | null; error: string | null; reload: () => void }
}) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Panel title="Running out soonest" action={more('/predictions', 'All predictions')}>
        <p className="-mt-3 mb-3 text-xs text-muted">Days of stock left (forecast estimate)</p>
        <RunOutChart medicines={medicines} />
      </Panel>
      <Panel title="Medicines given out">
        <p className="-mt-3 mb-3 text-xs text-muted">Units dispensed each day, all medicines added together</p>
        {trend.data ? <DispensedChart data={trend.data} />
          : trend.error ? <ErrorState message={trend.error} onRetry={trend.reload} /> : <div className="h-56" />}
      </Panel>
    </div>
  )
}

/** Medicines below their minimum, empty, or forecast to run out within days. */
export const lowStockOf = (medicines: Prediction[]) => medicines
  .filter((p) => p.stock_status === 'OUT_OF_STOCK' || p.stock_status === 'BELOW_MIN' || p.risk === 'CRITICAL')
  .sort((a, b) => RISK_ORDER.indexOf(a.risk) - RISK_ORDER.indexOf(b.risk) || (a.days_to_stockout ?? 999) - (b.days_to_stockout ?? 999))

export function LowStockPanel({ title, rows }: { title: string; rows: Prediction[] }) {
  return (
    <Panel title={title} action={rows.length > 0 && more('/inventory', 'View all stock')}>
      {rows.length === 0 ? <EmptyState title="Stock levels are fine" description="No medicine is below its minimum level." /> : (
        <table className="w-full">
          <thead><tr><th className="th">Medicine</th><th className="th text-right">In stock</th><th className="th text-right">Minimum</th><th className="th">Risk</th></tr></thead>
          <tbody>
            {rows.slice(0, ROWS).map((p) => (
              <tr key={p.medicine_id}>
                <td className="td"><p className="font-medium text-ink">{p.medicine_name}</p><p className="text-xs text-muted">{runsOut(p)}</p></td>
                <td className="td text-right tabular-nums">{fmtNum(p.usable_stock)}</td>
                <td className="td text-right tabular-nums text-muted">{fmtNum(p.min_stock)}</td>
                <td className="td"><RiskBadge risk={p.risk} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  )
}

export function ExpiringPanel({ title, rows }: { title: string; rows: ExpiryRow[] }) {
  return (
    <Panel title={title} action={rows.length > 0 && more('/expiry', `View all (${rows.length})`)}>
      {rows.length === 0 ? <EmptyState title="Nothing is expiring" description="No batch has expired or expires within 60 days." /> : (
        <table className="w-full">
          <thead><tr><th className="th">Medicine</th><th className="th text-right">Quantity</th><th className="th">Expiry</th></tr></thead>
          <tbody>
            {rows.slice(0, ROWS).map((b) => (
              <tr key={b.batch_id}>
                <td className="td"><p className="font-medium text-ink">{b.medicine_name}</p><p className="text-xs text-muted">Batch {b.batch_number}</p></td>
                <td className="td text-right tabular-nums">{fmtNum(b.quantity)}</td>
                <td className="td">
                  <p className={clsx('font-medium', b.days_to_expiry < 0 ? 'text-crit-700' : 'text-warn-700')}>
                    {b.days_to_expiry < 0 ? 'Expired' : b.days_to_expiry === 0 ? 'Today' : `In ${b.days_to_expiry} ${b.days_to_expiry === 1 ? 'day' : 'days'}`}
                  </p>
                  <p className="text-xs text-muted">{fmtDate(b.expiry_date)}</p>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Panel>
  )
}
