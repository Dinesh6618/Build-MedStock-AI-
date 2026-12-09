import { useState } from 'react'
import { useToast } from '../context/ToastContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { Transfer } from '../types'
import { errMsg, fmtDate, fmtNum } from '../utils/format'
import { Button, ErrorState, Field, Input, Modal, Notice, Spinner } from './ui'

type Count = { received: string; damaged: string }

/**
 * Receipt with a count: what arrived, and how much of it is damaged.
 * The server's receipt step always adds the full transferred quantity, so anything damaged or missing
 * is written off from the received batch straight afterwards, with the transfer number in the reason.
 */
export function ReceiveCheckModal({ transfer, onClose, onDone }: { transfer: Transfer; onClose: () => void; onDone: (t: Transfer) => void }) {
  const toast = useToast()
  const detail = useQuery(() => api.transfer(transfer.id), [transfer.id])
  const lots = detail.data?.allocations ?? []
  const [counts, setCounts] = useState<Record<string, Count>>({})
  const [note, setNote] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [partial, setPartial] = useState<Transfer | null>(null)   // received, but a write-off failed

  const countOf = (batch: string, sent: number): Count => counts[batch] ?? { received: String(sent), damaged: '0' }
  const set = (batch: string, sent: number, patch: Partial<Count>) => setCounts((c) => ({ ...c, [batch]: { ...countOf(batch, sent), ...patch } }))

  const lines = lots.map((a) => {
    const c = countOf(a.batch_number, a.quantity)
    const received = c.received.trim() === '' ? NaN : Number(c.received)
    const damaged = c.damaged.trim() === '' ? NaN : Number(c.damaged)
    const receivedError = !Number.isInteger(received) || received < 0 || received > a.quantity ? `Enter 0 to ${fmtNum(a.quantity)}.` : ''
    const damagedError = !Number.isInteger(damaged) || damaged < 0 || (!receivedError && damaged > received) ? 'Cannot be more than what arrived.' : ''
    const valid = !receivedError && !damagedError
    return { ...a, count: c, receivedError, damagedError, valid, damaged: valid ? damaged : 0, missing: valid ? a.quantity - received : 0, good: valid ? received - damaged : 0 }
  })
  const allValid = lines.length > 0 && lines.every((l) => l.valid)
  const damaged = lines.reduce((s, l) => s + l.damaged, 0)
  const missing = lines.reduce((s, l) => s + l.missing, 0)
  const good = lines.reduce((s, l) => s + l.good, 0)
  const short = damaged + missing
  const noteError = short > 0 && note.trim().length < 3 ? 'Say briefly what happened.' : ''

  const confirm = async () => {
    setTried(true)
    if (!allValid || noteError) return
    setBusy(true); setError('')
    let received: Transfer
    try {
      received = await api.receiveTransfer(transfer.id)
    } catch (e) {
      setError(errMsg(e)); setBusy(false)
      return
    }
    if (short === 0) {
      toast.success(`${transfer.reference} received. ${fmtNum(good)} added to your stock.`)
      onDone(received)
      return
    }
    try {
      const stock = await api.batches({ hospital_id: transfer.destination.id, medicine_id: transfer.medicine.id, limit: 1000 })
      for (const l of lines) {
        const remove = l.damaged + l.missing
        if (!remove) continue
        const batch = stock.items.find((b) => b.batch_number === l.batch_number)
        if (!batch) throw new Error(`Batch ${l.batch_number} was not found.`)
        await api.adjustBatch(batch.id, {
          action: 'WRITE_OFF', quantity: remove,
          reason: `${transfer.reference} receipt: ${l.damaged} damaged, ${l.missing} missing. ${note.trim()}`.slice(0, 255),
        })
      }
      toast.success(`${transfer.reference} received. ${fmtNum(good)} added to your stock; ${fmtNum(damaged)} damaged and ${fmtNum(missing)} missing recorded.`)
      onDone(received)
    } catch (e) {
      setError(errMsg(e))
      setPartial(received)
    } finally { setBusy(false) }
  }

  const close = () => { if (busy) return; if (partial) onDone(partial); else onClose() }

  return (
    <Modal open onClose={close} size="md" title={`Receive ${transfer.reference}`} subtitle={`${transfer.medicine.name} from ${transfer.source.name}`}
      footer={partial
        ? <Button onClick={close}>Close</Button>
        : <><Button variant="secondary" onClick={close} disabled={busy}>Cancel</Button><Button variant="success" loading={busy} disabled={!lots.length} onClick={confirm}>Confirm receipt</Button></>}>
      {partial ? (
        <Notice tone="danger" title="Received, but the damaged or missing units were not removed">
          The full {fmtNum(transfer.quantity)} units are now in your stock. {error} Remove {fmtNum(short)} units with Adjust stock on Medicine Inventory.
        </Notice>
      ) : detail.error && !detail.data ? <ErrorState message={detail.error} onRetry={detail.reload} />
        : !detail.data ? <Spinner label="Loading the batches..." />
          : (
            <div className="space-y-4">
              <p className="text-sm text-slate-700">Count the delivery, then confirm. Your stock changes only when you confirm.</p>
              {lines.map((l) => (
                <fieldset key={l.batch_number} className="rounded-md border border-line p-3">
                  <legend className="px-1 text-xs text-muted">Batch {l.batch_number} - expires {fmtDate(l.expiry_date)} - {fmtNum(l.quantity)} {transfer.medicine.unit}{l.quantity === 1 ? '' : 's'} sent</legend>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Quantity received" required error={l.receivedError}>
                      <Input type="number" min={0} max={l.quantity} value={l.count.received} onChange={(e) => set(l.batch_number, l.quantity, { received: e.target.value })} />
                    </Field>
                    <Field label="Of these, damaged" required error={l.damagedError}>
                      <Input type="number" min={0} value={l.count.damaged} onChange={(e) => set(l.batch_number, l.quantity, { damaged: e.target.value })} />
                    </Field>
                  </div>
                </fieldset>
              ))}
              {allValid && (
                <p className="rounded-md bg-surface px-3 py-2 text-sm text-ink">
                  Added to your stock: <strong>{fmtNum(good)}</strong>. Damaged: <strong className={damaged ? 'text-crit-700' : undefined}>{fmtNum(damaged)}</strong>. Missing: <strong className={missing ? 'text-crit-700' : undefined}>{fmtNum(missing)}</strong>.
                </p>
              )}
              {short > 0 && (
                <>
                  <Field label="What happened" required error={tried ? noteError : ''}>
                    <Input value={note} maxLength={180} onChange={(e) => setNote(e.target.value)} placeholder="For example: two strips crushed in transit" />
                  </Field>
                  <Notice tone="warn">The damaged and missing units are recorded in your stock history. {transfer.source.name} is not told automatically, so please contact them.</Notice>
                </>
              )}
              {error && <Notice tone="danger">{error}</Notice>}
            </div>
          )}
    </Modal>
  )
}
