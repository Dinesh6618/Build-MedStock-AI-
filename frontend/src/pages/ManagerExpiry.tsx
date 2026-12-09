import clsx from 'clsx'
import { Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Button, Card, DataTable, ErrorState, Field, Input, Modal, Notice, PageHeader, SearchInput, Segmented, Select, type Column,
} from '../components/ui'
import { useToast } from '../context/ToastContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { ExpiryRow } from '../types'
import { errMsg, fmtDate, fmtNum } from '../utils/format'

type Window = 'expired' | '30' | '60' | '90'

const inWindow = (r: ExpiryRow, w: Window) => (w === 'expired' ? r.days_to_expiry < 0 : r.days_to_expiry >= 0 && r.days_to_expiry <= Number(w))
const free = (r: ExpiryRow) => Math.max(0, r.quantity - r.reserved)

function daysLabel(d: number) {
  if (d < 0) return `Expired ${-d} ${d === -1 ? 'day' : 'days'} ago`
  if (d === 0) return 'Expires today'
  return `${d} ${d === 1 ? 'day' : 'days'} left`
}

/** Removes expired or damaged units from one batch, with the reason kept in the movement history. */
function WriteOffModal({ row, onClose, onDone }: { row: ExpiryRow; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const isExpired = row.days_to_expiry < 0
  const [cause, setCause] = useState(isExpired ? 'Expired' : 'Damaged')
  const [qty, setQty] = useState(isExpired ? String(free(row)) : '')
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const n = Number(qty)
  const qtyError = !qty.trim() || !Number.isInteger(n) || n < 1 || n > free(row) ? `Enter a whole number from 1 to ${fmtNum(free(row))}.` : ''

  const submit = async () => {
    setTried(true)
    if (qtyError) return
    setBusy(true); setError('')
    try {
      await api.adjustBatch(row.batch_id, { action: 'WRITE_OFF', quantity: n, reason: `${cause} stock${note.trim() ? `: ${note.trim()}` : ''}`.slice(0, 255) })
      toast.success(`${fmtNum(n)} units of ${row.medicine_name} (batch ${row.batch_number}) written off.`)
      onDone()
    } catch (e) {
      setError(errMsg(e))
    } finally { setBusy(false) }
  }

  return (
    <Modal open onClose={() => { if (!busy) onClose() }} size="md" title="Write off stock" subtitle={`${row.medicine_name} - batch ${row.batch_number}, expiry ${fmtDate(row.expiry_date)}`}
      footer={<><Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button><Button variant="danger" loading={busy} onClick={submit}>Write off stock</Button></>}>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Reason" required>
            <Select value={cause} onChange={(e) => setCause(e.target.value)}>
              {isExpired && <option>Expired</option>}
              <option>Damaged</option>
            </Select>
          </Field>
          <Field label="Units to remove" required error={tried ? qtyError : ''} hint={`${fmtNum(free(row))} can be removed.`}>
            <Input type="number" min={1} max={free(row)} value={qty} onChange={(e) => setQty(e.target.value)} autoFocus />
          </Field>
        </div>
        <Field label="Note"><Input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Optional, for example how it was damaged" /></Field>
        <Notice tone="warn">This removes the units from stock straight away and records it under your name. It cannot be undone.</Notice>
        {error && <Notice tone="danger">{error}</Notice>}
      </div>
    </Modal>
  )
}

export default function ManagerExpiry() {
  const report = useQuery(() => api.expiry({ include_safe: true }), [])   // "safe" batches are needed for the 90-day view
  const [params, setParams] = useSearchParams()
  const [q, setQ] = useState('')
  const [writing, setWriting] = useState<ExpiryRow | null>(null)

  const items = useMemo(() => report.data?.items ?? [], [report.data])
  const countOf = (w: Window) => (report.data ? items.filter((r) => inWindow(r, w)).length : undefined)
  const asked = params.get('window') as Window | null
  const view: Window = asked && ['expired', '30', '60', '90'].includes(asked) ? asked : (countOf('expired') ? 'expired' : '30')

  const term = q.trim().toLowerCase()
  const rows = items.filter((r) => inWindow(r, view) && (!term || `${r.medicine_name} ${r.batch_number}`.toLowerCase().includes(term)))

  const columns: Column<ExpiryRow>[] = [
    {
      key: 'medicine', header: 'Medicine name', sortValue: (r) => r.medicine_name.toLowerCase(),
      render: (r) => (
        <div className="min-w-[170px]">
          <p className="font-medium text-ink">{r.medicine_name}</p>
          {r.days_to_expiry >= 0 && r.redistribution_option && <Link to="/redistribution" className="text-xs font-medium text-brand-700 hover:underline">Another hospital can use it</Link>}
        </div>
      ),
    },
    { key: 'batch', header: 'Batch number', sortValue: (r) => r.batch_number, render: (r) => <span className="font-mono text-[13px]">{r.batch_number}</span> },
    {
      key: 'qty', header: 'Quantity', align: 'right', sortValue: (r) => r.quantity,
      render: (r) => <div><p className="tabular-nums">{fmtNum(r.quantity)}</p>{r.reserved > 0 && <p className="text-xs text-muted">{fmtNum(r.reserved)} reserved</p>}</div>,
    },
    { key: 'expiry', header: 'Expiry date', sortValue: (r) => r.expiry_date, render: (r) => <span className="whitespace-nowrap">{fmtDate(r.expiry_date)}</span> },
    {
      key: 'days', header: 'Days remaining', sortValue: (r) => r.days_to_expiry,
      render: (r) => <span className={clsx('whitespace-nowrap font-medium', r.days_to_expiry < 0 ? 'text-crit-700' : r.days_to_expiry <= 30 ? 'text-warn-700' : 'text-ink')}>{daysLabel(r.days_to_expiry)}</span>,
    },
    {
      key: 'act', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (r) => (free(r) > 0
        ? <Button size="sm" variant="secondary" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => setWriting(r)}>Write off</Button>
        : <span className="text-xs text-muted">Reserved</span>),
    },
  ]

  return (
    <div className="space-y-4">
      <PageHeader title="Expiry Intelligence" description="Use the earliest-expiring stock first. Write off stock that has expired or been damaged." />
      <Segmented<Window> label="Expiry window" value={view} onChange={(w) => setParams({ window: w }, { replace: true })} options={[
        { key: 'expired', label: 'Expired', count: countOf('expired') },
        { key: '30', label: 'Within 30 days', count: countOf('30') },
        { key: '60', label: 'Within 60 days', count: countOf('60') },
        { key: '90', label: 'Within 90 days', count: countOf('90') },
      ]} />
      <Card pad={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-3">
          <SearchInput className="w-full sm:w-72" value={q} onChange={setQ} placeholder="Search medicine or batch" />
          <p className="text-xs text-muted">Damaged stock with a later expiry: use Adjust stock on <Link to="/inventory" className="font-medium text-brand-700 hover:underline">Medicine Inventory</Link>.</p>
        </div>
        {report.error && !report.data ? <ErrorState message={report.error} onRetry={report.reload} /> : (
          <DataTable key={view} columns={columns} rows={rows} rowKey={(r) => r.batch_id} loading={report.loading} pageSize={12}
            initialSort={{ key: 'days', dir: 'asc' }}
            rowClassName={(r) => (r.days_to_expiry < 0 ? 'bg-crit-50/40' : undefined)}
            empty={{ title: view === 'expired' ? 'No expired stock' : `Nothing expires within ${view} days`, description: q ? 'Clear the search to see all batches in this group.' : undefined }} />
        )}
      </Card>
      {writing && <WriteOffModal key={writing.batch_id} row={writing} onClose={() => setWriting(null)} onDone={() => { setWriting(null); report.reload() }} />}
    </div>
  )
}
