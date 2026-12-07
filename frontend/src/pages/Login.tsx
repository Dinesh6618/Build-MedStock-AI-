import { Check, Eye, EyeOff } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Button, Notice, Pill } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useQuery } from '../hooks/useApi'
import { Brand } from '../layouts/AppLayout'
import { api } from '../services/api'
import { ROLE_LABEL, errMsg } from '../utils/format'

export default function Login() {
  const { login } = useAuth()
  const nav = useNavigate()
  const loc = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const demo = useQuery(() => api.demoAccounts(), [])

  const submit = async (e?: FormEvent, creds?: { email: string; password: string }) => {
    e?.preventDefault()
    const em = creds?.email ?? email, pw = creds?.password ?? password
    setBusy(true); setError('')
    try {
      await login(em, pw)
      nav((loc.state as { from?: string } | null)?.from ?? '/', { replace: true })
    } catch (err) {
      setError(errMsg(err))
    } finally { setBusy(false) }
  }

  const accounts = demo.data?.accounts ?? []
  return (
    <div className="grid min-h-screen lg:grid-cols-[1fr_1.1fr]">
      <aside className="hidden flex-col justify-between bg-navy-900 p-12 text-slate-300 lg:flex">
        <Brand inverse />
        <div className="max-w-md">
          <h1 className="text-3xl font-semibold leading-snug text-white">Know which medicines will run short, and what to do about it.</h1>
          <p className="mt-4 text-[15px] leading-relaxed text-slate-300">
            MedStock AI forecasts stockouts, tracks expiry by batch, and suggests safe transfers between hospitals.
            Every suggestion is explained from your own stock data and needs a person's approval.
          </p>
          <ul className="mt-8 space-y-3 text-sm">
            {['Stockout forecasts with a clear confidence level', 'Expiry tracking that uses the earliest-expiring batch first', 'Transfer suggestions that protect the supplying hospital', 'Purchase plans that avoid ordering what can be shared'].map((t) => (
              <li key={t} className="flex items-start gap-2.5"><Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-300" />{t}</li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-slate-400">All data in this environment is simulated and not clinically validated.</p>
      </aside>

      <main className="flex items-center justify-center bg-white px-5 py-10 sm:px-10">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden"><Brand /></div>
          <h2 className="text-xl font-semibold text-ink">Sign in to MedStock AI</h2>
          <p className="mt-1 text-sm text-muted">Use your hospital network account.</p>

          <Notice tone="warn" className="mt-5" title="Demo environment">
            Hospitals, stock levels and consumption are simulated. Pick a demo account below to explore each role.
          </Notice>

          <form onSubmit={submit} className="mt-6 space-y-4">
            <label className="block"><span className="label">Email</span>
              <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@hospital.example" />
            </label>
            <label className="block"><span className="label">Password</span>
              <span className="relative block">
                <input className="input pr-10" type={show ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
                <button type="button" onClick={() => setShow(!show)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-600" aria-label={show ? 'Hide password' : 'Show password'}>
                  {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </span>
            </label>
            {error && <p role="alert" className="rounded-md bg-crit-50 px-3 py-2 text-sm text-crit-700">{error}</p>}
            <Button type="submit" loading={busy} className="w-full">Sign in</Button>
          </form>

          {demo.data?.demo_mode && (
            <div className="mt-8">
              <h3 className="mb-2 text-xs font-medium text-muted">Demo accounts - click one to sign in</h3>
              <ul className="scroll-thin max-h-64 space-y-1.5 overflow-y-auto pr-1">
                {accounts.map((a) => (
                  <li key={a.email}>
                    <button type="button" disabled={busy} onClick={() => submit(undefined, { email: a.email, password: a.password })}
                      className="flex w-full items-center justify-between gap-3 rounded-md border border-line px-3 py-2 text-left transition-colors hover:border-brand-300 hover:bg-brand-50 disabled:opacity-60">
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-ink">{a.name}</span>
                        <span className="block truncate text-xs text-muted">{a.hospital}</span>
                      </span>
                      <Pill className="bg-slate-100 text-slate-600">{ROLE_LABEL[a.role]}</Pill>
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-muted">All demo accounts use the password <code className="rounded bg-slate-100 px-1 py-0.5 text-ink">{accounts[0]?.password ?? 'MedStock@2026'}</code></p>
            </div>
          )}
        </div>
      </main>
    </div>
  )
}
