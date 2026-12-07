"""Shared analysis context.

Every AI module (stockout, expiry, redistribution, procurement, assistant,
alerts, reports) reads from ONE analysed snapshot of the database so their
numbers are always mutually consistent. The snapshot is cached and rebuilt
automatically whenever inventory-relevant data changes (see database.py).
"""
from __future__ import annotations

import math
import threading
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta

import numpy as np
from sqlalchemy.orm import Session, selectinload

from ..database import current_data_version
from ..ml.forecasting import HORIZON, Z80, Forecast, forecast_series
from ..models import (
    ConsumptionRecord, Hospital, InventoryBatch, Medicine, POStatus, PurchaseOrder,
    StockPolicy, Transfer, TransferStatus, OPEN_TRANSFER_STATUSES, OPEN_PO_STATUSES,
)
from ..utils.geo import estimate_road
from .config_service import SystemConfig, load_config

PairKey = tuple[int, int]  # (hospital_id, medicine_id)

RISK_ORDER = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1, "SAFE": 0}
SIM_HORIZON = HORIZON


# ------------------------------------------------------------ plain records ---
@dataclass(frozen=True)
class HospitalInfo:
    id: int
    code: str
    name: str
    city: str
    lat: float
    lng: float
    hospital_type: str


@dataclass(frozen=True)
class MedicineInfo:
    id: int
    code: str
    name: str
    generic_name: str
    category: str
    unit: str
    unit_price: float
    pack_size: int


@dataclass(frozen=True)
class PolicyInfo:
    min_stock: int
    max_stock: int
    supplier: str
    lead_time_days: int


@dataclass
class BatchInfo:
    id: int
    hospital_id: int
    medicine_id: int
    batch_number: str
    quantity: int
    reserved: int
    expiry_date: date
    manufacturing_date: date | None
    unit_price: float
    supplier: str

    @property
    def free(self) -> int:
        return self.quantity - self.reserved


@dataclass
class Inbound:
    kind: str                 # "PO" | "TRANSFER"
    ref: str
    quantity: int
    status: str
    arrival_day: int | None   # days from today; None while still awaiting approval
    expiry: date | None
    counts_as_incoming: bool  # approved / in transit


@dataclass
class TransferInfo:
    id: int
    reference: str
    source_id: int
    dest_id: int
    medicine_id: int
    quantity: int
    status: str


@dataclass
class Prediction:
    hospital_id: int
    medicine_id: int
    usable_stock: int
    on_hand: int
    reserved: int
    expired_qty: int
    incoming_qty: int
    pending_inbound_qty: int
    min_stock: int
    max_stock: int
    lead_time_days: int
    supplier: str
    avg_daily_30: float
    avg_daily_7: float
    forecast_daily: float
    trend_pct: float
    days_remaining: float | None
    days_cover_forecast: float | None
    days_to_stockout: float | None
    days_to_stockout_early: float | None
    days_to_stockout_late: float | None
    stockout_date: date | None
    stockout_date_early: date | None
    stockout_date_late: date | None
    expected_demand_7: float
    expected_demand_14: float
    expected_demand_30: float
    demand_30_low: float
    demand_30_high: float
    safety_stock: int
    reorder_point: int
    below_reorder_point: bool
    risk: str
    stock_status: str
    forecast: Forecast
    gap: int
    stock_path_mean: np.ndarray
    stock_path_low_demand: np.ndarray
    stock_path_high_demand: np.ndarray
    waste_by_batch: dict[int, float]

    @property
    def key(self) -> PairKey:
        return (self.hospital_id, self.medicine_id)

    @property
    def risk_score(self) -> int:
        return RISK_ORDER[self.risk]


@dataclass
class AnalysisContext:
    version: int
    today: date
    generated_at: datetime
    cfg: SystemConfig
    hospitals: dict[int, HospitalInfo]
    medicines: dict[int, MedicineInfo]
    policies: dict[PairKey, PolicyInfo]
    batches: dict[PairKey, list[BatchInfo]]
    inbound: dict[PairKey, list[Inbound]]
    open_transfers: list[TransferInfo]
    predictions: dict[PairKey, Prediction]
    history: dict[PairKey, np.ndarray]
    series_end: date | None
    stale_days: int
    _dist: dict = field(default_factory=dict)
    memo: dict = field(default_factory=dict)   # per-snapshot cache for derived results

    # -- helpers ----------------------------------------------------------
    def distance(self, a: int, b: int) -> tuple[float, float]:
        """(estimated road km, estimated door-to-door hours)."""
        key = (min(a, b), max(a, b))
        if key not in self._dist:
            ha, hb = self.hospitals[a], self.hospitals[b]
            self._dist[key] = estimate_road(ha.lat, ha.lng, hb.lat, hb.lng,
                                            self.cfg.road_circuity_factor,
                                            self.cfg.avg_transport_speed_kmph)
        return self._dist[key]

    def unit_price(self, hospital_id: int, medicine_id: int) -> float:
        batches = self.batches.get((hospital_id, medicine_id), [])
        live = [b for b in batches if b.unit_price > 0]
        if live:
            return max(live, key=lambda b: b.expiry_date).unit_price
        return self.medicines[medicine_id].unit_price

    def open_transfers_for(self, source: int | None = None, dest: int | None = None,
                           medicine_id: int | None = None) -> list[TransferInfo]:
        out = []
        for t in self.open_transfers:
            if source is not None and t.source_id != source:
                continue
            if dest is not None and t.dest_id != dest:
                continue
            if medicine_id is not None and t.medicine_id != medicine_id:
                continue
            out.append(t)
        return out

    def usable_batches(self, key: PairKey, min_days_left: int = 0) -> list[BatchInfo]:
        limit = self.today + timedelta(days=min_days_left)
        return sorted((b for b in self.batches.get(key, []) if b.expiry_date >= limit and b.free > 0),
                      key=lambda b: b.expiry_date)


# ---------------------------------------------------------------- simulation ---
@dataclass
class SimResult:
    stockout_day: float | None
    stock_path: np.ndarray
    waste: dict[int, float]


def simulate(batches: list[BatchInfo], demand: np.ndarray, arrivals: list[tuple[int, float, date | None]],
             today: date, horizon: int = SIM_HORIZON) -> SimResult:
    """Day-by-day FEFO depletion of stock under a demand path.

    Batches are consumed earliest-expiry-first; expired lots leave the pool and are
    recorded as waste; approved incoming supply is added on its arrival day.
    """
    lots = [[b.expiry_date, float(b.free), b.id] for b in batches if b.expiry_date >= today and b.free > 0]
    lots.sort(key=lambda lot: lot[0])
    arr: dict[int, list] = defaultdict(list)
    far = today + timedelta(days=365)
    for day, qty, exp in arrivals:
        arr[max(0, int(day))].append([exp or far, float(qty), -1])

    path = np.zeros(horizon + 1)
    path[0] = sum(lot[1] for lot in lots)
    stockout: float | None = None
    waste: dict[int, float] = defaultdict(float)

    for i in range(horizon):
        d = today + timedelta(days=i)
        if i in arr:
            lots.extend(arr[i])
            lots.sort(key=lambda lot: lot[0])
        if lots and lots[0][0] < d:
            keep = []
            for lot in lots:
                if lot[0] < d:
                    if lot[2] != -1:
                        waste[lot[2]] += lot[1]
                else:
                    keep.append(lot)
            lots = keep
        need = float(demand[i])
        total = sum(lot[1] for lot in lots)
        if stockout is None and need > 1e-9 and total < need - 1e-9:
            stockout = i + (total / need)
        remaining = need
        for lot in lots:
            if remaining <= 1e-9:
                break
            take = min(lot[1], remaining)
            lot[1] -= take
            remaining -= take
        lots = [lot for lot in lots if lot[1] > 1e-9]
        path[i + 1] = sum(lot[1] for lot in lots)
    return SimResult(stockout, path, dict(waste))


def _scenario_demands(mean: np.ndarray, sigma: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Low / expected / high daily demand paths whose *cumulative* spread
    grows with sqrt(days) (independent daily errors), not linearly."""
    n = np.arange(1, len(mean) + 1)
    cum = np.cumsum(mean)
    up = np.maximum.accumulate(cum + Z80 * sigma * np.sqrt(n))
    low = np.maximum.accumulate(np.maximum(cum - Z80 * sigma * np.sqrt(n), 0))
    d_up = np.diff(np.concatenate([[0.0], up]))
    d_low = np.diff(np.concatenate([[0.0], low]))
    return d_low, mean, d_up


def classify_risk(usable: int, avg_demand: float, days_to_stockout: float | None,
                  days_early: float | None, lead_time: int, below_rop: bool,
                  min_stock: int, cfg: SystemConfig) -> str:
    if avg_demand <= 0.01:
        return "LOW" if usable <= 0 else "SAFE"
    if usable <= 0:
        return "CRITICAL"
    d = days_to_stockout
    if d is not None:
        if d <= cfg.critical_days:
            return "CRITICAL"
        if d <= max(cfg.high_days, lead_time):
            return "HIGH"
        if d <= max(14, lead_time + 7):
            return "MEDIUM"
    if below_rop:
        return "MEDIUM"
    if (days_early is not None and days_early <= 21) or usable < min_stock:
        return "LOW"
    return "SAFE"


def _date_or_none(today: date, days: float | None) -> date | None:
    return None if days is None else today + timedelta(days=int(days))


# ------------------------------------------------------------------- builder ---
def build_context(db: Session) -> AnalysisContext:
    version = current_data_version()
    today = date.today()
    cfg = load_config(db)

    hospitals = {h.id: HospitalInfo(h.id, h.code, h.name, h.city, h.latitude, h.longitude, h.hospital_type)
                 for h in db.query(Hospital).filter(Hospital.is_active.is_(True)).all()}
    medicines = {m.id: MedicineInfo(m.id, m.code, m.name, m.generic_name, m.category, m.unit,
                                    m.unit_price, max(m.pack_size, 1))
                 for m in db.query(Medicine).filter(Medicine.is_active.is_(True)).all()}

    policies: dict[PairKey, PolicyInfo] = {}
    for p in db.query(StockPolicy).all():
        if p.hospital_id in hospitals and p.medicine_id in medicines:
            policies[(p.hospital_id, p.medicine_id)] = PolicyInfo(p.min_stock, p.max_stock, p.supplier,
                                                                   max(p.lead_time_days, 1))

    batches: dict[PairKey, list[BatchInfo]] = defaultdict(list)
    for b in db.query(InventoryBatch).filter(InventoryBatch.is_active.is_(True), InventoryBatch.quantity > 0).all():
        key = (b.hospital_id, b.medicine_id)
        if key[0] in hospitals and key[1] in medicines:
            batches[key].append(BatchInfo(b.id, b.hospital_id, b.medicine_id, b.batch_number, b.quantity,
                                          b.reserved_quantity, b.expiry_date, b.manufacturing_date,
                                          b.unit_price, b.supplier))
            policies.setdefault(key, PolicyInfo(0, 0, b.supplier, 5))

    # ---- consumption history -> daily arrays ----
    rows = (db.query(ConsumptionRecord.hospital_id, ConsumptionRecord.medicine_id,
                     ConsumptionRecord.usage_date, ConsumptionRecord.quantity)
            .filter(ConsumptionRecord.usage_date >= today - timedelta(days=120),
                    ConsumptionRecord.usage_date < today).all())
    per_pair: dict[PairKey, dict[date, int]] = defaultdict(dict)
    last_date: date | None = None
    for h, m, d, q in rows:
        per_pair[(h, m)][d] = q
        if last_date is None or d > last_date:
            last_date = d
    series_end = min(today - timedelta(days=1), last_date) if last_date else None
    stale_days = (today - timedelta(days=1) - series_end).days if series_end else 0
    gap = min(max(stale_days, 0), 60)

    history: dict[PairKey, np.ndarray] = {}
    if series_end:
        for key, byday in per_pair.items():
            first = min(byday)
            n = (series_end - first).days + 1
            if n <= 0:
                continue
            arr = np.zeros(n)
            for d, q in byday.items():
                idx = (d - first).days
                if 0 <= idx < n:
                    arr[idx] = q
            history[key] = arr[-90:]

    # ---- inbound supply (purchase orders + transfers) ----
    inbound: dict[PairKey, list[Inbound]] = defaultdict(list)
    for po in db.query(PurchaseOrder).filter(PurchaseOrder.status.in_(OPEN_PO_STATUSES)).all():
        key = (po.hospital_id, po.medicine_id)
        approved = po.status == POStatus.APPROVED.value
        exp_day = None
        if approved:
            exp_day = max(0, ((po.expected_date or today + timedelta(days=5)) - today).days)
        inbound[key].append(Inbound("PO", po.po_number, po.quantity, po.status, exp_day, None, approved))

    open_transfers: list[TransferInfo] = []
    transfers = (db.query(Transfer).options(selectinload(Transfer.allocations))
                 .filter(Transfer.status.in_(OPEN_TRANSFER_STATUSES)).all())
    for t in transfers:
        open_transfers.append(TransferInfo(t.id, t.reference, t.source_hospital_id, t.destination_hospital_id,
                                           t.medicine_id, t.quantity, t.status))
        key = (t.destination_hospital_id, t.medicine_id)
        eta_days = max(1, math.ceil((t.eta_hours or 0) / 24))
        expiry = min((a.expiry_date for a in t.allocations), default=None)
        if t.status == TransferStatus.PENDING.value:
            inbound[key].append(Inbound("TRANSFER", t.reference, t.quantity, t.status, None, expiry, False))
        elif t.status == TransferStatus.APPROVED.value:
            inbound[key].append(Inbound("TRANSFER", t.reference, t.quantity, t.status, eta_days, expiry, True))
        else:  # DISPATCHED
            sent = (t.dispatched_at or datetime.utcnow()).date()
            day = max(0, (sent + timedelta(days=eta_days) - today).days)
            inbound[key].append(Inbound("TRANSFER", t.reference, t.quantity, t.status, day, expiry, True))

    ctx = AnalysisContext(version, today, datetime.utcnow(), cfg, hospitals, medicines, policies,
                          dict(batches), dict(inbound), open_transfers, {}, history, series_end, stale_days)

    start_weekday = ((series_end + timedelta(days=1)).weekday() if series_end else today.weekday())
    for key, policy in policies.items():
        ctx.predictions[key] = _predict_pair(ctx, key, policy, start_weekday, gap)
    return ctx


_FORECAST_CACHE: dict = {}


def _cached_forecast(key: PairKey, y: np.ndarray, start_weekday: int, horizon: int) -> Forecast:
    """Forecasts depend only on the consumption history, so they survive stock changes
    (approvals, dispatches, receipts ...) and are only re-trained when new consumption arrives."""
    ck = (key, start_weekday, horizon, y.tobytes())
    hit = _FORECAST_CACHE.get(ck)
    if hit is None:
        hit = forecast_series(y, start_weekday, horizon)
        if len(_FORECAST_CACHE) > 3000:
            _FORECAST_CACHE.clear()
        _FORECAST_CACHE[ck] = hit
    return hit


def _predict_pair(ctx: AnalysisContext, key: PairKey, policy: PolicyInfo, start_weekday: int, gap: int) -> Prediction:
    cfg, today = ctx.cfg, ctx.today
    h_id, m_id = key
    blist = ctx.batches.get(key, [])
    live = [b for b in blist if b.expiry_date >= today]
    usable = sum(b.free for b in live)
    on_hand = sum(b.quantity for b in live)
    reserved = sum(b.reserved for b in live)
    expired_qty = sum(b.quantity for b in blist if b.expiry_date < today)

    inbound = ctx.inbound.get(key, [])
    incoming_qty = sum(i.quantity for i in inbound if i.counts_as_incoming)
    pending_qty = sum(i.quantity for i in inbound if not i.counts_as_incoming)
    arrivals = [(i.arrival_day or 0, i.quantity, i.expiry) for i in inbound if i.counts_as_incoming]

    y = ctx.history.get(key, np.zeros(0))
    fc = _cached_forecast(key, y, start_weekday, HORIZON + gap)
    mean = fc.mean[gap:gap + SIM_HORIZON]
    d_low, d_mean, d_up = _scenario_demands(mean, fc.sigma)

    sim_mean = simulate(live, d_mean, arrivals, today)
    sim_low = simulate(live, d_low, arrivals, today)    # low demand => latest stockout
    sim_high = simulate(live, d_up, arrivals, today)    # high demand => earliest stockout

    f14 = float(mean[:14].mean()) if len(mean) else 0.0
    avg30 = fc.avg_daily_30
    lead = policy.lead_time_days
    safety = int(math.ceil(cfg.service_level_z * fc.sigma * math.sqrt(lead))) if f14 > 0 else 0
    rop = int(math.ceil(f14 * lead + safety))
    below_rop = usable < max(rop, policy.min_stock) and f14 > 0

    d_mean_days = sim_mean.stockout_day
    risk = classify_risk(usable, f14, d_mean_days, sim_high.stockout_day, lead, below_rop,
                         policy.min_stock, cfg)

    if usable <= 0:
        status = "OUT_OF_STOCK"
    elif usable < policy.min_stock:
        status = "BELOW_MIN"
    elif policy.max_stock and usable > policy.max_stock:
        status = "OVERSTOCK"
    else:
        status = "NORMAL"

    lo30, hi30 = fc.demand_band(30) if len(fc.mean) else (0.0, 0.0)
    # band for the aligned (gap-shifted) window
    if gap:
        spread = Z80 * fc.sigma * math.sqrt(30)
        tot = float(mean[:30].sum())
        lo30, hi30 = max(0.0, tot - spread), tot + spread

    return Prediction(
        hospital_id=h_id, medicine_id=m_id, usable_stock=usable, on_hand=on_hand, reserved=reserved,
        expired_qty=expired_qty, incoming_qty=incoming_qty, pending_inbound_qty=pending_qty,
        min_stock=policy.min_stock, max_stock=policy.max_stock, lead_time_days=lead, supplier=policy.supplier,
        avg_daily_30=round(avg30, 2), avg_daily_7=round(fc.avg_daily_7, 2), forecast_daily=round(f14, 2),
        trend_pct=round(fc.trend_pct, 1),
        days_remaining=round(usable / avg30, 1) if avg30 > 0 else None,
        days_cover_forecast=round(usable / f14, 1) if f14 > 0 else None,
        days_to_stockout=None if d_mean_days is None else round(d_mean_days, 1),
        days_to_stockout_early=None if sim_high.stockout_day is None else round(sim_high.stockout_day, 1),
        days_to_stockout_late=None if sim_low.stockout_day is None else round(sim_low.stockout_day, 1),
        stockout_date=_date_or_none(today, d_mean_days),
        stockout_date_early=_date_or_none(today, sim_high.stockout_day),
        stockout_date_late=_date_or_none(today, sim_low.stockout_day),
        expected_demand_7=round(float(mean[:7].sum()), 1), expected_demand_14=round(float(mean[:14].sum()), 1),
        expected_demand_30=round(float(mean[:30].sum()), 1),
        demand_30_low=round(lo30, 1), demand_30_high=round(hi30, 1),
        safety_stock=safety, reorder_point=rop, below_reorder_point=bool(below_rop),
        risk=risk, stock_status=status, forecast=fc, gap=gap,
        stock_path_mean=sim_mean.stock_path, stock_path_low_demand=sim_low.stock_path,
        stock_path_high_demand=sim_high.stock_path, waste_by_batch=sim_mean.waste,
    )


# --------------------------------------------------------------------- cache ---
_lock = threading.RLock()
_cache: dict = {"key": None, "ctx": None}


def get_context(db: Session) -> AnalysisContext:
    key = (current_data_version(), date.today())
    with _lock:
        if _cache["ctx"] is not None and _cache["key"] == key:
            return _cache["ctx"]
        ctx = build_context(db)
        _cache["key"], _cache["ctx"] = key, ctx
        return ctx


def invalidate_context() -> None:
    with _lock:
        _cache["key"], _cache["ctx"] = None, None
