import { ArrowLeft, Layers, Package, Pencil, Pill as PillIcon, ShieldAlert, TrendingDown, TriangleAlert } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { HfrCell, HospitalFormModal, HospitalStockPill, VerificationPill, canEditHospitalRecord } from '../components/HospitalShared'
import { MapView } from '../components/MapView'
import {
  Button, Card, CardHeader, DataTable, ErrorState, FilterBar, KeyValue, Notice, PageHeader, PageSkeleton, Pill, RiskBadge,
  SearchInput, Segmented, StatCard, StockBadge, type Column,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useCrumb } from '../context/CrumbContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { HospitalInventoryRow, Risk } from '../types'
import { RISK_ORDER, fmtDays, fmtNum } from '../utils/format'

type RiskFilter = 'ALL' | Risk

export default function HospitalDetail() {
  const { id } = useParams()
  const hid = Number(id)
  const nav = useNavigate()
  const { user, isSuper } = useAuth()
  const detail = useQuery(() => api.hospital(hid), [hid])
  const h = detail.data
  useCrumb(h?.name ?? null)

  const [search, setSearch] = useState('')
  const [risk, setRisk] = useState<RiskFilter>('ALL')
  const [editing, setEditing] = useState(false)

  const rows = h?.inventory ?? []
  const counts = useMemo(() => {
    const c: Record<string, number> = { ALL: rows.length }
    RISK_ORDER.forEach((r) => { c[r] = rows.filter((x) => x.risk === r).length })
    return c
  }, [rows])

  const view = useMemo(() => {
    const s = search.trim().toLowerCase()
    return rows.filter((r) => (risk === 'ALL' || r.risk === risk) && (!s || `${r.medicine} ${r.code} ${r.category}`.toLowerCase().includes(s)))
  }, [rows, search, risk])

  if (detail.loading && !h) return <PageSkeleton />
  if (detail.error && !h) {
    return (
      <Card>
        <ErrorState message={detail.error} onRetry={detail.reload} />
        <div className="pb-4 text-center"><Link to="/hospitals" className="text-sm font-medium text-brand-700 hover:underline">Back to hospitals</Link></div>
      </Card>
    )
  }
  if (!h) return null

  const canEdit = canEditHospitalRecord(user, h.id)
  const noAccess = !h.stats && rows.length === 0

  const columns: Column<HospitalInventoryRow>[] = [
    {
      key: 'medicine', header: 'Medicine', sortValue: (r) => r.medicine.toLowerCase(),
      render: (r) => <div className="min-w-[180px]"><p className="font-medium text-ink">{r.medicine}</p><p className="text-xs text-muted">{r.code}</p></div>,
    },
    { key: 'category', header: 'Category', sortValue: (r) => r.category, hideOnMobile: true },
    { key: 'stock', header: 'Usable stock', align: 'right', sortValue: (r) => r.usable_stock, render: (r) => <span>{fmtNum(r.usable_stock)} <span className="text-xs text-muted">{r.unit}</span></span> },
    { key: 'min', header: 'Minimum stock', align: 'right', sortValue: (r) => r.min_stock, render: (r) => fmtNum(r.min_stock) },
    { key: 'days', header: 'Days remaining', align: 'right', sortValue: (r) => r.days_remaining, render: (r) => (r.days_remaining === null ? <span className="text-muted">-</span> : fmtDays(r.days_remaining)) },
    { key: 'status', header: 'Stock status', sortValue: (r) => r.status, render: (r) => <StockBadge status={r.status} /> },
    { key: 'risk', header: 'Shortage risk', sortValue: (r) => RISK_ORDER.indexOf(r.risk), render: (r) => <RiskBadge risk={r.risk} /> },
  ]

  const s = h.stats
  return (
    <div className="space-y-5">
      <PageHeader title={h.name} description={`${h.code} - ${h.hospital_type} hospital in ${h.city || 'unspecified location'}`}
        actions={<>
          <Button variant="secondary" icon={<ArrowLeft className="h-4 w-4" />} onClick={() => nav('/hospitals')}>Back to hospitals</Button>
          {canEdit && <Button icon={<Pencil className="h-4 w-4" />} onClick={() => setEditing(true)}>Edit hospital</Button>}
        </>} />

      <div className="grid gap-5 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader title="Hospital details" action={<div className="flex flex-wrap items-center gap-2">
            <HospitalStockPill stats={h.stats} />
            {!h.is_active && <Pill className="bg-slate-100 text-slate-600">Inactive</Pill>}
            {h.is_own && <Pill className="bg-brand-50 text-brand-700">Your hospital</Pill>}
          </div>} />
          <KeyValue cols={3} items={[
            { label: 'MedStock Hospital ID', value: <span className="font-mono text-[13px]">{h.code}</span> },
            { label: 'HFR ID', value: <HfrCell /> },
            { label: 'Verification', value: <VerificationPill hospital={h} /> },
            { label: 'Hospital type', value: h.hospital_type },
            { label: 'Bed capacity', value: h.bed_capacity ? fmtNum(h.bed_capacity) : '-' },
            { label: 'City', value: h.city || '-' },
            { label: 'Address', value: h.address || '-' },
            { label: 'Contact person', value: h.contact_person || '-' },
            { label: 'Phone', value: h.phone || '-' },
            { label: 'Contact email', value: h.email ? <a className="text-brand-700 hover:underline" href={`mailto:${h.email}`}>{h.email}</a> : '-' },
          ]} />
        </Card>
        <Card pad={false} className="overflow-hidden">
          <MapView points={[{ id: h.id, name: h.name, lat: h.latitude, lng: h.longitude, selected: true, label: h.name }]} height={232} />
        </Card>
      </div>

      {s && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          <StatCard label="Medicines tracked" value={fmtNum(s.medicines)} icon={PillIcon} tone="navy" />
          <StatCard label="Units in stock" value={fmtNum(s.units)} icon={Package} tone="blue" />
          <StatCard label="Low stock" value={fmtNum(s.low_stock)} icon={TrendingDown} tone={s.low_stock ? 'amber' : 'grey'} hint="Below minimum level" />
          <StatCard label="At risk" value={fmtNum(s.at_risk)} icon={TriangleAlert} tone={s.at_risk ? 'amber' : 'grey'} hint="High or critical risk" />
          <StatCard label="Critical" value={fmtNum(s.critical)} icon={ShieldAlert} tone={s.critical ? 'red' : 'grey'} hint="Likely to run out within days" />
          <StatCard label="Surplus" value={fmtNum(s.surplus)} icon={Layers} tone="green" hint="Overstocked medicines" />
        </div>
      )}

      {noAccess ? (
        <Notice tone="info" title="Stock details are restricted">
          You can see this hospital's contact details, but its medicine availability is only visible to its own staff and the Super Admin.
          {user?.hospital_name && <> To see supply that other hospitals can share, use <Link to="/redistribution" className="font-medium underline">Smart Redistribution</Link>.</>}
        </Notice>
      ) : (
        <Card pad={false}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
            <div>
              <h2 className="text-sm font-semibold text-ink">Medicine availability</h2>
              <p className="text-xs text-muted">Usable stock excludes expired batches and units reserved for approved transfers.</p>
            </div>
            <Button variant="secondary" size="sm" onClick={() => nav(`/inventory?hospital=${h.id}`)}>Open in Medicine Inventory</Button>
          </div>
          <div className="border-b border-line p-3">
            <FilterBar>
              <SearchInput value={search} onChange={setSearch} placeholder="Search medicine or category" className="w-64" />
              <Segmented<RiskFilter> label="Filter by shortage risk" value={risk} onChange={setRisk}
                options={[{ key: 'ALL', label: 'All', count: counts.ALL }, ...RISK_ORDER.map((r) => ({ key: r as RiskFilter, label: r[0] + r.slice(1).toLowerCase(), count: counts[r] }))]} />
            </FilterBar>
          </div>
          <DataTable columns={columns} rows={view} rowKey={(r) => r.medicine_id} pageSize={12}
            initialSort={{ key: 'risk', dir: 'asc' }}
            onRowClick={(r) => nav(`/inventory?hospital=${h.id}&q=${encodeURIComponent(r.medicine)}`)}
            empty={{ title: 'No medicines match', description: rows.length ? 'Try a different search or risk filter.' : 'No stock has been recorded for this hospital yet.' }} />
        </Card>
      )}

      <HospitalFormModal open={editing} hospital={h} isSuper={isSuper} onClose={() => setEditing(false)} onSaved={() => detail.reload()} />
    </div>
  )
}
