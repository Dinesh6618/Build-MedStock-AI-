import clsx from 'clsx'
import { X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Button } from './Button'
import { Textarea } from './Form'

export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md' }: {
  open: boolean; onClose: () => void; title: string; subtitle?: ReactNode; children: ReactNode; footer?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev }
  }, [open, onClose])

  if (!open) return null
  const width = { sm: 'max-w-md', md: 'max-w-xl', lg: 'max-w-3xl', xl: 'max-w-5xl' }[size]
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-navy-950/40" onClick={onClose} />
      <div className={clsx('rise relative flex max-h-[92vh] w-full flex-col rounded-t-lg bg-white shadow-pop sm:rounded-lg', width)}>
        <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-base font-semibold text-ink">{title}</h2>
            {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" aria-label="Close"><X className="h-5 w-5" /></button>
        </header>
        <div className="scroll-thin flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <footer className="flex flex-wrap justify-end gap-2 border-t border-line bg-surface px-5 py-3 sm:rounded-b-lg">{footer}</footer>}
      </div>
    </div>
  )
}

/** Yes / no confirmation. Use before any action that changes data. */
export function ConfirmModal({ open, onClose, onConfirm, title, message, confirmLabel = 'Confirm', variant = 'primary', loading, size = 'sm' }: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: string; message: ReactNode
  confirmLabel?: string; variant?: 'primary' | 'danger' | 'success'; loading?: boolean; size?: 'sm' | 'md' | 'lg'
}) {
  return (
    <Modal open={open} onClose={onClose} title={title} size={size}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={variant} loading={loading} onClick={onConfirm}>{confirmLabel}</Button></>}>
      <div className="text-sm leading-relaxed text-slate-700">{message}</div>
    </Modal>
  )
}

/** Asks for a written reason (e.g. when rejecting a transfer or purchase order). */
export function ReasonModal({ open, onClose, onSubmit, title, message, label = 'Reason', confirmLabel = 'Submit', variant = 'danger', loading, minLength = 3, required = true }: {
  open: boolean; onClose: () => void; onSubmit: (reason: string) => void; title: string; message?: ReactNode
  label?: string; confirmLabel?: string; variant?: 'primary' | 'danger'; loading?: boolean; minLength?: number; required?: boolean
}) {
  const [text, setText] = useState('')
  useEffect(() => { if (open) setText('') }, [open])
  const ok = !required || text.trim().length >= minLength
  return (
    <Modal open={open} onClose={onClose} title={title} size="sm"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant={variant} loading={loading} disabled={!ok} onClick={() => onSubmit(text.trim())}>{confirmLabel}</Button></>}>
      {message && <div className="mb-3 text-sm leading-relaxed text-slate-700">{message}</div>}
      <label className="block">
        <span className="label">{label}{required && <span className="text-crit-500"> *</span>}</span>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} autoFocus placeholder="Write a short reason..." />
        {required && !ok && text.length > 0 && <span className="mt-1 block text-xs text-crit-500">Please enter at least {minLength} characters.</span>}
      </label>
    </Modal>
  )
}
