import type {
  AssistantAnswer, AuditEntry, Batch, ConfigItem, DemoAccount, Explanation, Hospital, HospitalDetail, HospitalInput,
  HospitalList, ImportResult, Medicine, Movement, NotificationList, Notification, Overview, PredictionDetail,
  PredictionList, ProcurementList, PurchaseOrder, RecommendationList, Report, StockRow, SurplusRow, SystemStatus,
  TokenResponse, Transfer, TransferList, User, Dashboard, ExpiryReport,
} from '../types'

const BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, '') + '/api'
const TOKEN_KEY = 'medstock.token'

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
}

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

type Params = Record<string, string | number | boolean | undefined | null>

function qs(params?: Params): string {
  if (!params) return ''
  const sp = new URLSearchParams()
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  })
  const s = sp.toString()
  return s ? `?${s}` : ''
}

async function raw(method: string, path: string, opts: { params?: Params; body?: unknown; form?: FormData } = {}): Promise<Response> {
  const headers: Record<string, string> = {}
  const token = tokenStore.get()
  if (token) headers.Authorization = `Bearer ${token}`
  let body: BodyInit | undefined
  if (opts.form) body = opts.form
  else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(opts.body)
  }
  let res: Response
  try {
    res = await fetch(`${BASE}${path}${qs(opts.params)}`, { method, headers, body })
  } catch {
    throw new ApiError('Cannot reach the MedStock AI server. Check that the backend is running.', 0)
  }
  if (!res.ok) {
    let message = `Request failed (${res.status})`
    try {
      const data = await res.json()
      if (typeof data.detail === 'string') message = data.detail
      else if (Array.isArray(data.detail)) message = data.detail.map((d: { msg: string }) => d.msg).join('; ')
    } catch { /* non-JSON error body */ }
    if (res.status === 401 && !path.startsWith('/auth/login')) {
      tokenStore.clear()
      window.dispatchEvent(new Event('medstock:unauthorized'))
    }
    throw new ApiError(message, res.status)
  }
  return res
}

async function json<T>(method: string, path: string, opts?: { params?: Params; body?: unknown; form?: FormData }): Promise<T> {
  const res = await raw(method, path, opts)
  return (await res.json()) as T
}

/** Download an authenticated file (CSV etc.) and trigger the browser's save dialog. */
export async function download(path: string, params: Params | undefined, fallbackName: string): Promise<void> {
  const res = await raw('GET', path, { params })
  const blob = await res.blob()
  const cd = res.headers.get('Content-Disposition') ?? ''
  const name = /filename="?([^"]+)"?/.exec(cd)?.[1] ?? fallbackName
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

const get = <T,>(path: string, params?: Params) => json<T>('GET', path, { params })
const post = <T,>(path: string, body?: unknown, params?: Params) => json<T>('POST', path, { body: body ?? {}, params })
const put = <T,>(path: string, body: unknown, params?: Params) => json<T>('PUT', path, { body, params })
const patch = <T,>(path: string, body: unknown) => json<T>('PATCH', path, { body })

/** Tells the app shell to refresh the unread badge right away. */
const notifyChanged = <T,>(r: T): T => {
  window.dispatchEvent(new Event('medstock:notifications-changed'))
  return r
}

export const api = {
  // auth
  login: (email: string, password: string) => post<TokenResponse>('/auth/login', { email, password }),
  me: () => get<User>('/auth/me'),
  demoAccounts: () => get<{ demo_mode: boolean; accounts: DemoAccount[] }>('/auth/demo-accounts'),
  changePassword: (current_password: string, new_password: string) => post<{ ok: boolean }>('/auth/change-password', { current_password, new_password }),

  dashboard: () => get<Dashboard>('/dashboard'),

  // hospitals
  hospitals: (params?: Params) => get<HospitalList>('/hospitals', params),
  hospital: (id: number) => get<HospitalDetail>(`/hospitals/${id}`),
  createHospital: (b: HospitalInput) => post<Hospital>('/hospitals', b),
  updateHospital: (id: number, b: HospitalInput) => put<Hospital>(`/hospitals/${id}`, b),

  // inventory
  medicines: (params?: Params) => get<Medicine[]>('/medicines', params),
  createMedicine: (b: unknown) => post<Medicine>('/medicines', b),
  stock: (params?: Params) => get<{ items: StockRow[]; total: number; categories: string[] }>('/inventory/stock', params),
  batches: (params?: Params) => get<{ items: Batch[]; total: number }>('/inventory/batches', params),
  createBatch: (b: unknown) => post<Batch>('/inventory/batches', b),
  patchBatch: (id: number, b: unknown) => patch<Batch>(`/inventory/batches/${id}`, b),
  adjustBatch: (id: number, b: { action: 'RECEIVE' | 'WRITE_OFF' | 'ADJUST'; quantity: number; reason: string }) => post<Batch>(`/inventory/batches/${id}/adjust`, b),
  deactivateBatch: (id: number, reason: string) => post<Batch>(`/inventory/batches/${id}/deactivate`, { reason }),
  reactivateBatch: (id: number) => post<Batch>(`/inventory/batches/${id}/reactivate`),
  updatePolicy: (hospital_id: number, medicine_id: number, b: { min_stock: number; max_stock: number; lead_time_days: number; supplier: string }) =>
    put<unknown>('/inventory/policies', b, { hospital_id, medicine_id }),
  recordConsumption: (b: { hospital_id: number; medicine_id: number; quantity: number; usage_date?: string; note?: string }) =>
    post<{ dispensed: number; batches: { batch_number: string; quantity: number; expiry_date: string }[] }>('/inventory/consumption', b),
  movements: (params?: Params) => get<{ items: Movement[]; total: number }>('/inventory/movements', params),
  importCsv: (hospital_id: number, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return json<ImportResult>('POST', '/inventory/import', { params: { hospital_id }, form })
  },
  downloadSampleCsv: () => download('/inventory/sample-csv', undefined, 'medstock_sample_import.csv'),

  // AI modules
  predictions: (params?: Params) => get<PredictionList>('/predictions', params),
  prediction: (h: number, m: number) => get<PredictionDetail>(`/predictions/${h}/${m}`),
  expiry: (params?: Params) => get<ExpiryReport>('/expiry', params),
  recommendations: (params?: Params) => get<RecommendationList>('/redistribution/recommendations', params),
  surplus: () => get<{ items: SurplusRow[]; total: number }>('/redistribution/surplus'),
  procurement: (params?: Params) => get<ProcurementList>('/procurement/recommendations', params),
  orders: (params?: Params) => get<{ items: PurchaseOrder[]; total: number }>('/procurement/orders', params),
  createOrder: (b: unknown) => post<PurchaseOrder>('/procurement/orders', b),
  approveOrder: (id: number, note = '') => post<PurchaseOrder>(`/procurement/orders/${id}/approve`, { note }),
  rejectOrder: (id: number, reason: string) => post<PurchaseOrder>(`/procurement/orders/${id}/reject`, { reason }),
  receiveOrder: (id: number, b: { batch_number: string; expiry_date: string; manufacturing_date?: string; quantity?: number }) =>
    post<PurchaseOrder>(`/procurement/orders/${id}/receive`, b),
  assistantOverview: () => get<Overview & { suggestions: string[] }>('/assistant/overview'),
  explain: (hospital_id: number, medicine_id: number) => get<Explanation>('/assistant/explain', { hospital_id, medicine_id }),
  ask: (question: string, hospital_id?: number) => post<AssistantAnswer>('/assistant/ask', { question, hospital_id }),

  // transfers
  transfers: (params?: Params) => get<TransferList>('/transfers', params),
  transfer: (id: number) => get<Transfer>(`/transfers/${id}`),
  createTransfer: (b: { source_hospital_id: number; destination_hospital_id: number; medicine_id: number; quantity: number; origin: 'AI_RECOMMENDATION' | 'MANUAL'; recommendation_id?: string; note?: string }) =>
    post<Transfer>('/transfers', b),
  approveTransfer: (id: number, note = '') => post<Transfer>(`/transfers/${id}/approve`, { note }),
  rejectTransfer: (id: number, reason: string) => post<Transfer>(`/transfers/${id}/reject`, { reason }),
  dispatchTransfer: (id: number) => post<Transfer>(`/transfers/${id}/dispatch`),
  receiveTransfer: (id: number) => post<Transfer>(`/transfers/${id}/receive`),

  // notifications
  notifications: (params?: Params) => get<NotificationList>('/notifications', params),
  unreadCount: () => get<{ unread: number; critical: number }>('/notifications/unread-count'),
  markRead: (id: number) => post<Notification>(`/notifications/${id}/read`).then(notifyChanged),
  markAllRead: () => post<{ updated: number }>('/notifications/read-all').then(notifyChanged),

  // reports
  report: (type: string, params?: Params) => get<Report>(`/reports/${type}`, params),
  downloadReport: (type: string, params?: Params) => download(`/reports/${type}`, { ...params, format: 'csv' }, `medstock_${type}.csv`),

  // settings / admin
  systemStatus: () => get<SystemStatus>('/system/status'),
  settings: () => get<{ items: ConfigItem[]; editable: boolean }>('/settings'),
  updateSettings: (values: Record<string, number>) => put<{ items: ConfigItem[]; editable: boolean }>('/settings', { values }),
  users: () => get<User[]>('/users'),
  createUser: (b: unknown) => post<User>('/users', b),
  updateUser: (id: number, b: unknown) => patch<User>(`/users/${id}`, b),
  auditLogs: (params?: Params) => get<{ items: AuditEntry[]; total: number }>('/audit-logs', params),
  reseed: () => post<Record<string, unknown>>('/system/reseed'),
}
