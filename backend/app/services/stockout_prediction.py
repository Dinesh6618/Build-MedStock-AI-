"""AI Feature 1 - Predictive stockout intelligence (presentation layer).

The numbers come from `analysis.py` (forecast + FEFO stock simulation); this
module shapes them for the API and the charts.
"""
from __future__ import annotations

from datetime import timedelta

from .analysis import AnalysisContext, Prediction, RISK_ORDER

LIMITATIONS = [
    "Forecasts are trained on SIMULATED consumption history and are not clinically validated.",
    "Predictions assume demand patterns of the last 90 days continue; outbreaks, new clinics or "
    "policy changes are not anticipated.",
    "Intervals (~80%) are approximations from a 14-day hold-out back-test; real uncertainty may be larger.",
    "Stock figures reflect recorded inventory only. Unrecorded dispensing or damage is not visible.",
    "All recommendations require human review and approval.",
]


def warning_label(p: Prediction) -> str:
    if p.usable_stock <= 0 and p.forecast_daily > 0:
        return "OUT OF STOCK - no usable stock available"
    if p.days_to_stockout is None:
        if p.risk in ("LOW", "SAFE"):
            return "No stockout predicted within 90 days"
        return f"{p.risk}: below reorder point ({p.usable_stock} < {max(p.reorder_point, p.min_stock)})"
    when = p.stockout_date.isoformat() if p.stockout_date else "-"
    return f"{p.risk}: expected to run out in ~{p.days_to_stockout:.1f} days ({when})"


def prediction_row(ctx: AnalysisContext, p: Prediction) -> dict:
    h, m = ctx.hospitals[p.hospital_id], ctx.medicines[p.medicine_id]
    fc = p.forecast
    return {
        "hospital_id": h.id, "hospital_name": h.name, "hospital_city": h.city,
        "medicine_id": m.id, "medicine_code": m.code, "medicine_name": m.name,
        "category": m.category, "unit": m.unit,
        "usable_stock": p.usable_stock, "on_hand": p.on_hand, "reserved": p.reserved,
        "expired_qty": p.expired_qty, "incoming_qty": p.incoming_qty,
        "pending_inbound_qty": p.pending_inbound_qty,
        "min_stock": p.min_stock, "max_stock": p.max_stock, "lead_time_days": p.lead_time_days,
        "avg_daily_consumption": p.avg_daily_30, "avg_daily_7": p.avg_daily_7,
        "forecast_daily": p.forecast_daily, "trend_pct": p.trend_pct,
        "days_remaining": p.days_remaining,
        "days_cover_forecast": p.days_cover_forecast,
        "days_to_stockout": p.days_to_stockout,
        "stockout_date": p.stockout_date.isoformat() if p.stockout_date else None,
        "stockout_date_early": p.stockout_date_early.isoformat() if p.stockout_date_early else None,
        "stockout_date_late": p.stockout_date_late.isoformat() if p.stockout_date_late else None,
        "expected_demand_7": p.expected_demand_7, "expected_demand_14": p.expected_demand_14,
        "expected_demand_30": p.expected_demand_30,
        "demand_30_low": p.demand_30_low, "demand_30_high": p.demand_30_high,
        "safety_stock": p.safety_stock, "reorder_point": p.reorder_point,
        "below_reorder_point": p.below_reorder_point,
        "risk": p.risk, "stock_status": p.stock_status, "warning": warning_label(p),
        "model": {
            "method": fc.method, "label": fc.method_label, "is_fallback": fc.is_fallback,
            "confidence": fc.confidence, "history_days": fc.history_days,
            "wape": None if fc.wape is None else round(fc.wape, 3),
            "mae": None if fc.mae is None else round(fc.mae, 2),
            "note": fc.note, "candidates": fc.candidates,
        },
    }


def list_predictions(ctx: AnalysisContext, hospital_ids: set[int] | None = None, risk: str | None = None,
                     medicine_id: int | None = None, category: str | None = None,
                     q: str | None = None, min_risk: str | None = None) -> dict:
    items = []
    for p in ctx.predictions.values():
        if hospital_ids is not None and p.hospital_id not in hospital_ids:
            continue
        if risk and p.risk != risk:
            continue
        if min_risk and p.risk_score < RISK_ORDER[min_risk]:
            continue
        if medicine_id and p.medicine_id != medicine_id:
            continue
        med = ctx.medicines[p.medicine_id]
        if category and med.category != category:
            continue
        if q:
            needle = q.lower()
            hay = f"{med.name} {med.generic_name} {med.code} {ctx.hospitals[p.hospital_id].name}".lower()
            if needle not in hay:
                continue
        items.append(p)
    items.sort(key=lambda p: (-p.risk_score, p.days_to_stockout if p.days_to_stockout is not None else 9999,
                              ctx.hospitals[p.hospital_id].name))
    counts = {k: 0 for k in RISK_ORDER}
    for p in items:
        counts[p.risk] += 1
    fallback = sum(1 for p in items if p.forecast.is_fallback)
    return {
        "as_of": ctx.today.isoformat(),
        "data_through": ctx.series_end.isoformat() if ctx.series_end else None,
        "stale_days": ctx.stale_days,
        "summary": {"total": len(items), "by_risk": counts, "fallback_models": fallback,
                    "predicted_stockouts_30d": sum(1 for p in items if p.days_to_stockout is not None and p.days_to_stockout <= 30
                                                  and p.risk_score >= RISK_ORDER["MEDIUM"])},
        "limitations": LIMITATIONS,
        "items": [prediction_row(ctx, p) for p in items],
    }


def prediction_detail(ctx: AnalysisContext, hospital_id: int, medicine_id: int) -> dict | None:
    p = ctx.predictions.get((hospital_id, medicine_id))
    if p is None:
        return None
    row = prediction_row(ctx, p)
    fc = p.forecast
    today = ctx.today

    # history (actuals) - last 60 days up to the last recorded day
    hist = ctx.history.get(p.key)
    history = []
    if hist is not None and ctx.series_end is not None:
        tail = hist[-60:]
        start = ctx.series_end - timedelta(days=len(tail) - 1)
        history = [{"date": (start + timedelta(days=i)).isoformat(), "actual": round(float(v), 1)}
                   for i, v in enumerate(tail)]

    mean = fc.mean[p.gap:p.gap + 90]
    lower, upper = fc.lower()[p.gap:p.gap + 90], fc.upper()[p.gap:p.gap + 90]
    forecast = [{"date": (today + timedelta(days=i)).isoformat(), "forecast": round(float(mean[i]), 1),
                 "lower": round(float(lower[i]), 1), "upper": round(float(upper[i]), 1)}
                for i in range(min(30, len(mean)))]

    projection = [{"date": (today + timedelta(days=i)).isoformat(),
                   "expected": round(float(p.stock_path_mean[i]), 1),
                   "optimistic": round(float(p.stock_path_low_demand[i]), 1),
                   "pessimistic": round(float(p.stock_path_high_demand[i]), 1)}
                  for i in range(0, 61)]

    row.update({
        "history": history, "forecast": forecast, "projection": projection,
        "limitations": LIMITATIONS,
        "batches": [{"batch_number": b.batch_number, "quantity": b.quantity, "reserved": b.reserved,
                     "expiry_date": b.expiry_date.isoformat(),
                     "days_to_expiry": (b.expiry_date - today).days}
                    for b in sorted(ctx.batches.get(p.key, []), key=lambda b: b.expiry_date)],
    })
    return row
