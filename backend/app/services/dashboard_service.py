"""Dashboard aggregates - every figure is computed from the database / analysis context."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from ..models import (
    AuditLog, ConsumptionRecord, InventoryBatch, Medicine, MovementType, Notification, StockMovement, Transfer,
)
from .analysis import AnalysisContext, RISK_ORDER
from .expiry_intelligence import build_expiry_report
from .notifications import PRIORITY_ORDER
from .procurement_engine import generate_recommendations_procurement
from .redistribution_engine import generate_recommendations

TREND_DAYS = 60


def build_dashboard(db: Session, ctx: AnalysisContext, scope: set[int] | None) -> dict:
    today = ctx.today
    preds = [p for p in ctx.predictions.values() if scope is None or p.hospital_id in scope]
    hospitals = [h for h in ctx.hospitals.values() if scope is None or h.id in scope]

    # ---- KPIs ----
    expiry = build_expiry_report(ctx, hospital_ids=scope)
    exp_summary = expiry["summary"]
    transfers_q = db.query(Transfer.status, func.count(Transfer.id))
    if scope is not None:
        transfers_q = transfers_q.filter(Transfer.source_hospital_id.in_(scope) | Transfer.destination_hospital_id.in_(scope))
    tcounts = dict(transfers_q.group_by(Transfer.status).all())
    proc = [r for r in generate_recommendations_procurement(ctx)
            if (scope is None or r["hospital_id"] in scope) and r["recommended_quantity"] > 0]
    categories = {ctx.medicines[p.medicine_id].category for p in preds if p.on_hand or p.expired_qty}
    total_value = 0.0
    for p in preds:
        total_value += sum(b.quantity * (b.unit_price or ctx.medicines[p.medicine_id].unit_price)
                           for b in ctx.batches.get(p.key, []) if b.expiry_date >= today)
    kpis = {
        "hospitals": len(hospitals),
        "medicine_categories": len(categories),
        "medicines_tracked": len({p.medicine_id for p in preds}),
        "total_units": sum(p.on_hand for p in preds),
        "total_stock_value": round(total_value, 2),
        "low_stock": sum(1 for p in preds if p.stock_status in ("OUT_OF_STOCK", "BELOW_MIN")),
        "predicted_stockouts": sum(1 for p in preds if p.days_to_stockout is not None and p.days_to_stockout <= 30
                                  and p.risk_score >= RISK_ORDER["MEDIUM"]),
        "critical_risks": sum(1 for p in preds if p.risk == "CRITICAL"),
        "expiring_30d_batches": exp_summary["within_30"]["batches"],
        "expiring_30d_units": exp_summary["within_30"]["quantity"],
        "expired_batches": exp_summary["expired"]["batches"],
        "wastage_value": exp_summary["financial_wastage"]["total"],
        "pending_transfers": tcounts.get("PENDING", 0),
        "open_transfers": tcounts.get("PENDING", 0) + tcounts.get("APPROVED", 0) + tcounts.get("DISPATCHED", 0),
        "procurement_recommendations": len(proc),
        "redistribution_opportunities": sum(1 for r in generate_recommendations(ctx)
                                           if scope is None or r["destination"]["id"] in scope or r["source"]["id"] in scope),
    }

    # ---- consumption trend (SQL) ----
    start = today - timedelta(days=TREND_DAYS - 1)
    cq = db.query(ConsumptionRecord.usage_date, func.sum(ConsumptionRecord.quantity)).filter(
        ConsumptionRecord.usage_date >= start, ConsumptionRecord.usage_date <= today)
    if scope is not None:
        cq = cq.filter(ConsumptionRecord.hospital_id.in_(scope))
    cons_by_day = {str(d): int(q or 0) for d, q in cq.group_by(ConsumptionRecord.usage_date).all()}
    consumption_trend = []
    for i in range(TREND_DAYS):
        d = start + timedelta(days=i)
        consumption_trend.append({"date": d.isoformat(), "quantity": cons_by_day.get(d.isoformat(), 0)})

    # ---- stock availability trend (reconstructed backwards from the ledger) ----
    mq = db.query(func.date(StockMovement.created_at), func.sum(StockMovement.quantity_change)).filter(
        StockMovement.movement_type != MovementType.CONSUMPTION.value,
        StockMovement.created_at >= start)
    if scope is not None:
        mq = mq.filter(StockMovement.hospital_id.in_(scope))
    moves_by_day = {str(d): int(q or 0) for d, q in mq.group_by(func.date(StockMovement.created_at)).all()}
    now_q = db.query(func.coalesce(func.sum(InventoryBatch.quantity), 0)).filter(InventoryBatch.is_active.is_(True))
    if scope is not None:
        now_q = now_q.filter(InventoryBatch.hospital_id.in_(scope))
    stock_now = int(now_q.scalar() or 0)
    stock_trend, level = [], stock_now
    for i in range(TREND_DAYS - 1, -1, -1):          # newest first, walking back
        d = (today - timedelta(days=TREND_DAYS - 1 - i)).isoformat()
        stock_trend.append({"date": d, "units": max(level, 0)})
        level = level + cons_by_day.get(d, 0) - moves_by_day.get(d, 0)
    stock_trend.sort(key=lambda r: r["date"])

    # ---- top consumed (30 d) ----
    tq = (db.query(Medicine.name, func.sum(ConsumptionRecord.quantity))
          .join(Medicine, Medicine.id == ConsumptionRecord.medicine_id)
          .filter(ConsumptionRecord.usage_date >= today - timedelta(days=30), ConsumptionRecord.usage_date <= today))
    if scope is not None:
        tq = tq.filter(ConsumptionRecord.hospital_id.in_(scope))
    top = tq.group_by(Medicine.name).order_by(func.sum(ConsumptionRecord.quantity).desc()).limit(8).all()
    top_consumed = [{"medicine": n, "quantity": int(q or 0)} for n, q in top]

    # ---- hospital comparison + category split ----
    by_h: dict[int, dict] = {h.id: {"hospital": h.name, "city": h.city, "units": 0, "value": 0.0, "low_stock": 0,
                                    "at_risk": 0} for h in hospitals}
    by_cat: dict[str, int] = defaultdict(int)
    for p in preds:
        row = by_h.get(p.hospital_id)
        if row is None:
            continue
        row["units"] += p.on_hand
        row["value"] += sum(b.quantity * (b.unit_price or 0) for b in ctx.batches.get(p.key, []) if b.expiry_date >= today)
        row["low_stock"] += 1 if p.stock_status in ("OUT_OF_STOCK", "BELOW_MIN") else 0
        row["at_risk"] += 1 if p.risk_score >= RISK_ORDER["HIGH"] else 0
        by_cat[ctx.medicines[p.medicine_id].category] += p.on_hand
    by_hospital = sorted(({**v, "value": round(v["value"], 2)} for v in by_h.values()), key=lambda r: -r["units"])
    by_category = sorted(({"category": k, "units": v} for k, v in by_cat.items()), key=lambda r: -r["units"])

    risk_dist = {k: 0 for k in RISK_ORDER}
    for p in preds:
        risk_dist[p.risk] += 1

    # ---- recent activity & alerts ----
    aq = db.query(AuditLog)
    if scope is not None:
        aq = aq.filter(AuditLog.hospital_id.in_(scope))
    activity = [{"id": a.id, "action": a.action, "summary": a.summary, "user": a.user_email,
                 "created_at": a.created_at} for a in aq.order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).limit(10).all()]

    nq = db.query(Notification).filter(Notification.is_resolved.is_(False))
    if scope is not None:
        nq = nq.filter(Notification.hospital_id.in_(scope))
    alerts_all = nq.all()
    alerts_all.sort(key=lambda n: (-PRIORITY_ORDER.get(n.priority, 0), -n.created_at.timestamp()))
    alerts = [{"id": n.id, "type": n.type, "priority": n.priority, "title": n.title, "message": n.message,
               "created_at": n.created_at, "link": n.link, "is_read": n.is_read} for n in alerts_all[:6]]

    return {
        "as_of": today.isoformat(), "data_through": ctx.series_end.isoformat() if ctx.series_end else None,
        "stale_days": ctx.stale_days, "kpis": kpis, "consumption_trend": consumption_trend,
        "stock_trend": stock_trend, "top_consumed": top_consumed, "by_hospital": by_hospital,
        "by_category": by_category, "risk_distribution": risk_dist, "recent_activity": activity,
        "alerts": alerts, "scope": "NETWORK" if scope is None else "HOSPITAL",
        "is_simulated": True,
    }
