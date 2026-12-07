"""Notification centre: event alerts + an auto-resolving scan of the AI engines."""
from __future__ import annotations

import threading

from sqlalchemy.orm import Session

from ..models import Notification
from .analysis import AnalysisContext, get_context
from .expiry_intelligence import build_expiry_report
from .procurement_engine import generate_recommendations_procurement
from .redistribution_engine import generate_recommendations

PRIORITY_ORDER = {"CRITICAL": 4, "HIGH": 3, "MEDIUM": 2, "LOW": 1, "INFO": 0}

TYPE_LABELS = {
    "CRITICAL_SHORTAGE": "Critical stock shortage",
    "PREDICTED_STOCKOUT": "Predicted stockout",
    "EXPIRING_MEDICINE": "Expiring medicine",
    "EXPIRED_STOCK": "Expired stock",
    "REDISTRIBUTION_OPPORTUNITY": "Redistribution opportunity",
    "TRANSFER_PROPOSED": "New transfer proposal",
    "TRANSFER_APPROVED": "Transfer approved",
    "TRANSFER_REJECTED": "Transfer rejected",
    "TRANSFER_DISPATCHED": "Transfer dispatched",
    "TRANSFER_RECEIVED": "Transfer received",
    "PROCUREMENT_REQUIRED": "Procurement requirement",
    "PROCUREMENT_UPDATE": "Procurement update",
}


def notify(db: Session, type_: str, priority: str, title: str, message: str, hospital_id: int | None,
           medicine_id: int | None = None, transfer_id: int | None = None, link: str = "",
           dedupe_key: str | None = None, source: str = "EVENT") -> Notification:
    n = Notification(type=type_, priority=priority, title=title[:200], message=message, hospital_id=hospital_id,
                     medicine_id=medicine_id, transfer_id=transfer_id, link=link, dedupe_key=dedupe_key,
                     source=source)
    db.add(n)
    return n


# --------------------------------------------------------------- scanning ---
_scan_lock = threading.Lock()
_last_scan_key: tuple | None = None


def _scan_alerts(ctx: AnalysisContext) -> list[dict]:
    from .stockout_prediction import warning_label  # local import avoids a cycle at import time

    alerts: list[dict] = []
    for p in ctx.predictions.values():
        h, m = ctx.hospitals[p.hospital_id], ctx.medicines[p.medicine_id]
        if p.risk == "CRITICAL":
            alerts.append(dict(
                key=f"CRIT:{h.id}:{m.id}", type="CRITICAL_SHORTAGE", priority="CRITICAL", hospital_id=h.id,
                medicine_id=m.id, link="/predictions",
                title=f"Critical shortage: {m.name} at {h.name}",
                message=f"{warning_label(p)}. Usable stock {p.usable_stock} vs forecast demand "
                        f"{p.forecast_daily:.1f}/day (lead time {p.lead_time_days} d)."))
        elif p.risk in ("HIGH", "MEDIUM") and p.days_to_stockout is not None and p.days_to_stockout <= 30:
            alerts.append(dict(
                key=f"STOCKOUT:{h.id}:{m.id}:{p.risk}", type="PREDICTED_STOCKOUT", priority=p.risk,
                hospital_id=h.id, medicine_id=m.id, link="/predictions",
                title=f"Predicted stockout: {m.name} at {h.name}",
                message=f"{warning_label(p)}. Forecast demand {p.forecast_daily:.1f}/day vs "
                        f"{p.usable_stock} usable units."))

    expiry = build_expiry_report(ctx, include_safe=False)
    for r in expiry["items"]:
        if r["quantity"] <= 0:
            continue
        if r["bucket"] == "EXPIRED":
            alerts.append(dict(
                key=f"EXPIRED:{r['batch_id']}", type="EXPIRED_STOCK", priority="HIGH", hospital_id=r["hospital_id"],
                medicine_id=r["medicine_id"], link="/expiry",
                title=f"Expired stock: {r['medicine_name']} batch {r['batch_number']}",
                message=f"{r['quantity']} units at {r['hospital_name']} expired {abs(r['days_to_expiry'])} day(s) ago "
                        f"(value INR {r['value']:,.0f}). Quarantine and dispose; do not dispense or transfer."))
        elif r["bucket"] == "WITHIN_7" or (r["bucket"] == "WITHIN_30" and r["at_risk_quantity"] > 0):
            alerts.append(dict(
                key=f"EXP:{r['batch_id']}:{r['bucket']}", type="EXPIRING_MEDICINE",
                priority="HIGH" if r["bucket"] == "WITHIN_7" else "MEDIUM", hospital_id=r["hospital_id"],
                medicine_id=r["medicine_id"], link="/expiry",
                title=f"Expiring in {r['days_to_expiry']} day(s): {r['medicine_name']} batch {r['batch_number']}",
                message=f"{r['quantity']} units at {r['hospital_name']} expire on {r['expiry_date']}; "
                        f"{r['at_risk_quantity']} units (INR {r['at_risk_value']:,.0f}) are projected to go unused."))

    for rec in generate_recommendations(ctx):
        if rec["trigger"] == "SHORTAGE" and rec["priority"] in ("CRITICAL", "HIGH"):
            alerts.append(dict(
                key=f"RED:{rec['id']}", type="REDISTRIBUTION_OPPORTUNITY", priority="HIGH",
                hospital_id=rec["destination"]["id"], medicine_id=rec["medicine"]["id"], link="/redistribution",
                title=f"Redistribution available: {rec['medicine']['name']} from {rec['source']['name']}",
                message=f"{rec['suggested_quantity']} units can be moved to {rec['destination']['name']} "
                        f"(~{rec['distance_km']} km). Review and propose the transfer."))

    for pr in generate_recommendations_procurement(ctx):
        if pr["status"] in ("REQUIRED", "PARTIAL_REDISTRIBUTION") and pr["priority"] in ("CRITICAL", "HIGH"):
            alerts.append(dict(
                key=f"PROC:{pr['hospital_id']}:{pr['medicine_id']}", type="PROCUREMENT_REQUIRED",
                priority=pr["priority"], hospital_id=pr["hospital_id"], medicine_id=pr["medicine_id"],
                link="/procurement",
                title=f"Procurement required: {pr['medicine_name']} at {pr['hospital_name']}",
                message=f"Order {pr['recommended_quantity']} units (est. INR {pr['estimated_cost']:,.0f}) by "
                        f"{pr['suggested_order_date']}; supplier lead time {pr['lead_time_days']} days."))
    return alerts


def refresh_alerts(db: Session, force: bool = False) -> None:
    """Upsert scan alerts for the current data; resolve those that no longer apply."""
    global _last_scan_key
    ctx = get_context(db)
    key = (ctx.version, ctx.generated_at)
    with _scan_lock:
        if not force and _last_scan_key == key:
            return
        current = {a["key"]: a for a in _scan_alerts(ctx)}
        existing = {n.dedupe_key: n for n in db.query(Notification).filter(Notification.source == "SCAN").all()}
        for k, a in current.items():
            row = existing.get(k)
            if row is None:
                notify(db, a["type"], a["priority"], a["title"], a["message"], a["hospital_id"], a["medicine_id"],
                       link=a["link"], dedupe_key=k, source="SCAN")
            else:
                row.title, row.message, row.priority = a["title"][:200], a["message"], a["priority"]
                if row.is_resolved:
                    row.is_resolved, row.is_read = False, False
        for k, row in existing.items():
            if k not in current and not row.is_resolved:
                row.is_resolved = True
        db.commit()
        _last_scan_key = key


def reset_scan_cache() -> None:
    global _last_scan_key
    _last_scan_key = None
