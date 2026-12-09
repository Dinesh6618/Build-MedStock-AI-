import { Shuffle } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { TransferTable } from '../components/TransferActions'
import { Button, Card, ErrorState, FilterBar, Hint, PageHeader, SearchInput, Segmented, Tabs } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useDebounced, useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { TransferStatus } from '../types'

type Filter = 'ALL' | TransferStatus

const STATUSES: { key: TransferStatus; label: string }[] = [
  { key: 'PENDING', label: 'Pending' }, { key: 'APPROVED', label: 'Approved' }, { key: 'DISPATCHED', label: 'Dispatched' },
  { key: 'RECEIVED', label: 'Received' }, { key: 'REJECTED', label: 'Rejected' },
]

type View = 'approvals' | 'outgoing' | 'incoming'

const VIEWS: Record<View, { label: string; note: string; empty: string; emptyNote: string }> = {
  approvals: {
    label: 'Pending Approvals', note: 'Requests to send your stock to another hospital. Approving reserves the stock; nothing leaves until it is dispatched.',
    empty: 'Nothing to approve', emptyNote: 'New requests for your stock will appear here.',
  },
  outgoing: {
    label: 'Outgoing Transfers', note: 'Medicine your hospital is sending. Confirm dispatch when it leaves.',
    empty: 'No outgoing transfers', emptyNote: 'Transfers your hospital sends will appear here.',
  },
  incoming: {
    label: 'Incoming Transfers', note: 'Medicine coming to your hospital. The sender approves and dispatches; you confirm receipt.',
    empty: 'No incoming transfers', emptyNote: 'Request medicine from Smart Redistribution.',
  },
}

/** Hospital Administrator: the same transfers, split by what they mean for their own hospital. */
function AdminTransfers() {
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const requested = params.get('view') as View | null
  const view: View = requested && requested in VIEWS ? requested : 'approvals'
  const [search, setSearch] = useState('')
  const dq = useDebounced(search.trim(), 300)
  const q = useQuery(() => api.transfers({ q: dq || undefined }), [dq])

  const all = q.data?.items ?? []
  const outgoing = all.filter((t) => t.source.id === user?.hospital_id)
  const rows: Record<View, typeof all> = {
    approvals: outgoing.filter((t) => t.actions.includes('approve')),
    outgoing,
    incoming: all.filter((t) => t.destination.id === user?.hospital_id),
  }
  const v = VIEWS[view]

  return (
    <div className="space-y-4">
      <PageHeader title="Transfer Management" />
      <Tabs<View> value={view} onChange={(k) => setParams(k === 'approvals' ? {} : { view: k }, { replace: true })}
        tabs={(Object.keys(VIEWS) as View[]).map((k) => ({ key: k, label: VIEWS[k].label, count: q.data ? rows[k].length : undefined }))} />
      <Card pad={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-3">
          <p className="text-sm text-muted">{v.note}</p>
          <SearchInput className="w-full sm:w-72" value={search} onChange={setSearch} placeholder="Search by ID, medicine or hospital" />
        </div>
        {q.error && !q.data
          ? <ErrorState message={q.error} onRetry={q.reload} />
          : <TransferTable key={view} rows={rows[view]} loading={q.loading} onChanged={q.reload} direction={view === 'incoming' ? 'incoming' : 'outgoing'}
            empty={dq ? { title: 'No transfers match this search', description: 'Clear the search to see them all.' } : { title: v.empty, description: v.emptyNote }} />}
      </Card>
    </div>
  )
}

type ManagerView = 'incoming' | 'outgoing' | 'pending'

const MANAGER_VIEWS: Record<ManagerView, { label: string; note: string; empty: string; emptyNote: string }> = {
  incoming: {
    label: 'Incoming Transfers', note: 'Medicine coming to your hospital. Receive it when it arrives and record anything damaged or missing.',
    empty: 'No incoming transfers', emptyNote: 'Request medicine from Smart Redistribution.',
  },
  outgoing: {
    label: 'Outgoing Transfers', note: 'Medicine your hospital is sending. Once approved, press Send when it leaves.',
    empty: 'No outgoing transfers', emptyNote: 'Transfers your hospital sends will appear here.',
  },
  pending: {
    label: 'Pending Transfers', note: "Waiting for the sending hospital's administrator to approve. No stock has moved.",
    empty: 'No pending transfers', emptyNote: 'New requests appear here until they are approved or rejected.',
  },
}

/** Inventory Manager: send and receive for their own hospital; approval is never theirs. */
function ManagerTransfers() {
  const { user } = useAuth()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const requested = params.get('view') as ManagerView | null
  const view: ManagerView = requested && requested in MANAGER_VIEWS ? requested : 'incoming'
  const [search, setSearch] = useState('')
  const dq = useDebounced(search.trim(), 300)
  const q = useQuery(() => api.transfers({ q: dq || undefined }), [dq])

  const all = q.data?.items ?? []
  const rows: Record<ManagerView, typeof all> = {
    incoming: all.filter((t) => t.destination.id === user?.hospital_id),
    outgoing: all.filter((t) => t.source.id === user?.hospital_id),
    pending: all.filter((t) => t.status === 'PENDING'),
  }
  const v = MANAGER_VIEWS[view]

  return (
    <div className="space-y-4">
      <PageHeader title="Transfer Management" actions={<Button icon={<Shuffle className="h-4 w-4" />} onClick={() => nav('/redistribution')}>Request a transfer</Button>} />
      <Tabs<ManagerView> value={view} onChange={(k) => setParams({ view: k }, { replace: true })}
        tabs={(Object.keys(MANAGER_VIEWS) as ManagerView[]).map((k) => ({ key: k, label: MANAGER_VIEWS[k].label, count: q.data ? rows[k].length : undefined }))} />
      <Card pad={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-3">
          <p className="text-sm text-muted">{v.note}</p>
          <SearchInput className="w-full sm:w-72" value={search} onChange={setSearch} placeholder="Search by ID, medicine or hospital" />
        </div>
        {q.error && !q.data
          ? <ErrorState message={q.error} onRetry={q.reload} />
          : <TransferTable key={view} rows={rows[view]} loading={q.loading} onChanged={q.reload} direction={view === 'pending' ? undefined : view}
            empty={dq ? { title: 'No transfers match this search', description: 'Clear the search to see them all.' } : { title: v.empty, description: v.emptyNote }} />}
      </Card>
    </div>
  )
}

export default function Transfers() {
  const { isHospitalAdmin, isManager } = useAuth()
  if (isManager) return <ManagerTransfers />
  return isHospitalAdmin ? <AdminTransfers /> : <AllTransfers />
}

function AllTransfers() {
  const [params] = useSearchParams()
  const nav = useNavigate()
  const initial = (params.get('status') ?? 'ALL').toUpperCase()
  const [status, setStatus] = useState<Filter>(STATUSES.some((s) => s.key === initial) ? (initial as TransferStatus) : 'ALL')
  const [search, setSearch] = useState('')
  const dq = useDebounced(search.trim(), 300)
  const q = useQuery(() => api.transfers({ status: status === 'ALL' ? undefined : status, q: dq || undefined }), [status, dq])

  const counts = q.data?.counts ?? {}
  const total = useMemo(() => Object.values(counts).reduce((a, b) => a + (b ?? 0), 0), [counts])
  const options = [{ key: 'ALL' as Filter, label: 'All', count: total }, ...STATUSES.map((s) => ({ key: s.key as Filter, label: s.label, count: counts[s.key] ?? 0 }))]

  return (
    <div className="space-y-5">
      <PageHeader title="Transfer Management"
        description="Follow each medicine transfer from request to receipt. Stock only moves when a transfer is dispatched and then received."
        actions={<Button variant="secondary" icon={<Shuffle className="h-4 w-4" />} onClick={() => nav('/redistribution')}>Review recommendations</Button>} />

      <Card pad={false}>
        <div className="space-y-3 border-b border-line p-3">
          <FilterBar>
            <Segmented label="Filter by status" options={options} value={status} onChange={setStatus} />
            <Hint text="Pending: waiting for the supplying hospital to approve. Approved: stock reserved. Dispatched: on the way. Received: stock added at the destination." />
            <SearchInput className="ml-auto w-full sm:w-72" value={search} onChange={setSearch} placeholder="Search by ID, medicine or hospital" />
          </FilterBar>
        </div>
        {q.error && !q.data
          ? <ErrorState message={q.error} onRetry={q.reload} />
          : <TransferTable rows={q.data?.items ?? []} loading={q.loading} onChanged={q.reload}
            empty={{ title: status === 'ALL' && !dq ? 'No transfers yet' : 'No transfers match these filters',
              description: status === 'ALL' && !dq ? 'Approve a recommendation in Smart Redistribution to create the first transfer.' : 'Try another status or clear the search.' }} />}
      </Card>
    </div>
  )
}
