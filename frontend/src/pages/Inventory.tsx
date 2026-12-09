import { Layers, PackagePlus, Pencil, Plus, Power, PowerOff, SlidersHorizontal, Syringe, Upload, ArrowUpDown } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import {
  AddBatchModal, AdjustStockModal, DispenseModal, EditBatchModal, ImportCsvModal, RowMenu, StockLevelsModal, type MenuItem,
} from '../components/InventoryParts'
import {
  Button, Card, ConfirmModal, DataTable, ErrorState, FilterBar, PageHeader, Pill, ReasonModal, RiskBadge, SearchInput, Select,
  SimulatedTag, StockBadge, Tabs, type Column,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useDebounced, useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { Batch, Movement, StockRow } from '../types'
import { MOVEMENT_LABEL, RISK_ORDER, errMsg, fmtDate, fmtDateTime, fmtInr, fmtNum } from '../utils/format'

type Tab = 'stock' | 'batches' | 'movements'
type ExpiryFilter = 'ALL' | 'EXPIRED' | 'D30' | 'D60' | 'LATER'

const daysUntil = (iso: string | null): number | null => {
  if (!iso) return null
  const today = new Date(new Date().toDateString()).getTime()
  return Math.round((new Date(`${iso}T00:00:00`).getTime() - today) / 86400000)
}

const stockMatchesExpiry = (r: StockRow, f: ExpiryFilter) => {
  if (f === 'ALL') return true
  if (f === 'EXPIRED') return r.expired_qty > 0
  const d = daysUntil(r.nearest_expiry)
  if (f === 'D30') return d !== null && d <= 30
  if (f === 'D60') return d !== null && d <= 60
  return d === null || d > 60
}

const batchMatchesExpiry = (b: Batch, f: ExpiryFilter) => {
  const d = b.days_to_expiry
  if (f === 'ALL') return true
  if (f === 'EXPIRED') return d < 0
  if (f === 'D30') return d >= 0 && d <= 30
  if (f === 'D60') return d >= 0 && d <= 60
  return d > 60
}

function ExpiryCell({ date, days }: { date: string | null; days: number | null }) {
  if (!date || days === null) return <span className="text-muted">-</span>
  const text = days < 0 ? `Expired ${-days} day${days === -1 ? '' : 's'} ago` : days === 0 ? 'Expires today' : `${days} day${days === 1 ? '' : 's'} left`
  const tone = days < 0 ? 'text-crit-700' : days <= 30 ? 'text-warn-700' : 'text-muted'
  return <div className="whitespace-nowrap"><p>{fmtDate(date)}</p><p className={`text-xs ${tone}`}>{text}</p></div>
}

const BATCH_PILL: Record<Batch['status'], { cls: string; label: string }> = {
  ACTIVE: { cls: 'bg-ok-50 text-ok-700', label: 'Active' },
  EXPIRING: { cls: 'bg-warn-50 text-warn-700', label: 'Expiring soon' },
  EXPIRED: { cls: 'bg-crit-50 text-crit-700', label: 'Expired' },
  INACTIVE: { cls: 'bg-slate-100 text-slate-600', label: 'Deactivated' },
}

type ModalState =
  | null
  | { kind: 'add'; defaults?: { hospital_id?: number; medicine_id?: number } }
  | { kind: 'dispense'; defaults?: { hospital_id?: number; medicine_id?: number } }
  | { kind: 'import' }
  | { kind: 'levels'; row: StockRow }
  | { kind: 'adjust'; batch: Batch }
  | { kind: 'editBatch'; batch: Batch }
  | { kind: 'deactivate'; batch: Batch }
  | { kind: 'reactivate'; batch: Batch }

export default function Inventory() {
  const { canEditHospital, isManager } = useAuth()
  const toast = useToast()
  const loc = useLocation()
  const initial = new URLSearchParams(loc.search)

  const [tab, setTab] = useState<Tab>(initial.get('tab') === 'movements' ? 'movements' : 'stock')
  const [search, setSearch] = useState(initial.get('q') ?? '')
  const [hospitalId, setHospitalId] = useState(initial.get('hospital') ?? '')
  const [category, setCategory] = useState('')
  const [stockStatus, setStockStatus] = useState('')
  const [batchStatus, setBatchStatus] = useState('')
  const [expiry, setExpiry] = useState<ExpiryFilter>('ALL')
  const [moveType, setMoveType] = useState('')
  const [modal, setModal] = useState<ModalState>(null)
  const [mutating, setMutating] = useState(false)
  const dq = useDebounced(search.trim(), 300)

  // The global search and hospital pages link here with ?q= and ?hospital=
  useEffect(() => {
    const p = new URLSearchParams(loc.search)
    if (p.has('q') || p.has('hospital')) { setSearch(p.get('q') ?? ''); setHospitalId(p.get('hospital') ?? '') }
  }, [loc.key, loc.search])

  const stockAll = useQuery(() => api.stock(), [])
  const medicines = useQuery(() => api.medicines(), [])
  const hospitalDir = useQuery(() => api.hospitals(), [])
  const batches = useQuery(async () => (tab === 'batches'
    ? api.batches({ hospital_id: hospitalId, category, q: dq, status: batchStatus, limit: 1000 })
    : null), [tab, hospitalId, category, dq, batchStatus])
  const moves = useQuery(async () => (tab === 'movements'
    ? api.movements({ hospital_id: hospitalId, movement_type: moveType, limit: 300 })
    : null), [tab, hospitalId, moveType])

  // The manager's stock table also names the batch to use next, which only the batch list knows.
  const lots = useQuery(async () => (isManager ? api.batches({ limit: 1000 }) : null), [isManager])

  const refresh = () => { stockAll.reload(); batches.reload(); moves.reload(); lots.reload() }
  const lotsByMedicine = useMemo(() => {
    const m = new Map<number, Batch[]>()
    for (const b of lots.data?.items ?? []) {
      if (!b.is_active || b.quantity <= 0) continue
      m.set(b.medicine_id, [...(m.get(b.medicine_id) ?? []), b])
    }
    m.forEach((list) => list.sort((a, b) => a.expiry_date.localeCompare(b.expiry_date)))
    return m
  }, [lots.data])
  /** First Expiry, First Out: the earliest-expiring batch that can still be dispensed. */
  const nextBatch = (r: StockRow) => (lotsByMedicine.get(r.medicine_id) ?? []).find((b) => b.days_to_expiry >= 0 && b.available > 0)

  const stockRows = useMemo(() => stockAll.data?.items ?? [], [stockAll.data])
  const categories = stockAll.data?.categories ?? []
  const hospitalOptions = useMemo(() => {
    const m = new Map<number, string>()
    stockRows.forEach((r) => m.set(r.hospital_id, r.hospital_name))
    return [...m.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  }, [stockRows])
  const multi = hospitalOptions.length > 1
  const writable = useMemo(() => (hospitalDir.data?.items ?? []).filter((h) => canEditHospital(h.id)).map((h) => ({ id: h.id, name: h.name })), [hospitalDir.data, canEditHospital])
  const stockByKey = useMemo(() => new Map(stockRows.map((r) => [`${r.hospital_id}-${r.medicine_id}`, r])), [stockRows])

  const filteredStock = useMemo(() => {
    const s = dq.toLowerCase()
    return stockRows.filter((r) =>
      (!hospitalId || String(r.hospital_id) === hospitalId) && (!category || r.category === category) && (!stockStatus || r.status === stockStatus) &&
      stockMatchesExpiry(r, expiry) && (!s || `${r.medicine_name} ${r.medicine_code} ${r.hospital_name} ${r.category}`.toLowerCase().includes(s)))
  }, [stockRows, hospitalId, category, stockStatus, expiry, dq])

  const filteredBatches = useMemo(() => (batches.data?.items ?? []).filter((b) => batchMatchesExpiry(b, expiry)), [batches.data, expiry])

  const close = () => setModal(null)

  const openBatches = (r: StockRow) => { setTab('batches'); setSearch(r.medicine_name); setHospitalId(String(r.hospital_id)); setCategory(''); setBatchStatus(''); setExpiry('ALL') }

  const adjustStock = (r: StockRow) => {
    const list = lotsByMedicine.get(r.medicine_id) ?? []
    if (list.length === 1) { setModal({ kind: 'adjust', batch: list[0] }); return }
    openBatches(r)
    toast.info(list.length ? 'Choose the batch to adjust, then open Actions.' : 'This medicine has no batch to adjust. Use Add stock instead.')
  }

  const doDeactivate = async (reason: string) => {
    if (modal?.kind !== 'deactivate') return
    setMutating(true)
    try {
      await api.deactivateBatch(modal.batch.id, reason)
      toast.success(`Batch ${modal.batch.batch_number} was deactivated and no longer counts as stock.`)
      refresh(); close()
    } catch (e) { toast.error(errMsg(e)) } finally { setMutating(false) }
  }
  const doReactivate = async () => {
    if (modal?.kind !== 'reactivate') return
    setMutating(true)
    try {
      await api.reactivateBatch(modal.batch.id)
      toast.success(`Batch ${modal.batch.batch_number} is active again.`)
      refresh(); close()
    } catch (e) { toast.error(errMsg(e)) } finally { setMutating(false) }
  }

  // ------------------------------------------------------------------ columns
  const hospitalCol = <T extends { hospital_name: string }>(): Column<T>[] => (multi
    ? [{ key: 'hospital', header: 'Hospital', sortValue: (r) => r.hospital_name, render: (r) => <span className="whitespace-nowrap">{r.hospital_name}</span> }]
    : [])

  const stockColumns: Column<StockRow>[] = [
    {
      key: 'medicine', header: 'Medicine', sortValue: (r) => r.medicine_name.toLowerCase(),
      render: (r) => <div className="min-w-[180px]"><p className="font-medium text-ink">{r.medicine_name}</p><p className="text-xs text-muted">{r.medicine_code}</p></div>,
    },
    { key: 'category', header: 'Category', sortValue: (r) => r.category, hideOnMobile: true },
    ...hospitalCol<StockRow>(),
    {
      key: 'qty', header: 'Available quantity', align: 'right', sortValue: (r) => r.usable_stock,
      render: (r) => (
        <div>
          <span className="tabular-nums">{fmtNum(r.usable_stock)}</span> <span className="text-xs text-muted">{r.unit}</span>
          {r.reserved > 0 && <p className="text-xs text-muted">{fmtNum(r.reserved)} reserved</p>}
          {r.expired_qty > 0 && <p className="text-xs text-crit-700">{fmtNum(r.expired_qty)} expired</p>}
        </div>
      ),
    },
    { key: 'min', header: 'Minimum stock', align: 'right', sortValue: (r) => r.min_stock, render: (r) => fmtNum(r.min_stock) },
    { key: 'expiry', header: 'Nearest expiry', sortValue: (r) => r.nearest_expiry, render: (r) => <ExpiryCell date={r.nearest_expiry} days={daysUntil(r.nearest_expiry)} /> },
    { key: 'status', header: 'Stock status', sortValue: (r) => r.status, render: (r) => <StockBadge status={r.status} /> },
    { key: 'risk', header: <span title="How likely this medicine is to run out soon, based on the forecast">Shortage risk</span>, sortValue: (r) => RISK_ORDER.indexOf(r.risk), render: (r) => <RiskBadge risk={r.risk} /> },
    {
      key: 'actions', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (r) => {
        const items: MenuItem[] = []
        if (canEditHospital(r.hospital_id)) {
          items.push(
            { label: 'Add batch', icon: PackagePlus, onClick: () => setModal({ kind: 'add', defaults: { hospital_id: r.hospital_id, medicine_id: r.medicine_id } }) },
            { label: 'Record dispensing', icon: Syringe, onClick: () => setModal({ kind: 'dispense', defaults: { hospital_id: r.hospital_id, medicine_id: r.medicine_id } }) },
            { label: 'Edit stock levels', icon: SlidersHorizontal, onClick: () => setModal({ kind: 'levels', row: r }) },
          )
        }
        items.push({ label: 'View batches', icon: Layers, onClick: () => openBatches(r) })
        return <RowMenu items={items} label={`Actions for ${r.medicine_name}`} />
      },
    },
  ]

  const managerColumns: Column<StockRow>[] = [
    { ...stockColumns[0], header: 'Medicine name' },
    ...stockColumns.filter((c) => c.key === 'qty' || c.key === 'min'),
    {
      key: 'batch', header: <span title="The batch that is dispensed first because it expires first">Batch number</span>,
      sortValue: (r) => nextBatch(r)?.batch_number ?? null,
      render: (r) => {
        const b = nextBatch(r)
        const others = (lotsByMedicine.get(r.medicine_id)?.length ?? 0) - (b ? 1 : 0)
        return (
          <div className="whitespace-nowrap">
            <p className="font-mono text-[13px]">{b?.batch_number ?? '-'}</p>
            {others > 0 && <button className="text-xs font-medium text-brand-700 hover:underline" onClick={() => openBatches(r)}>+{others} more {others === 1 ? 'batch' : 'batches'}</button>}
          </div>
        )
      },
    },
    {
      key: 'expiry', header: 'Expiry date', sortValue: (r) => nextBatch(r)?.expiry_date ?? null,
      render: (r) => { const b = nextBatch(r); return <ExpiryCell date={b?.expiry_date ?? null} days={b?.days_to_expiry ?? null} /> },
    },
    ...stockColumns.filter((c) => c.key === 'status'),
    {
      key: 'actions', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (r) => (
        <RowMenu label={`Actions for ${r.medicine_name}`} items={[
          { label: 'Add stock', icon: PackagePlus, onClick: () => setModal({ kind: 'add', defaults: { hospital_id: r.hospital_id, medicine_id: r.medicine_id } }) },
          { label: 'Record dispensing', icon: Syringe, onClick: () => setModal({ kind: 'dispense', defaults: { hospital_id: r.hospital_id, medicine_id: r.medicine_id } }) },
          { label: 'Adjust stock', icon: ArrowUpDown, onClick: () => adjustStock(r) },
          { label: 'Set min / max stock', icon: SlidersHorizontal, onClick: () => setModal({ kind: 'levels', row: r }) },
          { label: 'View batches', icon: Layers, onClick: () => openBatches(r) },
        ]} />
      ),
    },
  ]

  const batchColumns: Column<Batch>[] = [
    {
      key: 'medicine', header: 'Medicine', sortValue: (b) => b.medicine_name.toLowerCase(),
      render: (b) => <div className="min-w-[170px]"><p className="font-medium text-ink">{b.medicine_name}</p></div>,
    },
    { key: 'code', header: 'Medicine ID', sortValue: (b) => b.medicine_code, render: (b) => <span className="font-mono text-[13px]">{b.medicine_code}</span>, hideOnMobile: true },
    { key: 'category', header: 'Category', sortValue: (b) => b.category, hideOnMobile: true },
    {
      key: 'batch', header: 'Batch number', sortValue: (b) => b.batch_number,
      render: (b) => <div className="whitespace-nowrap"><span className="font-mono text-[13px]">{b.batch_number}</span>{!b.is_active && <Pill className={`ml-2 ${BATCH_PILL.INACTIVE.cls}`}>{BATCH_PILL.INACTIVE.label}</Pill>}</div>,
    },
    {
      key: 'qty', header: 'Available quantity', align: 'right', sortValue: (b) => b.available,
      render: (b) => (
        <div>
          <span className="tabular-nums">{fmtNum(b.available)}</span> <span className="text-xs text-muted">{b.unit}</span>
          {b.reserved > 0 && <p className="text-xs text-muted">{fmtNum(b.quantity)} on hand, {fmtNum(b.reserved)} reserved</p>}
        </div>
      ),
    },
    { key: 'min', header: 'Minimum stock', align: 'right', sortValue: (b) => stockByKey.get(`${b.hospital_id}-${b.medicine_id}`)?.min_stock ?? null, render: (b) => { const s = stockByKey.get(`${b.hospital_id}-${b.medicine_id}`); return s ? fmtNum(s.min_stock) : '-' } },
    { key: 'expiry', header: 'Expiry date', sortValue: (b) => b.expiry_date, render: (b) => <ExpiryCell date={b.expiry_date} days={b.days_to_expiry} /> },
    ...hospitalCol<Batch>(),
    {
      key: 'status', header: 'Stock status', sortValue: (b) => stockByKey.get(`${b.hospital_id}-${b.medicine_id}`)?.status ?? null,
      render: (b) => { const s = stockByKey.get(`${b.hospital_id}-${b.medicine_id}`); return s ? <StockBadge status={s.status} /> : <span className="text-muted">-</span> },
    },
    {
      key: 'actions', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (b) => {
        if (!canEditHospital(b.hospital_id)) return null
        const items: MenuItem[] = []
        if (b.is_active) items.push({ label: isManager ? 'Adjust stock' : 'Update stock', icon: ArrowUpDown, onClick: () => setModal({ kind: 'adjust', batch: b }) })
        items.push({ label: 'Edit batch details', icon: Pencil, onClick: () => setModal({ kind: 'editBatch', batch: b }) })
        items.push(b.is_active
          ? { label: 'Deactivate batch', icon: PowerOff, danger: true, disabled: b.reserved > 0, title: b.reserved > 0 ? 'Reserved for an approved transfer' : undefined, onClick: () => setModal({ kind: 'deactivate', batch: b }) }
          : { label: 'Reactivate batch', icon: Power, onClick: () => setModal({ kind: 'reactivate', batch: b }) })
        return <RowMenu items={items} label={`Actions for batch ${b.batch_number}`} />
      },
    },
  ]

  const moveColumns: Column<Movement>[] = [
    { key: 'when', header: 'Date and time', sortValue: (m) => m.created_at, render: (m) => <span className="whitespace-nowrap">{fmtDateTime(m.created_at)}</span> },
    ...hospitalCol<Movement>(),
    { key: 'medicine', header: 'Medicine', sortValue: (m) => m.medicine_name.toLowerCase(), render: (m) => <span className="font-medium text-ink">{m.medicine_name}</span> },
    { key: 'batch', header: 'Batch', render: (m) => <span className="font-mono text-[13px]">{m.batch_number || '-'}</span> },
    { key: 'type', header: 'Type', sortValue: (m) => m.movement_type, render: (m) => <Pill className="bg-slate-100 text-slate-600">{MOVEMENT_LABEL[m.movement_type] ?? m.movement_type}</Pill> },
    {
      key: 'change', header: 'Change', align: 'right', sortValue: (m) => m.quantity_change,
      render: (m) => <span className={m.quantity_change < 0 ? 'text-crit-700' : 'text-ok-700'}>{m.quantity_change > 0 ? '+' : ''}{fmtNum(m.quantity_change)}</span>,
    },
    { key: 'balance', header: 'Balance after', align: 'right', render: (m) => (m.balance_after === null ? '-' : fmtNum(m.balance_after)) },
    { key: 'note', header: 'Note', hideOnMobile: true, render: (m) => <span className="block max-w-[260px] truncate text-slate-600" title={m.note}>{m.note || '-'}</span> },
    { key: 'user', header: 'Recorded by', hideOnMobile: true, render: (m) => <span className="whitespace-nowrap text-slate-600">{m.user}</span> },
  ]

  const anyFilter = !!(search || hospitalId || category || stockStatus || batchStatus || expiry !== 'ALL' || moveType)
  const clearFilters = () => { setSearch(''); setHospitalId(''); setCategory(''); setStockStatus(''); setBatchStatus(''); setExpiry('ALL'); setMoveType('') }

  const stockValue = useMemo(() => filteredStock.reduce((s, r) => s + r.value, 0), [filteredStock])
  const activeError = tab === 'stock' ? stockAll.error && !stockAll.data ? stockAll.error : null
    : tab === 'batches' ? (batches.error && !batches.data ? batches.error : null) : (moves.error && !moves.data ? moves.error : null)
  const retry = tab === 'stock' ? stockAll.reload : tab === 'batches' ? batches.reload : moves.reload

  return (
    <div className="space-y-5">
      <PageHeader title="Medicine Inventory"
        description={isManager
          ? 'Dispensing always uses the batch that expires first (FEFO). Use Actions on a row to adjust stock or set the minimum and maximum.'
          : `${multi ? 'Stock held at each hospital' : "Your hospital's stock"}, by medicine and by batch. Changes you make here are recorded in the movement history.`}
        actions={writable.length > 0 && (
          <>
            <Button variant="secondary" icon={<Upload className="h-4 w-4" />} onClick={() => setModal({ kind: 'import' })}>Import CSV</Button>
            <Button variant="secondary" icon={<Syringe className="h-4 w-4" />} onClick={() => setModal({ kind: 'dispense' })}>Record dispensing</Button>
            <Button icon={<Plus className="h-4 w-4" />} onClick={() => setModal({ kind: 'add' })}>{isManager ? 'Add stock' : 'Add medicine / batch'}</Button>
          </>
        )} />

      <div>
        <Tabs<Tab> value={tab} onChange={setTab}
          tabs={[
            { key: 'stock', label: 'Stock by medicine', count: stockAll.data ? filteredStock.length : undefined },
            { key: 'batches', label: 'Batches', count: batches.data ? filteredBatches.length : undefined },
            { key: 'movements', label: 'Movement history' },
          ]} />

        <Card pad={false}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
            <FilterBar>
              <SearchInput value={search} onChange={setSearch} className="w-64"
                placeholder={tab === 'batches' ? 'Search medicine, batch or supplier' : tab === 'movements' ? 'Search is not used here' : 'Search medicine or ID'} />
              {multi && (
                <Select value={hospitalId} onChange={(e) => setHospitalId(e.target.value)} className="w-52" aria-label="Filter by hospital">
                  <option value="">All hospitals</option>
                  {hospitalOptions.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                </Select>
              )}
              {tab !== 'movements' && (
                <Select value={category} onChange={(e) => setCategory(e.target.value)} className="w-48" aria-label="Filter by category">
                  <option value="">All categories</option>
                  {categories.map((c) => <option key={c}>{c}</option>)}
                </Select>
              )}
              {tab === 'stock' && (
                <Select value={stockStatus} onChange={(e) => setStockStatus(e.target.value)} className="w-44" aria-label="Filter by stock status">
                  <option value="">All stock statuses</option>
                  <option value="OUT_OF_STOCK">Out of stock</option>
                  <option value="BELOW_MIN">Below minimum</option>
                  <option value="NORMAL">Normal</option>
                  <option value="OVERSTOCK">Overstock</option>
                </Select>
              )}
              {tab === 'batches' && (
                <Select value={batchStatus} onChange={(e) => setBatchStatus(e.target.value)} className="w-44" aria-label="Filter by batch status">
                  <option value="">All batch statuses</option>
                  <option value="ACTIVE">Active</option>
                  <option value="EXPIRING">Expiring within 30 days</option>
                  <option value="EXPIRED">Expired</option>
                  <option value="INACTIVE">Deactivated</option>
                </Select>
              )}
              {tab !== 'movements' && (
                <Select value={expiry} onChange={(e) => setExpiry(e.target.value as ExpiryFilter)} className="w-52" aria-label="Filter by expiry">
                  <option value="ALL">Any expiry date</option>
                  <option value="EXPIRED">Already expired</option>
                  <option value="D30">Expiring within 30 days</option>
                  <option value="D60">Expiring within 60 days</option>
                  <option value="LATER">Expiring after 60 days</option>
                </Select>
              )}
              {tab === 'movements' && (
                <Select value={moveType} onChange={(e) => setMoveType(e.target.value)} className="w-48" aria-label="Filter by movement type">
                  <option value="">All movement types</option>
                  {Object.entries(MOVEMENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              )}
              {anyFilter && <Button variant="ghost" size="sm" onClick={clearFilters}>Clear filters</Button>}
            </FilterBar>
            <div className="flex items-center gap-3 text-xs text-muted">
              {tab === 'stock' && stockAll.data && <span>{filteredStock.length} medicines - stock value {fmtInr(stockValue, true)}</span>}
              {tab === 'movements' && moves.data && <span>Showing latest {moves.data.items.length} of {moves.data.total}</span>}
              <SimulatedTag />
            </div>
          </div>

          {activeError ? <ErrorState message={activeError} onRetry={retry} /> : tab === 'stock' ? (
            <DataTable columns={isManager ? managerColumns : stockColumns} rows={filteredStock} rowKey={(r) => `${r.hospital_id}-${r.medicine_id}`} loading={stockAll.loading} pageSize={15}
              initialSort={{ key: 'medicine', dir: 'asc' }}
              empty={{ title: 'No medicines match your filters', description: anyFilter ? 'Clear the filters to see all stock.' : 'No stock has been recorded yet. Add stock to start.' }} />
          ) : tab === 'batches' ? (
            <DataTable columns={batchColumns} rows={filteredBatches} rowKey={(b) => b.id} loading={batches.loading} pageSize={15}
              initialSort={{ key: 'expiry', dir: 'asc' }}
              rowClassName={(b) => (!b.is_active ? 'opacity-60' : undefined)}
              empty={{ title: 'No batches match your filters', description: anyFilter ? 'Clear the filters to see all batches.' : 'No batches have been recorded yet.' }} />
          ) : (
            <DataTable columns={moveColumns} rows={moves.data?.items ?? []} rowKey={(m) => m.id} loading={moves.loading} pageSize={15}
              empty={{ title: 'No stock movements yet', description: 'Receipts, dispensing, write-offs and transfers will appear here.' }} />
          )}
        </Card>
      </div>

      <AddBatchModal open={modal?.kind === 'add'} onClose={close} onDone={refresh} hospitals={writable} medicines={medicines.data ?? []} categories={categories}
        defaults={modal?.kind === 'add' ? modal.defaults : undefined} />
      <DispenseModal open={modal?.kind === 'dispense'} onClose={close} onDone={refresh} hospitals={writable} stockRows={stockRows}
        defaults={modal?.kind === 'dispense' ? modal.defaults : undefined} />
      <ImportCsvModal open={modal?.kind === 'import'} onClose={close} onDone={refresh} hospitals={writable} />
      <StockLevelsModal open={modal?.kind === 'levels'} row={modal?.kind === 'levels' ? modal.row : null} onClose={close} onDone={refresh} />
      <AdjustStockModal open={modal?.kind === 'adjust'} batch={modal?.kind === 'adjust' ? modal.batch : null} onClose={close} onDone={refresh}
        initialAction={isManager ? 'ADJUST' : undefined} />
      <EditBatchModal open={modal?.kind === 'editBatch'} batch={modal?.kind === 'editBatch' ? modal.batch : null} onClose={close} onDone={refresh} />
      <ReasonModal open={modal?.kind === 'deactivate'} onClose={close} onSubmit={doDeactivate} loading={mutating}
        title="Deactivate batch" confirmLabel="Deactivate batch" label="Reason" minLength={3}
        message={modal?.kind === 'deactivate' ? <>Batch <strong>{modal.batch.batch_number}</strong> of {modal.batch.medicine_name} ({fmtNum(modal.batch.quantity)} {modal.batch.unit}) will stop counting as usable stock. You can reactivate it later.</> : null} />
      <ConfirmModal open={modal?.kind === 'reactivate'} onClose={close} onConfirm={doReactivate} loading={mutating}
        title="Reactivate batch" confirmLabel="Reactivate batch"
        message={modal?.kind === 'reactivate' ? <>Batch <strong>{modal.batch.batch_number}</strong> of {modal.batch.medicine_name} will count as usable stock again{modal.batch.days_to_expiry < 0 ? ', but it is past its expiry date and will still not be treated as usable' : ''}.</> : null} />
    </div>
  )
}
