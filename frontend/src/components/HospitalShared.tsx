import { useEffect, useState } from 'react'
import { Button, Field, Hint, Input, Modal, Notice, Pill, Select } from './ui'
import { useToast } from '../context/ToastContext'
import { api } from '../services/api'
import type { Hospital, HospitalInput, HospitalStats, User } from '../types'
import { errMsg } from '../utils/format'

/** Super Admin, or the Hospital Administrator of that hospital. (Mirrors the backend rule.) */
export function canEditHospitalRecord(user: User | null, hospitalId: number): boolean {
  if (!user) return false
  return user.role === 'SUPER_ADMIN' || (user.role === 'HOSPITAL_ADMIN' && user.hospital_id === hospitalId)
}

/** Overall stock health of a hospital derived from its stats. `null` stats means the user has no access. */
export function HospitalStockPill({ stats }: { stats?: HospitalStats | null }) {
  if (!stats) {
    return (
      <span className="inline-flex items-center gap-1">
        <Pill className="bg-slate-100 text-slate-500">Restricted</Pill>
        <Hint text="This hospital's stock is outside your access. You only see stock details for your own hospital." />
      </span>
    )
  }
  if (stats.critical > 0) {
    return <Pill className="bg-crit-50 text-crit-700"><span className="h-1.5 w-1.5 rounded-full bg-crit-500" />Critical shortages ({stats.critical})</Pill>
  }
  if (stats.at_risk > 0 || stats.low_stock > 0) {
    return <Pill className="bg-warn-50 text-warn-700"><span className="h-1.5 w-1.5 rounded-full bg-warn-500" />Needs attention</Pill>
  }
  return <Pill className="bg-ok-50 text-ok-700"><span className="h-1.5 w-1.5 rounded-full bg-ok-500" />Healthy</Pill>
}

export const HFR_HINT = 'Linking to the national Health Facility Registry (HFR) is not connected in this demo, so no HFR ID is shown.'
export const VERIFY_HINT = 'This hospital is part of the simulated demo network. It has not been verified against any real registry.'

/** The backend stores no Health Facility Registry ID, so we never invent one. `compact` omits the inline tooltip (use it where the column header explains it). */
export function HfrCell({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-muted">
      Not linked
      {!compact && <Hint text={HFR_HINT} />}
    </span>
  )
}

export function VerificationPill({ hospital, compact = false }: { hospital: Pick<Hospital, 'is_simulated'>; compact?: boolean }) {
  return hospital.is_simulated
    ? <span className="inline-flex items-center gap-1 whitespace-nowrap"><Pill className="bg-slate-100 text-slate-600">Demo record</Pill>{!compact && <Hint text={VERIFY_HINT} />}</span>
    : <Pill className="bg-slate-100 text-slate-600">Unverified</Pill>
}

const TYPES = ['Primary', 'Secondary', 'Tertiary', 'District']

interface FormState {
  name: string; code: string; hospital_type: string; city: string; address: string; latitude: string; longitude: string
  phone: string; email: string; contact_person: string; bed_capacity: string; is_active: boolean
}

const blank: FormState = {
  name: '', code: '', hospital_type: 'Secondary', city: '', address: '', latitude: '', longitude: '',
  phone: '', email: '', contact_person: '', bed_capacity: '0', is_active: true,
}

function fromHospital(h: Hospital): FormState {
  return {
    name: h.name, code: h.code, hospital_type: h.hospital_type, city: h.city, address: h.address,
    latitude: String(h.latitude), longitude: String(h.longitude), phone: h.phone, email: h.email,
    contact_person: h.contact_person, bed_capacity: String(h.bed_capacity), is_active: h.is_active,
  }
}

/** Add (hospital = null) or edit a hospital. */
export function HospitalFormModal({ open, hospital, isSuper, onClose, onSaved }: {
  open: boolean; hospital: Hospital | null; isSuper: boolean; onClose: () => void; onSaved: (h: Hospital) => void
}) {
  const toast = useToast()
  const [f, setF] = useState<FormState>(blank)
  const [errors, setErrors] = useState<Partial<Record<keyof FormState, string>>>({})
  const [busy, setBusy] = useState(false)
  const [serverError, setServerError] = useState('')

  useEffect(() => {
    if (open) { setF(hospital ? fromHospital(hospital) : blank); setErrors({}); setServerError('') }
  }, [open, hospital])

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }))

  const validate = () => {
    const e: Partial<Record<keyof FormState, string>> = {}
    if (f.name.trim().length < 2) e.name = 'Enter the hospital name (at least 2 characters).'
    const lat = Number(f.latitude), lng = Number(f.longitude)
    if (f.latitude.trim() === '' || Number.isNaN(lat) || lat < -90 || lat > 90) e.latitude = 'Latitude must be between -90 and 90.'
    if (f.longitude.trim() === '' || Number.isNaN(lng) || lng < -180 || lng > 180) e.longitude = 'Longitude must be between -180 and 180.'
    if (f.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) e.email = 'Enter a valid email address.'
    const beds = Number(f.bed_capacity)
    if (!Number.isInteger(beds) || beds < 0 || beds > 20000) e.bed_capacity = 'Enter a whole number between 0 and 20,000.'
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const submit = async () => {
    if (!validate()) return
    const body: HospitalInput = {
      name: f.name.trim(), hospital_type: f.hospital_type, city: f.city.trim(), address: f.address.trim(),
      latitude: Number(f.latitude), longitude: Number(f.longitude), phone: f.phone.trim(), email: f.email.trim(),
      contact_person: f.contact_person.trim(), bed_capacity: Number(f.bed_capacity), is_active: f.is_active,
    }
    if (isSuper && f.code.trim()) body.code = f.code.trim()
    setBusy(true); setServerError('')
    try {
      const saved = hospital ? await api.updateHospital(hospital.id, body) : await api.createHospital(body)
      toast.success(hospital ? `${saved.name} was updated.` : `${saved.name} was added to the network.`)
      onSaved(saved)
      onClose()
    } catch (err) {
      setServerError(errMsg(err))
      toast.error(errMsg(err))
    } finally { setBusy(false) }
  }

  return (
    <Modal open={open} onClose={onClose} size="lg" title={hospital ? 'Edit hospital' : 'Add hospital'}
      subtitle={hospital ? hospital.code : 'The MedStock Hospital ID is generated automatically if you leave it blank.'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={submit} loading={busy}>{hospital ? 'Save changes' : 'Add hospital'}</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Hospital name" required error={errors.name} className="sm:col-span-2">
          <Input value={f.name} onChange={(e) => set('name', e.target.value)} maxLength={160} autoFocus />
        </Field>
        <Field label="MedStock Hospital ID" hint={isSuper ? 'Optional. Leave blank to generate one.' : 'Only the Super Admin can change this.'}>
          <Input value={f.code} onChange={(e) => set('code', e.target.value)} maxLength={20} disabled={!isSuper} placeholder="H008" />
        </Field>
        <Field label="Hospital type">
          <Select value={f.hospital_type} onChange={(e) => set('hospital_type', e.target.value)}>
            {Array.from(new Set([...TYPES, f.hospital_type])).map((t) => <option key={t}>{t}</option>)}
          </Select>
        </Field>
        <Field label="City"><Input value={f.city} onChange={(e) => set('city', e.target.value)} maxLength={80} /></Field>
        <Field label="Bed capacity" error={errors.bed_capacity}><Input type="number" min={0} value={f.bed_capacity} onChange={(e) => set('bed_capacity', e.target.value)} /></Field>
        <Field label="Address" className="sm:col-span-2"><Input value={f.address} onChange={(e) => set('address', e.target.value)} maxLength={255} /></Field>
        <Field label="Latitude" required error={errors.latitude} hint="Used to work out transfer distances. Chennai is about 13.08.">
          <Input inputMode="decimal" value={f.latitude} onChange={(e) => set('latitude', e.target.value)} placeholder="13.0827" />
        </Field>
        <Field label="Longitude" required error={errors.longitude} hint="Chennai is about 80.27.">
          <Input inputMode="decimal" value={f.longitude} onChange={(e) => set('longitude', e.target.value)} placeholder="80.2707" />
        </Field>
        <Field label="Contact person"><Input value={f.contact_person} onChange={(e) => set('contact_person', e.target.value)} maxLength={120} /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={(e) => set('phone', e.target.value)} maxLength={40} /></Field>
        <Field label="Contact email" error={errors.email} className="sm:col-span-2"><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} maxLength={120} /></Field>
        {isSuper && (
          <label className="flex items-start gap-2.5 sm:col-span-2">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-navy-900" checked={f.is_active} onChange={(e) => set('is_active', e.target.checked)} />
            <span className="text-sm text-ink">Active hospital<span className="block text-xs text-muted">Inactive hospitals are hidden from the directory and from transfer suggestions.</span></span>
          </label>
        )}
      </div>
      {serverError && <Notice tone="danger" className="mt-4">{serverError}</Notice>}
    </Modal>
  )
}
