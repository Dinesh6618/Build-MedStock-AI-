import { ArrowLeft, ArrowRight } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { TransferActionButtons } from '../components/TransferActions'
import {
  Button, Card, CardHeader, ErrorState, KeyValue, Notice, PageHeader, PageSkeleton, Pill, RiskBadge, Timeline, TransferBadge,
  type TimelineItem,
} from '../components/ui'
import { useCrumb } from '../context/CrumbContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { Risk, Transfer } from '../types'
import { fmtDate, fmtDateTime, fmtDays, fmtNum } from '../utils/format'

const RISKS: Risk[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'SAFE']

function buildTimeline(t: Transfer): TimelineItem[] {
  const requested: TimelineItem = {
    key: 'requested', title: 'Transfer requested', state: 'done', time: fmtDateTime(t.created_at),
    detail: t.origin === 'AI_RECOMMENDATION' ? 'Proposed from an AI redistribution recommendation.' : 'Proposed manually.',
  }
  const approved = (state: TimelineItem['state']): TimelineItem => ({
    key: 'approved', title: 'Approved by supplying hospital', state,
    time: t.approved_at ? fmtDateTime(t.approved_at) : undefined,
    detail: t.approved_at ? `Stock reserved at ${t.source.name}.` : state === 'current' ? `Waiting for the administrator of ${t.source.name}.` : undefined,
  })

  if (t.status === 'REJECTED') {
    return [
      requested,
      ...(t.approved_at ? [approved('done')] : []),
      {
        key: 'rejected', title: 'Rejected', state: 'rejected', time: t.rejected_at ? fmtDateTime(t.rejected_at) : undefined,
        detail: <>{t.rejection_reason || 'No reason recorded.'}{t.approved_at && <span className="mt-1 block text-xs text-muted">The reserved stock was released. No stock moved.</span>}</>,
      },
    ]
  }

  const rank = { PENDING: 0, APPROVED: 1, DISPATCHED: 2, RECEIVED: 3, REJECTED: 3 }[t.status]
  const stateOf = (step: number): TimelineItem['state'] => (rank >= step ? 'done' : rank === step - 1 ? 'current' : 'upcoming')
  return [
    requested,
    approved(stateOf(1)),
    {
      key: 'dispatched', title: 'Dispatched', state: stateOf(2), time: t.dispatched_at ? fmtDateTime(t.dispatched_at) : undefined,
      detail: t.dispatched_at ? `Stock deducted from ${t.source.name}.` : stateOf(2) === 'current' ? `Waiting for ${t.source.name} to confirm dispatch.` : undefined,
    },
    {
      key: 'received', title: 'Received', state: stateOf(3), time: t.received_at ? fmtDateTime(t.received_at) : undefined,
      detail: t.received_at ? `Stock added to ${t.destination.name}.` : stateOf(3) === 'current' ? `Waiting for ${t.destination.name} to confirm receipt.` : undefined,
    },
  ]
}

const daysUntil = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - new Date().setHours(0, 0, 0, 0)) / 86400000)

function HospitalPanel({ role, h }: { role: string; h: { id: number; name: string; city: string } }) {
  return (
    <div className="min-w-0 flex-1 rounded-md border border-line bg-surface/60 p-3">
      <p className="text-[11px] font-medium text-muted">{role}</p>
      <Link to={`/hospitals/${h.id}`} className="block truncate text-sm font-semibold text-ink hover:text-brand-700">{h.name}</Link>
      <p className="text-xs text-muted">{h.city}</p>
    </div>
  )
}

export default function TransferDetail() {
  const { id } = useParams()
  const nav = useNavigate()
  const q = useQuery(() => api.transfer(Number(id)), [id])
  const t = q.data
  useCrumb(t?.reference)

  const back = <Button variant="secondary" icon={<ArrowLeft className="h-4 w-4" />} onClick={() => nav('/transfers')}>Back to Transfer Management</Button>

  if (q.loading && !t) return <PageSkeleton />
  if (!t) {
    return (
      <div className="space-y-4">
        <Card pad={false}><ErrorState message={q.error ?? 'Transfer not found.'} onRetry={q.reload} /></Card>
        {back}
      </div>
    )
  }

  const snap = (t.snapshot ?? {}) as Record<string, unknown>
  const snapRows = [
    snap.destination_usable_stock !== undefined && snap.destination_usable_stock !== null && { label: `Stock at ${t.destination.name}`, value: `${fmtNum(snap.destination_usable_stock as number)} ${t.medicine.unit}` },
    typeof snap.destination_days_to_stockout === 'number' && { label: 'Days until destination runs out', value: fmtDays(snap.destination_days_to_stockout) },
    RISKS.includes(snap.destination_risk as Risk) && { label: 'Destination risk when proposed', value: <RiskBadge risk={snap.destination_risk as Risk} /> },
    snap.source_usable_stock !== undefined && snap.source_usable_stock !== null && { label: `Stock at ${t.source.name}`, value: `${fmtNum(snap.source_usable_stock as number)} ${t.medicine.unit}` },
    snap.source_retain_level !== undefined && snap.source_retain_level !== null && { label: 'Kept by the source (safety level)', value: fmtNum(snap.source_retain_level as number) },
    snap.source_max_transferable !== undefined && snap.source_max_transferable !== null && { label: 'Most the source could release', value: fmtNum(snap.source_max_transferable as number) },
  ].filter(Boolean) as { label: string; value: ReactNode }[]

  const allocations = t.allocations ?? []
  const isPlan = allocations.length > 0 && allocations.every((a) => a.preview)

  return (
    <div className="space-y-5">
      <PageHeader title={`Transfer ${t.reference}`} />

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-lg font-semibold text-ink">{t.reference}</span>
              <TransferBadge status={t.status} />
              <Pill className="bg-slate-100 text-slate-600">{t.origin === 'AI_RECOMMENDATION' ? 'AI recommendation' : 'Manual proposal'}</Pill>
              {RISKS.includes(t.risk_level as Risk) && <RiskBadge risk={t.risk_level as Risk} label={`${t.risk_level.charAt(0)}${t.risk_level.slice(1).toLowerCase()} risk at destination`} />}
            </div>
            <p className="mt-2 text-sm text-ink"><span className="font-medium">{t.medicine.name}</span> <span className="text-muted">({t.medicine.code}, {t.medicine.category})</span></p>
            <p className="mt-0.5 text-sm text-slate-600">{fmtNum(t.quantity)} {t.medicine.unit}{t.quantity === 1 ? '' : 's'} requested {fmtDate(t.created_at)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <TransferActionButtons transfer={t} compact={false} onDone={q.reload} />
            {back}
          </div>
        </div>
        {t.status === 'REJECTED' && <Notice tone="danger" className="mt-4" title="This transfer was rejected">{t.rejection_reason || 'No reason was recorded.'}</Notice>}
      </Card>

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-5">
          <Card>
            <CardHeader title="Route" subtitle="Medicine moves from the supplying hospital to the hospital that needs it" />
            <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
              <HospitalPanel role="Source (sends)" h={t.source} />
              <div className="flex shrink-0 flex-col items-center px-1 text-xs text-muted">
                <ArrowRight className="h-4 w-4 rotate-90 text-slate-400 sm:rotate-0" />
                <span className="mt-0.5 tabular-nums">{fmtNum(t.distance_km, 1)} km</span>
                <span className="tabular-nums">~{fmtNum(t.eta_hours, 1)} h</span>
              </div>
              <HospitalPanel role="Destination (receives)" h={t.destination} />
            </div>
            <p className="mt-2 text-xs text-muted">Distance is an estimate (straight line with a road factor), not a routed distance.</p>
          </Card>

          <Card>
            <CardHeader title="Why this transfer" subtitle={t.trigger === 'EXPIRY_PREVENTION' ? 'Prevents wastage of stock that would expire unused' : 'Prevents a stockout at the destination'} />
            <p className="text-sm leading-relaxed text-slate-700">{t.reason}</p>
          </Card>

          {snapRows.length > 0 && (
            <Card>
              <CardHeader title="Situation when it was proposed" subtitle="Figures recorded at the time of the request"
                action={typeof snap.generated_on === 'string' ? <span className="text-xs text-muted">As of {fmtDate(snap.generated_on)}</span> : undefined} />
              <KeyValue cols={3} items={snapRows} />
            </Card>
          )}

          <Card pad={false}>
            <div className="p-5 pb-3">
              <CardHeader className="mb-0" title="Batches" subtitle={isPlan ? 'Planned allocation. The batches are reserved when the transfer is approved (earliest expiry first).' : 'Batches reserved for this transfer (earliest expiry first)'} />
            </div>
            {allocations.length === 0
              ? <p className="px-5 pb-5 text-sm text-muted">No batches have been allocated.</p>
              : (
                <div className="scroll-thin overflow-x-auto">
                  <table className="w-full min-w-max">
                    <thead><tr>
                      <th className="th">Batch number</th><th className="th text-right">Quantity</th><th className="th">Expiry date</th><th className="th text-right">Days to expiry</th><th className="th">Status</th>
                    </tr></thead>
                    <tbody>
                      {allocations.map((a) => {
                        const d = daysUntil(a.expiry_date)
                        return (
                          <tr key={a.batch_number}>
                            <td className="td font-medium">{a.batch_number}</td>
                            <td className="td text-right tabular-nums">{fmtNum(a.quantity)}</td>
                            <td className="td">{fmtDate(a.expiry_date)}</td>
                            <td className="td text-right tabular-nums">{d}</td>
                            <td className="td">{a.preview ? <Pill className="bg-slate-100 text-slate-600">Planned</Pill> : a.released ? <Pill className="bg-slate-100 text-slate-600">Released</Pill> : <Pill className="bg-brand-50 text-brand-700">Allocated</Pill>}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
          </Card>
        </div>

        <Card className="h-fit lg:sticky lg:top-20">
          <CardHeader title="Activity timeline" subtitle="Each step is confirmed by a person" />
          <Timeline items={buildTimeline(t)} />
        </Card>
      </div>
    </div>
  )
}
