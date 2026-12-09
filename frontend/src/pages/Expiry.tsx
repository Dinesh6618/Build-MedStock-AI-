import clsx from 'clsx'
import { ArrowRight, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { axisLine, axisStyle, ChartTooltip, gridProps } from '../charts/theme'
import {
  Button, Card, CardHeader, DataTable, Disclosure, ErrorState, FilterBar, Hint, Notice, PageHeader, Pill, ReasonModal, SearchInput, Segmented, Select,
  type Column,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { ExpiryBucket, ExpiryRow } from '../types'
import { CHART, errMsg, fmtDate, fmtInr, fmtNum } from '../utils/format'
import ManagerExpiry from './ManagerExpiry'

type Filter = 'AT_RISK' | 'EXPIRED' | 'WITHIN_7' | 'WITHIN_30' | 'WITHIN_60'

const IN_FILTER: Record<Filter, ExpiryBucket[]> = {
  AT_RISK: ['EXPIRED', 'WITHIN_7', 'WITHIN_30', 'WITHIN_60'],
  EXPIRED: ['EXPIRED'],
  WITHIN_7: ['WITHIN_7'],
  WITHIN_30: ['WITHIN_7', 'WITHIN_30'],
  WITHIN_60: ['WITHIN_7', 'WITHIN_30', 'WITHIN_60'],
}

function Tile({ label, batches, quantity, value, active, onClick, tone, note }: {
  label: string; batches: number; quantity: number; value: number; active: boolean; onClick: () => void; tone?: string; note?: string
}) {
  return (
    <button onClick={onClick} aria-pressed={active} title={note}
      className={clsx('card block w-full p-4 text-left transition-colors', active ? 'border-brand-600 ring-1 ring-brand-600' : 'hover:border-brand-300')}>
      <span className="text-xs font-medium text-muted">{label}</span>
      <span className={clsx('mt-2 block text-2xl font-semibold leading-none tabular-nums', tone ?? 'text-ink')}>{fmtNum(batches)} <span className="text-sm font-normal text-muted">{batches === 1 ? 'batch' : 'batches'}</span></span>
      <span className="mt-1.5 block text-xs text-muted">{fmtNum(quantity)} units - {fmtInr(value, true)}</span>
    </button>
  )
}

function daysLabel(d: number) {
  if (d < 0) return `Expired ${Math.abs(d)} ${Math.abs(d) === 1 ? 'day' : 'days'} ago`
  if (d === 0) return 'Expires today'
  return `${d} ${d === 1 ? 'day' : 'days'}`
}

export default function ExpiryPage() {
  const { isManager } = useAuth()
  return isManager ? <ManagerExpiry /> : <NetworkExpiry />
}

function NetworkExpiry() {
  const { canEditHospital, isHospitalAdmin } = useAuth()
  const toast = useToast()
  const report = useQuery(() => api.expiry(), [])
  const [filter, setFilter] = useState<Filter>('AT_RISK')
  const [q, setQ] = useState('')
  const [hospital, setHospital] = useState('')
  const [category, setCategory] = useState('')
  const [removing, setRemoving] = useState<ExpiryRow | null>(null)
  const [busy, setBusy] = useState(false)

  const data = report.data
  const items = data?.items ?? []
  const hospitals = useMemo(() => [...new Set(items.map((i) => i.hospital_name))].sort(), [items])
  const categories = useMemo(() => [...new Set(items.map((i) => i.category))].sort(), [items])
  const multi = hospitals.length > 1

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase()
    return items.filter((i) =>
      IN_FILTER[filter].includes(i.bucket) &&
      (!hospital || i.hospital_name === hospital) &&
      (!category || i.category === category) &&
      (!term || i.medicine_name.toLowerCase().includes(term) || i.batch_number.toLowerCase().includes(term) || i.hospital_name.toLowerCase().includes(term)))
  }, [items, filter, hospital, category, q])

  const free = (r: ExpiryRow) => Math.max(0, r.quantity - r.reserved)

  const remove = async (reason: string) => {
    if (!removing) return
    setBusy(true)
    try {
      await api.adjustBatch(removing.batch_id, { action: 'WRITE_OFF', quantity: free(removing), reason })
      toast.success(`Removed ${free(removing)} units of ${removing.medicine_name} (batch ${removing.batch_number}) from inventory.`)
      setRemoving(null)
      report.reload()
    } catch (e) {
      toast.error(errMsg(e))
    } finally { setBusy(false) }
  }

  const columns: Column<ExpiryRow>[] = [
    {
      key: 'medicine', header: 'Medicine', sortValue: (r) => r.medicine_name.toLowerCase(),
      render: (r) => (
        <div>
          <p className="font-medium text-ink">{r.medicine_name}</p>
          <p className="text-xs text-muted">{r.medicine_code} - {r.category}</p>
        </div>
      ),
    },
    { key: 'batch', header: 'Batch number', sortValue: (r) => r.batch_number, render: (r) => <span className="font-mono text-[13px]">{r.batch_number}</span> },
    ...(multi ? [{ key: 'hospital', header: 'Hospital', sortValue: (r: ExpiryRow) => r.hospital_name, render: (r: ExpiryRow) => r.hospital_name } as Column<ExpiryRow>] : []),
    {
      key: 'qty', header: 'Available quantity', align: 'right', sortValue: (r) => free(r),
      render: (r) => (
        <div>
          <p>{fmtNum(free(r))}</p>
          {r.reserved > 0 && <p className="text-xs text-muted">{fmtNum(r.reserved)} reserved for transfer</p>}
        </div>
      ),
    },
    { key: 'expiry', header: 'Expiry date', sortValue: (r) => r.expiry_date, render: (r) => fmtDate(r.expiry_date) },
    {
      key: 'days', header: 'Days remaining', sortValue: (r) => r.days_to_expiry,
      render: (r) => (
        <span className={clsx('font-medium', r.days_to_expiry < 0 ? 'text-crit-700' : r.days_to_expiry <= 7 ? 'text-high-700' : r.days_to_expiry <= 30 ? 'text-warn-700' : 'text-ink')}>
          {daysLabel(r.days_to_expiry)}
        </span>
      ),
    },
    {
      key: 'waste', header: <span title="Value of units that are expected to go unused before expiry. For expired batches this is the full value." className="cursor-help underline decoration-slate-300 decoration-dotted underline-offset-4">Estimated wastage value</span>,
      align: 'right', sortValue: (r) => r.at_risk_value,
      render: (r) => (
        <div>
          <p className={r.at_risk_value > 0 ? 'font-medium text-ink' : 'text-muted'}>{fmtInr(r.at_risk_value)}</p>
          {r.at_risk_quantity > 0 && <p className="text-xs text-muted">{fmtNum(r.at_risk_quantity)} units</p>}
        </div>
      ),
    },
    {
      key: 'action', header: 'Suggested action',
      render: (r) => {
        if (r.bucket === 'EXPIRED') {
          return (
            <div className="max-w-sm whitespace-normal space-y-1.5">
              <p className="text-xs text-slate-600"><strong className="font-semibold text-crit-700">Remove from inventory.</strong> Quarantine and dispose per protocol. Do not dispense or transfer.</p>
              {canEditHospital(r.hospital_id) && free(r) > 0 && (
                <Button size="sm" variant="secondary" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setRemoving(r)}>Remove from inventory</Button>
              )}
            </div>
          )
        }
        return (
          <div className="max-w-sm whitespace-normal space-y-1.5">
            <p className="text-xs text-slate-600">{r.action}</p>
            <div className="flex flex-wrap items-center gap-2">
              {r.fefo_rank === 1 && <Pill className="bg-brand-50 text-brand-700">Use first</Pill>}
              {r.redistribution_option && (
                <Link to="/redistribution" className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline">
                  Redistribute {fmtNum(r.redistribution_option.quantity)} to {r.redistribution_option.destination} <ArrowRight className="h-3 w-3" />
                </Link>
              )}
            </div>
          </div>
        )
      },
    },
  ]

  const s = data?.summary
  const beyond = s?.buckets.SAFE
  const waste = s?.financial_wastage
  const fefo = useMemo(() => (data?.fefo_queue ?? []).filter((f) => !hospital || f.hospital_name === hospital), [data, hospital])

  return (
    <div className="space-y-5">
      <PageHeader title={isHospitalAdmin ? 'Expiry Alerts' : 'Expiry Intelligence'}
        description="Watch batches that are close to expiry, use the earliest-expiring stock first, and avoid wastage. Expired stock is never recommended for use or transfer." />

      {report.error && !data ? <Card><ErrorState message={report.error} onRetry={report.reload} /></Card> : (
        <>
          {isHospitalAdmin ? (
            <Segmented label="Expiry window" value={filter} onChange={setFilter} options={[
              { key: 'AT_RISK', label: 'All alerts', count: s ? s.expired.batches + s.within_60.batches : undefined },
              { key: 'EXPIRED', label: 'Expired', count: s?.expired.batches },
              { key: 'WITHIN_7', label: 'Within 7 days', count: s?.within_7.batches },
              { key: 'WITHIN_30', label: 'Within 30 days', count: s?.within_30.batches },
              { key: 'WITHIN_60', label: 'Within 60 days', count: s?.within_60.batches },
            ]} />
          ) : <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <Tile label="All at risk (within 60 days)" active={filter === 'AT_RISK'} onClick={() => setFilter('AT_RISK')}
              batches={s ? s.expired.batches + s.within_60.batches : 0} quantity={s ? s.expired.quantity + s.within_60.quantity : 0} value={s ? s.expired.value + s.within_60.value : 0}
              note="Expired batches plus everything expiring within 60 days" />
            <Tile label="Expired" tone="text-crit-700" active={filter === 'EXPIRED'} onClick={() => setFilter('EXPIRED')}
              batches={s?.expired.batches ?? 0} quantity={s?.expired.quantity ?? 0} value={s?.expired.value ?? 0} />
            <Tile label="Expiring within 7 days" tone="text-high-700" active={filter === 'WITHIN_7'} onClick={() => setFilter('WITHIN_7')}
              batches={s?.within_7.batches ?? 0} quantity={s?.within_7.quantity ?? 0} value={s?.within_7.value ?? 0} />
            <Tile label="Expiring within 30 days" tone="text-warn-700" active={filter === 'WITHIN_30'} onClick={() => setFilter('WITHIN_30')} note="Includes batches expiring within 7 days"
              batches={s?.within_30.batches ?? 0} quantity={s?.within_30.quantity ?? 0} value={s?.within_30.value ?? 0} />
            <Tile label="Expiring within 60 days" active={filter === 'WITHIN_60'} onClick={() => setFilter('WITHIN_60')} note="Includes batches expiring within 30 days"
              batches={s?.within_60.batches ?? 0} quantity={s?.within_60.quantity ?? 0} value={s?.within_60.value ?? 0} />
            <div className="card p-4">
              <span className="flex items-center gap-1.5 text-xs font-medium text-muted">Estimated wastage <Hint text={waste?.note ?? 'Value of stock that is expired or is expected to expire unused.'} /></span>
              <span className="mt-2 block text-2xl font-semibold leading-none tabular-nums text-ink">{waste ? fmtInr(waste.total, true) : '-'}</span>
              <span className="mt-1.5 block text-xs text-muted">{waste ? `${fmtInr(waste.expired_stock_value, true)} expired, ${fmtInr(waste.projected_wastage_value, true)} projected` : ''}</span>
            </div>
          </div>}

          <Card pad={false}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
              <FilterBar>
                <SearchInput value={q} onChange={setQ} placeholder={multi ? 'Search medicine, batch or hospital' : 'Search medicine or batch'} className="w-full sm:w-72" />
                {multi && (
                  <Select value={hospital} onChange={(e) => setHospital(e.target.value)} className="w-full sm:w-56" aria-label="Filter by hospital">
                    <option value="">All hospitals</option>
                    {hospitals.map((h) => <option key={h} value={h}>{h}</option>)}
                  </Select>
                )}
                <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-full sm:w-52" aria-label="Filter by category">
                  <option value="">All categories</option>
                  {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                </Select>
                {(q || hospital || category) && <Button variant="ghost" size="sm" onClick={() => { setQ(''); setHospital(''); setCategory('') }}>Clear filters</Button>}
              </FilterBar>
              {beyond && <p className="text-xs text-muted">{fmtNum(beyond.batches)} other batches ({fmtNum(beyond.quantity)} units) expire in more than 60 days.</p>}
            </div>
            <DataTable columns={columns} rows={rows} rowKey={(r) => r.batch_id} loading={report.loading} pageSize={12}
              initialSort={{ key: 'days', dir: 'asc' }}
              rowClassName={(r) => (r.bucket === 'EXPIRED' ? 'bg-crit-50/40' : undefined)}
              empty={{ title: 'No batches in this group', description: 'Nothing matches the selected expiry window and filters.' }} />
          </Card>

          {!isHospitalAdmin && <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title="Units reaching expiry, by week" subtitle="Weeks 1 and 2 (amber) need action now." />
              <div className="h-52" role="img" aria-label="Bar chart of units reaching expiry each week for the next nine weeks">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data?.timeline ?? []} margin={{ top: 4, right: 8, left: -12, bottom: 0 }}>
                    <CartesianGrid {...gridProps} />
                    <XAxis dataKey="week" tick={axisStyle} axisLine={axisLine} tickLine={false} interval={0} tickFormatter={(w: string) => w.replace('Week ', 'W').replace('This week', 'W1')} />
                    <YAxis tick={axisStyle} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip cursor={{ fill: '#f5f7fa' }} content={<ChartTooltip valueFormatter={(v) => `${fmtNum(Number(v))} units`} />} />
                    <Bar dataKey="quantity" name="Units expiring" radius={[3, 3, 0, 0]} isAnimationActive={false}>
                      {(data?.timeline ?? []).map((t, i) => <Cell key={t.week} fill={i < 2 ? CHART.amber : CHART.blue} />)}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card>
              <CardHeader title="Use-first queue (earliest expiry first)" subtitle="Dispense in this order so older stock is used before it expires." />
              {fefo.length === 0 ? <p className="text-sm text-muted">No medicines have more than one batch in the near-expiry window.</p> : (
                <ul className="scroll-thin max-h-52 space-y-3 overflow-y-auto pr-1">
                  {fefo.map((f) => (
                    <li key={`${f.hospital_name}-${f.medicine_name}`}>
                      <p className="text-sm font-medium text-ink">{f.medicine_name} {multi && <span className="font-normal text-muted">- {f.hospital_name}</span>}</p>
                      <ol className="mt-1 space-y-0.5 text-xs text-slate-600">
                        {f.batches.map((b) => (
                          <li key={b.batch_number} className="flex flex-wrap items-center gap-x-2">
                            <span className="w-4 text-muted">{b.fefo_rank ?? '-'}.</span>
                            <span className="font-mono">{b.batch_number}</span>
                            <span>{fmtNum(b.quantity)} units</span>
                            <span className={b.days_to_expiry < 0 ? 'text-crit-700' : b.days_to_expiry <= 30 ? 'text-warn-700' : 'text-muted'}>
                              {b.days_to_expiry < 0 ? 'expired' : `expires ${fmtDate(b.expiry_date)} (${b.days_to_expiry} d)`}
                            </span>
                          </li>
                        ))}
                      </ol>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>}

          {data && data.rules.length > 0 && (
            <Disclosure title="How expiry is handled">
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-600">{data.rules.map((r) => <li key={r}>{r}</li>)}</ul>
            </Disclosure>
          )}
          <Notice tone="info">Wastage values use each batch's recorded unit price and a forecast of what will be dispensed before expiry. They are estimates from simulated data.</Notice>
        </>
      )}

      <ReasonModal open={!!removing} onClose={() => setRemoving(null)} onSubmit={remove} loading={busy}
        title="Remove expired stock from inventory" confirmLabel="Remove from inventory" label="Reason (recorded in the audit log)"
        message={removing && <>This writes off <strong>{fmtNum(free(removing))} units</strong> of {removing.medicine_name} (batch {removing.batch_number}) at {removing.hospital_name}. The stock record will go down by this amount. This cannot be undone.</>} />
    </div>
  )
}
