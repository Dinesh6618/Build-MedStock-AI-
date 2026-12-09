import clsx from 'clsx'
import { Pencil, Plus, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useSearchParams } from 'react-router-dom'
import { HospitalFormModal } from '../components/HospitalShared'
import {
  Button, Card, CardHeader, ConfirmModal, DataTable, ErrorState, Field, FilterBar, Hint, Input, KeyValue,
  Modal, Notice, PageHeader, Pill, SearchInput, Select, Skeleton, Tabs, type Column,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useToast } from '../context/ToastContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { AuditEntry, ConfigItem, Role, User } from '../types'
import { ROLE_LABEL, errMsg, fmtDate, fmtDateTime, fmtNum } from '../utils/format'

type TabKey = 'profile' | 'password' | 'hospital' | 'params' | 'users' | 'audit' | 'status'

const ROLE_HELP: Record<Role, string> = {
  SUPER_ADMIN: 'Can see every hospital, manage users and system parameters, and approve transfers and purchases anywhere.',
  HOSPITAL_ADMIN: "Can manage your hospital's inventory, approve or reject transfers your hospital is sending, and approve or reject your hospital's purchase requests.",
  INVENTORY_MANAGER: "Can manage your hospital's stock, record dispensing, send and receive medicines, and request transfers and purchases. Approving them needs a Hospital Administrator.",
}
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/* ============================================================== Profile ====== */

function AccountCard() {
  const { user } = useAuth()
  if (!user) return null
  return (
    <Card>
      <CardHeader title="Your account" />
      <KeyValue items={[
        { label: 'Name', value: user.full_name },
        { label: 'Email', value: user.email },
        { label: 'Role', value: ROLE_LABEL[user.role] },
        { label: 'Hospital', value: user.hospital_name ?? 'All hospitals (network view)' },
        { label: 'Last sign-in', value: user.last_login_at ? fmtDateTime(user.last_login_at) : 'This session' },
        { label: 'Account type', value: user.is_demo ? 'Demo account' : 'Standard account' },
      ]} />
      <p className="mt-4 rounded-md bg-surface px-3 py-2 text-xs leading-relaxed text-muted">{ROLE_HELP[user.role]}</p>
    </Card>
  )
}

function PasswordCard() {
  const { user } = useAuth()
  const toast = useToast()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [serverError, setServerError] = useState('')

  const errors = {
    current: current ? '' : 'Enter your current password.',
    next: next.length < 8 ? 'Use at least 8 characters.' : next === current ? 'The new password must be different from the current one.' : '',
    confirm: confirm !== next ? 'The two passwords do not match.' : '',
  }
  const valid = !errors.current && !errors.next && !errors.confirm

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setTried(true); setServerError('')
    if (!valid) return
    setBusy(true)
    try {
      await api.changePassword(current, next)
      toast.success('Password updated. Use the new password next time you sign in.')
      setCurrent(''); setNext(''); setConfirm(''); setTried(false)
    } catch (err) {
      setServerError(errMsg(err))
    } finally { setBusy(false) }
  }

  if (!user) return null
  return (
    <Card>
      <CardHeader title="Change password" subtitle="Use at least 8 characters." />
      {user.is_demo && <Notice tone="warn" className="mb-4">This is a shared demo account. Changing its password affects everyone who uses these demo credentials.</Notice>}
      <form onSubmit={submit} className="space-y-3" noValidate>
        <Field label="Current password" required error={tried ? errors.current : undefined}>
          <Input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password" required error={tried ? errors.next : undefined}>
          <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="Confirm new password" required error={tried ? errors.confirm : undefined}>
          <Input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        </Field>
        {serverError && <p role="alert" className="rounded-md bg-crit-50 px-3 py-2 text-sm text-crit-700">{serverError}</p>}
        <Button type="submit" loading={busy}>Update password</Button>
      </form>
    </Card>
  )
}

function ProfileTab() {
  return <div className="grid gap-5 lg:grid-cols-2"><AccountCard /><PasswordCard /></div>
}

/* ====================================================== Hospital information ===== */

function HospitalTab() {
  const { user } = useAuth()
  const id = user?.hospital_id ?? 0
  const q = useQuery(() => api.hospital(id), [id])
  const [editing, setEditing] = useState(false)
  const h = q.data

  if (q.error && !h) return <Card><ErrorState message={q.error} onRetry={q.reload} /></Card>
  if (!h) return <Card><Skeleton className="h-40" /></Card>
  return (
    <Card className="max-w-3xl">
      <CardHeader title={h.name} subtitle="Details other hospitals and transfer estimates rely on."
        action={<Button variant="secondary" size="sm" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(true)}>Edit hospital</Button>} />
      <KeyValue items={[
        { label: 'MedStock Hospital ID', value: h.code },
        { label: 'Type', value: h.hospital_type },
        { label: 'Address', value: h.address || '-' },
        { label: 'City', value: h.city || '-' },
        { label: 'Contact person', value: h.contact_person || '-' },
        { label: 'Phone', value: h.phone || '-' },
        { label: 'Contact email', value: h.email || '-' },
        { label: 'Bed capacity', value: fmtNum(h.bed_capacity) },
      ]} />
      <HospitalFormModal open={editing} hospital={h} isSuper={false} onClose={() => setEditing(false)} onSaved={() => q.reload()} />
    </Card>
  )
}

/* ================================================== System parameters ======== */

function ParamsTab() {
  const toast = useToast()
  const q = useQuery(() => api.settings(), [])
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [confirm, setConfirm] = useState(false)
  const [saving, setSaving] = useState(false)

  const items = q.data?.items ?? []
  const editable = !!q.data?.editable
  useEffect(() => { if (q.data) setDraft(Object.fromEntries(q.data.items.map((i) => [i.key, String(i.value)]))) }, [q.data])

  const num = (it: ConfigItem) => { const s = draft[it.key]; return s === undefined || s.trim() === '' ? NaN : Number(s) }
  const problem = (it: ConfigItem) => {
    const n = num(it)
    if (Number.isNaN(n)) return 'Enter a number.'
    if (n < it.min || n > it.max) return `Must be between ${fmtNum(it.min, 2)} and ${fmtNum(it.max, 2)}.`
    return ''
  }
  const changed = items.filter((it) => !Number.isNaN(num(it)) && num(it) !== it.value)
  const invalid = items.some((it) => problem(it))

  const save = async () => {
    setSaving(true)
    try {
      await api.updateSettings(Object.fromEntries(changed.map((it) => [it.key, num(it)])))
      toast.success('System parameters saved. Forecasts and recommendations will recalculate with the new values.')
      setConfirm(false)
      q.reload()
    } catch (e) {
      toast.error(errMsg(e))
    } finally { setSaving(false) }
  }

  if (q.error && !q.data) return <Card><ErrorState message={q.error} onRetry={q.reload} /></Card>
  if (!q.data) return <Card><div className="space-y-3">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div></Card>

  return (
    <div className="space-y-4">
      <Notice tone={editable ? 'warn' : 'info'}>
        {editable
          ? 'These parameters drive every forecast, risk level, transfer proposal and purchase recommendation for all hospitals. Change them with care.'
          : 'These are the parameters used by the forecasting and recommendation engines. Only a Super Admin can change them.'}
      </Notice>

      <Card pad={false}>
        <ul className="divide-y divide-line">
          {items.map((it) => {
            const err = editable && draft[it.key] !== undefined ? problem(it) : ''
            const isDefault = num(it) === it.default
            return (
              <li key={it.key} className="grid gap-3 px-5 py-4 md:grid-cols-[minmax(0,1fr)_220px_auto] md:items-start">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-ink">{it.label}</p>
                  <p className="mt-0.5 text-xs text-muted">{it.description}</p>
                </div>
                <div>
                  <Input type="number" step="any" inputMode="decimal" aria-label={it.label} disabled={!editable} value={draft[it.key] ?? ''}
                    className={clsx(err && 'border-crit-500 focus:border-crit-500 focus:ring-crit-500/15')}
                    onChange={(e) => setDraft((d) => ({ ...d, [it.key]: e.target.value }))} />
                  {err
                    ? <p className="mt-1 text-xs text-crit-500">{err}</p>
                    : <p className="mt-1 text-xs text-muted">Allowed {fmtNum(it.min, 2)} to {fmtNum(it.max, 2)}. Default {fmtNum(it.default, 2)}.</p>}
                </div>
                <div className="md:pt-0.5">
                  {editable && <Button size="sm" variant="ghost" icon={<RotateCcw className="h-3.5 w-3.5" />} disabled={isDefault} onClick={() => setDraft((d) => ({ ...d, [it.key]: String(it.default) }))} title="Set this parameter back to its default value">Reset to default</Button>}
                </div>
              </li>
            )
          })}
        </ul>
        {editable && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-surface px-5 py-3">
            <p className="text-xs text-muted">{changed.length ? `${changed.length} unsaved change${changed.length === 1 ? '' : 's'}` : 'No unsaved changes'}</p>
            <div className="flex gap-2">
              <Button variant="secondary" disabled={!changed.length} onClick={() => setDraft(Object.fromEntries(items.map((i) => [i.key, String(i.value)])))}>Discard changes</Button>
              <Button disabled={!changed.length || invalid} onClick={() => setConfirm(true)} title={invalid ? 'Fix the highlighted values first' : undefined}>Save changes</Button>
            </div>
          </div>
        )}
      </Card>

      <ConfirmModal open={confirm} onClose={() => setConfirm(false)} onConfirm={save} loading={saving} title="Save system parameters?" confirmLabel="Save parameters" size="md"
        message={
          <div className="space-y-3">
            <p>These changes affect all forecasts, risk levels, transfer proposals and purchase recommendations across every hospital.</p>
            <ul className="divide-y divide-line rounded-md border border-line">
              {changed.map((it) => (
                <li key={it.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="text-ink">{it.label}</span>
                  <span className="tabular-nums text-muted">{fmtNum(it.value, 2)} <span className="px-1">to</span> <strong className="text-ink">{fmtNum(num(it), 2)}</strong></span>
                </li>
              ))}
            </ul>
          </div>
        } />
    </div>
  )
}

/* ====================================================================== Users ===== */

interface UserFormState { full_name: string; email: string; password: string; role: Role; hospital_id: number | ''; is_active: boolean }

function UserModal({ target, onClose, onSaved }: { target: User | 'new' | null; onClose: () => void; onSaved: () => void }) {
  const { user: me } = useAuth()
  const toast = useToast()
  const hospitals = useQuery(() => api.hospitals(), [])
  const editing = target && target !== 'new' ? target : null
  const isSelf = !!editing && editing.id === me?.id
  const [f, setF] = useState<UserFormState>({ full_name: '', email: '', password: '', role: 'INVENTORY_MANAGER', hospital_id: '', is_active: true })
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [serverError, setServerError] = useState('')

  useEffect(() => {
    if (!target) return
    setTried(false); setServerError('')
    setF(editing
      ? { full_name: editing.full_name, email: editing.email, password: '', role: editing.role, hospital_id: editing.hospital_id ?? '', is_active: editing.is_active }
      : { full_name: '', email: '', password: '', role: 'INVENTORY_MANAGER', hospital_id: '', is_active: true })
  }, [target, editing])

  const set = <K extends keyof UserFormState>(k: K, v: UserFormState[K]) => setF((s) => ({ ...s, [k]: v }))
  const errors = {
    full_name: f.full_name.trim().length < 2 ? 'Enter the full name (at least 2 characters).' : '',
    email: editing ? '' : !EMAIL_RE.test(f.email.trim()) ? 'Enter a valid email address.' : '',
    password: editing ? (f.password && f.password.length < 8 ? 'Use at least 8 characters, or leave blank to keep the current password.' : '') : f.password.length < 8 ? 'Use at least 8 characters.' : '',
    hospital: f.role !== 'SUPER_ADMIN' && !f.hospital_id ? 'Choose the hospital this user works at.' : '',
  }
  const valid = !Object.values(errors).some(Boolean)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setTried(true); setServerError('')
    if (!valid) return
    setBusy(true)
    try {
      if (editing) {
        const body: Record<string, unknown> = {}
        if (f.full_name.trim() !== editing.full_name) body.full_name = f.full_name.trim()
        if (f.role !== editing.role) body.role = f.role
        if (f.role !== 'SUPER_ADMIN' && f.hospital_id && f.hospital_id !== editing.hospital_id) body.hospital_id = f.hospital_id
        if (f.is_active !== editing.is_active) body.is_active = f.is_active
        if (f.password) body.password = f.password
        if (!Object.keys(body).length) { toast.info('Nothing was changed.'); onClose(); return }
        await api.updateUser(editing.id, body)
        toast.success(`Updated ${f.full_name.trim()}.`)
      } else {
        await api.createUser({ email: f.email.trim().toLowerCase(), full_name: f.full_name.trim(), password: f.password, role: f.role, hospital_id: f.role === 'SUPER_ADMIN' ? null : f.hospital_id })
        toast.success(`Created user ${f.email.trim().toLowerCase()}.`)
      }
      onSaved(); onClose()
    } catch (err) {
      setServerError(errMsg(err))
    } finally { setBusy(false) }
  }

  return (
    <Modal open={!!target} onClose={onClose} title={editing ? 'Edit user' : 'Add user'} subtitle={editing ? editing.email : 'The user can sign in straight away with this password.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button type="submit" form="user-form" loading={busy}>{editing ? 'Save changes' : 'Create user'}</Button></>}>
      <form id="user-form" onSubmit={submit} noValidate className="space-y-3">
        <Field label="Full name" required error={tried ? errors.full_name : undefined}>
          <Input value={f.full_name} onChange={(e) => set('full_name', e.target.value)} autoFocus />
        </Field>
        {!editing && (
          <Field label="Email" required error={tried ? errors.email : undefined}>
            <Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} placeholder="name@hospital.example" />
          </Field>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Role" required hint={isSelf ? 'You cannot change your own role.' : undefined}>
            <Select value={f.role} disabled={isSelf} onChange={(e) => set('role', e.target.value as Role)}>
              {(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>
          </Field>
          <Field label="Hospital" required={f.role !== 'SUPER_ADMIN'} error={tried ? errors.hospital : undefined} hint={f.role === 'SUPER_ADMIN' ? 'Super Admins are not tied to one hospital.' : undefined}>
            <Select value={f.role === 'SUPER_ADMIN' ? '' : f.hospital_id} disabled={f.role === 'SUPER_ADMIN'} onChange={(e) => set('hospital_id', e.target.value ? Number(e.target.value) : '')}>
              <option value="">{f.role === 'SUPER_ADMIN' ? 'All hospitals' : 'Select a hospital'}</option>
              {(hospitals.data?.items ?? []).map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </Select>
          </Field>
        </div>
        <Field label={editing ? 'Reset password (optional)' : 'Password'} required={!editing} error={tried ? errors.password : undefined} hint={editing ? 'Leave blank to keep the current password.' : 'At least 8 characters.'}>
          <Input type="password" autoComplete="new-password" value={f.password} onChange={(e) => set('password', e.target.value)} />
        </Field>
        {editing && (
          <div>
            <label className={clsx('flex items-center gap-2 text-sm', isSelf ? 'cursor-not-allowed text-muted' : 'cursor-pointer text-ink')}>
              <input type="checkbox" checked={f.is_active} disabled={isSelf} onChange={(e) => set('is_active', e.target.checked)} className="h-4 w-4 rounded border-line-strong accent-brand-600" />
              Account is active
            </label>
            {isSelf && <p className="mt-1 text-xs text-muted">You cannot deactivate your own account.</p>}
            {!f.is_active && editing.is_active && <Notice tone="warn" className="mt-2">This user will no longer be able to sign in.</Notice>}
          </div>
        )}
        {serverError && <p role="alert" className="rounded-md bg-crit-50 px-3 py-2 text-sm text-crit-700">{serverError}</p>}
      </form>
    </Modal>
  )
}

function UsersTab() {
  const users = useQuery(() => api.users(), [])
  const [search, setSearch] = useState('')
  const [role, setRole] = useState('')
  const [target, setTarget] = useState<User | 'new' | null>(null)

  const rows = useMemo(() => {
    const term = search.trim().toLowerCase()
    return (users.data ?? []).filter((u) => (!role || u.role === role) && (!term || [u.full_name, u.email, u.hospital_name ?? ''].some((v) => v.toLowerCase().includes(term))))
  }, [users.data, search, role])

  const columns: Column<User>[] = [
    { key: 'name', header: 'Name', sortValue: (u) => u.full_name.toLowerCase(), render: (u) => <div><p className="font-medium text-ink">{u.full_name}</p><p className="text-xs text-muted">{u.email}</p></div> },
    { key: 'role', header: 'Role', sortValue: (u) => u.role, render: (u) => <Pill className="bg-slate-100 text-slate-600">{ROLE_LABEL[u.role]}</Pill> },
    { key: 'hospital', header: 'Hospital', sortValue: (u) => u.hospital_name ?? '', render: (u) => u.hospital_name ?? <span className="text-muted">All hospitals</span> },
    { key: 'status', header: 'Status', sortValue: (u) => (u.is_active ? 1 : 0), render: (u) => <Pill className={u.is_active ? 'bg-ok-50 text-ok-700' : 'bg-slate-100 text-slate-500'}>{u.is_active ? 'Active' : 'Inactive'}</Pill> },
    { key: 'login', header: 'Last sign-in', sortValue: (u) => u.last_login_at ?? '', render: (u) => (u.last_login_at ? fmtDateTime(u.last_login_at) : <span className="text-muted">Never</span>) },
    { key: 'act', header: '', align: 'right', render: (u) => <Button size="sm" variant="secondary" onClick={() => setTarget(u)}>Edit</Button> },
  ]

  return (
    <>
      <Card pad={false}>
        <div className="border-b border-line p-3">
          <FilterBar>
            <SearchInput className="w-full sm:w-64" value={search} onChange={setSearch} placeholder="Search name, email or hospital" />
            <Select aria-label="Filter by role" className="w-52" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="">All roles</option>
              {(Object.keys(ROLE_LABEL) as Role[]).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </Select>
            <Button className="ml-auto" icon={<Plus className="h-4 w-4" />} onClick={() => setTarget('new')}>Add user</Button>
          </FilterBar>
        </div>
        {users.error && !users.data
          ? <ErrorState message={users.error} onRetry={users.reload} />
          : <DataTable<User> columns={columns} rows={rows} rowKey={(u) => u.id} loading={users.loading} pageSize={10} initialSort={{ key: 'name', dir: 'asc' }}
              empty={{ title: 'No users found', description: 'Try a different search or role filter.' }} />}
      </Card>
      <UserModal target={target} onClose={() => setTarget(null)} onSaved={users.reload} />
    </>
  )
}

/* ================================================================= Audit log ===== */

function AuditTab() {
  const audit = useQuery(() => api.auditLogs({ limit: 500 }), [])
  const [search, setSearch] = useState('')
  const [action, setAction] = useState('')

  const items = audit.data?.items ?? []
  const actions = useMemo(() => [...new Set(items.map((i) => i.action))].sort(), [items])
  const rows = useMemo(() => {
    const term = search.trim().toLowerCase()
    return items.filter((i) => (!action || i.action === action) && (!term || [i.user, i.action, i.summary, i.entity].some((v) => v.toLowerCase().includes(term))))
  }, [items, search, action])

  const label = (a: string) => { const s = a.replace(/_/g, ' ').toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1) }
  const columns: Column<AuditEntry>[] = [
    { key: 'when', header: 'When', sortValue: (a) => a.id, render: (a) => <span className="whitespace-nowrap">{fmtDateTime(a.created_at)}</span> },
    { key: 'user', header: 'User', sortValue: (a) => a.user, render: (a) => a.user },
    { key: 'action', header: 'Action', sortValue: (a) => a.action, render: (a) => <Pill className="bg-brand-50 text-brand-700">{label(a.action)}</Pill> },
    { key: 'entity', header: 'Record', sortValue: (a) => a.entity, render: (a) => <span className="text-muted">{a.entity || '-'}</span> },
    { key: 'summary', header: 'Details', render: (a) => <span className="block min-w-[260px] whitespace-normal">{a.summary}</span> },
  ]

  return (
    <Card pad={false}>
      <div className="border-b border-line p-3">
        <FilterBar>
          <SearchInput className="w-full sm:w-72" value={search} onChange={setSearch} placeholder="Search user, action or details" />
          <Select aria-label="Filter by action" className="w-56" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All actions</option>
            {actions.map((a) => <option key={a} value={a}>{label(a)}</option>)}
          </Select>
          <span className="ml-auto text-xs text-muted">
            {audit.data ? `Latest ${fmtNum(items.length)} of ${fmtNum(audit.data.total)} events` : ''}
            <Hint className="ml-1.5" text="Every sign-in and every change to stock, transfers, purchases and settings is recorded here and cannot be edited. Hospital administrators see events for their own hospital." />
          </span>
        </FilterBar>
      </div>
      {audit.error && !audit.data
        ? <ErrorState message={audit.error} onRetry={audit.reload} />
        : <DataTable<AuditEntry> columns={columns} rows={rows} rowKey={(a) => a.id} loading={audit.loading} pageSize={15} initialSort={{ key: 'when', dir: 'desc' }}
            empty={{ title: 'No audit events', description: 'Nothing matches the current search.' }} />}
    </Card>
  )
}

/* ============================================================== System status ==== */

function StatusTab() {
  const { isSuper, isManager } = useAuth()
  const toast = useToast()
  const status = useQuery(() => api.systemStatus(), [])
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)

  const reset = async () => {
    setBusy(true)
    try {
      await api.reseed()
      toast.success('Demo data was regenerated. Reloading the application...')
      setConfirm(false)
      setTimeout(() => window.location.reload(), 1200)
    } catch (e) {
      toast.error(errMsg(e))
      setBusy(false)
    }
  }

  const s = status.data
  if (status.error && !s) return <Card><ErrorState message={status.error} onRetry={status.reload} /></Card>
  if (!s) return <Card><div className="space-y-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div></Card>

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title={isManager ? 'System information' : 'System status'} subtitle="Current environment and data freshness." />
        <KeyValue cols={3} items={[
          { label: 'Application', value: `${s.app} ${s.version}` },
          { label: 'Environment', value: s.demo_mode ? 'Demo' : 'Production' },
          { label: 'Database', value: s.database },
          { label: 'Today', value: fmtDate(s.today) },
          { label: 'Consumption data through', value: <>{fmtDate(s.data_through)}{s.stale_days > 1 && <span className="ml-1.5 text-warn-700">({s.stale_days} days old)</span>}</> },
          { label: 'Hospitals', value: fmtNum(s.hospitals) },
          { label: 'Medicines in catalogue', value: fmtNum(s.medicines) },
          { label: 'Forecast series modelled', value: fmtNum(s.series_modelled) },
          { label: 'Short-history series (fallback estimate)', value: fmtNum(s.fallback_series) },
        ]} />
        <Notice tone={s.data_is_simulated ? 'warn' : 'info'} className="mt-5" title={s.data_is_simulated ? 'Simulated data' : 'Disclaimer'}>{s.disclaimer}</Notice>
      </Card>

      {isSuper && (
        <Card className="border-crit-500/30">
          <CardHeader title="Reset demo data" subtitle="Super Admin only. Use this before a demonstration or when the data has become stale." />
          <p className="max-w-3xl text-sm leading-relaxed text-slate-600">
            This deletes <strong>all</strong> hospitals, stock, consumption history, transfers, purchase orders, notifications and audit entries, and replaces them with freshly generated simulated data. It cannot be undone, and you may be signed out afterwards.
          </p>
          {!s.demo_mode && <Notice tone="info" className="mt-3">Resetting is only available in demo mode.</Notice>}
          <Button className="mt-4" variant="danger" disabled={!s.demo_mode} icon={<RotateCcw className="h-4 w-4" />} onClick={() => setConfirm(true)}>Reset demo data</Button>
        </Card>
      )}

      <ConfirmModal open={confirm} onClose={() => !busy && setConfirm(false)} onConfirm={reset} loading={busy} variant="danger" confirmLabel="Yes, reset all data" title="Reset all demo data?" size="md"
        message={
          <div className="space-y-2">
            <p>This replaces <strong>every</strong> record with newly generated <strong>simulated</strong> data: hospitals, inventory, consumption history, transfers, purchase orders, notifications and the audit log.</p>
            <p>Any work you have done in this environment will be lost. Generating the new data takes a few seconds, and you may need to sign in again afterwards.</p>
          </div>
        } />
    </div>
  )
}

/* ================================================================== Page ======== */

export default function SettingsPage() {
  const { isSuper, isAdmin, isHospitalAdmin, isManager } = useAuth()
  const [sp, setSp] = useSearchParams()

  const tabs = useMemo(() => {
    // The Hospital Administrator has no global settings or user management.
    if (isHospitalAdmin) {
      return [
        { key: 'profile', label: 'My Profile' }, { key: 'password', label: 'Change Password' },
        { key: 'hospital', label: 'Hospital Information' }, { key: 'audit', label: 'Activity History' },
      ] as { key: TabKey; label: string }[]
    }
    if (isManager) {
      return [
        { key: 'profile', label: 'My Profile' }, { key: 'password', label: 'Change Password' }, { key: 'status', label: 'System Information' },
      ] as { key: TabKey; label: string }[]
    }
    const t: { key: TabKey; label: string }[] = [{ key: 'profile', label: 'Profile' }, { key: 'params', label: 'System parameters' }]
    if (isSuper) t.push({ key: 'users', label: 'Users' })
    if (isAdmin) t.push({ key: 'audit', label: 'Audit log' })
    t.push({ key: 'status', label: 'System status' })
    return t
  }, [isSuper, isAdmin, isHospitalAdmin, isManager])

  const tab = tabs.find((t) => t.key === sp.get('tab'))?.key ?? 'profile'

  return (
    <div className="space-y-5">
      <PageHeader title="Settings" description={isHospitalAdmin || isManager ? undefined : 'Your account, the parameters behind the forecasts, users, the audit trail and system status. What you see depends on your role.'} />
      <Tabs<TabKey> tabs={tabs} value={tab} onChange={(k) => setSp({ tab: k }, { replace: true })} />
      {tab === 'profile' && (isHospitalAdmin || isManager ? <div className="max-w-3xl"><AccountCard /></div> : <ProfileTab />)}
      {tab === 'password' && <div className="max-w-md"><PasswordCard /></div>}
      {tab === 'hospital' && <HospitalTab />}
      {tab === 'params' && <ParamsTab />}
      {tab === 'users' && isSuper && <UsersTab />}
      {tab === 'audit' && isAdmin && <AuditTab />}
      {tab === 'status' && <StatusTab />}
    </div>
  )
}
