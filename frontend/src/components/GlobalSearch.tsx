import clsx from 'clsx'
import { Building2, CornerDownLeft, Pill, Search } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useDebounced } from '../hooks/useApi'
import { navItemsFor } from '../layouts/nav'
import { api } from '../services/api'
import type { Hospital, Medicine } from '../types'

interface Result { key: string; group: string; label: string; sub?: string; to: string; icon: typeof Search }

/** Top-bar search: jumps to pages, hospitals and medicines. Press "/" anywhere to focus. */
export function GlobalSearch({ className }: { className?: string }) {
  const nav = useNavigate()
  const { user, isHospitalAdmin, isManager } = useAuth()
  const oneHospital = isHospitalAdmin || isManager
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [hospitals, setHospitals] = useState<Hospital[]>([])
  const [medicines, setMedicines] = useState<Medicine[]>([])
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState(0)
  const wrap = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const dq = useDebounced(q.trim(), 250)

  useEffect(() => {
    if (dq.length < 2) { setHospitals([]); setMedicines([]); return }
    let cancelled = false
    setBusy(true)
    // Hospital staff work with one hospital, so there is no hospital directory to jump to.
    Promise.all([oneHospital ? null : api.hospitals({ q: dq }).catch(() => null), api.medicines({ q: dq }).catch(() => null)])
      .then(([h, m]) => {
        if (cancelled) return
        setHospitals(h?.items.slice(0, 5) ?? [])
        setMedicines(m?.slice(0, 6) ?? [])
      })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [dq, oneHospital])

  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && !t.isContentEditable) {
        e.preventDefault()
        input.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [])

  const results = useMemo<Result[]>(() => {
    const term = q.trim().toLowerCase()
    if (!term) return []
    const pages = navItemsFor(user?.role).filter((n) => n.label.toLowerCase().includes(term) || n.title.toLowerCase().includes(term))
      .slice(0, 4).map((n) => ({ key: `p${n.to}`, group: 'Pages', label: n.title, to: n.to, icon: n.icon }))
    const hs = hospitals.map((h) => ({ key: `h${h.id}`, group: 'Hospitals', label: h.name, sub: `${h.code} - ${h.city}`, to: `/hospitals/${h.id}`, icon: Building2 }))
    const ms = medicines.map((m) => ({ key: `m${m.id}`, group: 'Medicines', label: m.name, sub: `${m.code} - ${m.category}`, to: `/inventory?q=${encodeURIComponent(m.name)}`, icon: Pill }))
    return [...pages, ...hs, ...ms]
  }, [q, hospitals, medicines, user?.role])

  useEffect(() => setActive(0), [results.length])

  const go = (r: Result) => {
    setOpen(false); setQ('')
    input.current?.blur()
    nav(r.to)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { setOpen(false); input.current?.blur() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(results.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)) }
    else if (e.key === 'Enter' && results[active]) { e.preventDefault(); go(results[active]) }
  }

  let lastGroup = ''
  return (
    <div ref={wrap} className={clsx('relative', className)}>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
      <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKeyDown}
        placeholder={oneHospital ? 'Search medicines, pages' : 'Search hospitals, medicines, pages'} aria-label="Global search" role="combobox" aria-expanded={open} aria-controls="global-search-list"
        className="input pl-8 pr-8" />
      <kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 rounded border border-line-strong px-1.5 text-[10px] text-slate-400 sm:block">/</kbd>
      {open && q.trim() && (
        <div id="global-search-list" role="listbox" className="absolute left-0 right-0 top-full z-50 mt-1 max-h-96 overflow-y-auto rounded-md border border-line bg-white py-1 shadow-pop">
          {results.length === 0 && <p className="px-3 py-3 text-sm text-muted">{busy ? 'Searching...' : dq.length < 2 ? 'Keep typing to search...' : 'No matches found.'}</p>}
          {results.map((r, i) => {
            const header = r.group !== lastGroup ? (lastGroup = r.group) : null
            const Icon = r.icon
            return (
              <div key={r.key}>
                {header && <p className="px-3 pb-1 pt-2 text-[11px] font-medium text-muted">{header}</p>}
                <button role="option" aria-selected={i === active} onMouseEnter={() => setActive(i)} onClick={() => go(r)}
                  className={clsx('flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-sm', i === active ? 'bg-brand-50' : 'hover:bg-surface')}>
                  <Icon className="h-4 w-4 shrink-0 text-slate-400" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-ink">{r.label}</span>{r.sub && <span className="block truncate text-xs text-muted">{r.sub}</span>}</span>
                  {i === active && <CornerDownLeft className="h-3.5 w-3.5 text-slate-400" />}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
