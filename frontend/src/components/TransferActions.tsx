import { Check, PackageCheck, Truck, X, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { api } from '../services/api'
import type { Transfer } from '../types'
import { errMsg, fmtDate, fmtNum } from '../utils/format'
import { ReceiveCheckModal } from './ReceiveCheckModal'
import { Button, ConfirmModal, Modal, Notice, ReasonModal, TransferBadge, Textarea, type Column, DataTable } from './ui'

type Action = 'approve' | 'reject' | 'dispatch' | 'receive'

const META: Record<Action, { short: string; long: string; icon: LucideIcon; variant: 'success' | 'secondary' | 'primary' }> = {
  approve: { short: 'Approve', long: 'Approve transfer', icon: Check, variant: 'success' },
  reject: { short: 'Reject', long: 'Reject transfer', icon: X, variant: 'secondary' },
  dispatch: { short: 'Dispatch', long: 'Confirm dispatch', icon: Truck, variant: 'primary' },
  receive: { short: 'Receive', long: 'Confirm receipt', icon: PackageCheck, variant: 'primary' },
}

const ORDER: Action[] = ['approve', 'dispatch', 'receive', 'reject']

export const describeTransfer = (t: Transfer) =>
  `${fmtNum(t.quantity)} ${t.medicine.unit}${t.quantity === 1 ? '' : 's'} of ${t.medicine.name} from ${t.source.name} to ${t.destination.name}`

/**
 * Action buttons for one transfer, driven by transfer.actions (decided by the server from the user's role).
 * Every action opens a confirmation first and explains what happens to stock.
 */
export function TransferActionButtons({ transfer, onDone, compact = true }: { transfer: Transfer; onDone: (t: Transfer) => void; compact?: boolean }) {
  const toast = useToast()
  const { isManager } = useAuth()
  const [open, setOpen] = useState<Action | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')

  const actions = ORDER.filter((a) => transfer.actions.includes(a))
  if (!actions.length) return null

  const show = (a: Action) => { setError(''); setNote(''); setOpen(a) }
  const close = () => { if (!busy) setOpen(null) }

  const run = async (a: Action, arg = '') => {
    setBusy(true); setError('')
    try {
      let t: Transfer
      if (a === 'approve') t = await api.approveTransfer(transfer.id, arg)
      else if (a === 'reject') t = await api.rejectTransfer(transfer.id, arg)
      else if (a === 'dispatch') t = await api.dispatchTransfer(transfer.id)
      else t = await api.receiveTransfer(transfer.id)
      const done: Record<Action, string> = {
        approve: `${transfer.reference} approved. Stock is reserved at ${transfer.source.name}.`,
        reject: `${transfer.reference} rejected.`,
        dispatch: `${transfer.reference} dispatched. Stock was deducted from ${transfer.source.name}.`,
        receive: `${transfer.reference} received. Stock was added to ${transfer.destination.name}.`,
      }
      toast.success(done[a])
      setOpen(null)
      onDone(t)
    } catch (e) {
      const m = errMsg(e)
      setError(m)
      toast.error(m)
    } finally { setBusy(false) }
  }

  const err = error ? <Notice tone="danger" className="mt-3">{error}</Notice> : null
  const summary = <p className="font-medium text-ink">{describeTransfer(transfer)}</p>

  return (
    // Stops row clicks from navigating when a button or modal inside a table row is used.
    <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
      {actions.map((a) => {
        // The store keeper's word for dispatch is "send".
        const m = isManager && a === 'dispatch' ? { ...META[a], short: 'Send', long: 'Send transfer' } : META[a]
        const Icon = m.icon
        return (
          <Button key={a} size={compact ? 'sm' : 'md'} variant={m.variant} onClick={() => show(a)}
            className={a === 'reject' ? 'text-crit-700 hover:bg-crit-50' : undefined} icon={<Icon className="h-3.5 w-3.5" />}
            title={m.long}>
            {compact ? m.short : m.long}
          </Button>
        )
      })}

      <Modal open={open === 'approve'} onClose={close} title={`Approve ${transfer.reference}`} size="md"
        footer={<><Button variant="secondary" onClick={close} disabled={busy}>Cancel</Button><Button variant="success" loading={busy} onClick={() => run('approve', note.trim())}>Approve transfer</Button></>}>
        {summary}
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-sm text-slate-700">
          <li>The quantity is reserved at {transfer.source.name} now, taken from the batches that expire first.</li>
          <li>Stock does not leave the shelf until dispatch is confirmed, and is only added at {transfer.destination.name} after receipt is confirmed.</li>
          <li>The checks are run again when you approve. If conditions have changed, the approval is refused.</li>
        </ul>
        <label className="mt-4 block">
          <span className="label">Note (optional)</span>
          <Textarea value={note} maxLength={255} onChange={(e) => setNote(e.target.value)} placeholder="Add a note for the audit log..." />
        </label>
        {err}
      </Modal>

      <ReasonModal open={open === 'reject'} onClose={close} onSubmit={(r) => run('reject', r)} loading={busy}
        title={`Reject ${transfer.reference}`} confirmLabel="Reject transfer" label="Reason for rejecting"
        message={<>{summary}<p className="mt-1.5">{transfer.status === 'APPROVED'
          ? `The stock reserved at ${transfer.source.name} will be released. No stock has moved.`
          : 'No stock has been reserved or moved yet.'}</p>{err}</>} />

      <ConfirmModal open={open === 'dispatch'} onClose={close} onConfirm={() => run('dispatch')} loading={busy}
        title={`Confirm dispatch of ${transfer.reference}`} confirmLabel="Confirm dispatch"
        message={<>{summary}
          <p className="mt-2">Confirm only when the medicines have physically left {transfer.source.name}. Stock is deducted from its inventory now, batch by batch, earliest expiry first.</p>{err}</>} />

      {isManager && open === 'receive' && <ReceiveCheckModal transfer={transfer} onClose={() => setOpen(null)} onDone={(t) => { setOpen(null); onDone(t) }} />}
      <ConfirmModal open={!isManager && open === 'receive'} onClose={close} onConfirm={() => run('receive')} loading={busy}
        title={`Confirm receipt of ${transfer.reference}`} confirmLabel="Confirm receipt"
        message={<>{summary}
          <p className="mt-2">Confirm only when {transfer.destination.name} has received and checked the medicines. The stock is added to its inventory with the original batch numbers and expiry dates.</p>{err}</>} />
    </div>
  )
}

const hospitalCell = (h: { name: string; city: string }): ReactNode => (
  <div className="min-w-0">
    <p className="max-w-[220px] truncate text-ink">{h.name}</p>
    <p className="text-xs text-muted">{h.city}</p>
  </div>
)

/** Transfer table shared by Transfer Management and the Smart Redistribution tabs. Row click opens the details page. */
export function TransferTable({ rows, loading, onChanged, withActions = true, pageSize = 10, empty, direction }: {
  rows: Transfer[]; loading?: boolean; onChanged: () => void; withActions?: boolean; pageSize?: number
  /** Set when every row goes the same way for the viewer's hospital: that hospital's own column is left out. */
  direction?: 'outgoing' | 'incoming'
  empty?: { title: string; description?: ReactNode }
}) {
  const nav = useNavigate()
  const columns: Column<Transfer>[] = [
    { key: 'reference', header: 'Transfer ID', sortValue: (t) => t.reference, render: (t) => <span className="font-medium text-brand-700">{t.reference}</span> },
    ...(direction === 'outgoing' ? [] : [{ key: 'source', header: direction ? 'From hospital' : 'Source hospital', sortValue: (t: Transfer) => t.source.name, render: (t: Transfer) => hospitalCell(t.source) }]),
    ...(direction === 'incoming' ? [] : [{ key: 'destination', header: direction ? 'To hospital' : 'Destination hospital', sortValue: (t: Transfer) => t.destination.name, render: (t: Transfer) => hospitalCell(t.destination) }]),
    {
      key: 'medicine', header: 'Medicine', sortValue: (t) => t.medicine.name,
      render: (t) => <div><p className="text-ink">{t.medicine.name}</p><p className="text-xs text-muted">{t.medicine.code}</p></div>,
    },
    { key: 'quantity', header: 'Quantity', align: 'right', sortValue: (t) => t.quantity, render: (t) => <>{fmtNum(t.quantity)} <span className="text-xs text-muted">{t.medicine.unit}</span></> },
    { key: 'created', header: 'Request date', sortValue: (t) => t.created_at, render: (t) => fmtDate(t.created_at) },
    { key: 'status', header: 'Status', sortValue: (t) => t.status, render: (t) => <TransferBadge status={t.status} /> },
  ]
  if (withActions) {
    columns.push({
      key: 'actions', header: 'Actions',
      render: (t) => {
        if (t.actions.length) return <TransferActionButtons transfer={t} onDone={onChanged} />
        const waiting = direction === 'incoming'
          ? (t.status === 'PENDING' ? 'Sender must approve' : t.status === 'APPROVED' ? 'Sender must dispatch' : '')
          : t.status === 'PENDING' ? 'Waiting for approval' : t.status === 'DISPATCHED' ? 'On the way' : ''
        return <span className="text-xs text-muted">{waiting || '-'}</span>
      },
    })
  }
  return (
    <DataTable columns={columns} rows={rows} rowKey={(t) => t.id} loading={loading} pageSize={pageSize}
      initialSort={{ key: 'created', dir: 'desc' }} onRowClick={(t) => nav(`/transfers/${t.id}`)}
      empty={empty ?? { title: 'No transfers found', description: 'Transfers appear here once a redistribution is proposed.' }} />
  )
}
