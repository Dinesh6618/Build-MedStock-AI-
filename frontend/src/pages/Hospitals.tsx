import { Map as MapIcon, Pencil, Plus } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { HFR_HINT, HfrCell, HospitalFormModal, VERIFY_HINT, HospitalStockPill, VerificationPill, canEditHospitalRecord } from '../components/HospitalShared'
import { MapView, type MapPoint } from '../components/MapView'
import { Button, Card, CardHeader, DataTable, ErrorState, FilterBar, Hint, PageHeader, SearchInput, Select, type Column } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useDebounced, useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { Hospital } from '../types'
import { fmtNum } from '../utils/format'

function pinColor(h: Hospital) {
  const s = h.stats
  if (!s) return '#778397'
  if (s.critical > 0) return '#d65b5b'
  if (s.at_risk > 0 || s.low_stock > 0) return '#d99a35'
  return '#32856a'
}

export default function Hospitals() {
  const { user, isSuper } = useAuth()
  const nav = useNavigate()
  const [search, setSearch] = useState('')
  const [city, setCity] = useState('')
  const [type, setType] = useState('')
  const [showMap, setShowMap] = useState(false)
  const [editing, setEditing] = useState<Hospital | null>(null)
  const [adding, setAdding] = useState(false)
  const q = useDebounced(search.trim(), 300)

  const list = useQuery(() => api.hospitals({ q, city, hospital_type: type, include_inactive: isSuper }), [q, city, type, isSuper])
  const items = list.data?.items ?? []

  const points = useMemo<MapPoint[]>(() => items.map((h) => ({
    id: h.id, name: h.name, lat: h.latitude, lng: h.longitude, color: pinColor(h), label: h.name,
    popup: (
      <div className="space-y-0.5">
        <p className="font-medium text-ink">{h.name}</p>
        <p className="text-xs text-muted">{h.code} - {h.city}</p>
        <Link to={`/hospitals/${h.id}`} className="text-xs font-medium text-brand-700 underline">View details</Link>
      </div>
    ),
  })), [items])

  const columns: Column<Hospital>[] = [
    {
      key: 'name', header: 'Hospital', sortValue: (h) => h.name.toLowerCase(),
      render: (h) => (
        <div className="min-w-[190px]">
          <Link to={`/hospitals/${h.id}`} className="font-medium text-ink hover:text-brand-700 hover:underline" onClick={(e) => e.stopPropagation()}>{h.name}</Link>
          <p className="text-xs text-muted">{h.hospital_type} hospital{h.bed_capacity ? ` - ${fmtNum(h.bed_capacity)} beds` : ''}{!h.is_active && ' - Inactive'}</p>
        </div>
      ),
    },
    { key: 'code', header: 'MedStock ID', className: 'whitespace-nowrap', sortValue: (h) => h.code, render: (h) => <span className="font-mono text-[13px]">{h.code}</span> },
    { key: 'hfr', header: <span className="inline-flex items-center gap-1">HFR ID <Hint text={HFR_HINT} /></span>, render: () => <HfrCell compact /> },
    { key: 'city', header: 'Location', className: 'whitespace-nowrap', sortValue: (h) => h.city, render: (h) => <span>{h.city || '-'}</span> },
    {
      key: 'contact', header: 'Contact', hideOnMobile: true,
      render: (h) => (
        <div className="text-[13px]">
          <p>{h.phone || '-'}</p>
          <p className="max-w-[170px] truncate text-xs text-muted" title={h.email || h.contact_person || undefined}>{h.email || h.contact_person || '-'}</p>
        </div>
      ),
    },
    { key: 'medicines', header: 'Medicines', align: 'right', sortValue: (h) => h.stats?.medicines ?? -1, render: (h) => (h.stats ? fmtNum(h.stats.medicines) : <span className="text-muted">-</span>) },
    { key: 'status', header: 'Stock status', sortValue: (h) => (h.stats ? h.stats.critical * 1000 + h.stats.at_risk * 10 + h.stats.low_stock : -1), render: (h) => <HospitalStockPill stats={h.stats} /> },
    { key: 'verification', header: <span className="inline-flex items-center gap-1">Verification <Hint text={VERIFY_HINT} /></span>, render: (h) => <VerificationPill hospital={h} compact /> },
    {
      key: 'actions', header: <span className="sr-only">Actions</span>, align: 'right',
      render: (h) => (canEditHospitalRecord(user, h.id)
        ? <Button variant="ghost" size="sm" icon={<Pencil className="h-3.5 w-3.5" />} title={`Edit ${h.name}`} aria-label={`Edit ${h.name}`}
          onClick={(e) => { e.stopPropagation(); setEditing(h) }}>Edit</Button>
        : null),
    },
  ]

  return (
    <div className="space-y-5">
      <PageHeader title="Hospitals"
        description="Hospitals in the supply network. Select a hospital to see its medicine availability. Stock details are shown only for hospitals you are allowed to view."
        actions={isSuper && <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>Add hospital</Button>} />

      {showMap && (
        <Card>
          <CardHeader title="Hospital locations" subtitle="Marker colour shows stock health: red = critical shortages, amber = needs attention, green = healthy, grey = restricted." />
          {points.length ? <MapView points={points} height={300} onSelect={(id) => nav(`/hospitals/${id}`)} /> : <p className="py-10 text-center text-sm text-muted">No hospitals to show on the map.</p>}
        </Card>
      )}

      <Card pad={false}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
          <FilterBar>
            <SearchInput value={search} onChange={setSearch} placeholder="Search by name, city or ID" className="w-64" />
            <Select value={city} onChange={(e) => setCity(e.target.value)} className="w-40" aria-label="Filter by city">
              <option value="">All cities</option>
              {(list.data?.cities ?? []).map((c) => <option key={c}>{c}</option>)}
            </Select>
            <Select value={type} onChange={(e) => setType(e.target.value)} className="w-40" aria-label="Filter by hospital type">
              <option value="">All types</option>
              {(list.data?.types ?? []).map((t) => <option key={t}>{t}</option>)}
            </Select>
            {(search || city || type) && <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setCity(''); setType('') }}>Clear filters</Button>}
          </FilterBar>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted">{list.data ? `${list.data.total} hospital${list.data.total === 1 ? '' : 's'}` : ''}</span>
            <Button variant="secondary" size="sm" icon={<MapIcon className="h-3.5 w-3.5" />} onClick={() => setShowMap(!showMap)} aria-pressed={showMap}>{showMap ? 'Hide map' : 'Show map'}</Button>
          </div>
        </div>
        {list.error && !list.data
          ? <ErrorState message={list.error} onRetry={list.reload} />
          : <DataTable columns={columns} rows={items} rowKey={(h) => h.id} loading={list.loading} pageSize={12}
            onRowClick={(h) => nav(`/hospitals/${h.id}`)} initialSort={{ key: 'name', dir: 'asc' }}
            empty={{ title: 'No hospitals match your search', description: 'Try a different name or clear the filters.' }} />}
      </Card>

      <HospitalFormModal open={adding || !!editing} hospital={editing} isSuper={isSuper} onClose={() => { setAdding(false); setEditing(null) }} onSaved={() => list.reload()} />
    </div>
  )
}
