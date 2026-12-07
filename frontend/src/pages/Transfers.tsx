import { Shuffle } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { TransferTable } from '../components/TransferActions'
import { Button, Card, ErrorState, FilterBar, Hint, PageHeader, SearchInput, Segmented } from '../components/ui'
import { useDebounced, useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { TransferStatus } from '../types'

type Filter = 'ALL' | TransferStatus

const STATUSES: { key: TransferStatus; label: string }[] = [
  { key: 'PENDING', label: 'Pending' }, { key: 'APPROVED', label: 'Approved' }, { key: 'DISPATCHED', label: 'Dispatched' },
  { key: 'RECEIVED', label: 'Received' }, { key: 'REJECTED', label: 'Rejected' },
]

export default function Transfers() {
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
