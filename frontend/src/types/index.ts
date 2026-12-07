// Types mirroring the FastAPI responses.

export type Role = 'SUPER_ADMIN' | 'HOSPITAL_ADMIN' | 'INVENTORY_MANAGER'
export type Risk = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'SAFE'
export type Priority = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO'
export type TransferStatus = 'PENDING' | 'APPROVED' | 'DISPATCHED' | 'RECEIVED' | 'REJECTED'
export type POStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'RECEIVED' | 'REJECTED'
export type StockStatus = 'OUT_OF_STOCK' | 'BELOW_MIN' | 'NORMAL' | 'OVERSTOCK'

export interface User {
  id: number
  email: string
  full_name: string
  role: Role
  hospital_id: number | null
  hospital_name: string | null
  is_active: boolean
  is_demo: boolean
  last_login_at?: string | null
}

export interface TokenResponse { access_token: string; token_type: string; expires_in: number; user: User }

export interface DemoAccount { role: Role; email: string; password: string; name: string; hospital: string }

// ----- hospitals / medicines
export interface HospitalStats { medicines: number; units: number; low_stock: number; at_risk: number; critical: number; surplus: number }
export interface Hospital {
  id: number; code: string; name: string; hospital_type: string; city: string; address: string
  latitude: number; longitude: number; phone: string; email: string; contact_person: string
  bed_capacity: number; is_active: boolean; is_simulated: boolean
  is_own?: boolean; stats?: HospitalStats | null
}
export interface HospitalInput {
  name: string; code?: string; hospital_type: string; city: string; address: string; latitude: number
  longitude: number; phone: string; email: string; contact_person: string; bed_capacity: number; is_active: boolean
}
export interface HospitalInventoryRow {
  medicine_id: number; code: string; medicine: string; category: string; unit: string; usable_stock: number
  min_stock: number; max_stock: number; status: StockStatus; risk: Risk; days_remaining: number | null; avg_daily: number
}
export interface HospitalDetail extends Hospital { inventory: HospitalInventoryRow[] }
export interface HospitalList { items: Hospital[]; total: number; cities: string[]; types: string[] }

export interface Medicine {
  id: number; code: string; name: string; generic_name: string; category: string; dosage_form: string
  strength: string; unit: string; unit_price: number; pack_size: number; is_active: boolean
}

// ----- inventory
export interface StockRow {
  hospital_id: number; hospital_name: string; medicine_id: number; medicine_code: string; medicine_name: string
  category: string; unit: string; usable_stock: number; on_hand: number; reserved: number; expired_qty: number
  min_stock: number; max_stock: number; lead_time_days: number; supplier: string; status: StockStatus; risk: Risk
  days_remaining: number | null; avg_daily: number; batch_count: number; nearest_expiry: string | null; value: number
}
export interface Batch {
  id: number; hospital_id: number; hospital_name: string; medicine_id: number; medicine_code: string
  medicine_name: string; category: string; unit: string; batch_number: string; quantity: number; reserved: number
  available: number; manufacturing_date: string | null; expiry_date: string; days_to_expiry: number
  unit_price: number; value: number; supplier: string; is_active: boolean
  status: 'ACTIVE' | 'EXPIRING' | 'EXPIRED' | 'INACTIVE'; received_date: string | null
}
export interface Movement {
  id: number; created_at: string; hospital_id: number; hospital_name: string; medicine_id: number
  medicine_name: string; batch_number: string; movement_type: string; quantity_change: number
  balance_after: number | null; note: string; reference: string; user: string
}
export interface ImportResult { created: number; skipped: number; errors: { row: number; error: string }[] }

// ----- predictions
export interface ModelInfo {
  method: string; label: string; is_fallback: boolean; confidence: 'HIGH' | 'MEDIUM' | 'LOW' | 'VERY_LOW'
  history_days: number; wape: number | null; mae: number | null; note: string; candidates: Record<string, number>
}
export interface Prediction {
  hospital_id: number; hospital_name: string; hospital_city: string; medicine_id: number; medicine_code: string
  medicine_name: string; category: string; unit: string; usable_stock: number; on_hand: number; reserved: number
  expired_qty: number; incoming_qty: number; pending_inbound_qty: number; min_stock: number; max_stock: number
  lead_time_days: number; avg_daily_consumption: number; avg_daily_7: number; forecast_daily: number
  trend_pct: number; days_remaining: number | null; days_cover_forecast: number | null
  days_to_stockout: number | null; stockout_date: string | null; stockout_date_early: string | null
  stockout_date_late: string | null; expected_demand_7: number; expected_demand_14: number
  expected_demand_30: number; demand_30_low: number; demand_30_high: number; safety_stock: number
  reorder_point: number; below_reorder_point: boolean; risk: Risk; stock_status: StockStatus; warning: string
  model: ModelInfo
}
export interface PredictionList {
  as_of: string; data_through: string | null; stale_days: number; categories: string[]; limitations: string[]
  summary: { total: number; by_risk: Record<Risk, number>; fallback_models: number; predicted_stockouts_30d: number }
  items: Prediction[]
}
export interface PredictionDetail extends Prediction {
  history: { date: string; actual: number }[]
  forecast: { date: string; forecast: number; lower: number; upper: number }[]
  projection: { date: string; expected: number; optimistic: number; pessimistic: number }[]
  limitations: string[]
  batches: { batch_number: string; quantity: number; reserved: number; expiry_date: string; days_to_expiry: number }[]
}

// ----- expiry
export type ExpiryBucket = 'EXPIRED' | 'WITHIN_7' | 'WITHIN_30' | 'WITHIN_60' | 'SAFE'
export interface ExpiryRow {
  batch_id: number; hospital_id: number; hospital_name: string; medicine_id: number; medicine_code: string
  medicine_name: string; category: string; batch_number: string; quantity: number; reserved: number
  expiry_date: string; manufacturing_date: string | null; days_to_expiry: number; bucket: ExpiryBucket
  bucket_label: string; unit_price: number; value: number; at_risk_quantity: number; at_risk_value: number
  fefo_rank: number | null; can_redistribute: boolean; action: string
  redistribution_option: { recommendation_id: string; destination: string; quantity: number } | null
}
interface BucketAgg { batches: number; quantity: number; value: number; at_risk_quantity: number; at_risk_value: number }
export interface ExpiryReport {
  as_of: string
  summary: {
    expired: BucketAgg; within_7: BucketAgg; within_30: BucketAgg; within_60: BucketAgg
    buckets: Record<ExpiryBucket, BucketAgg>; quantity_at_risk: number; redistribution_options: number
    financial_wastage: { expired_stock_value: number; projected_wastage_value: number; total: number; note: string }
  }
  items: ExpiryRow[]
  by_hospital: { hospital: string; expired_value: number; within_7_value: number; within_30_value: number; within_60_value: number }[]
  timeline: { week: string; quantity: number; value: number }[]
  fefo_queue: { hospital_name: string; medicine_name: string; batches: { batch_number: string; quantity: number; expiry_date: string; days_to_expiry: number; fefo_rank: number | null }[] }[]
  rules: string[]
}

// ----- redistribution
export interface Allocation {
  batch_id: number; batch_number: string; quantity: number; expiry_date: string; days_to_expiry: number
  days_left_on_arrival: number; rule: string; unit_price: number
}
export interface Recommendation {
  id: string; trigger: 'SHORTAGE' | 'EXPIRY_PREVENTION'; priority: Risk
  medicine: { id: number; code: string; name: string; category: string; unit: string }
  source: {
    id: number; name: string; city: string; lat: number; lng: number; available_quantity: number; forecast_daily: number
    min_stock: number; retain_level: number; transferable_quantity: number; stock_after_transfer: number
    days_cover_after: number | null; risk: Risk
  }
  destination: {
    id: number; name: string; city: string; lat: number; lng: number; available_quantity: number
    forecast_daily: number; avg_daily_consumption: number; min_stock: number; days_to_stockout: number | null
    stockout_date: string | null; risk: Risk; required_quantity: number; days_cover_after: number | null
  }
  suggested_quantity: number; estimated_value: number; allocations: Allocation[]; earliest_expiry: string
  distance_km: number; eta_hours: number; on_time: boolean; reason: string
  checks: { name: string; passed: boolean; detail: string }[]; all_checks_passed: boolean
}
export interface RecommendationList {
  summary: { total: number; critical: number; units: number; value: number; shortage_driven: number; expiry_driven: number }
  items: Recommendation[]
  rules: { max_distance_km: number; min_shelf_life_days: number; safety_days: number; speed_kmph: number; note: string }
}
export interface SurplusRow {
  hospital_id: number; hospital_name: string; hospital_city: string; medicine_id: number; medicine_code: string
  medicine_name: string; category: string; usable_stock: number; forecast_daily: number; days_cover: number | null
  min_stock: number; max_stock: number; retain_level: number; transferable_quantity: number; overstock: boolean
  nearest_expiry: string | null; hospitals_in_need_nearby: number; estimated_value: number
}

// ----- procurement
export type ProcStatus = 'REQUIRED' | 'PARTIAL_REDISTRIBUTION' | 'DEFERRED_TO_REDISTRIBUTION'
export interface ProcurementRec {
  hospital_id: number; hospital_name: string; medicine_id: number; medicine_code: string; medicine_name: string
  category: string; unit: string; status: ProcStatus; priority: Risk; risk: Risk; usable_stock: number
  projected_unused: number; incoming_qty: number; pending_inbound_qty: number; inventory_position: number
  forecast_daily: number; expected_demand_30: number; reorder_point: number; safety_stock: number; min_stock: number
  max_stock: number; order_up_to: number; gross_requirement: number; redistribution_potential: number
  recommended_quantity: number; pack_size: number; suggested_order_date: string; order_now: boolean
  expected_delivery_date: string; lead_time_days: number; delivery_before_stockout: boolean
  stockout_date: string | null; supplier: string; unit_cost: number; estimated_cost: number
  open_purchase_orders: { po_number: string; quantity: number; status: string }[]; reason: string; model_confidence: string
}
export interface ProcurementList {
  items: ProcurementRec[]
  summary: { total: number; to_order: number; deferred: number; estimated_cost: number; order_now: number }
}
export interface PurchaseOrder {
  id: number; po_number: string; status: POStatus; priority: Priority
  hospital: { id: number; name: string }; medicine: { id: number; code: string; name: string; unit: string }
  quantity: number; unit_cost: number; total_cost: number; supplier: string; expected_date: string | null
  reason: string; decision_note: string; created_at: string; approved_at: string | null; received_at: string | null
  actions: string[]
}

// ----- transfers
export interface Transfer {
  id: number; reference: string; status: TransferStatus; origin: string; trigger: string; risk_level: string
  quantity: number
  source: { id: number; name: string; city: string }; destination: { id: number; name: string; city: string }
  medicine: { id: number; code: string; name: string; category: string; unit: string }
  distance_km: number; eta_hours: number; reason: string; rejection_reason: string
  created_at: string; approved_at: string | null; dispatched_at: string | null; received_at: string | null
  rejected_at: string | null; earliest_expiry: string | null; actions: string[]
  snapshot?: Record<string, unknown>
  allocations?: { batch_number: string; quantity: number; expiry_date: string; released: boolean; preview?: boolean }[]
}
export interface TransferList { items: Transfer[]; total: number; counts: Partial<Record<TransferStatus, number>> }

// ----- assistant
export interface AssistantSection { key: string; title: string; text: string }
export interface Explanation {
  kind: 'explanation'; focus: string; headline: string; risk: Risk
  hospital: { id: number; name: string; city: string }; medicine: { id: number; name: string; code: string }
  sections: AssistantSection[]; facts: { label: string; value: string }[]
  actions: { label: string; route: string }[]; caveats: string[]; recommendation_ids: string[]; notes?: string[]
}
export interface Overview {
  kind: 'overview'; headline: string; text: string; caveats: string[]; notes?: string[]; suggestions?: string[]
  items: { hospital_id: number; hospital_name: string; medicine_id: number; medicine_name: string; risk: Risk; days_to_stockout: number | null; summary: string }[]
  surplus?: SurplusRow[]
}
export type AssistantAnswer = Explanation | Overview

// ----- notifications / dashboard / reports
export interface Notification {
  id: number; type: string; type_label: string; priority: Priority; title: string; message: string; link: string
  is_read: boolean; is_resolved: boolean; created_at: string; hospital_id: number | null; hospital_name: string | null
  medicine_id: number | null; medicine_name: string | null; transfer_id: number | null
}
export interface NotificationList {
  summary: { total: number; unread: number; critical: number }; types: Record<string, string>; items: Notification[]
}
export interface Dashboard {
  as_of: string; data_through: string | null; stale_days: number; scope: 'NETWORK' | 'HOSPITAL'; is_simulated: boolean
  kpis: {
    hospitals: number; medicine_categories: number; medicines_tracked: number; total_units: number
    total_stock_value: number; low_stock: number; predicted_stockouts: number; critical_risks: number
    expiring_30d_batches: number; expiring_30d_units: number; expired_batches: number; wastage_value: number
    pending_transfers: number; open_transfers: number; procurement_recommendations: number
    redistribution_opportunities: number
  }
  consumption_trend: { date: string; quantity: number }[]
  stock_trend: { date: string; units: number }[]
  top_consumed: { medicine: string; quantity: number }[]
  by_hospital: { hospital: string; city: string; units: number; value: number; low_stock: number; at_risk: number }[]
  by_category: { category: string; units: number }[]
  risk_distribution: Record<Risk, number>
  recent_activity: { id: number; action: string; summary: string; user: string; created_at: string }[]
  alerts: { id: number; type: string; priority: Priority; title: string; message: string; created_at: string; link: string; is_read: boolean }[]
}
export interface ReportColumn { key: string; label: string; type: 'text' | 'number' | 'money' }
export interface Report {
  type: string; title: string; description: string; generated_at: string; as_of: string
  columns: ReportColumn[]; rows: Record<string, string | number | null>[]; row_count: number; disclaimer: string
}

// ----- settings / admin
export interface ConfigItem { key: string; label: string; description: string; value: number; default: number; min: number; max: number }
export interface SystemStatus {
  app: string; version: string; demo_mode: boolean; database: string; today: string; data_through: string | null
  stale_days: number; hospitals: number; medicines: number; series_modelled: number; fallback_series: number
  data_is_simulated: boolean; disclaimer: string
}
export interface AuditEntry { id: number; created_at: string; user: string; action: string; summary: string; entity: string }
