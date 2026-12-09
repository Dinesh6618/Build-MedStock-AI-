import clsx from 'clsx'
import { Download } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { axisLine, axisStyle, ChartTooltip, gridProps } from '../charts/theme'
import {
  Button, Card, CardHeader, DataTable, EmptyState, ErrorState, PageHeader, RiskBadge, Select, Skeleton, TransferBadge,
  type Column,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { Report, ReportColumn, Risk, TransferStatus } from '../types'
import { CHART, RISK_ORDER, RISK_STYLE, TRANSFER_STYLE, errMsg, fmtDate, fmtDateTime, fmtInr, fmtNum } from '../utils/format'

type Row = Record<string, string | number | null> & { _i: number }

interface ChartCfg { title: string; group: string; value: string | 'count'; kind: 'money' | 'number' | 'count'; series: string; order?: 'risk' | 'status' }
interface ReportDef { key: string; label: string; blurb: string; chart: ChartCfg }

/** The six reports from the brief. Keys match the backend report types. */
const REPORTS: ReportDef[] = [
  { key: 'availability', label: 'Medicine stock', blurb: 'Usable stock against minimum and maximum levels.',
    chart: { title: 'Stock value by hospital', group: 'hospital', value: 'value', kind: 'money', series: 'Stock value' } },
  { key: 'consumption', label: 'Medicine consumption', blurb: 'Units dispensed compared with the previous period.',
    chart: { title: 'Top medicines by units dispensed', group: 'medicine', value: 'total', kind: 'number', series: 'Units dispensed' } },
  { key: 'expiry', label: 'Expiry wastage', blurb: 'Expired and soon-to-expire batches with wastage value.',
    chart: { title: 'Wastage value at risk by hospital', group: 'hospital', value: 'risk_value', kind: 'money', series: 'Wastage value' } },
  { key: 'stockout', label: 'Stockout predictions', blurb: 'Forecast stockout dates, risk and reorder points.',
    chart: { title: 'Medicine lines by risk level', group: 'risk', value: 'count', kind: 'count', series: 'Lines', order: 'risk' } },
  { key: 'redistribution', label: 'Redistribution history', blurb: 'Every transfer proposal and its status.',
    chart: { title: 'Transfers by status', group: 'status', value: 'count', kind: 'count', series: 'Transfers', order: 'status' } },
  { key: 'procurement', label: 'Procurement', blurb: 'Recommended purchases and estimated cost.',
    chart: { title: 'Estimated purchase cost by hospital', group: 'hospital', value: 'cost', kind: 'money', series: 'Estimated cost' } },
]

const MANAGER_OVERRIDES: Record<string, Partial<ReportDef>> = {
  availability: { label: 'Current Stock', chart: { title: 'Medicines with the most units in stock', group: 'medicine', value: 'usable', kind: 'number', series: 'Units in stock' } },
  consumption: { label: 'Medicine Usage' },
  expiry: { label: 'Expiry Report', chart: { title: 'Wastage value at risk by medicine', group: 'medicine', value: 'risk_value', kind: 'money', series: 'Wastage value' } },
  redistribution: { label: 'Transfer Report', blurb: 'Transfers to and from your hospital, with their status.' },
}
const MANAGER_REPORTS: ReportDef[] = REPORTS.filter((r) => r.key in MANAGER_OVERRIDES).map((r) => ({ ...r, ...MANAGER_OVERRIDES[r.key] }))

const STATUS_ORDER = ['PENDING', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'REJECTED']
const LONG_TEXT = new Set(['reason', 'action'])
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

function chartData(rows: Report['rows'], cfg: ChartCfg) {
  const sums = new Map<string, number>()
  for (const r of rows) {
    const name = String(r[cfg.group] ?? '') || 'Not set'
    const add = cfg.value === 'count' ? 1 : Number(r[cfg.value] ?? 0)
    if (!Number.isFinite(add)) continue
    sums.set(name, (sums.get(name) ?? 0) + add)
  }
  let out = [...sums.entries()].map(([name, value]) => ({ name, value: Math.round(value * 100) / 100 }))
  if (cfg.order === 'risk') out = out.sort((a, b) => RISK_ORDER.indexOf(a.name as Risk) - RISK_ORDER.indexOf(b.name as Risk))
  else if (cfg.order === 'status') out = out.sort((a, b) => STATUS_ORDER.indexOf(a.name) - STATUS_ORDER.indexOf(b.name))
  else out = out.sort((a, b) => b.value - a.value).slice(0, 10)
  return out
}

function formatCell(rep: string, col: ReportColumn, v: string | number | null): ReactNode {
  if (v === null || v === '' || v === undefined) return <span className="text-slate-400">-</span>
  if (col.type === 'money') return fmtInr(Number(v))
  if (col.type === 'number') return fmtNum(Number(v), Number.isInteger(Number(v)) ? 0 : 1)
  const s = String(v)
  if ((col.key === 'risk' || col.key === 'priority') && s in RISK_STYLE) return <RiskBadge risk={s as Risk} />
  if (rep === 'redistribution' && col.key === 'status' && s in TRANSFER_STYLE) return <TransferBadge status={s as TransferStatus} />
  if (ISO_DATE.test(s)) return fmtDate(s)
  return s
}

const PERIODS = [7, 14, 30, 60, 90]

export default function ReportsPage() {
  const { isSuper, isManager } = useAuth()
  const reports = isManager ? MANAGER_REPORTS : REPORTS
  const toast = useToast()
  const [sp, setSp] = useSearchParams()
  const type = reports.find((r) => r.key === sp.get('type'))?.key ?? 'availability'
  const def = reports.find((r) => r.key === type)!
  const [hospitalId, setHospitalId] = useState<number | ''>('')
  const [days, setDays] = useState(30)
  const [downloading, setDownloading] = useState(false)

  const hospitals = useQuery(() => (isSuper ? api.hospitals() : Promise.resolve(null)), [isSuper])
  const params = useMemo(() => ({ hospital_id: hospitalId === '' ? undefined : hospitalId, days: type === 'consumption' ? days : undefined }), [hospitalId, days, type])
  const rep = useQuery(() => api.report(type, params), [type, hospitalId, type === 'consumption' ? days : 0])

  const ready = rep.data && rep.data.type === type ? rep.data : null
  const rows = useMemo<Row[]>(() => (ready?.rows ?? []).map((r, i) => ({ ...r, _i: i })), [ready])
  const chart = useMemo(() => (ready ? chartData(ready.rows, def.chart) : []), [ready, def])

  const columns = useMemo<Column<Row>[]>(() => (ready?.columns ?? []).map((c) => ({
    key: c.key,
    header: c.label,
    align: c.type === 'text' ? 'left' : 'right',
    sortValue: (r: Row) => { const v = r[c.key]; return v === null || v === '' || v === undefined ? null : typeof v === 'number' ? v : String(v).toLowerCase() },
    render: (r: Row) => formatCell(type, c, r[c.key]),
    className: LONG_TEXT.has(c.key) ? 'min-w-[280px] max-w-[440px] whitespace-normal text-xs leading-relaxed text-slate-600' : 'whitespace-nowrap',
  })), [ready, type])

  const download = async () => {
    setDownloading(true)
    try {
      await api.downloadReport(type, params)
      toast.success(`${def.label} report downloaded as CSV.`)
    } catch (e) {
      toast.error(errMsg(e))
    } finally { setDownloading(false) }
  }

  const fmtVal = (v: number | string) => (def.chart.kind === 'money' ? fmtInr(Number(v)) : fmtNum(Number(v)))
  const barColor = (name: string) => (def.chart.order === 'risk' && name in RISK_STYLE ? RISK_STYLE[name as Risk].hex : CHART.blue)
  const chartHeight = Math.min(300, 56 + chart.length * 28)

  return (
    <div className="space-y-5">
      <PageHeader title="Reports" description="Choose a report to preview it here, then download it as a CSV file for sharing or record keeping." />

      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        <Card pad={false} className="h-fit overflow-hidden">
          <ul className="grid sm:grid-cols-2 lg:block" role="tablist" aria-label="Reports">
            {reports.map((r) => {
              const active = r.key === type
              return (
                <li key={r.key} className="border-b border-line last:border-b-0">
                  <button role="tab" aria-selected={active} onClick={() => setSp({ type: r.key }, { replace: true })}
                    className={clsx('block w-full border-l-2 px-4 py-3 text-left transition-colors', active ? 'border-brand-600 bg-brand-50' : 'border-transparent hover:bg-surface')}>
                    <span className={clsx('block text-sm font-medium', active ? 'text-brand-700' : 'text-ink')}>{r.label}</span>
                    <span className="mt-0.5 block text-xs text-muted">{r.blurb}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        </Card>

        <div className="min-w-0 space-y-5">
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-ink">{isManager ? def.label : ready?.title ?? def.label}</h2>
                <p className="mt-0.5 text-xs text-muted">{ready?.description ?? def.blurb}</p>
                {ready && <p className="mt-1.5 text-xs text-muted">Generated {fmtDateTime(ready.generated_at)} - data as of {fmtDate(ready.as_of)} - {fmtNum(ready.row_count)} row{ready.row_count === 1 ? '' : 's'}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {isSuper && (
                  <Select aria-label="Hospital" className="w-52" value={hospitalId} onChange={(e) => setHospitalId(e.target.value ? Number(e.target.value) : '')}>
                    <option value="">All hospitals</option>
                    {(hospitals.data?.items ?? []).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                  </Select>
                )}
                {type === 'consumption' && (
                  <Select aria-label="Period" className="w-36" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                    {PERIODS.map((d) => <option key={d} value={d}>Last {d} days</option>)}
                  </Select>
                )}
                <Button icon={<Download className="h-4 w-4" />} loading={downloading} disabled={!ready || ready.row_count === 0} onClick={download} title="Download this report as a CSV file">Download CSV</Button>
              </div>
            </div>
          </Card>

          {rep.error && !ready ? (
            <Card><ErrorState message={rep.error} onRetry={rep.reload} /></Card>
          ) : !ready ? (
            <div className="space-y-5" role="status" aria-label="Loading report"><Skeleton className="h-64 rounded-lg" /><Skeleton className="h-72 rounded-lg" /></div>
          ) : ready.row_count === 0 ? (
            <Card><EmptyState title="No data in this report" description="There is nothing to report for the current selection." /></Card>
          ) : (
            <>
              <Card>
                <CardHeader title={def.chart.title} subtitle={def.chart.order ? undefined : 'Top 10 shown'} />
                <div style={{ height: chartHeight }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={chart} layout="vertical" margin={{ left: 4, right: 16, top: 4, bottom: 4 }}>
                      <CartesianGrid {...gridProps} horizontal={false} vertical />
                      <XAxis type="number" tick={axisStyle} axisLine={axisLine} tickLine={false} tickFormatter={(v) => (def.chart.kind === 'money' ? fmtInr(v, true) : fmtNum(v))} />
                      <YAxis type="category" dataKey="name" width={170} tick={axisStyle} axisLine={axisLine} tickLine={false}
                        tickFormatter={(v: string) => (def.chart.order === 'risk' && v in RISK_STYLE ? RISK_STYLE[v as Risk].label : def.chart.order === 'status' && v in TRANSFER_STYLE ? TRANSFER_STYLE[v as TransferStatus].label : v.length > 26 ? `${v.slice(0, 25)}...` : v)} />
                      <Tooltip cursor={{ fill: '#f5f7fa' }} content={<ChartTooltip valueFormatter={fmtVal} labelFormatter={(l) => (def.chart.order === 'risk' && String(l) in RISK_STYLE ? RISK_STYLE[String(l) as Risk].label : String(l))} />} />
                      <Bar dataKey="value" name={def.chart.series} radius={[0, 3, 3, 0]} maxBarSize={20} isAnimationActive={false}>
                        {chart.map((d) => <Cell key={d.name} fill={barColor(d.name)} />)}
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </Card>

              <Card pad={false}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
                  <h2 className="text-sm font-semibold text-ink">Report preview</h2>
                  <span className="text-xs text-muted">Click a column heading to sort. The CSV contains all {fmtNum(ready.row_count)} rows.</span>
                </div>
                <DataTable<Row> columns={columns} rows={rows} rowKey={(r) => r._i} pageSize={12} empty={{ title: 'No rows' }} />
              </Card>

              <p className="text-xs leading-relaxed text-muted">{ready.disclaimer}</p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
