import clsx from 'clsx'
import { ArrowDown, ArrowRight, CheckCircle2, ChevronDown, ChevronUp, RefreshCw, RotateCcw, Truck, XCircle } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { MapView, type MapLine, type MapPoint } from '../components/MapView'
import { TransferTable } from '../components/TransferActions'
import {
  Button, Card, CardHeader, DataTable, EmptyState, ErrorState, Field, FilterBar, Hint, Input, Modal, Notice, PageHeader, Pill,
  ReasonModal, RiskBadge, SearchInput, Segmented, Select, Spinner, StatCard, Tabs, type Column,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useDebounced, useQuery, type QueryState } from '../hooks/useApi'
import { api } from '../services/api'
import type { Recommendation, RecommendationList, Risk, SurplusRow, Transfer, TransferStatus } from '../types'
import { RISK_STYLE, errMsg, fmtDate, fmtDays, fmtInr, fmtNum } from '../utils/format'

type TabKey = 'recs' | 'pending' | 'history' | 'surplus'
type Rules = RecommendationList['rules']

const units = (n: number, unit: string) => `${fmtNum(n)} ${unit}${n === 1 ? '' : 's'}`
const TRIGGER_LABEL = { SHORTAGE: 'Prevents a shortage', EXPIRY_PREVENTION: 'Prevents expiry wastage' } as const
const minDaysOnArrival = (r: Recommendation) => (r.allocations.length ? Math.min(...r.allocations.map((a) => a.days_left_on_arrival)) : null)

// ------------------------------------------------------------ rejected (dismissed) recommendations
interface Dismissal { reason: string; at: string }

const readDismissed = (key: string): Record<string, Dismissal> => {
  try { return JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, Dismissal> } catch { return {} }
}

/** Rejecting a recommendation only hides it for this user in this browser. It never changes stock or creates a transfer. */
function useDismissed(userId: number | undefined) {
  const key = `medstock.dismissedRecs.${userId ?? 'anonymous'}`
  const [map, setMap] = useState<Record<string, Dismissal>>(() => readDismissed(key))
  useEffect(() => setMap(readDismissed(key)), [key])
  const save = (next: Record<string, Dismissal>) => { setMap(next); localStorage.setItem(key, JSON.stringify(next)) }
  return {
    map,
    dismiss: (id: string, reason: string) => save({ ...map, [id]: { reason, at: new Date().toISOString() } }),
    restore: (id: string) => { const next = { ...map }; delete next[id]; save(next) },
  }
}

// ------------------------------------------------------------ small building blocks
function Row({ label, value, strong }: { label: ReactNode; value: ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className={clsx('text-right tabular-nums text-ink', strong && 'font-semibold')}>{value}</dd>
    </div>
  )
}

function SidePanel({ heading, name, city, risk, children }: { heading: string; name: string; city: string; risk: Risk; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-md border border-line border-l-[3px] bg-surface/60 p-3" style={{ borderLeftColor: RISK_STYLE[risk].hex }}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-medium text-muted">{heading}</p>
          <p className="truncate text-sm font-semibold text-ink" title={name}>{name}</p>
          <p className="text-xs text-muted">{city}</p>
        </div>
        <RiskBadge risk={risk} />
      </div>
      <dl className="mt-2 divide-y divide-line">{children}</dl>
    </div>
  )
}

function CheckIcon({ passed }: { passed: boolean }) {
  return passed ? <CheckCircle2 className="h-4 w-4 shrink-0 text-ok-500" aria-label="Passed" /> : <XCircle className="h-4 w-4 shrink-0 text-crit-500" aria-label="Failed" />
}

// ------------------------------------------------------------ one recommendation
function RecCard({ rec, dismissal, canApproveSource, onView, onApprove, onReject, onRestore }: {
  rec: Recommendation; dismissal?: Dismissal; canApproveSource: boolean
  onView: () => void; onApprove: () => void; onReject: () => void; onRestore: () => void
}) {
  const [more, setMore] = useState(false)
  const { isHospitalAdmin } = useAuth()
  const hideOnly = !canApproveSource
  const { source: s, destination: d, medicine: m } = rec
  const arrival = minDaysOnArrival(rec)
  const blocked = !rec.all_checks_passed
  return (
    <Card pad={false} className={clsx(dismissal && 'opacity-70')}>
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <RiskBadge risk={rec.priority} label={`${RISK_STYLE[rec.priority].label} priority`} />
        <Pill className="bg-slate-100 text-slate-600">{TRIGGER_LABEL[rec.trigger]}</Pill>
        <p className="min-w-0 truncate text-sm font-semibold text-ink">{m.name}</p>
        <span className="text-xs text-muted">{m.category}</span>
        <span className="ml-auto text-xs text-muted">Value of stock moved <span className="font-medium tabular-nums text-ink">{fmtInr(rec.estimated_value)}</span></span>
      </div>

      <div className="grid items-stretch gap-3 p-4 lg:grid-cols-[1fr_auto_1fr]">
        <SidePanel heading="Has surplus (sends)" name={s.name} city={s.city} risk={s.risk}>
          <Row label="Usable stock" value={units(s.available_quantity, m.unit)} />
          <Row label="Can safely release" value={fmtNum(s.transferable_quantity)} strong />
          <Row label={<>Kept back <Hint text={`Minimum stock ${fmtNum(s.min_stock)} plus safety cover, so the supplier does not run short itself.`} /></>} value={fmtNum(s.retain_level)} />
          <Row label="Stock after transfer" value={<>{fmtNum(s.stock_after_transfer)} <span className="text-xs text-muted">({fmtDays(s.days_cover_after)} cover)</span></>} />
        </SidePanel>

        <div className="flex items-center justify-center gap-3 lg:flex-col lg:gap-1.5 lg:px-1">
          <ArrowRight className="hidden h-5 w-5 text-slate-400 lg:block" />
          <ArrowDown className="h-5 w-5 text-slate-400 lg:hidden" />
          <div className="text-center">
            <p className="text-[11px] text-muted">Suggested transfer</p>
            <p className="rounded-md bg-navy-900 px-3 py-1 text-sm font-semibold tabular-nums text-white">{units(rec.suggested_quantity, m.unit)}</p>
            <p className="mt-1 text-xs tabular-nums text-muted">{fmtNum(rec.distance_km, 1)} km, ~{fmtNum(rec.eta_hours, 1)} h</p>
          </div>
        </div>

        <SidePanel heading="Needs medicine (receives)" name={d.name} city={d.city} risk={d.risk}>
          <Row label="Usable stock" value={units(d.available_quantity, m.unit)} />
          <Row label="Runs out in" value={d.days_to_stockout === null ? '-' : <>{fmtDays(d.days_to_stockout)} <span className="text-xs text-muted">({fmtDate(d.stockout_date)})</span></>} />
          <Row label="Quantity needed" value={fmtNum(d.required_quantity)} strong />
          <Row label="Cover after transfer" value={fmtDays(d.days_cover_after)} />
        </SidePanel>
      </div>

      {isHospitalAdmin ? (
        // The full reasoning and each check are one click away under "View recommendation".
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2.5 text-xs text-slate-600">
          <span className="flex items-center gap-1.5"><CheckIcon passed={rec.all_checks_passed} />{rec.all_checks_passed ? `All ${rec.checks.length} safety checks passed` : 'A safety check failed'}</span>
          <span>Earliest expiry: {fmtDate(rec.earliest_expiry)}</span>
        </p>
      ) : <div className="space-y-2.5 border-t border-line px-4 py-3">
        <div className="text-sm text-slate-700">
          <p className={clsx('leading-relaxed', !more && 'line-clamp-2')}><span className="font-medium text-ink">Why: </span>{rec.reason}</p>
          <button onClick={() => setMore(!more)} className="mt-0.5 inline-flex items-center gap-0.5 text-xs font-medium text-brand-700 hover:underline">
            {more ? <>Show less <ChevronUp className="h-3 w-3" /></> : <>Show more <ChevronDown className="h-3 w-3" /></>}
          </button>
        </div>
        <p className="text-sm text-slate-700">
          <span className="font-medium text-ink">Earliest expiry: </span>{fmtDate(rec.earliest_expiry)}
          {arrival !== null && <span className="text-muted"> ({fmtNum(arrival)} days of shelf life left on arrival)</span>}
        </p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label="Safety checks">
          {rec.checks.map((c) => (
            <li key={c.name} title={c.detail} className="flex items-center gap-1.5 text-xs text-slate-600"><CheckIcon passed={c.passed} />{c.name}</li>
          ))}
        </ul>
      </div>}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-surface/60 px-4 py-2.5">
        {dismissal
          ? <p className="min-w-0 text-xs text-muted">{hideOnly ? 'Hidden' : 'Rejected'} by you on {fmtDate(dismissal.at)}: <span className="text-slate-700">{dismissal.reason}</span></p>
          : <p className="text-xs text-muted">{canApproveSource ? 'You can approve this for the supplying hospital.' : `Needs approval by the administrator of ${s.name}.`}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onView}>View recommendation</Button>
          {dismissal
            ? <Button variant="secondary" size="sm" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={onRestore}>Restore</Button>
            : <>
              <Button variant="secondary" size="sm" className="text-crit-700 hover:bg-crit-50" onClick={onReject}
                title="Hide this recommendation for you. No transfer is created and no stock changes.">{hideOnly ? 'Hide' : 'Reject'}</Button>
              <Button variant="success" size="sm" icon={<Truck className="h-3.5 w-3.5" />} disabled={blocked} onClick={onApprove}
                title={blocked ? 'A safety check failed, so this transfer cannot be approved. Open the recommendation to see which one.'
                  : canApproveSource ? 'Review and approve this transfer' : 'Review and send this transfer for approval'}>
                {canApproveSource ? 'Approve transfer' : 'Request transfer'}
              </Button></>}
        </div>
      </div>
    </Card>
  )
}

// ------------------------------------------------------------ "View recommendation" modal
function RecDetailModal({ rec, rules, dismissed, canApproveSource, onClose, onApprove, onReject }: {
  rec: Recommendation; rules?: Rules; dismissed: boolean; canApproveSource: boolean
  onClose: () => void; onApprove: () => void; onReject: () => void
}) {
  const { source: s, destination: d, medicine: m } = rec
  const points: MapPoint[] = [
    { id: 'src', name: s.name, lat: s.lat, lng: s.lng, color: '#183153', label: `${s.name} (sends)`, popup: <div><strong>{s.name}</strong><br />Can release {units(s.transferable_quantity, m.unit)}</div> },
    { id: 'dst', name: d.name, lat: d.lat, lng: d.lng, color: RISK_STYLE[d.risk].hex, label: `${d.name} (needs medicine)`, popup: <div><strong>{d.name}</strong><br />Needs {units(d.required_quantity, m.unit)}</div> },
  ]
  const lines: MapLine[] = [{ id: 'route', from: [s.lat, s.lng], to: [d.lat, d.lng], label: `${fmtNum(rec.distance_km, 1)} km` }]
  const committed = s.available_quantity - s.retain_level - s.transferable_quantity
  const lowest = Math.min(d.required_quantity, s.transferable_quantity)
  const blocked = !rec.all_checks_passed

  return (
    <Modal open onClose={onClose} size="xl" title={`${m.name}: ${s.name} to ${d.name}`}
      subtitle={<>{TRIGGER_LABEL[rec.trigger]} - {RISK_STYLE[rec.priority].label} priority</>}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Close</Button>
        {!dismissed && <>
          <Button variant="secondary" className="text-crit-700 hover:bg-crit-50" onClick={onReject}>{canApproveSource ? 'Reject' : 'Hide'}</Button>
          <Button variant="success" disabled={blocked} onClick={onApprove}
            title={blocked ? 'A safety check failed, so this transfer cannot be approved.' : undefined}>{canApproveSource ? 'Approve transfer' : 'Request transfer'}</Button></>}
      </>}>
      <div className="grid gap-5 lg:grid-cols-2">
        <div>
          <MapView points={points} lines={lines} height={280} />
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-navy-900" />Source (sends)</span>
            <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: RISK_STYLE[d.risk].hex }} />Destination (colour shows its risk)</span>
            <span>{fmtNum(rec.distance_km, 1)} km, ~{fmtNum(rec.eta_hours, 1)} h</span>
          </div>
        </div>

        <div>
          <h3 className="mb-2 text-sm font-semibold text-ink">How the quantity was worked out</h3>
          <dl className="divide-y divide-line rounded-md border border-line px-3 text-sm">
            <Row label={`Needed at ${d.name}`} value={units(d.required_quantity, m.unit)} />
            <Row label={`Usable stock at ${s.name}`} value={fmtNum(s.available_quantity)} />
            <Row label={<>Kept back for its own patients <Hint text={`Minimum stock ${fmtNum(s.min_stock)} plus ${rules?.safety_days ?? 3} days of forecast demand and safety stock.`} /></>} value={`- ${fmtNum(s.retain_level)}`} />
            {committed > 0 && <Row label="Already committed to other open transfers" value={`- ${fmtNum(committed)}`} />}
            <Row label="Can safely release" value={fmtNum(s.transferable_quantity)} />
            <Row label={<>Suggested quantity <Hint text="The lower of 'needed' and 'can release', limited to batches that pass the shelf-life rule." /></>}
              value={<>{units(rec.suggested_quantity, m.unit)}{rec.suggested_quantity < lowest && <span className="block text-xs font-normal text-muted">limited by batch shelf life</span>}</>} strong />
          </dl>
          <p className="mt-2 text-xs text-muted">Min(needed {fmtNum(d.required_quantity)}, can release {fmtNum(s.transferable_quantity)}) = {fmtNum(lowest)}. After the transfer {s.name} keeps {fmtNum(s.stock_after_transfer)} ({fmtDays(s.days_cover_after)} of cover) and {d.name} has {fmtDays(d.days_cover_after)} of cover.</p>
        </div>
      </div>

      <div className="mt-5">
        <h3 className="mb-2 text-sm font-semibold text-ink">Batches to move (earliest expiry first)</h3>
        <div className="scroll-thin overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-max">
            <thead><tr>
              <th className="th">Batch number</th><th className="th text-right">Quantity</th><th className="th">Expiry date</th>
              <th className="th text-right">Days to expiry</th><th className="th text-right">Days left on arrival</th><th className="th">Shelf-life rule</th><th className="th text-right">Value</th>
            </tr></thead>
            <tbody>
              {rec.allocations.map((a) => (
                <tr key={a.batch_id}>
                  <td className="td font-medium">{a.batch_number}</td>
                  <td className="td text-right tabular-nums">{fmtNum(a.quantity)}</td>
                  <td className="td">{fmtDate(a.expiry_date)}</td>
                  <td className="td text-right tabular-nums">{fmtNum(a.days_to_expiry)}</td>
                  <td className="td text-right tabular-nums">{fmtNum(a.days_left_on_arrival)}</td>
                  <td className="td capitalize">{a.rule}</td>
                  <td className="td text-right tabular-nums">{fmtInr(a.quantity * a.unit_price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="mt-5 grid gap-5 lg:grid-cols-2">
        <div>
          <h3 className="mb-2 text-sm font-semibold text-ink">Safety checks</h3>
          <ul className="space-y-2">
            {rec.checks.map((c) => (
              <li key={c.name} className="flex gap-2 text-sm">
                <span className="mt-0.5"><CheckIcon passed={c.passed} /></span>
                <span><span className="font-medium text-ink">{c.name}</span><span className="block text-slate-600">{c.detail}</span></span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold text-ink">Why this is recommended</h3>
          <p className="text-sm leading-relaxed text-slate-700">{rec.reason}</p>
          {rules && (
            <p className="mt-3 rounded-md bg-surface px-3 py-2 text-xs leading-relaxed text-muted">
              Rules applied: up to {fmtNum(rules.max_distance_km)} km, at least {fmtNum(rules.min_shelf_life_days)} days of shelf life on arrival (shorter is allowed only if the destination can use it before expiry), {fmtNum(rules.safety_days)} days of safety cover kept at the source, average speed {fmtNum(rules.speed_kmph)} km/h. {rules.note}
            </p>
          )}
        </div>
      </div>
      {blocked && <Notice tone="danger" className="mt-4">One or more safety checks failed, so this recommendation cannot be approved as it stands.</Notice>}
    </Modal>
  )
}

// ------------------------------------------------------------ confirmation screen before approving
interface Outcome { tone: 'ok' | 'warn'; message: string; transferId: number; reference: string }

function ApproveRecModal({ rec, canApproveSource, onClose, onDone }: {
  rec: Recommendation; canApproveSource: boolean; onClose: () => void; onDone: (o: Outcome) => void
}) {
  const toast = useToast()
  const { source: s, destination: d, medicine: m } = rec
  const max = Math.max(1, Math.min(s.transferable_quantity, d.required_quantity))
  const [qty, setQty] = useState(String(Math.min(rec.suggested_quantity, max)))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const n = Number(qty)
  const qtyError = !qty.trim() || !Number.isInteger(n) || n < 1 ? 'Enter a whole number of at least 1.'
    : n > max ? `The most that can be moved is ${fmtNum(max)} (the lower of what ${d.name} needs and what ${s.name} can release).` : ''

  const confirm = async () => {
    if (qtyError) return
    setBusy(true); setError('')
    let created: Transfer
    try {
      created = await api.createTransfer({
        source_hospital_id: s.id, destination_hospital_id: d.id, medicine_id: m.id, quantity: n,
        origin: 'AI_RECOMMENDATION', recommendation_id: rec.id,
      })
    } catch (e) {
      setError(errMsg(e)); toast.error(errMsg(e)); setBusy(false)
      return
    }
    if (!canApproveSource) {
      const message = `Transfer ${created.reference} requested. It is waiting for approval by ${s.name}.`
      toast.success(message)
      onDone({ tone: 'ok', message, transferId: created.id, reference: created.reference })
      return
    }
    try {
      await api.approveTransfer(created.id, '')
      const message = `Transfer ${created.reference} approved. ${units(n, m.unit)} of ${m.name} are reserved at ${s.name}; nothing moves until it is dispatched and received.`
      toast.success(`${created.reference} approved. Stock is reserved at ${s.name}.`)
      onDone({ tone: 'ok', message, transferId: created.id, reference: created.reference })
    } catch (e) {
      const message = `Transfer ${created.reference} was created but could not be approved: ${errMsg(e)} It is listed under Pending approvals.`
      toast.error(message)
      onDone({ tone: 'warn', message, transferId: created.id, reference: created.reference })
    }
  }

  return (
    <Modal open onClose={() => { if (!busy) onClose() }} size="md"
      title={canApproveSource ? 'Confirm transfer approval' : 'Confirm transfer request'}
      subtitle="Nothing changes until you confirm on this screen"
      footer={<>
        <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="success" loading={busy} disabled={!!qtyError} onClick={confirm}>{canApproveSource ? 'Approve transfer' : 'Send transfer request'}</Button>
      </>}>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        <div className="sm:col-span-2"><dt className="text-xs text-muted">Medicine</dt><dd className="font-medium text-ink">{m.name} <span className="font-normal text-muted">({m.code})</span></dd></div>
        <div><dt className="text-xs text-muted">From (supplier)</dt><dd className="text-ink">{s.name}</dd></div>
        <div><dt className="text-xs text-muted">To (needs medicine)</dt><dd className="text-ink">{d.name} <RiskBadge risk={d.risk} /></dd></div>
        <div><dt className="text-xs text-muted">Earliest expiry</dt><dd className="text-ink">{fmtDate(rec.earliest_expiry)}</dd></div>
        <div><dt className="text-xs text-muted">Distance and travel time</dt><dd className="text-ink">{fmtNum(rec.distance_km, 1)} km, ~{fmtNum(rec.eta_hours, 1)} h</dd></div>
      </dl>

      <Field className="mt-4" label={`Quantity to transfer (${m.unit}s)`} error={qtyError}
        hint={`Suggested ${fmtNum(rec.suggested_quantity)}. Maximum ${fmtNum(max)}.`}>
        <Input type="number" inputMode="numeric" min={1} max={max} step={1} value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
      </Field>
      {!qtyError && n > rec.suggested_quantity && (
        <Notice tone="warn" className="mt-3">This is more than the suggested quantity. Batch shelf-life and minimum-stock rules are checked again by the server and may refuse it.</Notice>
      )}

      <div className="mt-4 space-y-2 rounded-md bg-surface px-3.5 py-3 text-sm leading-relaxed text-slate-700">
        <p className="font-medium text-ink">What happens next</p>
        <ul className="list-disc space-y-1 pl-5">
          {canApproveSource && <li>Stock is reserved at {s.name} now and only moves when the transfer is dispatched and received.</li>}
          {canApproveSource
            ? <li>You are approving on behalf of {s.name}. The transfer is created and approved in this one step.</li>
            : <li>You cannot approve for {s.name}. This sends a request to its administrator, and nothing is reserved until they approve.</li>}
          {canApproveSource
            ? <li>You can still reject it later from Transfer Management before it is dispatched.</li>
            : <li>After approval, stock only moves when it is sent and then received.</li>}
        </ul>
      </div>
      {error && <Notice tone="danger" className="mt-3" title="The server did not accept this transfer">{error}</Notice>}
    </Modal>
  )
}

// ------------------------------------------------------------ Recommendations tab
type PrioFilter = 'ALL' | Risk
type TriggerFilter = 'ALL' | Recommendation['trigger']

function RecommendationsTab({ query, dismissed, onOutcome }: {
  query: QueryState<RecommendationList>
  dismissed: ReturnType<typeof useDismissed>
  onOutcome: (o: Outcome) => void
}) {
  const { canApprove, isHospitalAdmin } = useAuth()
  const toast = useToast()
  const [prio, setPrio] = useState<PrioFilter>('ALL')
  const [trigger, setTrigger] = useState<TriggerFilter>('ALL')
  const [search, setSearch] = useState('')
  const [showRejected, setShowRejected] = useState(false)
  const [viewing, setViewing] = useState<Recommendation | null>(null)
  const [approving, setApproving] = useState<Recommendation | null>(null)
  const [rejecting, setRejecting] = useState<Recommendation | null>(null)
  const dq = useDebounced(search.trim().toLowerCase(), 200)
  const PAGE = 5
  const [limit, setLimit] = useState(PAGE)
  useEffect(() => setLimit(PAGE), [prio, trigger, dq, showRejected])

  const hiding = !!rejecting && !canApprove(rejecting.source.id)
  const all = query.data?.items ?? []
  const active = useMemo(() => all.filter((r) => !dismissed.map[r.id]), [all, dismissed.map])
  const rejectedCount = all.length - active.length
  const pool = showRejected ? all : active
  const visible = useMemo(() => pool.filter((r) => {
    if (prio !== 'ALL' && r.priority !== prio) return false
    if (trigger !== 'ALL' && r.trigger !== trigger) return false
    if (dq && !`${r.medicine.name} ${r.medicine.code} ${r.source.name} ${r.destination.name}`.toLowerCase().includes(dq)) return false
    return true
  }), [pool, prio, trigger, dq])

  if (query.error && !query.data) return <Card pad={false}><ErrorState message={query.error} onRetry={query.reload} /></Card>
  if (!query.data) return <Card pad={false}><Spinner label="Working out safe transfers from current stock and forecasts..." /></Card>

  const sum = {
    total: active.length, critical: active.filter((r) => r.priority === 'CRITICAL').length,
    units: active.reduce((a, r) => a + r.suggested_quantity, 0), value: active.reduce((a, r) => a + r.estimated_value, 0),
    shortage: active.filter((r) => r.trigger === 'SHORTAGE').length, expiry: active.filter((r) => r.trigger === 'EXPIRY_PREVENTION').length,
  }
  const prioOptions: { key: PrioFilter; label: string; count: number }[] = [
    { key: 'ALL', label: 'All', count: pool.length },
    ...(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as Risk[]).map((k) => ({ key: k as PrioFilter, label: RISK_STYLE[k].label, count: pool.filter((r) => r.priority === k).length })),
  ]

  return (
    <div className="space-y-4">
      {!isHospitalAdmin && <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Recommendations" value={fmtNum(sum.total)} icon={Truck} tone="navy" hint={`${sum.shortage} shortage, ${sum.expiry} expiry`} />
        <StatCard label="Critical priority" value={fmtNum(sum.critical)} icon={Truck} tone="red" hint="Stockout expected within days" />
        <StatCard label="Units to move" value={fmtNum(sum.units)} icon={Truck} tone="blue" hint="If every suggestion is approved" />
        <StatCard label="Stock value moved" value={fmtInr(sum.value, true)} icon={Truck} tone="green" hint="At each batch's unit price" />
      </div>}

      <Card pad={false}>
        <div className="border-b border-line p-3">
          <FilterBar>
            <Segmented label="Filter by priority" options={prioOptions} value={prio} onChange={setPrio} />
            <Select className="w-auto" aria-label="Filter by reason" value={trigger} onChange={(e) => setTrigger(e.target.value as TriggerFilter)}>
              <option value="ALL">All reasons</option>
              <option value="SHORTAGE">Prevents a shortage</option>
              <option value="EXPIRY_PREVENTION">Prevents expiry wastage</option>
            </Select>
            <SearchInput className="w-full sm:w-64" value={search} onChange={setSearch} placeholder="Search medicine or hospital" />
            {rejectedCount > 0 && (
              <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-slate-600">
                <input type="checkbox" checked={showRejected} onChange={(e) => setShowRejected(e.target.checked)} className="h-4 w-4 rounded border-line-strong accent-brand-600" />
                Show rejected ({rejectedCount})
                <Hint text="Rejecting a recommendation only hides it for you in this browser. It does not create a transfer or change any stock. You can restore it at any time." />
              </label>
            )}
          </FilterBar>
        </div>
      </Card>

      {visible.length === 0
        ? <Card pad={false}><EmptyState title={all.length === 0 ? 'No transfers are needed right now' : 'No recommendations match these filters'}
          description={all.length === 0 ? 'No hospital is short of a medicine that another can safely spare. Check again after stock or consumption changes.' : active.length === 0 && rejectedCount > 0 ? 'You have rejected every recommendation. Tick "Show rejected" to review or restore them.' : 'Try another priority, reason or search.'} /></Card>
        : <div className="space-y-4">
          {visible.slice(0, limit).map((r) => (
            <RecCard key={r.id} rec={r} dismissal={dismissed.map[r.id]} canApproveSource={canApprove(r.source.id)}
              onView={() => setViewing(r)} onApprove={() => setApproving(r)} onReject={() => setRejecting(r)}
              onRestore={() => { dismissed.restore(r.id); toast.info('Recommendation restored.') }} />
          ))}
          {visible.length > limit && (
            <div className="flex flex-col items-center gap-1 py-1">
              <Button variant="secondary" icon={<ChevronDown className="h-4 w-4" />} onClick={() => setLimit(limit + PAGE)}>
                Show {Math.min(PAGE, visible.length - limit)} more recommendations
              </Button>
              <span className="text-xs text-muted">Showing {limit} of {visible.length}, most urgent first</span>
            </div>
          )}
        </div>}

      {viewing && (
        <RecDetailModal rec={viewing} rules={query.data.rules} dismissed={!!dismissed.map[viewing.id]} canApproveSource={canApprove(viewing.source.id)}
          onClose={() => setViewing(null)}
          onApprove={() => { setApproving(viewing); setViewing(null) }} onReject={() => { setRejecting(viewing); setViewing(null) }} />
      )}
      {approving && (
        <ApproveRecModal key={approving.id} rec={approving} canApproveSource={canApprove(approving.source.id)} onClose={() => setApproving(null)}
          onDone={(o) => { setApproving(null); onOutcome(o) }} />
      )}
      <ReasonModal open={!!rejecting} onClose={() => setRejecting(null)} title={hiding ? 'Hide this suggestion' : 'Reject this recommendation'} confirmLabel={hiding ? 'Hide suggestion' : 'Reject recommendation'}
        label={hiding ? 'Why are you hiding it?' : 'Why are you rejecting it?'}
        message={rejecting && <>
          <p className="font-medium text-ink">{rejecting.medicine.name}: {rejecting.source.name} to {rejecting.destination.name}</p>
          <p className="mt-1.5">This hides the recommendation for you only. No transfer is created and no stock changes. You can restore it later.</p></>}
        onSubmit={(reason) => {
          if (!rejecting) return
          dismissed.dismiss(rejecting.id, reason)
          toast.success(hiding ? 'Suggestion hidden from your list.' : 'Recommendation rejected. It is hidden from your list.')
          setRejecting(null)
        }} />
    </div>
  )
}

// ------------------------------------------------------------ Pending approvals / history tabs
function PendingTab({ rows, loading, error, onChanged }: { rows: Transfer[]; loading: boolean; error: string | null; onChanged: () => void }) {
  return (
    <div className="space-y-4">
      <Notice tone="info">
        Transfers wait here until the administrator of the supplying hospital approves them. Approving reserves the stock but does not move it.
      </Notice>
      <Card pad={false}>
        {error && !rows.length
          ? <ErrorState message={error} onRetry={onChanged} />
          : <TransferTable rows={rows} loading={loading} onChanged={onChanged}
            empty={{ title: 'No transfers are waiting for approval', description: 'Approve or request a transfer from the Recommendations tab and it will appear here.' }} />}
      </Card>
    </div>
  )
}

function HistoryTab({ rows, loading, error, onRetry }: { rows: Transfer[]; loading: boolean; error: string | null; onRetry: () => void }) {
  const nav = useNavigate()
  const [status, setStatus] = useState<'ALL' | TransferStatus>('ALL')
  const [search, setSearch] = useState('')
  const dq = search.trim().toLowerCase()
  const keys: TransferStatus[] = ['PENDING', 'APPROVED', 'DISPATCHED', 'RECEIVED', 'REJECTED']
  const filtered = rows.filter((t) => (status === 'ALL' || t.status === status)
    && (!dq || `${t.reference} ${t.medicine.name} ${t.source.name} ${t.destination.name}`.toLowerCase().includes(dq)))
  const options = [{ key: 'ALL' as const, label: 'All', count: rows.length },
    ...keys.map((k) => ({ key: k, label: k.charAt(0) + k.slice(1).toLowerCase(), count: rows.filter((t) => t.status === k).length }))]
  return (
    <Card pad={false}>
      <div className="border-b border-line p-3">
        <FilterBar>
          <Segmented label="Filter by status" options={options} value={status} onChange={setStatus} />
          <SearchInput className="w-full sm:w-64" value={search} onChange={setSearch} placeholder="Search by ID, medicine or hospital" />
          <Button className="ml-auto" variant="secondary" size="sm" onClick={() => nav('/transfers')}>Open Transfer Management</Button>
        </FilterBar>
      </div>
      {error && !rows.length
        ? <ErrorState message={error} onRetry={onRetry} />
        : <TransferTable rows={filtered} loading={loading} onChanged={onRetry} withActions={false}
          empty={{ title: 'No transfers found', description: rows.length ? 'Try another status or clear the search.' : 'Transfers appear here once a redistribution is proposed.' }} />}
    </Card>
  )
}

// ------------------------------------------------------------ Surplus tab
function SurplusTab() {
  const { isHospitalAdmin } = useAuth()
  const q = useQuery(() => api.surplus(), [])
  const [search, setSearch] = useState('')
  const [hospital, setHospital] = useState('')
  const [needed, setNeeded] = useState(false)
  const rows = q.data?.items ?? []
  const hospitals = useMemo(() => Array.from(new Set(rows.map((r) => r.hospital_name))).sort(), [rows])
  const dq = search.trim().toLowerCase()
  const filtered = rows.filter((r) => (!hospital || r.hospital_name === hospital) && (!needed || r.hospitals_in_need_nearby > 0)
    && (!dq || `${r.medicine_name} ${r.medicine_code} ${r.hospital_name}`.toLowerCase().includes(dq)))

  const columns: Column<SurplusRow>[] = [
    { key: 'hospital', header: 'Hospital', sortValue: (r) => r.hospital_name, render: (r) => <div><p className="text-ink">{r.hospital_name}</p><p className="text-xs text-muted">{r.hospital_city}</p></div> },
    { key: 'medicine', header: 'Medicine', sortValue: (r) => r.medicine_name, render: (r) => <div><p className="text-ink">{r.medicine_name}</p><p className="text-xs text-muted">{r.medicine_code}</p></div> },
    { key: 'stock', header: 'Usable stock', align: 'right', sortValue: (r) => r.usable_stock, render: (r) => fmtNum(r.usable_stock) },
    { key: 'cover', header: 'Days of cover', align: 'right', sortValue: (r) => r.days_cover, render: (r) => fmtDays(r.days_cover) },
    { key: 'retain', header: <span className="inline-flex items-center gap-1">Kept back <Hint text="Minimum stock plus safety cover. This part is never offered for transfer." /></span>, align: 'right', sortValue: (r) => r.retain_level, render: (r) => fmtNum(r.retain_level) },
    { key: 'transferable', header: 'Can release', align: 'right', sortValue: (r) => r.transferable_quantity, render: (r) => <span className="font-semibold">{fmtNum(r.transferable_quantity)}</span> },
    { key: 'need', header: 'Needed nearby', sortValue: (r) => r.hospitals_in_need_nearby, render: (r) => (r.hospitals_in_need_nearby ? `${r.hospitals_in_need_nearby} hospital${r.hospitals_in_need_nearby === 1 ? '' : 's'}` : <span className="text-muted">None</span>) },
    { key: 'expiry', header: 'Nearest expiry', sortValue: (r) => r.nearest_expiry, render: (r) => fmtDate(r.nearest_expiry) },
    { key: 'value', header: 'Value', align: 'right', sortValue: (r) => r.estimated_value, render: (r) => fmtInr(r.estimated_value) },
    { key: 'flag', header: 'Note', render: (r) => (r.overstock ? <Pill className="bg-brand-50 text-brand-700">Overstock</Pill> : null) },
  ]

  return (
    <Card pad={false}>
      <div className="border-b border-line p-3">
        <FilterBar>
          <SearchInput className="w-full sm:w-64" value={search} onChange={setSearch} placeholder="Search medicine or hospital" />
          {hospitals.length > 1 && (
            <Select className="w-auto" aria-label="Filter by hospital" value={hospital} onChange={(e) => setHospital(e.target.value)}>
              <option value="">All hospitals</option>
              {hospitals.map((h) => <option key={h} value={h}>{h}</option>)}
            </Select>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={needed} onChange={(e) => setNeeded(e.target.checked)} className="h-4 w-4 rounded border-line-strong accent-brand-600" />
            Only stock a nearby hospital needs
          </label>
          <span className="ml-auto text-xs text-muted">Hospital users see their own surplus; partner supply appears inside recommendations.</span>
        </FilterBar>
      </div>
      {q.error && !q.data
        ? <ErrorState message={q.error} onRetry={q.reload} />
        : <DataTable columns={isHospitalAdmin ? columns.filter((c) => c.key !== 'hospital' && c.key !== 'value') : columns} rows={filtered} rowKey={(r) => `${r.hospital_id}-${r.medicine_id}`} loading={q.loading} pageSize={12}
          initialSort={{ key: 'transferable', dir: 'desc' }} empty={{ title: 'No surplus stock found', description: 'No stock is above the level each hospital must keep back.' }} />}
    </Card>
  )
}

// ------------------------------------------------------------ page
const TAB_KEYS: TabKey[] = ['recs', 'pending', 'history', 'surplus']

export default function Redistribution() {
  const { isManager } = useAuth()
  return isManager ? <ManagerRedistribution /> : <RedistributionTabs />
}

/** Inventory Manager: one plain table of suggestions, with "Request transfer" and "Hide suggestion". */
function ManagerRedistribution() {
  const { user } = useAuth()
  const toast = useToast()
  const recs = useQuery(() => api.recommendations(), [])
  const dismissed = useDismissed(user?.id)
  const [view, setView] = useState<'need' | 'share'>('need')
  const [showHidden, setShowHidden] = useState(false)
  const [requesting, setRequesting] = useState<Recommendation | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const all = recs.data?.items ?? []
  const own = user?.hospital_id
  const groups = { need: all.filter((r) => r.destination.id === own), share: all.filter((r) => r.source.id === own) }
  const open = (list: Recommendation[]) => list.filter((r) => !dismissed.map[r.id]).length
  const hidden = groups[view].filter((r) => dismissed.map[r.id]).length
  const rows = groups[view].filter((r) => showHidden || !dismissed.map[r.id])
  const other = (r: Recommendation) => (view === 'need' ? r.source : r.destination)

  const columns: Column<Recommendation>[] = [
    { key: 'hospital', header: 'Hospital name', sortValue: (r) => other(r).name, render: (r) => <div><p className="font-medium text-ink">{other(r).name}</p><p className="text-xs text-muted">{fmtNum(r.distance_km, 1)} km away</p></div> },
    { key: 'medicine', header: 'Medicine name', sortValue: (r) => r.medicine.name, render: (r) => <div><p className="text-ink">{r.medicine.name}</p><p className="text-xs text-muted">{TRIGGER_LABEL[r.trigger]}</p></div> },
    { key: 'qty', header: view === 'need' ? 'Available transfer quantity' : 'Quantity we can send', align: 'right', sortValue: (r) => r.suggested_quantity, render: (r) => <span className="font-semibold tabular-nums">{units(r.suggested_quantity, r.medicine.unit)}</span> },
    { key: 'expiry', header: 'Expiry date', sortValue: (r) => r.earliest_expiry, render: (r) => <span className="whitespace-nowrap">{fmtDate(r.earliest_expiry)}</span> },
    { key: 'priority', header: 'Priority', sortValue: (r) => ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'SAFE'].indexOf(r.priority), render: (r) => <RiskBadge risk={r.priority} /> },
    {
      key: 'act', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (r) => (dismissed.map[r.id]
        ? <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3.5 w-3.5" />} onClick={() => dismissed.restore(r.id)}>Show again</Button>
        : <div className="flex justify-end gap-1.5">
          <Button size="sm" variant="secondary" title="Only removes it from your screen. Nothing is rejected."
            onClick={() => { dismissed.dismiss(r.id, 'Hidden'); toast.info('Suggestion hidden from your screen. No transfer was rejected.') }}>Hide suggestion</Button>
          <Button size="sm" icon={<Truck className="h-3.5 w-3.5" />} disabled={!r.all_checks_passed} title={r.all_checks_passed ? undefined : 'A safety check failed for this suggestion.'}
            onClick={() => setRequesting(r)}>Request transfer</Button>
        </div>),
    },
  ]

  return (
    <div className="space-y-4">
      <PageHeader title="Smart Redistribution" description="Hospitals with spare medicine you need, and hospitals that need medicine you can spare. A request moves no stock until it is approved, sent and received." />
      {outcome && (
        <Notice tone={outcome.tone}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{outcome.message}</span>
            <span className="flex items-center gap-3 text-sm font-medium">
              <Link to={`/transfers/${outcome.transferId}`} className="text-brand-700 underline">View {outcome.reference}</Link>
              <button onClick={() => setOutcome(null)} className="text-muted hover:text-ink">Dismiss</button>
            </span>
          </div>
        </Notice>
      )}
      <Tabs<'need' | 'share'> value={view} onChange={setView} tabs={[
        { key: 'need', label: 'Available to us', count: recs.data ? open(groups.need) : undefined },
        { key: 'share', label: 'Others need ours', count: recs.data ? open(groups.share) : undefined },
      ]} />
      <Card pad={false}>
        {hidden > 0 && (
          <label className="flex cursor-pointer items-center justify-end gap-2 border-b border-line p-3 text-sm text-slate-600">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} className="h-4 w-4 rounded border-line-strong accent-brand-600" />
            Show hidden ({hidden})
          </label>
        )}
        {recs.error && !recs.data ? <ErrorState message={recs.error} onRetry={recs.reload} /> : (
          <DataTable key={view} columns={columns} rows={rows} rowKey={(r) => r.id} loading={recs.loading} pageSize={10} initialSort={{ key: 'priority', dir: 'asc' }}
            rowClassName={(r) => (dismissed.map[r.id] ? 'opacity-60' : undefined)}
            empty={{
              title: 'No suggestions right now',
              description: view === 'need' ? 'No other hospital has spare medicine that you are short of.' : 'No other hospital is short of medicine you can spare.',
            }} />
        )}
      </Card>
      {requesting && (
        <ApproveRecModal key={requesting.id} rec={requesting} canApproveSource={false} onClose={() => setRequesting(null)}
          onDone={(o) => { setRequesting(null); setOutcome(o); recs.reload() }} />
      )}
    </div>
  )
}

function RedistributionTabs() {
  const { user, isHospitalAdmin } = useAuth()
  const [params, setParams] = useSearchParams()
  const requested = params.get('tab') as TabKey | null
  // Approvals and history live in Transfer Management for the administrator, so they are not repeated here.
  const keys: TabKey[] = isHospitalAdmin ? ['recs', 'surplus'] : TAB_KEYS
  const tab: TabKey = requested && keys.includes(requested) ? requested : 'recs'
  const recs = useQuery(() => api.recommendations(), [])
  const transfers = useQuery(() => api.transfers(), [])
  const dismissed = useDismissed(user?.id)
  const [outcome, setOutcome] = useState<Outcome | null>(null)

  const all = transfers.data?.items ?? []
  const pending = all.filter((t) => t.status === 'PENDING')
  const activeRecs = (recs.data?.items ?? []).filter((r) => !dismissed.map[r.id]).length
  const reloadAll = () => { recs.reload(); transfers.reload() }
  const setTab = (k: TabKey) => setParams(k === 'recs' ? {} : { tab: k }, { replace: true })

  return (
    <div className="space-y-5">
      <PageHeader title="Smart Redistribution"
        description="Suggestions for moving medicine from hospitals with surplus to hospitals running short. Every suggestion is explained, checked, and only acted on after a person approves it."
        actions={<Button variant="secondary" icon={<RefreshCw className="h-4 w-4" />} onClick={reloadAll}>Refresh</Button>} />

      {outcome && (
        <Notice tone={outcome.tone}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{outcome.message}</span>
            <span className="flex items-center gap-3 text-sm font-medium">
              <Link to={`/transfers/${outcome.transferId}`} className="text-brand-700 underline">View {outcome.reference}</Link>
              <button onClick={() => setOutcome(null)} className="text-muted hover:text-ink">Dismiss</button>
            </span>
          </div>
        </Notice>
      )}

      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'recs' as TabKey, label: isHospitalAdmin ? 'Suggested transfers' : 'Recommendations', count: recs.data ? activeRecs : undefined },
        { key: 'pending' as TabKey, label: 'Pending approvals', count: transfers.data ? pending.length : undefined },
        { key: 'history' as TabKey, label: 'Transfer history', count: transfers.data ? all.length : undefined },
        { key: 'surplus' as TabKey, label: isHospitalAdmin ? 'Our surplus stock' : 'Surplus stock' },
      ].filter((t) => keys.includes(t.key))} />

      {tab === 'recs' && <RecommendationsTab query={recs} dismissed={dismissed} onOutcome={(o) => { setOutcome(o); reloadAll() }} />}
      {tab === 'pending' && <PendingTab rows={pending} loading={transfers.loading} error={transfers.error} onChanged={reloadAll} />}
      {tab === 'history' && <HistoryTab rows={all} loading={transfers.loading} error={transfers.error} onRetry={transfers.reload} />}
      {tab === 'surplus' && <SurplusTab />}
    </div>
  )
}
