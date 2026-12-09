import clsx from 'clsx'
import { CheckCheck, ChevronLeft, ChevronRight, ExternalLink, RefreshCw } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import {
  Button, Card, EmptyState, ErrorState, FilterBar, PageHeader, RiskBadge, SearchInput, Segmented, Select, Skeleton,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { Notification } from '../types'
import { errMsg, timeAgo } from '../utils/format'

type View = 'all' | 'unread' | 'critical' | 'high'
const PAGE_SIZE = 20

type Group = 'all' | 'low' | 'expiry' | 'transfers' | 'purchases'

const GROUPS: { key: Group; label: string; match: (type: string) => boolean }[] = [
  { key: 'all', label: 'All', match: () => true },
  { key: 'low', label: 'Low stock', match: (t) => t === 'CRITICAL_SHORTAGE' || t === 'PREDICTED_STOCKOUT' },
  { key: 'expiry', label: 'Expiry', match: (t) => t === 'EXPIRING_MEDICINE' || t === 'EXPIRED_STOCK' },
  { key: 'transfers', label: 'Transfers', match: (t) => t.startsWith('TRANSFER_') || t === 'REDISTRIBUTION_OPPORTUNITY' },
  { key: 'purchases', label: 'Purchases', match: (t) => t.startsWith('PROCUREMENT_') },
]

/** Where a notification's "Open" button should go. */
const targetOf = (n: Notification): string | null => (n.transfer_id ? `/transfers/${n.transfer_id}` : n.link || null)

export default function NotificationsPage() {
  const toast = useToast()
  const nav = useNavigate()
  const { isManager } = useAuth()
  const [group, setGroup] = useState<Group>('all')
  const [view, setView] = useState<View>('all')
  const [type, setType] = useState('')
  const [search, setSearch] = useState('')
  const [resolved, setResolved] = useState(false)
  const [page, setPage] = useState(0)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [markingAll, setMarkingAll] = useState(false)

  const { data, loading, error, reload } = useQuery(() => api.notifications({
    unread_only: view === 'unread' ? true : undefined,
    priority: view === 'critical' ? 'CRITICAL' : view === 'high' ? 'HIGH' : undefined,
    type: type || undefined,
    include_resolved: resolved ? true : undefined,
    limit: 500,
  }), [view, type, resolved])

  const inGroup = GROUPS.find((g) => g.key === group)!.match
  const items = useMemo(() => {
    const term = search.trim().toLowerCase()
    const all = (data?.items ?? []).filter((n) => inGroup(n.type))
    if (!term) return all
    return all.filter((n) => [n.title, n.message, n.hospital_name, n.medicine_name, n.type_label].some((v) => v?.toLowerCase().includes(term)))
  }, [data, search, inGroup])

  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
  const safePage = Math.min(page, pages - 1)
  const view_ = items.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)
  const unread = data?.summary.unread ?? 0

  const markRead = async (n: Notification) => {
    setBusyId(n.id)
    try {
      await api.markRead(n.id)
      reload()
    } catch (e) {
      toast.error(errMsg(e))
    } finally { setBusyId(null) }
  }

  const open = async (n: Notification) => {
    const to = targetOf(n)
    if (!to) return
    if (!n.is_read) api.markRead(n.id).catch(() => undefined)
    nav(to)
  }

  const markAll = async () => {
    setMarkingAll(true)
    try {
      const r = await api.markAllRead()
      toast.success(r.updated ? `${r.updated} notification${r.updated === 1 ? '' : 's'} marked as read.` : 'Nothing to mark - everything is already read.')
      reload()
    } catch (e) {
      toast.error(errMsg(e))
    } finally { setMarkingAll(false) }
  }

  const changeView = (v: View) => { setView(v); setPage(0) }

  return (
    <div className="space-y-5">
      <PageHeader title="Notifications"
        description={isManager
          ? 'Low stock, expiry, transfer and purchase updates for your hospital. Alerts clear on their own once the problem is fixed.'
          : 'Stock, expiry and transfer alerts for the hospitals you can access. Alerts clear on their own once the underlying problem is fixed.'}
        actions={
          <>
            <Button variant="secondary" icon={<RefreshCw className={clsx('h-4 w-4', loading && 'animate-spin')} />} onClick={reload} title="Reload notifications">Refresh</Button>
            <Button icon={<CheckCheck className="h-4 w-4" />} loading={markingAll} disabled={unread === 0} onClick={markAll} title={unread === 0 ? 'All notifications are already read' : 'Mark every notification as read'}>Mark all as read</Button>
          </>
        } />

      <Card pad={false}>
        <div className="space-y-3 border-b border-line p-3">
          <FilterBar>
            {isManager ? (
              <>
                <Segmented<Group> label="Kind of update" value={group} onChange={(g) => { setGroup(g); setPage(0) }}
                  options={GROUPS.map((g) => ({ key: g.key, label: g.label, count: data ? data.items.filter((n) => g.match(n.type)).length : undefined }))} />
                <label className="flex cursor-pointer items-center gap-2 text-sm text-slate-600">
                  <input type="checkbox" checked={view === 'unread'} onChange={(e) => changeView(e.target.checked ? 'unread' : 'all')} className="h-4 w-4 rounded border-line-strong accent-brand-600" />
                  Unread only
                </label>
              </>
            ) : <><Segmented<View> label="Filter notifications" value={view} onChange={changeView}
              options={[
                { key: 'all', label: 'All', count: data?.summary.total },
                { key: 'unread', label: 'Unread', count: data?.summary.unread },
                { key: 'critical', label: 'Critical', count: data?.summary.critical },
                { key: 'high', label: 'High' },
              ]} />
            <Select aria-label="Filter by type" className="w-52" value={type} onChange={(e) => { setType(e.target.value); setPage(0) }}>
              <option value="">All types</option>
              {Object.entries(data?.types ?? {}).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
            </Select></>}
            <SearchInput className="w-full sm:w-64" value={search} onChange={(v) => { setSearch(v); setPage(0) }} placeholder="Search hospital, medicine or text" />
            <label className="ml-auto flex cursor-pointer items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={resolved} onChange={(e) => { setResolved(e.target.checked); setPage(0) }} className="h-3.5 w-3.5 rounded border-line-strong accent-brand-600" />
              Include resolved alerts
            </label>
          </FilterBar>
          {isManager && group === 'purchases' && (
            <p className="text-xs text-muted">Rejected requests and the reason are listed under <Link to="/procurement?tab=orders" className="font-medium text-brand-700 hover:underline">Procurement, Purchase requests</Link>.</p>
          )}
        </div>

        {error && !data ? (
          <ErrorState message={error} onRetry={reload} />
        ) : loading && !data ? (
          <div className="space-y-3 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-14" />)}</div>
        ) : items.length === 0 ? (
          <EmptyState title="No notifications to show"
            description={view !== 'all' || group !== 'all' || type || search ? 'Nothing matches the current filters. Try clearing them.' : 'You are all caught up. New alerts appear here when stock, expiry or transfer events need attention.'}
            action={(view !== 'all' || group !== 'all' || type || search) ? <Button variant="secondary" size="sm" onClick={() => { setView('all'); setGroup('all'); setType(''); setSearch('') }}>Clear filters</Button> : undefined} />
        ) : (
          <ul className="divide-y divide-line" aria-label="Notifications">
            {view_.map((n) => {
              const to = targetOf(n)
              const context = [n.hospital_name, n.medicine_name].filter(Boolean).join(' - ')
              return (
                <li key={n.id} className={clsx('relative flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3 pl-5', !n.is_read && 'bg-brand-50/40', n.is_resolved && 'opacity-70')}>
                  {!n.is_read && <span className="absolute inset-y-0 left-0 w-1 bg-brand-600" aria-hidden />}
                  <div className="min-w-0 flex-1 basis-80">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <RiskBadge risk={n.priority} />
                      <span className="text-xs text-muted">{n.type_label}</span>
                      {n.is_resolved && <span className="rounded bg-slate-100 px-1.5 text-[11px] text-slate-500">Resolved</span>}
                      <span className="text-xs text-muted" title={n.created_at}>{timeAgo(n.created_at)}</span>
                    </div>
                    <p className={clsx('mt-1 text-sm text-ink', n.is_read ? 'font-medium' : 'font-semibold')}>{n.title}</p>
                    <p className="mt-0.5 text-sm text-slate-600">{n.message}</p>
                    {context && <p className="mt-1 text-xs text-muted">{context}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {to && <Button size="sm" variant="secondary" icon={<ExternalLink className="h-3.5 w-3.5" />} onClick={() => open(n)} title="Open the related page">Open</Button>}
                    {!n.is_read && <Button size="sm" variant="ghost" loading={busyId === n.id} onClick={() => markRead(n)} title="Mark this notification as read">Mark as read</Button>}
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {items.length > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-xs text-muted">
            <span>{safePage * PAGE_SIZE + 1}-{Math.min(items.length, (safePage + 1) * PAGE_SIZE)} of {items.length}</span>
            <div className="flex items-center gap-1">
              <button className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-30" disabled={safePage === 0} onClick={() => setPage(safePage - 1)} aria-label="Previous page"><ChevronLeft className="h-4 w-4" /></button>
              <span className="px-2 tabular-nums">Page {safePage + 1} / {pages}</span>
              <button className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-30" disabled={safePage >= pages - 1} onClick={() => setPage(safePage + 1)} aria-label="Next page"><ChevronRight className="h-4 w-4" /></button>
            </div>
          </div>
        )}
      </Card>
    </div>
  )
}
