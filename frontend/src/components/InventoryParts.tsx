import clsx from 'clsx'
import { ChevronDown, Download, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Button, Field, Input, Modal, Notice, Segmented, Select, Textarea } from './ui'
import { useToast } from '../context/ToastContext'
import { api } from '../services/api'
import type { Batch, ImportResult, Medicine, StockRow } from '../types'
import { errMsg, fmtDate, fmtNum } from '../utils/format'

// ---------------------------------------------------------------- helpers ---
export const todayStr = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const num = (s: string) => (s.trim() === '' ? NaN : Number(s))
const isWhole = (n: number) => Number.isInteger(n)

type Errors = Record<string, string>

function useSubmit(open: boolean) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (open) { setError(''); setBusy(false) } }, [open])
  const run = async (fn: () => Promise<string>, done: () => void) => {
    setBusy(true); setError('')
    try {
      const msg = await fn()
      toast.success(msg)
      done()
    } catch (e) {
      setError(errMsg(e))
      toast.error(errMsg(e))
    } finally { setBusy(false) }
  }
  return { busy, error, run }
}

// ---------------------------------------------------------------- row menu ---
export interface MenuItem { label: string; icon?: LucideIcon; onClick: () => void; disabled?: boolean; title?: string; danger?: boolean }

/** "Actions" dropdown for table rows. Rendered in a portal so the table's scroll area cannot clip it. */
export function RowMenu({ items, label }: { items: MenuItem[]; label: string }) {
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!pos) return
    const close = () => setPos(null)
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) close()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey)
      window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close)
    }
  }, [pos])

  const toggle = () => {
    if (pos) { setPos(null); return }
    const r = btn.current?.getBoundingClientRect()
    if (!r) return
    const h = items.length * 36 + 8
    const top = r.bottom + 4 + h > window.innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4
    setPos({ top, right: Math.max(8, window.innerWidth - r.right) })
  }

  return (
    <>
      <button ref={btn} onClick={toggle} aria-haspopup="menu" aria-expanded={!!pos} aria-label={label} title={label}
        className="inline-flex h-8 items-center gap-1 rounded-md border border-line-strong bg-white px-2.5 text-xs font-medium text-ink hover:bg-surface">
        Actions <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
      </button>
      {pos && createPortal(
        <div ref={menu} role="menu" style={{ position: 'fixed', top: pos.top, right: pos.right }}
          className="z-[60] w-52 rounded-md border border-line bg-white py-1 shadow-pop">
          {items.map((it) => {
            const Icon = it.icon
            return (
              <button key={it.label} role="menuitem" disabled={it.disabled} title={it.title}
                onClick={() => { setPos(null); it.onClick() }}
                className={clsx('flex h-9 w-full items-center gap-2.5 px-3 text-left text-sm disabled:cursor-not-allowed disabled:text-slate-300',
                  it.danger ? 'text-crit-700 hover:bg-crit-50' : 'text-ink hover:bg-surface')}>
                {Icon && <Icon className={clsx('h-4 w-4', it.disabled ? 'text-slate-300' : it.danger ? 'text-crit-500' : 'text-slate-400')} />}
                {it.label}
              </button>
            )
          })}
        </div>, document.body)}
    </>
  )
}

// ------------------------------------------------------------ add medicine / batch ---
export interface HospitalOption { id: number; name: string }

export function AddBatchModal({ open, onClose, onDone, hospitals, medicines, categories, defaults }: {
  open: boolean; onClose: () => void; onDone: () => void; hospitals: HospitalOption[]; medicines: Medicine[]
  categories: string[]; defaults?: { hospital_id?: number; medicine_id?: number }
}) {
  const { busy, error, run } = useSubmit(open)
  const [hospitalId, setHospitalId] = useState('')
  const [mode, setMode] = useState<'existing' | 'new'>('existing')
  const [medicineId, setMedicineId] = useState('')
  const [nm, setNm] = useState({ name: '', category: '', generic_name: '', dosage_form: '', strength: '', unit: 'strip', pack_size: '1' })
  const [f, setF] = useState({ batch_number: '', quantity: '', manufacturing_date: '', expiry_date: '', unit_price: '', supplier: '', min_stock: '', max_stock: '', lead_time_days: '' })
  const [errors, setErrors] = useState<Errors>({})

  useEffect(() => {
    if (!open) return
    setHospitalId(String(defaults?.hospital_id ?? (hospitals.length === 1 ? hospitals[0].id : '')))
    setMode('existing')
    const med = medicines.find((m) => m.id === defaults?.medicine_id)
    setMedicineId(med ? String(med.id) : '')
    setNm({ name: '', category: '', generic_name: '', dosage_form: '', strength: '', unit: 'strip', pack_size: '1' })
    setF({ batch_number: '', quantity: '', manufacturing_date: '', expiry_date: '', unit_price: med ? String(med.unit_price) : '', supplier: '', min_stock: '', max_stock: '', lead_time_days: '' })
    setErrors({})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const setField = (k: keyof typeof f, v: string) => setF((s) => ({ ...s, [k]: v }))
  const pickMedicine = (id: string) => {
    setMedicineId(id)
    const m = medicines.find((x) => String(x.id) === id)
    if (m && f.unit_price === '') setField('unit_price', String(m.unit_price))
  }

  const validate = () => {
    const e: Errors = {}
    if (!hospitalId) e.hospital = 'Choose the hospital that holds this stock.'
    if (mode === 'existing' && !medicineId) e.medicine = 'Choose a medicine from the catalogue, or switch to "New medicine".'
    if (mode === 'new') {
      if (nm.name.trim().length < 2) e.nmName = 'Enter the medicine name.'
      if (nm.category.trim().length < 2) e.nmCategory = 'Enter a category, for example Antibiotic.'
      const pack = num(nm.pack_size)
      if (!isWhole(pack) || pack < 1) e.nmPack = 'Pack size must be a whole number of at least 1.'
    }
    if (!f.batch_number.trim()) e.batch_number = 'Enter the batch number printed on the pack.'
    const qty = num(f.quantity)
    if (!isWhole(qty) || qty < 1) e.quantity = 'Enter a whole quantity of at least 1.'
    if (!f.expiry_date) e.expiry_date = 'Enter the expiry date.'
    if (f.manufacturing_date && f.expiry_date && f.manufacturing_date >= f.expiry_date) e.manufacturing_date = 'Manufacturing date must be before the expiry date.'
    const price = num(f.unit_price)
    if (Number.isNaN(price) || price < 0) e.unit_price = 'Enter the price per unit (0 or more).'
    const mn = num(f.min_stock), mx = num(f.max_stock), lt = num(f.lead_time_days)
    if (f.min_stock && (!isWhole(mn) || mn < 0)) e.min_stock = 'Enter a whole number, 0 or more.'
    if (f.max_stock && (!isWhole(mx) || mx < 0)) e.max_stock = 'Enter a whole number, 0 or more.'
    if (!e.min_stock && !e.max_stock && f.min_stock && f.max_stock && mx < mn) e.max_stock = 'Maximum level cannot be below the minimum level.'
    if (f.lead_time_days && (!isWhole(lt) || lt < 1 || lt > 365)) e.lead_time_days = 'Lead time must be between 1 and 365 days.'
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const alreadyExpired = f.expiry_date && f.expiry_date < todayStr()

  const submit = () => {
    if (!validate()) return
    const body: Record<string, unknown> = {
      hospital_id: Number(hospitalId), batch_number: f.batch_number.trim(), quantity: Number(f.quantity),
      expiry_date: f.expiry_date, unit_price: Number(f.unit_price), supplier: f.supplier.trim(),
    }
    if (f.manufacturing_date) body.manufacturing_date = f.manufacturing_date
    if (f.min_stock) body.min_stock = Number(f.min_stock)
    if (f.max_stock) body.max_stock = Number(f.max_stock)
    if (f.lead_time_days) body.lead_time_days = Number(f.lead_time_days)
    if (mode === 'existing') body.medicine_id = Number(medicineId)
    else body.new_medicine = {
      name: nm.name.trim(), category: nm.category.trim(), generic_name: nm.generic_name.trim(), dosage_form: nm.dosage_form.trim(),
      strength: nm.strength.trim(), unit: nm.unit.trim() || 'unit', unit_price: Number(f.unit_price), pack_size: Number(nm.pack_size),
    }
    run(async () => {
      await api.createBatch(body)
      const medName = mode === 'existing' ? medicines.find((m) => String(m.id) === medicineId)?.name : nm.name.trim()
      return `Batch ${f.batch_number.trim()} of ${medName} was added (${fmtNum(Number(f.quantity))} units).`
    }, () => { onDone(); onClose() })
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title="Add medicine or batch"
      subtitle="Record a new batch of medicine received at a hospital. Stock is added to that hospital's inventory straight away."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={busy}>Add batch</Button></>}>
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Hospital" required error={errors.hospital} className="sm:col-span-2">
            <Select value={hospitalId} onChange={(e) => setHospitalId(e.target.value)} disabled={hospitals.length === 1}>
              {hospitals.length !== 1 && <option value="">Select a hospital</option>}
              {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </Select>
          </Field>
        </div>

        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">Medicine</h3>
            <Segmented<'existing' | 'new'> label="Medicine source" value={mode} onChange={setMode}
              options={[{ key: 'existing', label: 'Existing medicine' }, { key: 'new', label: 'New medicine' }]} />
          </div>
          {mode === 'existing' ? (
            <Field label="Medicine" required error={errors.medicine}>
              <Select value={medicineId} onChange={(e) => pickMedicine(e.target.value)}>
                <option value="">Select a medicine</option>
                {medicines.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.code})</option>)}
              </Select>
            </Field>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Medicine name" required error={errors.nmName} className="sm:col-span-2"><Input value={nm.name} onChange={(e) => setNm({ ...nm, name: e.target.value })} placeholder="e.g. Amoxicillin 500 mg" maxLength={160} /></Field>
              <Field label="Category" required error={errors.nmCategory}>
                <Input list="inv-categories" value={nm.category} onChange={(e) => setNm({ ...nm, category: e.target.value })} placeholder="e.g. Antibiotic" maxLength={80} />
                <datalist id="inv-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
              </Field>
              <Field label="Generic name"><Input value={nm.generic_name} onChange={(e) => setNm({ ...nm, generic_name: e.target.value })} maxLength={160} /></Field>
              <Field label="Dosage form"><Input value={nm.dosage_form} onChange={(e) => setNm({ ...nm, dosage_form: e.target.value })} placeholder="Tablet, injection..." maxLength={40} /></Field>
              <Field label="Strength"><Input value={nm.strength} onChange={(e) => setNm({ ...nm, strength: e.target.value })} placeholder="500 mg" maxLength={40} /></Field>
              <Field label="Counting unit" hint="What one unit of stock is, for example strip, vial or bottle."><Input value={nm.unit} onChange={(e) => setNm({ ...nm, unit: e.target.value })} maxLength={30} /></Field>
              <Field label="Pack size" error={errors.nmPack} hint="Units per pack, used to round purchase quantities."><Input type="number" min={1} value={nm.pack_size} onChange={(e) => setNm({ ...nm, pack_size: e.target.value })} /></Field>
            </div>
          )}
        </section>

        <section>
          <h3 className="mb-3 text-sm font-semibold text-ink">Batch details</h3>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Batch number" required error={errors.batch_number}><Input value={f.batch_number} onChange={(e) => setField('batch_number', e.target.value)} maxLength={60} /></Field>
            <Field label="Quantity received" required error={errors.quantity}><Input type="number" min={1} value={f.quantity} onChange={(e) => setField('quantity', e.target.value)} /></Field>
            <Field label="Manufacturing date" error={errors.manufacturing_date}><Input type="date" value={f.manufacturing_date} max={todayStr()} onChange={(e) => setField('manufacturing_date', e.target.value)} /></Field>
            <Field label="Expiry date" required error={errors.expiry_date}><Input type="date" value={f.expiry_date} onChange={(e) => setField('expiry_date', e.target.value)} /></Field>
            <Field label="Price per unit (INR)" required error={errors.unit_price}><Input type="number" min={0} step="0.01" value={f.unit_price} onChange={(e) => setField('unit_price', e.target.value)} /></Field>
            <Field label="Supplier"><Input value={f.supplier} onChange={(e) => setField('supplier', e.target.value)} maxLength={120} /></Field>
          </div>
          {alreadyExpired && <Notice tone="warn" className="mt-3">This expiry date is in the past. The batch will be recorded as expired and will not count as usable stock.</Notice>}
        </section>

        <section>
          <h3 className="mb-1 text-sm font-semibold text-ink">Stock levels <span className="font-normal text-muted">(optional)</span></h3>
          <p className="mb-3 text-xs text-muted">Set these when a medicine is first stocked at a hospital. Leave blank to keep the current levels.</p>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Minimum stock" error={errors.min_stock}><Input type="number" min={0} value={f.min_stock} onChange={(e) => setField('min_stock', e.target.value)} /></Field>
            <Field label="Maximum stock" error={errors.max_stock}><Input type="number" min={0} value={f.max_stock} onChange={(e) => setField('max_stock', e.target.value)} /></Field>
            <Field label="Supplier lead time (days)" error={errors.lead_time_days}><Input type="number" min={1} max={365} value={f.lead_time_days} onChange={(e) => setField('lead_time_days', e.target.value)} /></Field>
          </div>
        </section>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ update stock ---
type AdjustAction = 'RECEIVE' | 'WRITE_OFF' | 'ADJUST'

export function AdjustStockModal({ open, batch, onClose, onDone, initialAction }: {
  open: boolean; batch: Batch | null; onClose: () => void; onDone: () => void; initialAction?: AdjustAction
}) {
  const { busy, error, run } = useSubmit(open)
  const [action, setAction] = useState<AdjustAction>(initialAction ?? 'RECEIVE')
  const [qty, setQty] = useState('')
  const [reason, setReason] = useState('')
  const [errors, setErrors] = useState<Errors>({})

  useEffect(() => { if (open) { setAction(initialAction ?? 'RECEIVE'); setQty(''); setReason(''); setErrors({}) } }, [open, batch?.id, initialAction])
  if (!batch) return null

  const q = num(qty)
  const free = batch.quantity - batch.reserved
  const next = Number.isNaN(q) ? null : action === 'RECEIVE' ? batch.quantity + q : action === 'WRITE_OFF' ? batch.quantity - q : q

  const validate = () => {
    const e: Errors = {}
    if (!isWhole(q) || q < 0) e.qty = 'Enter a whole number.'
    else if (action === 'RECEIVE' && q < 1) e.qty = 'Enter at least 1 unit to add.'
    else if (action === 'WRITE_OFF' && (q < 1 || q > free)) e.qty = `Enter between 1 and ${fmtNum(free)} (units not reserved for transfers).`
    else if (action === 'ADJUST' && q < batch.reserved) e.qty = `Cannot be below ${fmtNum(batch.reserved)}, the units reserved for approved transfers.`
    else if (action === 'ADJUST' && q === batch.quantity) e.qty = 'This is the same as the current quantity.'
    if (action !== 'RECEIVE' && reason.trim().length < 3) e.reason = 'A reason is required, for example "damaged in storage" or "stock count correction".'
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const submit = () => {
    if (!validate()) return
    run(async () => {
      await api.adjustBatch(batch.id, { action, quantity: q, reason: reason.trim() })
      return `Stock updated: batch ${batch.batch_number} is now ${fmtNum(next ?? 0)} ${batch.unit}.`
    }, () => { onDone(); onClose() })
  }

  const labels: Record<AdjustAction, { qty: string; confirm: string }> = {
    RECEIVE: { qty: 'Units to add', confirm: 'Add stock' },
    WRITE_OFF: { qty: 'Units to remove', confirm: 'Write off stock' },
    ADJUST: { qty: 'Counted quantity (new total)', confirm: 'Set quantity' },
  }

  return (
    <Modal open={open} onClose={onClose} size="md" title={initialAction ? 'Adjust stock' : 'Update stock'} subtitle={`${batch.medicine_name} - batch ${batch.batch_number} at ${batch.hospital_name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={action === 'WRITE_OFF' ? 'danger' : 'primary'} onClick={submit} loading={busy}>{labels[action].confirm}</Button></>}>
      <div className="space-y-4">
        <div className="rounded-md bg-surface px-3 py-2.5 text-sm">
          <span className="text-muted">Current quantity: </span><strong className="tabular-nums">{fmtNum(batch.quantity)}</strong> {batch.unit}
          {batch.reserved > 0 && <span className="text-muted"> ({fmtNum(batch.reserved)} reserved for approved transfers)</span>}
          <span className="text-muted"> - expires </span>{fmtDate(batch.expiry_date)}
        </div>
        <Segmented<AdjustAction> label="Type of update" value={action} onChange={(a) => { setAction(a); setErrors({}) }}
          options={[{ key: 'RECEIVE', label: 'Receive stock' }, { key: 'WRITE_OFF', label: 'Write off' }, { key: 'ADJUST', label: 'Stock count correction' }]} />
        <Field label={labels[action].qty} required error={errors.qty}>
          <Input type="number" min={0} value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
        </Field>
        <Field label="Reason" required={action !== 'RECEIVE'} error={errors.reason} hint={action === 'RECEIVE' ? 'Optional, for example the delivery note number.' : undefined}>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={255} />
        </Field>
        {next !== null && !errors.qty && (
          <p className="text-sm text-ink">New quantity after this update: <strong className="tabular-nums">{fmtNum(next)}</strong> {batch.unit}</p>
        )}
        <p className="text-xs text-muted">Stock can never go below zero, and units reserved for approved transfers cannot be written off. Every change is recorded in the movement history.</p>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  )
}

// ------------------------------------------------------------------ edit batch ---
export function EditBatchModal({ open, batch, onClose, onDone }: { open: boolean; batch: Batch | null; onClose: () => void; onDone: () => void }) {
  const { busy, error, run } = useSubmit(open)
  const [f, setF] = useState({ expiry_date: '', manufacturing_date: '', unit_price: '', supplier: '' })
  const [errors, setErrors] = useState<Errors>({})

  useEffect(() => {
    if (open && batch) {
      setF({ expiry_date: batch.expiry_date, manufacturing_date: batch.manufacturing_date ?? '', unit_price: String(batch.unit_price), supplier: batch.supplier })
      setErrors({})
    }
  }, [open, batch])
  if (!batch) return null

  const submit = () => {
    const e: Errors = {}
    if (!f.expiry_date) e.expiry_date = 'Enter the expiry date.'
    if (f.manufacturing_date && f.expiry_date && f.manufacturing_date >= f.expiry_date) e.manufacturing_date = 'Manufacturing date must be before the expiry date.'
    const price = num(f.unit_price)
    if (Number.isNaN(price) || price < 0) e.unit_price = 'Enter the price per unit (0 or more).'
    setErrors(e)
    if (Object.keys(e).length) return
    const body: Record<string, unknown> = { expiry_date: f.expiry_date, unit_price: price, supplier: f.supplier.trim() }
    if (f.manufacturing_date) body.manufacturing_date = f.manufacturing_date
    run(async () => { await api.patchBatch(batch.id, body); return `Batch ${batch.batch_number} was updated.` }, () => { onDone(); onClose() })
  }

  return (
    <Modal open={open} onClose={onClose} size="md" title="Edit batch details" subtitle={`${batch.medicine_name} - batch ${batch.batch_number} at ${batch.hospital_name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={busy}>Save changes</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Expiry date" required error={errors.expiry_date}><Input type="date" value={f.expiry_date} onChange={(e) => setF({ ...f, expiry_date: e.target.value })} /></Field>
        <Field label="Manufacturing date" error={errors.manufacturing_date}><Input type="date" value={f.manufacturing_date} onChange={(e) => setF({ ...f, manufacturing_date: e.target.value })} /></Field>
        <Field label="Price per unit (INR)" required error={errors.unit_price}><Input type="number" min={0} step="0.01" value={f.unit_price} onChange={(e) => setF({ ...f, unit_price: e.target.value })} /></Field>
        <Field label="Supplier"><Input value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} maxLength={120} /></Field>
      </div>
      <p className="mt-3 text-xs text-muted">To change the quantity, use "Update stock" so the change is recorded in the movement history.</p>
      {error && <Notice tone="danger" className="mt-3">{error}</Notice>}
    </Modal>
  )
}

// --------------------------------------------------------------- stock levels ---
export function StockLevelsModal({ open, row, onClose, onDone }: { open: boolean; row: StockRow | null; onClose: () => void; onDone: () => void }) {
  const { busy, error, run } = useSubmit(open)
  const [f, setF] = useState({ min_stock: '', max_stock: '', lead_time_days: '', supplier: '' })
  const [errors, setErrors] = useState<Errors>({})

  useEffect(() => {
    if (open && row) {
      setF({ min_stock: String(row.min_stock), max_stock: String(row.max_stock), lead_time_days: String(row.lead_time_days), supplier: row.supplier })
      setErrors({})
    }
  }, [open, row])
  if (!row) return null

  const submit = () => {
    const e: Errors = {}
    const mn = num(f.min_stock), mx = num(f.max_stock), lt = num(f.lead_time_days)
    if (!isWhole(mn) || mn < 0) e.min_stock = 'Enter a whole number, 0 or more.'
    if (!isWhole(mx) || mx < 0) e.max_stock = 'Enter a whole number, 0 or more.'
    if (!e.min_stock && !e.max_stock && mx < mn) e.max_stock = 'Maximum level cannot be below the minimum level.'
    if (!isWhole(lt) || lt < 1 || lt > 365) e.lead_time_days = 'Lead time must be between 1 and 365 days.'
    setErrors(e)
    if (Object.keys(e).length) return
    run(async () => {
      await api.updatePolicy(row.hospital_id, row.medicine_id, { min_stock: mn, max_stock: mx, lead_time_days: lt, supplier: f.supplier.trim() })
      return `Stock levels for ${row.medicine_name} were saved.`
    }, () => { onDone(); onClose() })
  }

  return (
    <Modal open={open} onClose={onClose} size="md" title="Edit stock levels" subtitle={`${row.medicine_name} at ${row.hospital_name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={busy}>Save levels</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Minimum stock" required error={errors.min_stock} hint="Below this level the medicine is flagged as low stock, and it is never transferred away."><Input type="number" min={0} value={f.min_stock} onChange={(e) => setF({ ...f, min_stock: e.target.value })} /></Field>
        <Field label="Maximum stock" required error={errors.max_stock} hint="Above this level the medicine is treated as overstock."><Input type="number" min={0} value={f.max_stock} onChange={(e) => setF({ ...f, max_stock: e.target.value })} /></Field>
        <Field label="Supplier lead time (days)" required error={errors.lead_time_days} hint="How long a purchase order usually takes to arrive."><Input type="number" min={1} max={365} value={f.lead_time_days} onChange={(e) => setF({ ...f, lead_time_days: e.target.value })} /></Field>
        <Field label="Usual supplier"><Input value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} maxLength={120} /></Field>
      </div>
      {error && <Notice tone="danger" className="mt-3">{error}</Notice>}
    </Modal>
  )
}

// ---------------------------------------------------------------- dispensing ---
export function DispenseModal({ open, onClose, onDone, hospitals, stockRows, defaults }: {
  open: boolean; onClose: () => void; onDone: () => void; hospitals: HospitalOption[]; stockRows: StockRow[]
  defaults?: { hospital_id?: number; medicine_id?: number }
}) {
  const { busy, error, run } = useSubmit(open)
  const [hospitalId, setHospitalId] = useState('')
  const [medicineId, setMedicineId] = useState('')
  const [qty, setQty] = useState('')
  const [date, setDate] = useState(todayStr())
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<Errors>({})

  useEffect(() => {
    if (!open) return
    setHospitalId(String(defaults?.hospital_id ?? (hospitals.length === 1 ? hospitals[0].id : '')))
    setMedicineId(defaults?.medicine_id ? String(defaults.medicine_id) : '')
    setQty(''); setDate(todayStr()); setNote(''); setErrors({})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const options = useMemo(() => stockRows.filter((r) => String(r.hospital_id) === hospitalId).sort((a, b) => a.medicine_name.localeCompare(b.medicine_name)), [stockRows, hospitalId])
  const selected = options.find((r) => String(r.medicine_id) === medicineId)

  const submit = () => {
    const e: Errors = {}
    const q = num(qty)
    if (!hospitalId) e.hospital = 'Choose a hospital.'
    if (!medicineId) e.medicine = 'Choose the medicine that was dispensed.'
    if (!isWhole(q) || q < 1) e.qty = 'Enter a whole quantity of at least 1.'
    else if (selected && q > selected.usable_stock) e.qty = `Only ${fmtNum(selected.usable_stock)} ${selected.unit} of usable stock is available.`
    if (date > todayStr()) e.date = 'Dispensing cannot be recorded for a future date.'
    setErrors(e)
    if (Object.keys(e).length) return
    run(async () => {
      const res = await api.recordConsumption({ hospital_id: Number(hospitalId), medicine_id: Number(medicineId), quantity: q, usage_date: date, note: note.trim() || undefined })
      const used = res.batches.map((b) => `${b.batch_number} (${fmtNum(b.quantity)})`).join(', ')
      return `Recorded ${fmtNum(res.dispensed)} units dispensed, earliest expiry first${used ? `: ${used}` : ''}.`
    }, () => { onDone(); onClose() })
  }

  return (
    <Modal open={open} onClose={onClose} size="md" title="Record dispensing" subtitle="Deduct medicine that was given to patients. Batches closest to expiry are used first."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={busy}>Record dispensing</Button></>}>
      <div className="space-y-4">
        <Field label="Hospital" required error={errors.hospital}>
          <Select value={hospitalId} onChange={(e) => { setHospitalId(e.target.value); setMedicineId('') }} disabled={hospitals.length === 1}>
            {hospitals.length !== 1 && <option value="">Select a hospital</option>}
            {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </Select>
        </Field>
        <Field label="Medicine" required error={errors.medicine} hint={selected ? `Usable stock: ${fmtNum(selected.usable_stock)} ${selected.unit}` : undefined}>
          <Select value={medicineId} onChange={(e) => setMedicineId(e.target.value)} disabled={!hospitalId}>
            <option value="">{hospitalId ? 'Select a medicine' : 'Choose a hospital first'}</option>
            {options.map((r) => <option key={r.medicine_id} value={r.medicine_id}>{r.medicine_name} ({fmtNum(r.usable_stock)} in stock)</option>)}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Quantity dispensed" required error={errors.qty}><Input type="number" min={1} value={qty} onChange={(e) => setQty(e.target.value)} /></Field>
          <Field label="Date" required error={errors.date}><Input type="date" max={todayStr()} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={255} placeholder="Optional, for example ward or department" /></Field>
        <p className="text-xs text-muted">Dispensing records also feed the shortage forecasts.</p>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  )
}

// -------------------------------------------------------------------- CSV import ---
export function ImportCsvModal({ open, onClose, onDone, hospitals }: { open: boolean; onClose: () => void; onDone: () => void; hospitals: HospitalOption[] }) {
  const toast = useToast()
  const [hospitalId, setHospitalId] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<ImportResult | null>(null)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setHospitalId(hospitals.length === 1 ? String(hospitals[0].id) : '')
      setFile(null); setError(''); setResult(null); setBusy(false)
      if (input.current) input.current.value = ''
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  const pick = (f: File | null) => {
    setResult(null)
    if (f && !f.name.toLowerCase().endsWith('.csv')) { setFile(null); setError('Please choose a .csv file.'); return }
    if (f && f.size > 2_000_000) { setFile(null); setError('This file is larger than the 2 MB limit.'); return }
    setError(''); setFile(f)
  }

  const submit = async () => {
    if (!hospitalId) { setError('Choose the hospital to import into.'); return }
    if (!file) { setError('Choose a CSV file to upload.'); return }
    setBusy(true); setError('')
    try {
      const res = await api.importCsv(Number(hospitalId), file)
      setResult(res)
      if (res.created > 0) { toast.success(`Imported ${res.created} batch${res.created === 1 ? '' : 'es'}${res.skipped ? `, ${res.skipped} skipped` : ''}.`); onDone() }
      else toast.info('No batches were imported. Check the rows listed below.')
    } catch (e) {
      setError(errMsg(e)); toast.error(errMsg(e))
    } finally { setBusy(false) }
  }

  const sample = async () => { try { await api.downloadSampleCsv() } catch (e) { toast.error(errMsg(e)) } }

  return (
    <Modal open={open} onClose={onClose} size="lg" title="Import stock from CSV" subtitle="Upload a spreadsheet saved as CSV to add many batches at once."
      footer={result
        ? <Button onClick={onClose}>Done</Button>
        : <><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={busy} disabled={!file}>Import file</Button></>}>
      <div className="space-y-4">
        <Field label="Import into hospital" required>
          <Select value={hospitalId} onChange={(e) => setHospitalId(e.target.value)} disabled={hospitals.length === 1 || !!result}>
            {hospitals.length !== 1 && <option value="">Select a hospital</option>}
            {hospitals.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
          </Select>
        </Field>
        <Field label="CSV file" required hint="Maximum 2 MB. Dates use the format YYYY-MM-DD.">
          <input ref={input} type="file" accept=".csv,text/csv" disabled={!!result} onChange={(e) => pick(e.target.files?.[0] ?? null)}
            className="block w-full text-sm text-ink file:mr-3 file:h-9 file:cursor-pointer file:rounded-md file:border file:border-line-strong file:bg-white file:px-3 file:text-sm file:font-medium file:text-ink hover:file:bg-surface" />
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface px-3 py-2.5 text-sm">
          <span className="text-slate-600">Columns: medicine_name, category, batch_number, quantity, expiry_date, unit_price, supplier, min_stock, max_stock. Not sure about the layout?</span>
          <Button variant="secondary" size="sm" icon={<Download className="h-3.5 w-3.5" />} onClick={sample}>Download sample CSV</Button>
        </div>
        {error && <Notice tone="danger">{error}</Notice>}
        {result && (
          <div className="space-y-3">
            <Notice tone={result.created > 0 ? 'ok' : 'warn'} title="Import finished">
              {result.created} batch{result.created === 1 ? '' : 'es'} imported, {result.skipped} row{result.skipped === 1 ? '' : 's'} skipped.
            </Notice>
            {result.errors.length > 0 && (
              <div className="max-h-56 overflow-y-auto rounded-md border border-line">
                <table className="w-full text-sm">
                  <thead><tr><th className="th w-20">Row</th><th className="th">Problem</th></tr></thead>
                  <tbody>{result.errors.map((er, i) => <tr key={i}><td className="td tabular-nums">{er.row}</td><td className="td">{er.error}</td></tr>)}</tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}
