import { AlarmClock, ClipboardList, Info, Shuffle, ShoppingCart, Wallet } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Button, Card, ConfirmModal, DataTable, ErrorState, Field, FilterBar, Hint, Input, Modal, Notice, PageHeader, POBadge, Pill, ReasonModal,
  RiskBadge, SearchInput, Segmented, Select, StatCard, Tabs, Textarea, type Column,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useQuery } from '../hooks/useApi'
import { ApiError, api } from '../services/api'
import type { POStatus, ProcStatus, ProcurementRec, PurchaseOrder } from '../types'
import { errMsg, fmtDate, fmtInr, fmtNum } from '../utils/format'

type Tab = 'recs' | 'orders'
type Priority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW'

const STATUS: Record<ProcStatus, { label: string; cls: string }> = {
  REQUIRED: { label: 'Purchase needed', cls: 'bg-navy-900/10 text-navy-900' },
  PARTIAL_REDISTRIBUTION: { label: 'Part covered by transfer', cls: 'bg-warn-50 text-warn-700' },
  DEFERRED_TO_REDISTRIBUTION: { label: 'Covered by transfer', cls: 'bg-ok-50 text-ok-700' },
}

const recKey = (r: ProcurementRec) => `${r.hospital_id}-${r.medicine_id}`
const todayStr = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const headTip = (label: string, tip: string) => (
  <span title={tip} className="cursor-help underline decoration-slate-300 decoration-dotted underline-offset-4">{label}</span>
)

/* ------------------------------------------------------------------ why this quantity */
function ReasoningModal({ rec, onClose, onCreate, canCreate }: { rec: ProcurementRec; onClose: () => void; onCreate: () => void; canCreate: boolean }) {
  const { isManager } = useAuth()
  const rows: { label: string; value: string; note?: string }[] = [
    { label: 'Usable stock now', value: `${fmtNum(rec.usable_stock)} ${rec.unit}` },
    { label: 'Incoming and pending supply', value: `${fmtNum(rec.incoming_qty + rec.pending_inbound_qty)} ${rec.unit}`, note: 'Approved purchase orders and transfers on the way.' },
    { label: 'Expected to go unused before expiry', value: `${fmtNum(rec.projected_unused)} ${rec.unit}`, note: 'Not counted as available.' },
    { label: 'Inventory position', value: `${fmtNum(rec.inventory_position)} ${rec.unit}`, note: 'What the hospital effectively holds once supply and expiry are considered.' },
    { label: 'Order-up-to level', value: `${fmtNum(rec.order_up_to)} ${rec.unit}`, note: 'Demand during the supplier lead time plus a 30-day cycle, capped by the maximum stock level.' },
    { label: 'Total requirement', value: `${fmtNum(rec.gross_requirement)} ${rec.unit}`, note: 'Order-up-to level minus inventory position.' },
    { label: 'Available from other hospitals', value: `${fmtNum(rec.redistribution_potential)} ${rec.unit}`, note: 'Surplus that could be transferred instead of bought.' },
    { label: 'Suggested purchase', value: `${fmtNum(rec.recommended_quantity)} ${rec.unit}`, note: rec.pack_size > 1 ? `Rounded to packs of ${rec.pack_size}.` : undefined },
  ]
  return (
    <Modal open onClose={onClose} size="lg" title={`Why this quantity: ${rec.medicine_name}`} subtitle={rec.hospital_name}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Close</Button>
        {rec.status === 'DEFERRED_TO_REDISTRIBUTION'
          ? <Link to="/redistribution" className="inline-flex h-9 items-center rounded-md bg-action px-3.5 text-sm font-medium text-white hover:bg-action-hover">See transfer suggestions</Link>
          : <Button disabled={!canCreate} onClick={onCreate}>{isManager ? 'Request purchase' : 'Create purchase order'}</Button>}
      </>}>
      <div className="space-y-4">
        <p className="text-sm leading-relaxed text-slate-700">{rec.reason}</p>
        {!rec.delivery_before_stockout && (
          <Notice tone="warn">
            Delivery ({fmtDate(rec.expected_delivery_date)}) is expected after the predicted stockout{rec.stockout_date ? ` (${fmtDate(rec.stockout_date)})` : ''}.
            Cover the gap with a transfer or an urgent purchase.
          </Notice>
        )}
        <dl className="divide-y divide-line rounded-md border border-line">
          {rows.map((r) => (
            <div key={r.label} className="flex items-start justify-between gap-4 px-3.5 py-2">
              <dt className="text-sm text-slate-700">{r.label}{r.note && <span className="block text-xs text-muted">{r.note}</span>}</dt>
              <dd className="whitespace-nowrap text-sm font-medium tabular-nums text-ink">{r.value}</dd>
            </div>
          ))}
        </dl>
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
          <div><dt className="text-xs text-muted">30-day demand (forecast)</dt><dd>{fmtNum(rec.expected_demand_30, 0)} {rec.unit}</dd></div>
          <div><dt className="text-xs text-muted">Reorder point / safety stock</dt><dd>{fmtNum(rec.reorder_point)} / {fmtNum(rec.safety_stock)}</dd></div>
          <div><dt className="text-xs text-muted">Supplier and lead time</dt><dd>{rec.supplier || 'Unassigned'}, {rec.lead_time_days} days</dd></div>
          <div><dt className="text-xs text-muted">Order by / delivery</dt><dd>{fmtDate(rec.suggested_order_date)} / {fmtDate(rec.expected_delivery_date)}</dd></div>
          <div><dt className="text-xs text-muted">Forecast confidence</dt><dd className="capitalize">{rec.model_confidence.toLowerCase().replace('_', ' ')}</dd></div>
          <div><dt className="text-xs text-muted">Open purchase orders</dt>
            <dd>{rec.open_purchase_orders.length === 0 ? 'None' : rec.open_purchase_orders.map((p) => `${p.po_number} (${fmtNum(p.quantity)}, ${p.status.replace(/_/g, ' ').toLowerCase()})`).join(', ')}</dd></div>
        </dl>
      </div>
    </Modal>
  )
}

/* ------------------------------------------------------------------ create purchase order */
function CreateOrderModal({ rec, onClose, onCreated }: { rec: ProcurementRec; onClose: () => void; onCreated: (po: PurchaseOrder) => void }) {
  const { canApprove } = useAuth()
  const [qty, setQty] = useState(String(rec.recommended_quantity))
  const [cost, setCost] = useState(String(rec.unit_cost))
  const [supplier, setSupplier] = useState(rec.supplier)
  const [date, setDate] = useState(rec.expected_delivery_date)
  const [priority, setPriority] = useState<Priority>(rec.priority === 'SAFE' ? 'LOW' : rec.priority)
  const [reason, setReason] = useState(
    `Recommended by MedStock AI: ${fmtNum(rec.recommended_quantity)} ${rec.unit} to reach the order-up-to level of ${fmtNum(rec.order_up_to)}` +
    (rec.redistribution_potential > 0 ? `, after ${fmtNum(rec.redistribution_potential)} ${rec.unit} that other hospitals can supply.` : '.'))
  const [override, setOverride] = useState(false)
  const [error, setError] = useState<{ message: string; status: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)

  const qn = Number(qty), cn = Number(cost)
  const errors = {
    qty: !Number.isInteger(qn) || qn < 1 ? 'Enter a whole number of at least 1.' : '',
    cost: cost === '' || Number.isNaN(cn) || cn < 0 ? 'Enter a unit cost of 0 or more.' : '',
    date: !date ? 'Choose an expected delivery date.' : date < todayStr() ? 'The delivery date cannot be in the past.' : '',
    reason: override && reason.trim().length < 10 ? 'A justification of at least 10 characters is required for an override.' : '',
  }
  const valid = !errors.qty && !errors.cost && !errors.date && !errors.reason
  const canOverride = !!error && error.status === 409 && !/already open/i.test(error.message) && canApprove(rec.hospital_id)

  const submit = async () => {
    setTouched(true)
    if (!valid) return
    setBusy(true); setError(null)
    try {
      const po = await api.createOrder({
        hospital_id: rec.hospital_id, medicine_id: rec.medicine_id, quantity: qn, unit_cost: cn, supplier: supplier.trim(),
        expected_date: date, priority, reason: reason.trim().slice(0, 1000), override,
      })
      onCreated(po)
    } catch (e) {
      setError({ message: errMsg(e), status: e instanceof ApiError ? e.status : 0 })
    } finally { setBusy(false) }
  }

  return (
    <Modal open onClose={onClose} size="lg" title="Create purchase order" subtitle={`${rec.medicine_name} for ${rec.hospital_name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={submit} disabled={touched && !valid}>Submit for approval</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">
          This creates a purchase request that waits for approval by a Hospital Administrator. Nothing is ordered until it is approved.
        </Notice>

        <dl className="grid gap-3 rounded-md bg-surface p-3 text-sm sm:grid-cols-4">
          <div><dt className="text-xs text-muted">Current stock</dt><dd className="font-medium">{fmtNum(rec.usable_stock)} {rec.unit}</dd></div>
          <div><dt className="text-xs text-muted">30-day demand</dt><dd className="font-medium">{fmtNum(rec.expected_demand_30, 0)} {rec.unit}</dd></div>
          <div><dt className="text-xs text-muted">Can come from transfers</dt><dd className="font-medium">{fmtNum(rec.redistribution_potential)} {rec.unit}</dd></div>
          <div><dt className="text-xs text-muted">Open purchase orders</dt><dd className="font-medium">{rec.open_purchase_orders.length === 0 ? 'None' : rec.open_purchase_orders.map((p) => p.po_number).join(', ')}</dd></div>
        </dl>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Quantity" required error={touched ? errors.qty : ''} hint={`Suggested ${fmtNum(rec.recommended_quantity)} ${rec.unit}${rec.pack_size > 1 ? `, pack size ${rec.pack_size}` : ''}.`}>
            <Input type="number" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
          <Field label="Unit cost (INR)" required error={touched ? errors.cost : ''}>
            <Input type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
          </Field>
          <Field label="Supplier"><Input value={supplier} maxLength={120} onChange={(e) => setSupplier(e.target.value)} /></Field>
          <Field label="Expected delivery date" required error={touched ? errors.date : ''}>
            <Input type="date" min={todayStr()} value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Priority">
            <Select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
              <option value="CRITICAL">Critical</option><option value="HIGH">High</option><option value="MEDIUM">Medium</option><option value="LOW">Low</option>
            </Select>
          </Field>
          <div className="flex flex-col justify-end rounded-md border border-line px-3 py-2">
            <span className="text-xs text-muted">Estimated total</span>
            <span className="text-lg font-semibold tabular-nums text-ink">{!errors.qty && !errors.cost ? fmtInr(qn * cn) : '-'}</span>
          </div>
        </div>

        <Field label={override ? 'Justification for ordering outside the recommendation' : 'Reason / notes'} required={override} error={errors.reason && (touched || override) ? errors.reason : ''}>
          <Textarea value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
        </Field>

        {error && (
          <Notice tone="danger" title="This order cannot be created as entered">
            {error.message}
          </Notice>
        )}
        {canOverride && (
          <Notice tone="warn" title="Administrator override">
            <label className="mt-1 flex cursor-pointer items-start gap-2">
              <input type="checkbox" className="mt-1" checked={override} onChange={(e) => setOverride(e.target.checked)} />
              <span>Order outside the recommendation. A written justification (at least 10 characters) is required and the override is recorded in the audit log.</span>
            </label>
          </Notice>
        )}
      </div>
    </Modal>
  )
}

/* ------------------------------------------------------------------ receive purchase order */
function ReceiveModal({ po, onClose, onDone }: { po: PurchaseOrder; onClose: () => void; onDone: (po: PurchaseOrder) => void }) {
  const toast = useToast()
  const [batch, setBatch] = useState('')
  const [expiry, setExpiry] = useState('')
  const [mfg, setMfg] = useState('')
  const [qty, setQty] = useState('')
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)

  const qn = qty === '' ? null : Number(qty)
  const errors = {
    batch: batch.trim() ? '' : 'Enter the batch number printed on the delivery.',
    expiry: !expiry ? 'Enter the expiry date.' : expiry <= todayStr() ? 'This batch is already expired or expires today, so it cannot be added to stock.' : '',
    mfg: mfg && expiry && mfg >= expiry ? 'Manufacturing date must be before the expiry date.' : '',
    qty: qn !== null && (!Number.isInteger(qn) || qn < 1) ? 'Enter a whole number of at least 1, or leave empty.' : '',
  }
  const valid = !errors.batch && !errors.expiry && !errors.mfg && !errors.qty

  const submit = async () => {
    setTouched(true)
    if (!valid) return
    setBusy(true)
    try {
      const res = await api.receiveOrder(po.id, { batch_number: batch.trim(), expiry_date: expiry, manufacturing_date: mfg || undefined, quantity: qn ?? undefined })
      onDone(res)
    } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }

  return (
    <Modal open onClose={onClose} size="md" title={`Receive ${po.po_number}`} subtitle={`${po.medicine.name} for ${po.hospital.name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="success" loading={busy} onClick={submit}>Add to inventory</Button></>}>
      <div className="space-y-4">
        <Notice tone="info">Receiving adds this delivery to {po.hospital.name}'s inventory as a new batch. Check the details against the delivery note.</Notice>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Batch number" required error={touched ? errors.batch : ''}><Input value={batch} maxLength={60} onChange={(e) => setBatch(e.target.value)} autoFocus /></Field>
          <Field label="Quantity received" error={touched ? errors.qty : ''} hint={`Leave empty to receive the full ${fmtNum(po.quantity)} ordered.`}>
            <Input type="number" min={1} step={1} placeholder={String(po.quantity)} value={qty} onChange={(e) => setQty(e.target.value)} />
          </Field>
          <Field label="Expiry date" required error={touched ? errors.expiry : ''}><Input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} /></Field>
          <Field label="Manufacturing date (optional)" error={touched ? errors.mfg : ''}><Input type="date" value={mfg} onChange={(e) => setMfg(e.target.value)} /></Field>
        </div>
      </div>
    </Modal>
  )
}

/* ------------------------------------------------------------------ purchase orders tab */
function OrdersTab({ orders, reload }: { orders: ReturnType<typeof useQuery<{ items: PurchaseOrder[]; total: number }>>; reload: () => void }) {
  const toast = useToast()
  const { isManager } = useAuth()
  const [status, setStatus] = useState<POStatus | 'ALL'>('ALL')
  const [q, setQ] = useState('')
  const [approving, setApproving] = useState<PurchaseOrder | null>(null)
  const [rejecting, setRejecting] = useState<PurchaseOrder | null>(null)
  const [receiving, setReceiving] = useState<PurchaseOrder | null>(null)
  const [busy, setBusy] = useState(false)

  const items = orders.data?.items ?? []
  const multi = new Set(items.map((p) => p.hospital.id)).size > 1
  const count = (s: POStatus) => items.filter((p) => p.status === s).length
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase()
    return items.filter((p) => (status === 'ALL' || p.status === status) &&
      (!term || p.po_number.toLowerCase().includes(term) || p.medicine.name.toLowerCase().includes(term) || p.hospital.name.toLowerCase().includes(term) || p.supplier.toLowerCase().includes(term)))
  }, [items, status, q])

  const approve = async () => {
    if (!approving) return
    setBusy(true)
    try { await api.approveOrder(approving.id); toast.success(`${approving.po_number} approved.`); setApproving(null); reload() }
    catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  const reject = async (reason: string) => {
    if (!rejecting) return
    setBusy(true)
    try { await api.rejectOrder(rejecting.id, reason); toast.success(`${rejecting.po_number} rejected.`); setRejecting(null); reload() }
    catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }

  const columns: Column<PurchaseOrder>[] = [
    { key: 'po', header: 'PO number', sortValue: (p) => p.po_number, render: (p) => (<div><p className="font-mono text-[13px] font-medium text-ink">{p.po_number}</p><p className="text-xs text-muted">Raised {fmtDate(p.created_at)}</p></div>) },
    ...(multi ? [{ key: 'hospital', header: 'Hospital', sortValue: (p: PurchaseOrder) => p.hospital.name, render: (p: PurchaseOrder) => p.hospital.name } as Column<PurchaseOrder>] : []),
    { key: 'medicine', header: 'Medicine', sortValue: (p) => p.medicine.name, render: (p) => (<div><p className="font-medium text-ink">{p.medicine.name}</p><p className="text-xs text-muted">{p.medicine.code}</p></div>) },
    { key: 'qty', header: 'Quantity', align: 'right', sortValue: (p) => p.quantity, render: (p) => <span>{fmtNum(p.quantity)} <span className="text-xs text-muted">{p.medicine.unit}</span></span> },
    { key: 'cost', header: 'Total cost', align: 'right', sortValue: (p) => p.total_cost, render: (p) => fmtInr(p.total_cost) },
    { key: 'supplier', header: 'Supplier', hideOnMobile: true, render: (p) => p.supplier || '-' },
    { key: 'date', header: 'Expected date', sortValue: (p) => p.expected_date, render: (p) => fmtDate(p.expected_date) },
    {
      key: 'status', header: 'Status', sortValue: (p) => p.status,
      render: (p) => (
        <div>
          <POBadge status={p.status} />
          {p.status === 'REJECTED' && p.decision_note && <p className="mt-1 max-w-[220px] whitespace-normal text-xs text-muted">{p.decision_note}</p>}
        </div>
      ),
    },
    {
      key: 'actions', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (p) => (
        <div className="flex justify-end gap-1.5">
          {p.actions.includes('approve') && <Button size="sm" variant="success" onClick={() => setApproving(p)}>Approve</Button>}
          {p.actions.includes('reject') && <Button size="sm" variant="secondary" onClick={() => setRejecting(p)}>Reject</Button>}
          {p.actions.includes('receive') && <Button size="sm" onClick={() => setReceiving(p)}>Mark received</Button>}
        </div>
      ),
    },
  ]

  return (
    <>
      <Card pad={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <Segmented label="Filter by status" value={status} onChange={setStatus} options={[
            { key: 'ALL', label: 'All', count: items.length },
            { key: 'PENDING_APPROVAL', label: 'Pending approval', count: count('PENDING_APPROVAL') },
            { key: 'APPROVED', label: 'Approved', count: count('APPROVED') },
            { key: 'RECEIVED', label: 'Received', count: count('RECEIVED') },
            { key: 'REJECTED', label: 'Rejected', count: count('REJECTED') },
          ]} />
          <SearchInput value={q} onChange={setQ} placeholder="Search PO, medicine or supplier" className="w-full sm:ml-auto sm:w-64" />
        </div>
        {orders.error && !orders.data ? <ErrorState message={orders.error} onRetry={orders.reload} /> : (
          <DataTable columns={isManager ? columns.filter((c) => c.key !== 'cost' && c.key !== 'supplier') : columns} rows={rows} rowKey={(p) => p.id} loading={orders.loading} pageSize={12} initialSort={{ key: 'po', dir: 'desc' }}
            empty={isManager
              ? { title: 'No purchase requests', description: status === 'ALL' ? 'Requests you send for approval appear here.' : 'No request has this status.' }
              : { title: 'No purchase orders', description: status === 'ALL' ? 'Create one from the Recommendations tab.' : 'No purchase orders have this status.' }} />
        )}
      </Card>

      <ConfirmModal open={!!approving} onClose={() => setApproving(null)} onConfirm={approve} loading={busy} variant="success"
        title="Approve purchase order" confirmLabel="Approve purchase order" size="md"
        message={approving && (
          <div className="space-y-2">
            <p>Approve <strong>{approving.po_number}</strong>: {fmtNum(approving.quantity)} {approving.medicine.unit} of {approving.medicine.name} for {approving.hospital.name}?</p>
            <p className="text-muted">Estimated cost {fmtInr(approving.total_cost)} from {approving.supplier || 'the supplier'}, expected {fmtDate(approving.expected_date)}. Stock changes only when the delivery is received.</p>
          </div>
        )} />
      <ReasonModal open={!!rejecting} onClose={() => setRejecting(null)} onSubmit={reject} loading={busy} title="Reject purchase order" confirmLabel="Reject purchase order"
        message={rejecting && <>Reject <strong>{rejecting.po_number}</strong> ({fmtNum(rejecting.quantity)} {rejecting.medicine.unit} of {rejecting.medicine.name})? The requester will see your reason.</>} />
      {receiving && <ReceiveModal po={receiving} onClose={() => setReceiving(null)} onDone={(po) => { toast.success(`${po.po_number} received. Stock has been added to inventory.`); setReceiving(null); reload() }} />}
    </>
  )
}

/* ------------------------------------------------------------------ inventory manager */

/** A purchase request can only be made where the system recommends buying and none is already open. */
const canRequest = (r: ProcurementRec) => r.status !== 'DEFERRED_TO_REDISTRIBUTION' && r.recommended_quantity > 0 && r.open_purchase_orders.length === 0

function RequestPurchaseModal({ options, initial, onClose, onCreated }: {
  options: ProcurementRec[]; initial: ProcurementRec | null; onClose: () => void; onCreated: (po: PurchaseOrder) => void
}) {
  const [key, setKey] = useState(initial ? recKey(initial) : '')
  const [qty, setQty] = useState(initial ? String(initial.recommended_quantity) : '')
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const rec = options.find((r) => recKey(r) === key)
  const n = Number(qty)
  const medicineError = rec ? '' : 'Choose a medicine.'
  const qtyError = !qty.trim() || !Number.isInteger(n) || n < 1 ? 'Enter a whole number of at least 1.' : ''

  const choose = (k: string) => {
    setKey(k); setError('')
    setQty(String(options.find((r) => recKey(r) === k)?.recommended_quantity ?? ''))
  }

  const submit = async () => {
    setTried(true)
    if (!rec || qtyError) return
    setBusy(true); setError('')
    try {
      onCreated(await api.createOrder({
        hospital_id: rec.hospital_id, medicine_id: rec.medicine_id, quantity: n,
        priority: rec.priority === 'SAFE' ? 'LOW' : rec.priority, reason: note.trim(),
      }))
    } catch (e) {
      setError(errMsg(e))
    } finally { setBusy(false) }
  }

  return (
    <Modal open onClose={() => { if (!busy) onClose() }} size="md" title="Request a purchase" subtitle="Your Hospital Administrator approves it before anything is ordered."
      footer={<><Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button loading={busy} disabled={options.length === 0} onClick={submit}>Submit purchase request</Button></>}>
      <div className="space-y-4">
        {options.length === 0 ? <Notice tone="info">No medicine can be requested right now. Either nothing needs buying, a request is already open, or another hospital can supply it.</Notice> : (
          <>
            <Field label="Medicine" required error={tried ? medicineError : ''}>
              <Select value={key} onChange={(e) => choose(e.target.value)}>
                <option value="">Select a medicine</option>
                {options.map((r) => <option key={recKey(r)} value={recKey(r)}>{r.medicine_name}</option>)}
              </Select>
            </Field>
            {rec && (
              <dl className="grid grid-cols-3 gap-3 rounded-md bg-surface p-3 text-sm">
                <div><dt className="text-xs text-muted">In stock</dt><dd className="font-medium">{fmtNum(rec.usable_stock)} {rec.unit}</dd></div>
                <div><dt className="text-xs text-muted">Runs out</dt><dd className="font-medium">{rec.stockout_date ? fmtDate(rec.stockout_date) : 'Not soon'}</dd></div>
                <div><dt className="text-xs text-muted">Suggested</dt><dd className="font-medium">{fmtNum(rec.recommended_quantity)} {rec.unit}</dd></div>
              </dl>
            )}
            <Field label="Required quantity" required error={tried && rec ? qtyError : ''} hint="Starts at the suggested quantity.">
              <Input type="number" min={1} step={1} value={qty} onChange={(e) => setQty(e.target.value)} />
            </Field>
            <Field label="Note"><Textarea value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} placeholder="Optional, for your administrator" /></Field>
          </>
        )}
        {error && <Notice tone="danger" title="The request was not accepted">{error}</Notice>}
      </div>
    </Modal>
  )
}

function ManagerProcurement() {
  const toast = useToast()
  const [params] = useSearchParams()
  const recs = useQuery(() => api.procurement(), [])
  const orders = useQuery(() => api.orders(), [])
  const [tab, setTab] = useState<Tab>(params.get('tab') === 'orders' ? 'orders' : 'recs')
  const [q, setQ] = useState('')
  const [why, setWhy] = useState<ProcurementRec | null>(null)
  const [requesting, setRequesting] = useState<{ rec: ProcurementRec | null } | null>(null)

  const items = recs.data?.items ?? []
  const term = q.trim().toLowerCase()
  const rows = items.filter((r) => !term || `${r.medicine_name} ${r.medicine_code}`.toLowerCase().includes(term))

  const columns: Column<ProcurementRec>[] = [
    { key: 'medicine', header: 'Medicine', sortValue: (r) => r.medicine_name.toLowerCase(), className: 'min-w-[170px]', render: (r) => <div><p className="font-medium text-ink">{r.medicine_name}</p><p className="text-xs text-muted">{r.medicine_code}</p></div> },
    { key: 'stock', header: 'In stock', align: 'right', sortValue: (r) => r.usable_stock, render: (r) => <span>{fmtNum(r.usable_stock)} <span className="text-xs text-muted">{r.unit}</span></span> },
    { key: 'out', header: 'Runs out', sortValue: (r) => r.stockout_date, render: (r) => (r.stockout_date ? <span className="whitespace-nowrap">{fmtDate(r.stockout_date)}</span> : <span className="text-muted">Not soon</span>) },
    {
      key: 'buy', header: 'Suggested purchase', align: 'right', sortValue: (r) => r.recommended_quantity,
      render: (r) => (
        <div>
          <p className={r.recommended_quantity > 0 ? 'font-semibold text-ink' : 'text-muted'}>{fmtNum(r.recommended_quantity)}</p>
          {r.redistribution_potential > 0 && <p className="text-xs text-muted">{fmtNum(r.redistribution_potential)} via transfer</p>}
        </div>
      ),
    },
    { key: 'priority', header: 'Priority', sortValue: (r) => ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'SAFE'].indexOf(r.priority), render: (r) => <RiskBadge risk={r.priority} /> },
    {
      key: 'act', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (r) => (
        <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          <Button size="sm" variant="ghost" icon={<Info className="h-4 w-4" />} aria-label="Why this quantity" title="See how this quantity was worked out" onClick={() => setWhy(r)} />
          {r.open_purchase_orders.length > 0 ? <button className="whitespace-nowrap text-xs font-medium text-brand-700 hover:underline" onClick={() => setTab('orders')}>Already requested</button>
            : canRequest(r) ? <Button size="sm" className="whitespace-nowrap" onClick={() => setRequesting({ rec: r })}>Request purchase</Button>
              : <Link to="/redistribution" className="whitespace-nowrap text-xs font-medium text-brand-700 hover:underline">Ask for a transfer</Link>}
        </div>
      ),
    },
  ]

  return (
    <div className="space-y-4">
      <PageHeader title="Procurement" description="Medicines running short and what the system suggests buying. Requests can only follow these suggestions."
        actions={<Button icon={<ShoppingCart className="h-4 w-4" />} onClick={() => setRequesting({ rec: null })}>Request a purchase</Button>} />
      <Tabs<Tab> value={tab} onChange={setTab} tabs={[
        { key: 'recs', label: 'Shortages and suggestions', count: recs.data?.summary.total },
        { key: 'orders', label: 'Purchase requests', count: orders.data?.total },
      ]} />
      {tab === 'recs' ? (
        <Card pad={false}>
          <div className="border-b border-line p-3"><SearchInput value={q} onChange={setQ} placeholder="Search medicine" className="w-full sm:w-64" /></div>
          {recs.error && !recs.data ? <ErrorState message={recs.error} onRetry={recs.reload} /> : (
            <DataTable columns={columns} rows={rows} rowKey={recKey} loading={recs.loading} pageSize={12} onRowClick={setWhy} initialSort={{ key: 'priority', dir: 'asc' }}
              empty={{ title: 'Nothing needs buying', description: 'Current stock, requests already sent, incoming supply and possible transfers cover the forecast demand.' }} />
          )}
        </Card>
      ) : <OrdersTab orders={orders} reload={() => { orders.reload(); recs.reload() }} />}

      {why && <ReasoningModal rec={why} onClose={() => setWhy(null)} canCreate={canRequest(why)} onCreate={() => { const r = why; setWhy(null); setRequesting({ rec: r }) }} />}
      {requesting && (
        <RequestPurchaseModal options={items.filter(canRequest)} initial={requesting.rec} onClose={() => setRequesting(null)}
          onCreated={(po) => {
            toast.success(`${po.po_number} sent for approval.`)
            setRequesting(null); setTab('orders'); orders.reload(); recs.reload()
          }} />
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ page */
export default function ProcurementPage() {
  const { isManager } = useAuth()
  return isManager ? <ManagerProcurement /> : <ProcurementPlanning />
}

function ProcurementPlanning() {
  const { canEditHospital, isHospitalAdmin } = useAuth()
  const [params] = useSearchParams()
  const toast = useToast()
  const recs = useQuery(() => api.procurement(), [])
  const orders = useQuery(() => api.orders(), [])
  const [tab, setTab] = useState<Tab>(params.get('tab') === 'orders' ? 'orders' : 'recs')
  const [q, setQ] = useState('')
  const [hospital, setHospital] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [urgent, setUrgent] = useState<'ALL' | 'NOW'>('ALL')
  const [why, setWhy] = useState<ProcurementRec | null>(null)
  const [creating, setCreating] = useState<ProcurementRec | null>(null)

  const items = recs.data?.items ?? []
  const summary = recs.data?.summary
  const hospitals = useMemo(() => [...new Set(items.map((i) => i.hospital_name))].sort(), [items])
  const multi = hospitals.length > 1
  const pendingPOs = (orders.data?.items ?? []).filter((p) => p.status === 'PENDING_APPROVAL').length

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase()
    return items.filter((i) =>
      (urgent === 'ALL' || i.order_now) && (!hospital || i.hospital_name === hospital) && (!statusFilter || i.status === statusFilter) &&
      (!term || i.medicine_name.toLowerCase().includes(term) || i.medicine_code.toLowerCase().includes(term) || i.hospital_name.toLowerCase().includes(term)))
  }, [items, q, hospital, statusFilter, urgent])

  const blocked = (r: ProcurementRec): string | null => {
    if (r.status === 'DEFERRED_TO_REDISTRIBUTION') return 'Other hospitals can cover this need. Propose a transfer first to avoid duplicate supply.'
    if (r.open_purchase_orders.length > 0) return `A purchase order is already open (${r.open_purchase_orders[0].po_number}).`
    if (!canEditHospital(r.hospital_id)) return 'You can only raise purchase requests for your own hospital.'
    return null
  }

  const columns: Column<ProcurementRec>[] = [
    {
      key: 'medicine', header: 'Medicine', sortValue: (r) => r.medicine_name.toLowerCase(), className: 'min-w-[170px]',
      render: (r) => (
        <div>
          <p className="font-medium text-ink">{r.medicine_name}</p>
          <p className="text-xs text-muted">{multi ? r.hospital_name : r.medicine_code}</p>
          {r.status !== 'REQUIRED' && <Pill className={`mt-1 ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</Pill>}
        </div>
      ),
    },
    { key: 'stock', header: 'Current stock', align: 'right', sortValue: (r) => r.usable_stock, render: (r) => <span>{fmtNum(r.usable_stock)} <span className="text-xs text-muted">{r.unit}</span></span> },
    { key: 'demand', header: headTip('Predicted demand', 'Forecast consumption over the next 30 days.'), align: 'right', hideOnMobile: true, sortValue: (r) => r.expected_demand_30, render: (r) => <span>{fmtNum(r.expected_demand_30, 0)} <span className="text-xs text-muted">/ 30 d</span></span> },
    { key: 'req', header: headTip('Required quantity', 'Total needed to reach the order-up-to level, before counting what other hospitals can supply.'), align: 'right', sortValue: (r) => r.gross_requirement, render: (r) => fmtNum(r.gross_requirement) },
    {
      key: 'buy', header: 'Suggested purchase', align: 'right', sortValue: (r) => r.recommended_quantity,
      render: (r) => (
        <div>
          <p className={r.recommended_quantity > 0 ? 'font-semibold text-ink' : 'text-muted'}>{fmtNum(r.recommended_quantity)}</p>
          {r.redistribution_potential > 0 && <p className="text-xs text-muted">{fmtNum(r.redistribution_potential)} via transfer</p>}
        </div>
      ),
    },
    { key: 'cost', header: 'Estimated cost', align: 'right', sortValue: (r) => r.estimated_cost, render: (r) => (<div><p>{fmtInr(r.estimated_cost)}</p><p className="text-xs text-muted">{fmtInr(r.unit_cost)} per {r.unit}</p></div>) },
    {
      key: 'date', header: 'Recommended purchase date', sortValue: (r) => r.suggested_order_date,
      render: (r) => (
        <div>
          <p className="flex items-center gap-1.5">{fmtDate(r.suggested_order_date)}{r.order_now && <Pill className="bg-crit-50 text-crit-700">Order now</Pill>}</p>
          <p className={r.delivery_before_stockout ? 'text-xs text-muted' : 'text-xs text-warn-700'}>
            {r.delivery_before_stockout ? `Delivery by ${fmtDate(r.expected_delivery_date)}` : `Arrives ${fmtDate(r.expected_delivery_date)} (after stockout)`}
          </p>
        </div>
      ),
    },
    { key: 'priority', header: 'Priority', sortValue: (r) => ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'SAFE'].indexOf(r.priority), render: (r) => <RiskBadge risk={r.priority} /> },
    {
      key: 'act', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (r) => {
        const why_ = blocked(r)
        return (
          <div className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" icon={<Info className="h-4 w-4" />} aria-label="Why this quantity" onClick={(e) => { e.stopPropagation(); setWhy(r) }} title="See how this quantity was worked out" />
            {r.status === 'DEFERRED_TO_REDISTRIBUTION'
              ? <Link to="/redistribution" onClick={(e) => e.stopPropagation()} title={why_ ?? undefined} className="inline-flex h-8 items-center rounded-md border border-line-strong bg-white px-2.5 text-xs font-medium text-ink hover:bg-surface">See transfer</Link>
              : <Button size="sm" disabled={!!why_} title={why_ ?? 'Create a purchase order for approval'} onClick={(e) => { e.stopPropagation(); setCreating(r) }}>Create order</Button>}
          </div>
        )
      },
    },
  ]

  // The administrator's table keeps to what is needed to decide; the working is in "Why this quantity".
  const shownColumns = isHospitalAdmin ? columns.filter((c) => c.key !== 'demand' && c.key !== 'req') : columns

  return (
    <div className="space-y-5">
      <PageHeader title="Procurement Planning"
        description="Plan purchases from forecast demand. Quantities are reduced when other hospitals can share stock, and duplicate orders are blocked." />

      {!isHospitalAdmin && <Notice tone="info">Every purchase order needs human approval. MedStock AI only suggests quantities and dates; it never places an order by itself.</Notice>}

      <Tabs value={tab} onChange={setTab} tabs={[
        { key: 'recs', label: isHospitalAdmin ? 'Suggested purchases' : 'Recommendations', count: summary?.total },
        { key: 'orders', label: isHospitalAdmin ? 'Purchase requests' : 'Purchase orders', count: orders.data?.total },
      ]} />

      {tab === 'recs' && (
        <>
          {!isHospitalAdmin && <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatCard label="Recommendations" value={summary ? fmtNum(summary.total) : '-'} icon={ClipboardList} tone="navy" />
            <StatCard label="Purchase needed" value={summary ? fmtNum(summary.to_order) : '-'} icon={ShoppingCart} tone="blue" />
            <StatCard label="Covered by transfers" value={summary ? fmtNum(summary.deferred) : '-'} icon={Shuffle} tone="green" hint="Not bought: other hospitals can supply" />
            <StatCard label="Estimated cost" value={summary ? fmtInr(summary.estimated_cost, true) : '-'} icon={Wallet} tone="grey" />
            <StatCard label="Order now" value={summary ? fmtNum(summary.order_now) : '-'} icon={AlarmClock} tone={summary && summary.order_now > 0 ? 'red' : 'grey'} hint="Order date is today or earlier" />
          </div>}

          {pendingPOs > 0 && (
            <Notice tone="warn">{pendingPOs} purchase {isHospitalAdmin ? (pendingPOs === 1 ? 'request is' : 'requests are') : (pendingPOs === 1 ? 'order is' : 'orders are')} waiting for approval. <button className="font-medium underline" onClick={() => setTab('orders')}>{isHospitalAdmin ? 'Review requests' : 'Review purchase orders'}</button></Notice>
          )}

          <Card pad={false}>
            <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
              <SearchInput value={q} onChange={setQ} placeholder={multi ? 'Search medicine or hospital' : 'Search medicine'} className="w-full sm:w-64" />
              {multi && (
                <Select value={hospital} onChange={(e) => setHospital(e.target.value)} className="w-full sm:w-56" aria-label="Filter by hospital">
                  <option value="">All hospitals</option>
                  {hospitals.map((h) => <option key={h} value={h}>{h}</option>)}
                </Select>
              )}
              <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="w-full sm:w-56" aria-label="Filter by status">
                <option value="">All statuses</option>
                <option value="REQUIRED">Purchase needed</option>
                <option value="PARTIAL_REDISTRIBUTION">Part covered by transfer</option>
                <option value="DEFERRED_TO_REDISTRIBUTION">Covered by transfer</option>
              </Select>
              <FilterBar className="sm:ml-auto">
                <Segmented label="Urgency" value={urgent} onChange={setUrgent} options={[{ key: 'ALL', label: 'All' }, { key: 'NOW', label: 'Order now', count: summary?.order_now }]} />
                <Hint text="The recommended date is when an order must be placed so stock arrives before it runs out, allowing for the supplier lead time." />
              </FilterBar>
            </div>
            {recs.error && !recs.data ? <ErrorState message={recs.error} onRetry={recs.reload} /> : (
              <DataTable columns={shownColumns} rows={rows} rowKey={recKey} loading={recs.loading} pageSize={12} onRowClick={setWhy}
                initialSort={{ key: 'priority', dir: 'asc' }}
                empty={{ title: 'No procurement needed', description: 'Current stock, incoming supply and possible transfers already cover forecast demand.' }} />
            )}
          </Card>
        </>
      )}

      {tab === 'orders' && <OrdersTab orders={orders} reload={() => { orders.reload(); recs.reload() }} />}

      {why && <ReasoningModal rec={why} onClose={() => setWhy(null)} canCreate={!blocked(why)} onCreate={() => { const r = why; setWhy(null); setCreating(r) }} />}
      {creating && (
        <CreateOrderModal key={recKey(creating)} rec={creating} onClose={() => setCreating(null)}
          onCreated={(po) => {
            toast.success(`${po.po_number} created and sent for approval.`)
            setCreating(null); setTab('orders'); orders.reload(); recs.reload()
          }} />
      )}
    </div>
  )
}
