import { ArrowRight, Eye } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Area, CartesianGrid, ComposedChart, Legend, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useNavigate } from 'react-router-dom'
import { axisLine, axisStyle, ChartTooltip, gridProps } from '../charts/theme'
import {
  Button, Card, CardHeader, ConfidenceBadge, DataTable, Disclosure, EmptyState, ErrorState, FilterBar, Hint, KeyValue, Modal, Notice,
  PageHeader, RiskBadge, SearchInput, Segmented, Select, Skeleton, Spinner, type Column,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { Prediction, PredictionDetail, Risk } from '../types'
import { CHART, RISK_ORDER, fmtDate, fmtNum, fmtShortDate } from '../utils/format'

type RiskFilter = Risk | 'ALL'
const keyOf = (p: Prediction) => `${p.hospital_id}-${p.medicine_id}`

/** Column heading with a native tooltip (a popover would be clipped by the scrolling table). */
const HeadTip = ({ label, tip }: { label: string; tip: string }) => (
  <span title={tip} className="cursor-help underline decoration-slate-300 decoration-dotted underline-offset-4">{label}</span>
)

/** Recharts tooltip that ignores the shaded range series (its value is a [low, high] pair). */
function seriesTip(fmt: (v: number | string) => string) {
  return (props: { active?: boolean; label?: string | number; payload?: readonly unknown[] }) => (
    <ChartTooltip
      active={props.active}
      label={props.label}
      labelFormatter={(l) => fmtDate(String(l))}
      valueFormatter={(v) => fmt(v)}
      payload={((props.payload ?? []) as { dataKey?: string; value?: unknown }[]).filter(
        (p) => p.dataKey !== 'band' && typeof p.value === 'number') as never}
    />
  )
}

interface TrendPoint { date: string; actual?: number; forecast?: number; band?: [number, number] }
interface ProjPoint { date: string; expected: number; band: [number, number]; optimistic: number; pessimistic: number }

function ExplanationBody({ row }: { row: Prediction }) {
  const nav = useNavigate()
  const detail = useQuery(() => api.prediction(row.hospital_id, row.medicine_id), [row.hospital_id, row.medicine_id])
  const why = useQuery(() => api.explain(row.hospital_id, row.medicine_id), [row.hospital_id, row.medicine_id])
  const d: PredictionDetail | null = detail.data

  const trend = useMemo<TrendPoint[]>(() => {
    if (!d) return []
    return [
      ...d.history.map((h) => ({ date: h.date, actual: h.actual })),
      ...d.forecast.map((f) => ({ date: f.date, forecast: f.forecast, band: [f.lower, f.upper] as [number, number] })),
    ]
  }, [d])
  const proj = useMemo<ProjPoint[]>(
    () => (d?.projection ?? []).map((p) => ({ ...p, band: [p.pessimistic, p.optimistic] as [number, number] })), [d])

  if (detail.loading && !d) return <Spinner label="Loading forecast..." />
  if (detail.error && !d) return <ErrorState message={detail.error} onRetry={detail.reload} />
  if (!d) return null

  const m = d.model
  const lastActual = d.history.length ? d.history[d.history.length - 1].date : undefined
  const sections = why.data?.sections ?? []
  const main = sections.find((s) => s.key === 'why')
  const rest = sections.filter((s) => s.key !== 'why')

  return (
    <div className="space-y-5">
      <Notice tone="info">
        This is a statistical estimate from the last {m.history_days} days of recorded use. It supports planning and is not clinical advice.
        Shaded areas show the likely range (about 80%).
      </Notice>

      <section>
        <h3 className="mb-1.5 text-sm font-semibold text-ink">Why this is predicted</h3>
        {why.loading && !why.data ? <Skeleton className="h-16" /> : main ? (
          <p className="text-sm leading-relaxed text-slate-700">{main.text}</p>
        ) : <p className="text-sm text-slate-700">{d.warning}</p>}
        {d.stockout_date && (
          <p className="mt-2 text-sm text-slate-700">
            Estimated stockout: <strong className="text-ink">{fmtDate(d.stockout_date)}</strong>
            {d.stockout_date_early && d.stockout_date_late && d.stockout_date_early !== d.stockout_date_late && (
              <span className="text-muted"> (between {fmtDate(d.stockout_date_early)} and {fmtDate(d.stockout_date_late)})</span>)}
          </p>
        )}
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Daily consumption: recorded and forecast" subtitle="Units per day. The shaded band is the likely range." />
          <div className="h-60" role="img" aria-label="Chart of recorded daily consumption and the 30-day forecast with its likely range">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={trend} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid {...gridProps} />
                <XAxis dataKey="date" tickFormatter={fmtShortDate} tick={axisStyle} axisLine={axisLine} tickLine={false} minTickGap={32} />
                <YAxis tick={axisStyle} axisLine={false} tickLine={false} allowDecimals={false} />
                <Tooltip content={seriesTip((v) => `${fmtNum(Number(v), 1)} / day`)} />
                <Legend iconType="plainline" wrapperStyle={{ fontSize: 11 }} />
                <Area dataKey="band" name="Likely range" stroke="none" fill={CHART.sky} fillOpacity={0.35} isAnimationActive={false} />
                <Line dataKey="actual" name="Recorded" stroke={CHART.navy} strokeWidth={1.75} dot={false} isAnimationActive={false} />
                <Line dataKey="forecast" name="Forecast" stroke={CHART.blue} strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
                {lastActual && <ReferenceLine x={lastActual} stroke={CHART.axis} strokeDasharray="2 3" />}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card>
          <CardHeader title="Projected stock level" subtitle="Units on hand if no new stock arrives (approved supply is included)." />
          <div className="h-60" role="img" aria-label="Chart of projected stock level over the next 60 days">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={proj} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <CartesianGrid {...gridProps} />
                <XAxis dataKey="date" tickFormatter={fmtShortDate} tick={axisStyle} axisLine={axisLine} tickLine={false} minTickGap={32} />
                <YAxis tick={axisStyle} axisLine={false} tickLine={false} allowDecimals={false} domain={[0, 'auto']} />
                <Tooltip content={seriesTip((v) => `${fmtNum(Number(v), 0)} ${d.unit}`)} />
                <Legend iconType="plainline" wrapperStyle={{ fontSize: 11 }} />
                <Area dataKey="band" name="Likely range" stroke="none" fill={CHART.sky} fillOpacity={0.35} isAnimationActive={false} />
                <Line dataKey="expected" name="Expected stock" stroke={CHART.navy} strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line dataKey="pessimistic" name="If demand is high" stroke={CHART.red} strokeWidth={1} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
                <Line dataKey="optimistic" name="If demand is low" stroke={CHART.teal} strokeWidth={1} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
                {d.min_stock > 0 && <ReferenceLine y={d.min_stock} stroke={CHART.amber} strokeDasharray="5 4" label={{ value: 'Minimum stock', position: 'insideTopRight', fontSize: 11, fill: CHART.amber }} />}
                <ReferenceLine y={0} stroke={CHART.red} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Key figures" />
          <KeyValue cols={2} items={[
            { label: 'Usable stock now', value: `${fmtNum(d.usable_stock)} ${d.unit}` },
            { label: 'Forecast daily demand', value: `${fmtNum(d.forecast_daily, 1)} / day` },
            { label: 'Trend vs previous 2 weeks', value: `${d.trend_pct > 0 ? '+' : ''}${fmtNum(d.trend_pct, 0)}%` },
            { label: 'Demand next 30 days', value: `${fmtNum(d.expected_demand_30, 0)} (range ${fmtNum(d.demand_30_low, 0)} to ${fmtNum(d.demand_30_high, 0)})` },
            { label: <>Reorder point <Hint text="Stock level at which a new order should be placed so supply arrives before stock runs out." /></>, value: fmtNum(d.reorder_point) },
            { label: <>Safety stock <Hint text="Extra stock kept to absorb demand that is higher than forecast." /></>, value: fmtNum(d.safety_stock) },
            { label: 'Supplier lead time', value: `${d.lead_time_days} days` },
            { label: 'Minimum / maximum stock', value: `${fmtNum(d.min_stock)} / ${fmtNum(d.max_stock)}` },
            { label: 'Incoming (approved)', value: `${fmtNum(d.incoming_qty + d.pending_inbound_qty)} ${d.unit}` },
            { label: 'Expired or reserved (not usable)', value: `${fmtNum(d.expired_qty)} / ${fmtNum(d.reserved)}` },
          ]} />
        </Card>

        <Card>
          <CardHeader title="How reliable is this forecast?" />
          <div className="mb-3 flex flex-wrap items-center gap-2"><ConfidenceBadge confidence={m.confidence} fallback={m.is_fallback} /></div>
          <KeyValue cols={2} items={[
            { label: 'Method', value: m.label },
            { label: 'History used', value: `${m.history_days} days` },
            { label: <>Back-test error <Hint text="Weighted absolute percentage error on the last 14 days the model had not seen. Lower is better." /></>, value: m.wape === null ? 'Not available' : `${fmtNum(m.wape * 100, 0)}%` },
            { label: 'Average miss per day', value: m.mae === null ? 'Not available' : `${fmtNum(m.mae, 1)} units` },
          ]} />
          {m.note && <p className="mt-3 text-xs text-muted">{m.note}</p>}
          {Object.keys(m.candidates).length > 0 && (
            <div className="mt-3">
              <Disclosure title="Methods compared in the back-test">
                <ul className="space-y-1 text-sm">
                  {Object.entries(m.candidates).sort((a, b) => a[1] - b[1]).map(([k, v]) => (
                    <li key={k} className="flex justify-between gap-3"><span className="capitalize text-slate-700">{k.replace(/_/g, ' ')}</span><span className="tabular-nums text-muted">{fmtNum(v * 100, 1)}% error</span></li>
                  ))}
                </ul>
              </Disclosure>
            </div>
          )}
        </Card>
      </div>

      {rest.length > 0 && (
        <Disclosure title="Related redistribution and procurement advice">
          <div className="space-y-3">
            {rest.map((s) => (
              <div key={s.key}><p className="text-xs font-medium text-muted">{s.title}</p><p className="mt-0.5 text-sm leading-relaxed text-slate-700">{s.text}</p></div>
            ))}
          </div>
        </Disclosure>
      )}

      <section>
        <h3 className="mb-1.5 text-sm font-semibold text-ink">Limits of this forecast</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">
          {d.limitations.map((l) => <li key={l}>{l}</li>)}
        </ul>
      </section>

      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button variant="secondary" icon={<ArrowRight className="h-4 w-4" />} onClick={() => nav('/redistribution')}>See transfer suggestions</Button>
        <Button variant="secondary" icon={<ArrowRight className="h-4 w-4" />} onClick={() => nav('/procurement')}>Open procurement planning</Button>
      </div>
    </div>
  )
}

const MANAGER_HEADINGS: Record<string, string> = {
  medicine: 'Medicine name', stock: 'Current quantity', avg: 'Daily usage', days: 'Estimated days remaining', risk: 'Risk status',
}

export default function PredictionsPage() {
  const { isManager } = useAuth()
  const preds = useQuery(() => api.predictions(), [])
  const [risk, setRisk] = useState<RiskFilter>('ALL')
  const [q, setQ] = useState('')
  const [hospital, setHospital] = useState('')
  const [category, setCategory] = useState('')
  const [sel, setSel] = useState<Prediction | null>(null)

  const data = preds.data
  const items = data?.items ?? []
  const hospitals = useMemo(() => {
    const m = new Map<number, string>()
    items.forEach((i) => m.set(i.hospital_id, i.hospital_name))
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [items])
  const multi = hospitals.length > 1

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase()
    return items.filter((i) =>
      (risk === 'ALL' || i.risk === risk) &&
      (!hospital || String(i.hospital_id) === hospital) &&
      (!category || i.category === category) &&
      (!term || i.medicine_name.toLowerCase().includes(term) || i.medicine_code.toLowerCase().includes(term) || i.hospital_name.toLowerCase().includes(term)))
  }, [items, risk, hospital, category, q])

  const columns: Column<Prediction>[] = [
    {
      key: 'medicine', header: 'Medicine', sortValue: (r) => r.medicine_name.toLowerCase(),
      render: (r) => (
        <div>
          <p className="font-medium text-ink">{r.medicine_name}</p>
          <p className="text-xs text-muted">{multi ? r.hospital_name : `${r.medicine_code} - ${r.category}`}</p>
        </div>
      ),
    },
    { key: 'stock', header: 'Current stock', align: 'right', sortValue: (r) => r.usable_stock, render: (r) => <span>{fmtNum(r.usable_stock)} <span className="text-xs text-muted">{r.unit}</span></span> },
    {
      key: 'avg', header: <HeadTip label="Average daily use" tip="Average units used per day over the last 30 days of recorded consumption." />, align: 'right', hideOnMobile: true,
      sortValue: (r) => r.avg_daily_consumption, render: (r) => <span>{fmtNum(r.avg_daily_consumption, 1)}<span className="text-xs text-muted"> / day</span></span>,
    },
    {
      key: 'days', header: <HeadTip label="Predicted days left" tip="Days until the forecast simulation shows usable stock running out, including approved incoming supply." />, align: 'right',
      sortValue: (r) => r.days_to_stockout,
      render: (r) => r.days_to_stockout === null ? (
        <div>
          <p className="text-xs text-muted">No stockout within 90 days</p>
          {r.days_remaining !== null && <p className="text-xs text-muted">Covers about {fmtNum(r.days_remaining, 0)} d at average use</p>}
        </div>
      ) : (
        <span className={r.days_to_stockout <= 3 ? 'font-semibold text-crit-700' : 'font-medium text-ink'}>{fmtNum(r.days_to_stockout, 1)} days</span>
      ),
    },
    {
      key: 'date', header: 'Estimated stockout date', hideOnMobile: true, sortValue: (r) => r.stockout_date,
      render: (r) => r.stockout_date ? (
        <div>
          <p>{fmtDate(r.stockout_date)}</p>
          {r.stockout_date_early && r.stockout_date_late && r.stockout_date_early !== r.stockout_date_late && (
            <p className="text-xs text-muted">{fmtShortDate(r.stockout_date_early)} to {fmtShortDate(r.stockout_date_late)}</p>)}
        </div>
      ) : <span className="text-muted">-</span>,
    },
    {
      key: 'risk', header: 'Risk level', sortValue: (r) => RISK_ORDER.indexOf(r.risk) * 1000 + Math.min(r.days_to_stockout ?? 999, 999),
      render: (r) => (
        <div className="space-y-0.5">
          <RiskBadge risk={r.risk} />
          {r.model.is_fallback && <p className="text-xs text-muted">Short history: rough estimate</p>}
        </div>
      ),
    },
    {
      key: 'act', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (r) => <Button size="sm" variant="subtle" icon={<Eye className="h-3.5 w-3.5" />} onClick={(e) => { e.stopPropagation(); setSel(r) }}>View explanation</Button>,
    },
  ]

  const shown = isManager
    ? columns.filter((c) => c.key !== 'date').map((c) => (MANAGER_HEADINGS[c.key] ? { ...c, header: MANAGER_HEADINGS[c.key], hideOnMobile: false } : c))
    : columns

  const byRisk = data?.summary.by_risk
  const options: { key: RiskFilter; label: string; count?: number }[] = [
    { key: 'ALL', label: 'All', count: data?.summary.total },
    ...(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'SAFE'] as Risk[]).map((r) => ({
      key: r as RiskFilter, label: r.charAt(0) + r.slice(1).toLowerCase(), count: byRisk?.[r],
    })),
  ]

  return (
    <div className="space-y-5">
      <PageHeader title="Stockout Predictions"
        description="See how many days of each medicine are left and when stock is expected to run out. Forecasts are estimates to support planning, not clinical advice." />

      {data && data.stale_days > 1 && (
        <Notice tone="warn">Consumption data was last recorded on {fmtDate(data.data_through)} ({data.stale_days} days ago). Forecasts start from that date.</Notice>
      )}

      <Card pad={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-3">
          <FilterBar>
            <Segmented label="Filter by risk level" options={options} value={risk} onChange={setRisk} />
          </FilterBar>
          {data && (
            <p className="text-xs text-muted">
              <strong className="font-semibold text-ink">{data.summary.predicted_stockouts_30d}</strong> predicted stockouts within 30 days
              {data.summary.fallback_models > 0 && <> - {data.summary.fallback_models} use a short-history estimate</>}
              {data.data_through && <> - data through {fmtDate(data.data_through)}</>}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <SearchInput value={q} onChange={setQ} placeholder={multi ? 'Search medicine or hospital' : 'Search medicine'} className="w-full sm:w-64" />
          {multi && (
            <Select value={hospital} onChange={(e) => setHospital(e.target.value)} className="w-full sm:w-56" aria-label="Filter by hospital">
              <option value="">All hospitals</option>
              {hospitals.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </Select>
          )}
          <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full sm:w-52" aria-label="Filter by category">
            <option value="">All categories</option>
            {(data?.categories ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
          </Select>
          {(q || hospital || category || risk !== 'ALL') && (
            <Button variant="ghost" size="sm" onClick={() => { setQ(''); setHospital(''); setCategory(''); setRisk('ALL') }}>Clear filters</Button>
          )}
        </div>

        {preds.error && !data ? <ErrorState message={preds.error} onRetry={preds.reload} /> : (
          <DataTable columns={shown} rows={rows} rowKey={keyOf} loading={preds.loading} pageSize={12}
            initialSort={{ key: 'risk', dir: 'asc' }} onRowClick={setSel}
            empty={{ title: 'No medicines match these filters', description: 'Try a different risk level or clear the filters.' }} />
        )}
      </Card>

      {data && data.limitations.length > 0 && (
        <Disclosure title="About these forecasts">
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">{data.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
        </Disclosure>
      )}
      {!data && !preds.loading && !preds.error && <EmptyState title="No predictions available" />}

      <Modal open={!!sel} onClose={() => setSel(null)} size="xl"
        title={sel ? `${sel.medicine_name} - ${sel.hospital_name}` : ''}
        subtitle={sel ? <span className="inline-flex items-center gap-2"><RiskBadge risk={sel.risk} /><span>{sel.warning}</span></span> : undefined}>
        {sel && <ExplanationBody row={sel} />}
      </Modal>
    </div>
  )
}
