"""Report generation (JSON preview + CSV export share one data builder)."""
from __future__ import annotations

from datetime import datetime, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import ConsumptionRecord, Hospital, Medicine
from .analysis import AnalysisContext
from .expiry_intelligence import build_expiry_report
from .procurement_engine import generate_recommendations_procurement
from .stockout_prediction import prediction_row
from .transfer_service import list_transfers

DISCLAIMER = ("Generated from SIMULATED demonstration data. Forecasts are statistical estimates, not clinically "
              "validated, and every redistribution/procurement action requires human approval.")

REPORT_TYPES = {
    "availability": "Medicine availability",
    "consumption": "Medicine consumption",
    "stockout": "Stockout predictions",
    "expiry": "Expiry-related wastage",
    "redistribution": "Redistribution history",
    "procurement": "Procurement requirements",
}


def _col(key: str, label: str, kind: str = "text") -> dict:
    return {"key": key, "label": label, "type": kind}


def build_report(db: Session, ctx: AnalysisContext, user, scope: set[int] | None, report_type: str,
                 hospital_id: int | None = None, days: int = 30) -> dict:
    if report_type not in REPORT_TYPES:
        raise KeyError(report_type)
    allowed = (lambda h: scope is None or h in scope)
    want = (lambda h: allowed(h) and (hospital_id is None or h == hospital_id))
    cols: list[dict]
    rows: list[dict] = []
    description = ""

    if report_type == "availability":
        description = "Current usable stock against minimum and maximum levels, per hospital and medicine."
        cols = [_col("hospital", "Hospital"), _col("code", "Medicine ID"), _col("medicine", "Medicine"),
                _col("category", "Category"), _col("usable", "Usable stock", "number"), _col("on_hand", "On hand", "number"),
                _col("reserved", "Reserved", "number"), _col("expired", "Expired qty", "number"),
                _col("min", "Min level", "number"), _col("max", "Max level", "number"), _col("status", "Status"),
                _col("value", "Stock value (INR)", "money")]
        for p in ctx.predictions.values():
            if not want(p.hospital_id):
                continue
            m = ctx.medicines[p.medicine_id]
            val = sum(b.quantity * (b.unit_price or m.unit_price) for b in ctx.batches.get(p.key, []) if b.expiry_date >= ctx.today)
            rows.append({"hospital": ctx.hospitals[p.hospital_id].name, "code": m.code, "medicine": m.name,
                         "category": m.category, "usable": p.usable_stock, "on_hand": p.on_hand, "reserved": p.reserved,
                         "expired": p.expired_qty, "min": p.min_stock, "max": p.max_stock,
                         "status": p.stock_status.replace("_", " ").title(), "value": round(val, 2)})
        rows.sort(key=lambda r: (r["hospital"], r["medicine"]))

    elif report_type == "consumption":
        description = f"Dispensed quantity over the last {days} days compared with the preceding {days} days."
        cols = [_col("hospital", "Hospital"), _col("code", "Medicine ID"), _col("medicine", "Medicine"),
                _col("category", "Category"), _col("total", f"Units dispensed ({days}d)", "number"),
                _col("avg", "Avg / day", "number"), _col("peak", "Peak day", "number"),
                _col("prior", f"Previous {days}d", "number"), _col("change", "Change %", "number")]
        end, start, prior_start = ctx.today, ctx.today - timedelta(days=days), ctx.today - timedelta(days=2 * days)
        q = (db.query(ConsumptionRecord.hospital_id, ConsumptionRecord.medicine_id, ConsumptionRecord.usage_date,
                      ConsumptionRecord.quantity)
             .filter(ConsumptionRecord.usage_date >= prior_start, ConsumptionRecord.usage_date <= end))
        agg: dict[tuple, dict] = {}
        for h, m, d, qty in q.all():
            if not want(h) or h not in ctx.hospitals or m not in ctx.medicines:
                continue
            a = agg.setdefault((h, m), {"total": 0, "prior": 0, "peak": 0})
            if d > start:
                a["total"] += qty
                a["peak"] = max(a["peak"], qty)
            else:
                a["prior"] += qty
        for (h, m), a in agg.items():
            med = ctx.medicines[m]
            change = round((a["total"] - a["prior"]) / a["prior"] * 100, 1) if a["prior"] else None
            rows.append({"hospital": ctx.hospitals[h].name, "code": med.code, "medicine": med.name,
                         "category": med.category, "total": a["total"], "avg": round(a["total"] / days, 1),
                         "peak": a["peak"], "prior": a["prior"], "change": change})
        rows.sort(key=lambda r: (-r["total"], r["hospital"]))

    elif report_type == "stockout":
        description = "Forecast stockout dates, risk levels and reorder points. Predictions are not clinically validated."
        cols = [_col("hospital", "Hospital"), _col("medicine", "Medicine"), _col("risk", "Risk"),
                _col("stock", "Usable stock", "number"), _col("avg", "Avg daily use (30d)", "number"),
                _col("forecast", "Forecast daily", "number"), _col("days", "Days remaining", "number"),
                _col("stockout", "Projected stockout"), _col("d30", "Expected demand 30d", "number"),
                _col("rop", "Reorder point", "number"), _col("lead", "Lead time (d)", "number"),
                _col("model", "Model"), _col("confidence", "Confidence")]
        for p in ctx.predictions.values():
            if not want(p.hospital_id):
                continue
            r = prediction_row(ctx, p)
            rows.append({"hospital": r["hospital_name"], "medicine": r["medicine_name"], "risk": r["risk"],
                         "stock": r["usable_stock"], "avg": r["avg_daily_consumption"], "forecast": r["forecast_daily"],
                         "days": r["days_remaining"], "stockout": r["stockout_date"] or "None in 90 days",
                         "d30": r["expected_demand_30"], "rop": r["reorder_point"], "lead": r["lead_time_days"],
                         "model": r["model"]["label"] + (" [FALLBACK]" if r["model"]["is_fallback"] else ""),
                         "confidence": r["model"]["confidence"]})
        order = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3, "SAFE": 4}
        rows.sort(key=lambda r: (order[r["risk"]], r["days"] if r["days"] is not None else 9999))

    elif report_type == "expiry":
        description = "Expired stock and stock expiring within 60 days, with FEFO-projected wastage value."
        cols = [_col("hospital", "Hospital"), _col("medicine", "Medicine"), _col("batch", "Batch"),
                _col("qty", "Quantity", "number"), _col("expiry", "Expiry date"), _col("days", "Days to expiry", "number"),
                _col("bucket", "Bucket"), _col("value", "Stock value (INR)", "money"),
                _col("risk_qty", "Qty at risk", "number"), _col("risk_value", "Wastage value (INR)", "money"),
                _col("action", "Recommended action")]
        rep = build_expiry_report(ctx, hospital_ids=scope, hospital_id=hospital_id)
        for r in rep["items"]:
            rows.append({"hospital": r["hospital_name"], "medicine": r["medicine_name"], "batch": r["batch_number"],
                         "qty": r["quantity"], "expiry": r["expiry_date"], "days": r["days_to_expiry"],
                         "bucket": r["bucket_label"], "value": r["value"], "risk_qty": r["at_risk_quantity"],
                         "risk_value": r["at_risk_value"], "action": r["action"]})

    elif report_type == "redistribution":
        description = "All transfer proposals and their lifecycle status."
        cols = [_col("ref", "Reference"), _col("status", "Status"), _col("source", "Source hospital"),
                _col("dest", "Destination hospital"), _col("medicine", "Medicine"), _col("qty", "Quantity", "number"),
                _col("km", "Distance (km)", "number"), _col("risk", "Destination risk"), _col("origin", "Origin"),
                _col("created", "Proposed"), _col("approved", "Approved"), _col("dispatched", "Dispatched"),
                _col("received", "Received"), _col("reason", "Reason / note")]
        fmt = lambda d: d.strftime("%Y-%m-%d %H:%M") if d else ""
        for t in list_transfers(db, user, scope, hospital_id=hospital_id):
            rows.append({"ref": t.reference, "status": t.status, "source": t.source_hospital.name,
                         "dest": t.destination_hospital.name, "medicine": t.medicine.name, "qty": t.quantity,
                         "km": t.distance_km, "risk": t.risk_level, "origin": t.origin.replace("_", " ").title(),
                         "created": fmt(t.created_at), "approved": fmt(t.approved_at), "dispatched": fmt(t.dispatched_at),
                         "received": fmt(t.received_at),
                         "reason": t.rejection_reason and f"REJECTED: {t.rejection_reason}" or t.reason})

    else:  # procurement
        description = "Recommended purchases after accounting for stock, forecast demand, open orders and redistribution."
        cols = [_col("hospital", "Hospital"), _col("medicine", "Medicine"), _col("priority", "Priority"),
                _col("status", "Status"), _col("position", "Inventory position", "number"),
                _col("gross", "Gross need", "number"), _col("redis", "Via redistribution", "number"),
                _col("qty", "Order quantity", "number"), _col("date", "Order by"), _col("delivery", "Expected delivery"),
                _col("supplier", "Supplier"), _col("cost", "Est. cost (INR)", "money"), _col("reason", "Reason")]
        for r in generate_recommendations_procurement(ctx):
            if not want(r["hospital_id"]):
                continue
            rows.append({"hospital": r["hospital_name"], "medicine": r["medicine_name"], "priority": r["priority"],
                         "status": r["status"].replace("_", " ").title(), "position": r["inventory_position"],
                         "gross": r["gross_requirement"], "redis": r["redistribution_potential"],
                         "qty": r["recommended_quantity"], "date": r["suggested_order_date"],
                         "delivery": r["expected_delivery_date"], "supplier": r["supplier"],
                         "cost": r["estimated_cost"], "reason": r["reason"]})

    return {"type": report_type, "title": REPORT_TYPES[report_type], "description": description,
            "generated_at": datetime.utcnow().isoformat(timespec="seconds") + "Z", "as_of": ctx.today.isoformat(),
            "columns": cols, "rows": rows, "row_count": len(rows), "disclaimer": DISCLAIMER}
