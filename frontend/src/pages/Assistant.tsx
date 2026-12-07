import { ArrowRight, Loader2, Send } from 'lucide-react'
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import {
  Button, Card, CardHeader, ErrorState, Field, KeyValue, PageHeader, RiskBadge, Select, Skeleton,
} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useQuery } from '../hooks/useApi'
import { api } from '../services/api'
import type { AssistantAnswer, Explanation, Overview } from '../types'
import { RISK_ORDER, errMsg, fmtDate, fmtDays, fmtInr, fmtNum } from '../utils/format'

/* ------------------------------------------------------------------ answer model ---- */

/** Answer assembled in the browser from the real module endpoints (used when the question is a general one). */
interface LocalAnswer {
  kind: 'local'
  headline: string
  text: string
  head: string[]
  align: ('left' | 'right')[]
  rows: ReactNode[][]
  facts: { label: string; value: string }[]
  actions: { label: string; route: string }[]
  caveats: string[]
}
type Answer = AssistantAnswer | LocalAnswer

interface Entry {
  id: number
  question: string
  time: string
  state: 'loading' | 'done' | 'error'
  answer?: Answer
  error?: string
  retry: () => void
}

const EXAMPLES = [
  'Which medicines may run out this week?',
  'Which medicines are approaching expiry?',
  'Which nearby hospital has surplus Paracetamol?',
  'What medicines should we purchase?',
]

const SIM_CAVEAT = 'Data and forecasts are SIMULATED for this demo and are not clinically validated.'
const APPROVAL_CAVEAT = 'All redistribution and procurement actions require human approval.'

type Intent = 'stockout' | 'expiry' | 'purchase' | 'surplus'

function detectIntent(q: string): Intent | null {
  if (/expir|wastage|shelf life|past date/i.test(q)) return 'expiry'
  if (/purchas|procure|\bbuy\b|re-?order|\border\b/i.test(q)) return 'purchase'
  if (/surplus|excess|spare|overstock/i.test(q)) return 'surplus'
  if (/run out|runs out|stock ?out|shortage|running low|run short|low stock|at risk|critical/i.test(q)) return 'stockout'
  return null
}

const nowLabel = () => new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })

/** Build an answer from the live module endpoints. Every figure shown comes straight from the API. */
async function buildLocal(intent: Intent, q: string, hospitalId?: number): Promise<LocalAnswer> {
  if (intent === 'stockout') {
    const window = /today/i.test(q) ? 1 : /tomorrow/i.test(q) ? 2 : /fortnight|two weeks|\b14\b/i.test(q) ? 14 : /month|\b30\b/i.test(q) ? 30 : 7
    const r = await api.predictions({ hospital_id: hospitalId })
    const hits = r.items
      .filter((p) => p.days_to_stockout !== null && p.days_to_stockout <= window && p.risk !== 'SAFE')
      .sort((a, b) => (a.days_to_stockout ?? 0) - (b.days_to_stockout ?? 0))
    const label = window === 7 ? 'this week (7 days)' : `within ${window} day${window === 1 ? '' : 's'}`
    return {
      kind: 'local',
      headline: hits.length ? `${hits.length} medicine line${hits.length === 1 ? '' : 's'} may run out ${label}` : `No medicine is forecast to run out ${label}`,
      text: hits.length
        ? 'These are hospital and medicine pairs whose forecast stock reaches zero inside the window. Usable stock excludes expired batches and stock reserved for approved transfers. Earliest stockout first.'
        : 'No hospital and medicine pair is forecast to reach zero stock in this window, based on current usable stock, forecast demand and approved incoming supply.',
      head: ['Hospital', 'Medicine', 'Usable stock', 'Avg daily use', 'Days to stockout', 'Stockout date', 'Risk'],
      align: ['left', 'left', 'right', 'right', 'right', 'left', 'left'],
      rows: hits.map((p) => [p.hospital_name, p.medicine_name, `${fmtNum(p.usable_stock)} ${p.unit}`, fmtNum(p.avg_daily_consumption, 1), fmtDays(p.days_to_stockout), fmtDate(p.stockout_date), <RiskBadge risk={p.risk} />]),
      facts: [
        { label: 'Forecast as of', value: fmtDate(r.as_of) },
        { label: 'Consumption data through', value: fmtDate(r.data_through) },
        { label: 'Hospital-medicine pairs analysed', value: fmtNum(r.summary.total) },
        { label: 'Stockouts forecast within 30 days', value: fmtNum(r.summary.predicted_stockouts_30d) },
      ],
      actions: [{ label: 'Open Stockout Predictions', route: '/predictions' }, { label: 'Review redistribution', route: '/redistribution' }],
      caveats: [...r.limitations.slice(0, 2), SIM_CAVEAT],
    }
  }

  if (intent === 'expiry') {
    const limit = /\b7\b|week/i.test(q) ? 7 : /\b30\b|month/i.test(q) ? 30 : 60
    const r = await api.expiry({ hospital_id: hospitalId })
    const within = (d: number) => d >= 0 && d <= limit
    const soon = r.items.filter((b) => b.bucket !== 'EXPIRED' && b.bucket !== 'SAFE' && within(b.days_to_expiry)).sort((a, b) => a.days_to_expiry - b.days_to_expiry)
    const expired = r.items.filter((b) => b.bucket === 'EXPIRED')
    const expiredValue = expired.reduce((s, b) => s + b.value, 0)
    return {
      kind: 'local',
      headline: soon.length ? `${soon.length} batch${soon.length === 1 ? '' : 'es'} will expire within ${limit} days` : `No batch expires within ${limit} days`,
      text: `Batches are listed earliest expiry first (FEFO). "Wastage value at risk" is the stock value the forecast says will not be used before expiry.${expired.length ? ` ${expired.length} expired batch${expired.length === 1 ? ' is' : 'es are'} also on hand (value ${fmtInr(expiredValue)}); expired stock is never recommended for use or transfer.` : ''}`,
      head: ['Hospital', 'Medicine', 'Batch', 'Quantity', 'Expiry date', 'Days left', 'Wastage at risk', 'Suggested action'],
      align: ['left', 'left', 'left', 'right', 'left', 'right', 'right', 'left'],
      rows: soon.map((b) => [b.hospital_name, b.medicine_name, b.batch_number, fmtNum(b.quantity), fmtDate(b.expiry_date), `${b.days_to_expiry} d`, fmtInr(b.at_risk_value), b.action]),
      facts: [
        { label: 'Data as of', value: fmtDate(r.as_of) },
        { label: 'Expired batches on hand', value: fmtNum(expired.length) },
        { label: 'Projected wastage value', value: fmtInr(r.summary.financial_wastage.projected_wastage_value) },
        { label: 'Redistribution options found', value: fmtNum(r.summary.redistribution_options) },
      ],
      actions: [{ label: 'Open Expiry Intelligence', route: '/expiry' }, { label: 'Review redistribution', route: '/redistribution' }],
      caveats: [r.summary.financial_wastage.note, SIM_CAVEAT].filter(Boolean),
    }
  }

  if (intent === 'purchase') {
    const r = await api.procurement({ hospital_id: hospitalId })
    const buy = r.items.filter((p) => p.recommended_quantity > 0 && p.status !== 'DEFERRED_TO_REDISTRIBUTION')
    const total = buy.reduce((s, p) => s + p.estimated_cost, 0)
    return {
      kind: 'local',
      headline: buy.length ? `${buy.length} purchase${buy.length === 1 ? '' : 's'} recommended (about ${fmtInr(total)})` : 'No purchase is needed right now',
      text: `Quantities already allow for stock on hand, forecast demand over the supplier lead time, open purchase orders and stock that can be redistributed from other hospitals.${r.summary.deferred ? ` ${r.summary.deferred} line${r.summary.deferred === 1 ? ' is' : 's are'} deferred because a hospital transfer can cover the need.` : ''} Nothing is ordered until a person approves it.`,
      head: ['Hospital', 'Medicine', 'Priority', 'Order quantity', 'Estimated cost', 'Order by', 'Basis'],
      align: ['left', 'left', 'left', 'right', 'right', 'left', 'left'],
      rows: buy.map((p) => [p.hospital_name, p.medicine_name, <RiskBadge risk={p.priority} />, `${fmtNum(p.recommended_quantity)} ${p.unit}`, fmtInr(p.estimated_cost), p.order_now ? 'Order now' : fmtDate(p.suggested_order_date), p.status === 'PARTIAL_REDISTRIBUTION' ? 'Part covered by transfer' : 'Full purchase']),
      facts: [
        { label: 'Lines needing a purchase', value: fmtNum(r.summary.to_order) },
        { label: 'Deferred to redistribution', value: fmtNum(r.summary.deferred) },
        { label: 'Order now', value: fmtNum(r.summary.order_now) },
        { label: 'Estimated total cost', value: fmtInr(r.summary.estimated_cost) },
      ],
      actions: [{ label: 'Open Procurement', route: '/procurement' }, { label: 'Review redistribution', route: '/redistribution' }],
      caveats: [SIM_CAVEAT, APPROVAL_CAVEAT],
    }
  }

  const s = await api.surplus()
  const rows = s.items.filter((x) => x.transferable_quantity > 0 && (!hospitalId || x.hospital_id === hospitalId)).sort((a, b) => b.estimated_value - a.estimated_value)
  return {
    kind: 'local',
    headline: rows.length ? `${rows.length} hospital stock position${rows.length === 1 ? ' has' : 's have'} surplus that can be transferred` : 'No transferable surplus right now',
    text: 'Transferable quantity is usable stock minus the supplying hospital\'s own forecast needs and minimum stock, so a transfer never creates a shortage at the source. Expired stock is excluded.',
    head: ['Hospital', 'Medicine', 'Usable stock', 'Days of cover', 'Transferable', 'Nearest expiry', 'Hospitals in need nearby'],
    align: ['left', 'left', 'right', 'right', 'right', 'left', 'right'],
    rows: rows.map((x) => [x.hospital_name, x.medicine_name, fmtNum(x.usable_stock), fmtDays(x.days_cover), fmtNum(x.transferable_quantity), fmtDate(x.nearest_expiry), fmtNum(x.hospitals_in_need_nearby)]),
    facts: [
      { label: 'Surplus positions', value: fmtNum(rows.length) },
      { label: 'Estimated surplus value', value: fmtInr(rows.reduce((t, x) => t + x.estimated_value, 0)) },
    ],
    actions: [{ label: 'Open Smart Redistribution', route: '/redistribution' }],
    caveats: [SIM_CAVEAT, APPROVAL_CAVEAT],
  }
}

/* ----------------------------------------------------------------- small pieces ---- */

function SimpleTable({ head, rows, align, max = 8 }: { head: string[]; rows: ReactNode[][]; align?: ('left' | 'right')[]; max?: number }) {
  const [all, setAll] = useState(false)
  if (!rows.length) return null
  const view = all ? rows : rows.slice(0, max)
  return (
    <div>
      <div className="scroll-thin overflow-x-auto rounded-md border border-line">
        <table className="w-full min-w-max">
          <thead>
            <tr>{head.map((h, i) => <th key={h} className={`th ${align?.[i] === 'right' ? 'text-right' : ''}`}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {view.map((r, i) => (
              <tr key={i}>{r.map((c, j) => <td key={j} className={`td ${align?.[j] === 'right' ? 'text-right tabular-nums' : ''} ${j === r.length - 1 && typeof c === 'string' && c.length > 40 ? 'max-w-xs whitespace-normal' : ''}`}>{c}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > max && (
        <button onClick={() => setAll(!all)} className="mt-2 text-xs font-medium text-brand-700 hover:underline">
          {all ? 'Show fewer' : `Show all ${rows.length} rows`}
        </button>
      )}
    </div>
  )
}

function ActionLinks({ actions }: { actions: { label: string; route: string }[] }) {
  if (!actions.length) return null
  return (
    <div className="flex flex-wrap gap-2">
      {actions.map((a) => (
        <Link key={a.route + a.label} to={a.route} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-line-strong bg-white px-2.5 text-xs font-medium text-ink hover:bg-surface">
          {a.label} <ArrowRight className="h-3.5 w-3.5 text-muted" />
        </Link>
      ))}
    </div>
  )
}

function Caveats({ items, notes }: { items?: string[]; notes?: string[] }) {
  const all = [...(notes ?? []), ...(items ?? [])]
  if (!all.length) return null
  return (
    <div className="space-y-1 rounded-md bg-surface px-3 py-2 text-xs leading-relaxed text-muted">
      {all.map((c, i) => <p key={i}>{c}</p>)}
    </div>
  )
}

function Facts({ facts }: { facts: { label: string; value: string }[] }) {
  if (!facts.length) return null
  return (
    <div>
      <p className="mb-2 text-xs font-medium text-muted">Data used</p>
      <div className="rounded-md border border-line bg-surface px-4 py-3"><KeyValue cols={3} items={facts} /></div>
    </div>
  )
}

function ExplanationBody({ a }: { a: Explanation }) {
  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <RiskBadge risk={a.risk} />
          <h3 className="text-[15px] font-semibold text-ink">{a.headline.replace(/^[A-Z]+:\s*/, '')}</h3>
        </div>
        <p className="mt-1 text-xs text-muted">{a.hospital.name}{a.hospital.city ? `, ${a.hospital.city}` : ''} - {a.medicine.name} ({a.medicine.code})</p>
      </div>
      <div className="space-y-3">
        {a.sections.map((s) => (
          <div key={s.key}>
            <p className="text-xs font-medium text-muted">{s.title}</p>
            <p className="mt-0.5 whitespace-pre-line text-sm leading-relaxed text-ink">{s.text}</p>
          </div>
        ))}
      </div>
      <Facts facts={a.facts} />
      <ActionLinks actions={a.actions} />
      <Caveats items={a.caveats} notes={a.notes} />
    </div>
  )
}

function OverviewBody({ a, onExplain }: { a: Overview; onExplain: (hid: number, mid: number, label: string) => void }) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[15px] font-semibold text-ink">{a.headline}</h3>
        <p className="mt-1 text-sm leading-relaxed text-ink">{a.text}</p>
      </div>
      <SimpleTable
        head={['Hospital', 'Medicine', 'Risk', 'Days to stockout', 'Detail', '']}
        align={['left', 'left', 'left', 'right', 'left', 'left']}
        rows={a.items.map((i) => [
          i.hospital_name, i.medicine_name, <RiskBadge risk={i.risk} />, fmtDays(i.days_to_stockout), i.summary,
          <Button size="sm" variant="subtle" onClick={() => onExplain(i.hospital_id, i.medicine_id, `Explain ${i.medicine_name} at ${i.hospital_name}`)}>Explain</Button>,
        ])}
      />
      {a.surplus && a.surplus.length > 0 && (
        <SimpleTable
          head={['Surplus at', 'Medicine', 'Usable stock', 'Transferable']}
          align={['left', 'left', 'right', 'right']}
          rows={a.surplus.map((s) => [s.hospital_name, s.medicine_name, fmtNum(s.usable_stock), fmtNum(s.transferable_quantity)])}
        />
      )}
      <ActionLinks actions={[{ label: 'Open Stockout Predictions', route: '/predictions' }]} />
      <Caveats items={a.caveats} notes={a.notes} />
    </div>
  )
}

function LocalBody({ a }: { a: LocalAnswer }) {
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[15px] font-semibold text-ink">{a.headline}</h3>
        <p className="mt-1 text-sm leading-relaxed text-ink">{a.text}</p>
      </div>
      <SimpleTable head={a.head} rows={a.rows} align={a.align} />
      <Facts facts={a.facts} />
      <ActionLinks actions={a.actions} />
      <Caveats items={a.caveats} />
    </div>
  )
}

function AnswerPanel({ entry, onExplain }: { entry: Entry; onExplain: (hid: number, mid: number, label: string) => void }) {
  const a = entry.answer
  return (
    <Card pad={false}>
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3">
        <div className="min-w-0">
          <p className="text-xs text-muted">Question</p>
          <p className="text-sm font-medium text-ink">{entry.question}</p>
        </div>
        <span className="shrink-0 text-xs text-muted">{entry.time}</span>
      </div>
      <div className="px-5 py-4">
        {entry.state === 'loading' && (
          <div role="status" className="space-y-3">
            <p className="flex items-center gap-2 text-sm text-muted"><Loader2 className="h-4 w-4 animate-spin" /> Reading current stock, forecasts and transfers...</p>
            <Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-16" />
          </div>
        )}
        {entry.state === 'error' && <ErrorState message={entry.error ?? 'Something went wrong'} onRetry={entry.retry} />}
        {entry.state === 'done' && a && (a.kind === 'explanation' ? <ExplanationBody a={a} /> : a.kind === 'overview' ? <OverviewBody a={a} onExplain={onExplain} /> : <LocalBody a={a} />)}
      </div>
    </Card>
  )
}

/* ----------------------------------------------------------------------- page ---- */

export default function AssistantPage() {
  const { user, isSuper } = useAuth()
  const [question, setQuestion] = useState('')
  const [hospitalId, setHospitalId] = useState<number | ''>('')
  const [entries, setEntries] = useState<Entry[]>([])
  const seq = useRef(0)

  const overview = useQuery(() => api.assistantOverview(), [])
  const hospitals = useQuery(() => api.hospitals(), [])

  // "Explain a medicine" card
  const ownHospital = user?.hospital_id ?? ''
  const [exHospital, setExHospital] = useState<number | ''>(ownHospital)
  const [exMedicine, setExMedicine] = useState<number | ''>('')
  const stock = useQuery(() => (exHospital ? api.stock({ hospital_id: exHospital }) : Promise.resolve(null)), [exHospital])

  const hospitalOptions = useMemo(
    () => (hospitals.data?.items ?? []).filter((h) => isSuper || h.id === user?.hospital_id),
    [hospitals.data, isSuper, user?.hospital_id],
  )
  const medicineOptions = useMemo(
    () => [...(stock.data?.items ?? [])].sort((a, b) => RISK_ORDER.indexOf(a.risk) - RISK_ORDER.indexOf(b.risk) || a.medicine_name.localeCompare(b.medicine_name)),
    [stock.data],
  )

  const update = (id: number, patch: Partial<Entry>) => setEntries((es) => es.map((e) => (e.id === id ? { ...e, ...patch } : e)))

  const run = (label: string, exec: () => Promise<Answer>) => {
    const id = ++seq.current
    const go = async () => {
      update(id, { state: 'loading', error: undefined })
      try {
        update(id, { state: 'done', answer: await exec() })
      } catch (e) {
        update(id, { state: 'error', error: errMsg(e) })
      }
    }
    setEntries((es) => [{ id, question: label, time: nowLabel(), state: 'loading', retry: go }, ...es])
    void go()
  }

  const ask = (q: string) => {
    const text = q.trim()
    if (text.length < 3) return
    const hid = hospitalId === '' ? undefined : hospitalId
    run(text, async () => {
      const a = await api.ask(text, hid)
      if (a.kind === 'overview') {
        const intent = detectIntent(text)
        if (intent) return buildLocal(intent, text, hid)
      }
      return a
    })
    setQuestion('')
  }

  const explain = (hid: number, mid: number, label: string) => run(label, () => api.explain(hid, mid))

  const onSubmit = (e: FormEvent) => { e.preventDefault(); ask(question) }

  const chips = useMemo(() => {
    const dynamic = (overview.data?.items ?? []).slice(0, 2).map((i) => `Why will ${i.medicine_name} run out at ${i.hospital_name}?`)
    const extra = (overview.data?.suggestions ?? []).filter((s) => !/^Why will/i.test(s)).slice(0, 1)
    return [...EXAMPLES, ...dynamic, ...extra]
  }, [overview.data])

  const exLabel = () => {
    const h = hospitalOptions.find((x) => x.id === exHospital)?.name ?? 'hospital'
    const m = medicineOptions.find((x) => x.medicine_id === exMedicine)?.medicine_name ?? 'medicine'
    return `Explain ${m} at ${h}`
  }

  return (
    <div className="space-y-5">
      <PageHeader title="AI Decision Assistant"
        description="Ask about stock, expiry, transfers or purchases. Answers are calculated from this system's own data (no external AI) and are decision support only. Every action still needs a person's approval." />

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          <Card>
            <form onSubmit={onSubmit}>
              <label htmlFor="assistant-q" className="label">Ask a question</label>
              <div className="flex flex-wrap gap-2">
                <input id="assistant-q" className="input min-w-[220px] flex-1" value={question} maxLength={300} onChange={(e) => setQuestion(e.target.value)}
                  placeholder="For example: Which medicines may run out this week?" autoComplete="off" />
                {isSuper && (
                  <Select aria-label="Limit to hospital" className="w-full sm:w-56" value={hospitalId} onChange={(e) => setHospitalId(e.target.value ? Number(e.target.value) : '')}>
                    <option value="">All hospitals (network)</option>
                    {hospitalOptions.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                  </Select>
                )}
                <Button type="submit" icon={<Send className="h-4 w-4" />} disabled={question.trim().length < 3}>Ask</Button>
              </div>
            </form>
            <div className="mt-4">
              <p className="mb-2 text-xs font-medium text-muted">Example questions</p>
              <div className="flex flex-wrap gap-2">
                {chips.map((c) => (
                  <button key={c} onClick={() => ask(c)} className="rounded-md border border-line-strong bg-white px-2.5 py-1 text-left text-xs text-ink transition-colors hover:border-brand-300 hover:bg-brand-50">{c}</button>
                ))}
              </div>
            </div>
          </Card>

          {entries.length === 0 ? (
            <Card className="text-sm text-muted">
              <p className="font-medium text-ink">Answers will appear here.</p>
              <p className="mt-1">Pick an example question or type your own. You can ask which medicines may run out soon, which batches are close to expiry, where surplus stock exists, or what to purchase. To understand one specific shortage, name the medicine and hospital, or use <em>Explain a medicine</em> on the right.</p>
            </Card>
          ) : entries.map((e) => <AnswerPanel key={e.id} entry={e} onExplain={explain} />)}
        </div>

        <aside className="space-y-4">
          <Card>
            <CardHeader title="Explain a medicine" subtitle="See why a shortage is predicted and what the options are." />
            <div className="space-y-3">
              <Field label="Hospital">
                <Select value={exHospital} onChange={(e) => { setExHospital(e.target.value ? Number(e.target.value) : ''); setExMedicine('') }}>
                  <option value="">Select a hospital</option>
                  {hospitalOptions.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
                </Select>
              </Field>
              <Field label="Medicine" hint={exHospital && stock.loading ? 'Loading medicines...' : exHospital ? 'Sorted by shortage risk.' : 'Choose a hospital first.'}>
                <Select value={exMedicine} disabled={!exHospital || stock.loading} onChange={(e) => setExMedicine(e.target.value ? Number(e.target.value) : '')}>
                  <option value="">Select a medicine</option>
                  {medicineOptions.map((m) => <option key={m.medicine_id} value={m.medicine_id}>{m.medicine_name}{m.risk !== 'SAFE' ? ` - ${m.risk.charAt(0) + m.risk.slice(1).toLowerCase()} risk` : ''}</option>)}
                </Select>
              </Field>
              {stock.error && <p className="text-xs text-crit-500">{stock.error}</p>}
              <Button className="w-full" disabled={!exHospital || !exMedicine} onClick={() => exHospital && exMedicine && explain(exHospital, exMedicine, exLabel())}>Explain</Button>
            </div>
          </Card>

          <Card>
            <CardHeader title="Current top risks" subtitle="Highest-risk medicines right now." />
            {overview.loading && !overview.data ? (
              <div className="space-y-2"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
            ) : overview.error ? (
              <ErrorState message={overview.error} onRetry={overview.reload} />
            ) : overview.data && (
              <>
                <p className="mb-3 text-sm text-slate-600">{overview.data.text}</p>
                <ul className="divide-y divide-line">
                  {overview.data.items.slice(0, 5).map((i) => (
                    <li key={`${i.hospital_id}-${i.medicine_id}`} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-ink">{i.medicine_name}</p>
                        <p className="truncate text-xs text-muted">{i.hospital_name}</p>
                        <p className="mt-1 flex items-center gap-2 text-xs text-muted"><RiskBadge risk={i.risk} /> {i.days_to_stockout !== null ? `${fmtDays(i.days_to_stockout)} left` : 'No stockout forecast'}</p>
                      </div>
                      <Button size="sm" variant="secondary" onClick={() => explain(i.hospital_id, i.medicine_id, `Explain ${i.medicine_name} at ${i.hospital_name}`)}>Explain</Button>
                    </li>
                  ))}
                </ul>
                {overview.data.items.length === 0 && <p className="text-sm text-muted">No shortage risks right now.</p>}
              </>
            )}
          </Card>
        </aside>
      </div>
    </div>
  )
}
