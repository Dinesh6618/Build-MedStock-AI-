from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import assert_hospital_access, get_current_user, scope_hospitals
from ..models import User
from ..schemas import AskIn, DecisionIn, POCreate, POReceive, RejectIn
from ..services import decision_assistant as assistant
from ..services import procurement_service as po_svc
from ..services.analysis import get_context
from ..services.expiry_intelligence import build_expiry_report
from ..services.procurement_engine import generate_recommendations_procurement
from ..services.redistribution_engine import generate_recommendations, list_surplus
from ..services.stockout_prediction import list_predictions, prediction_detail

router = APIRouter(tags=["AI Intelligence"])


def _check_hospital(user: User, hospital_id: int | None) -> None:
    if hospital_id:
        assert_hospital_access(user, hospital_id)


# ------------------------------------------------------------ stockout (AI 1) ---
@router.get("/predictions", summary="Predictive stockout intelligence")
def predictions(hospital_id: int | None = None, risk: str | None = Query(None, pattern="^(CRITICAL|HIGH|MEDIUM|LOW|SAFE)$"),
                category: str | None = None, medicine_id: int | None = None, q: str | None = None,
                user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _check_hospital(user, hospital_id)
    ctx = get_context(db)
    scope = scope_hospitals(user)
    ids = {hospital_id} if hospital_id else scope
    if hospital_id and scope is not None and hospital_id not in scope:
        ids = set()
    res = list_predictions(ctx, ids, risk, medicine_id, category, q)
    res["categories"] = sorted({m.category for m in ctx.medicines.values()})
    return res


@router.get("/predictions/{hospital_id}/{medicine_id}", summary="Prediction detail with forecast and stock projection")
def prediction_detail_route(hospital_id: int, medicine_id: int, user: User = Depends(get_current_user),
                            db: Session = Depends(get_db)):
    assert_hospital_access(user, hospital_id)
    res = prediction_detail(get_context(db), hospital_id, medicine_id)
    if res is None:
        raise HTTPException(404, "No stock policy exists for this hospital and medicine")
    return res


# -------------------------------------------------------------- expiry (AI 2) ---
@router.get("/expiry", summary="Medicine expiry intelligence (FEFO)")
def expiry(bucket: str | None = Query(None, pattern="^(EXPIRED|WITHIN_7|WITHIN_30|WITHIN_60|SAFE)$"),
           hospital_id: int | None = None, q: str | None = None, include_safe: bool = False,
           user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _check_hospital(user, hospital_id)
    return build_expiry_report(get_context(db), scope_hospitals(user), bucket, hospital_id, q, include_safe)


# ---------------------------------------------------- redistribution (AI 3) ---
@router.get("/redistribution/recommendations", summary="Smart redistribution recommendations")
def redistribution(trigger: str | None = Query(None, pattern="^(SHORTAGE|EXPIRY_PREVENTION)$"),
                   hospital_id: int | None = None, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _check_hospital(user, hospital_id)
    ctx = get_context(db)
    scope = scope_hospitals(user)
    recs = generate_recommendations(ctx)
    out = []
    for r in recs:
        involved = {r["source"]["id"], r["destination"]["id"]}
        if scope is not None and not (involved & scope):
            continue
        if hospital_id and hospital_id not in involved:
            continue
        if trigger and r["trigger"] != trigger:
            continue
        out.append(r)
    summary = {
        "total": len(out),
        "critical": sum(1 for r in out if r["priority"] == "CRITICAL"),
        "units": sum(r["suggested_quantity"] for r in out),
        "value": round(sum(r["estimated_value"] for r in out), 2),
        "shortage_driven": sum(1 for r in out if r["trigger"] == "SHORTAGE"),
        "expiry_driven": sum(1 for r in out if r["trigger"] == "EXPIRY_PREVENTION"),
    }
    cfg = ctx.cfg
    return {"summary": summary, "items": out, "rules": {
        "max_distance_km": cfg.max_transfer_distance_km, "min_shelf_life_days": cfg.min_remaining_shelf_life_days,
        "safety_days": cfg.safety_days, "speed_kmph": cfg.avg_transport_speed_kmph,
        "note": "Distances are straight-line x road-circuity estimates, not routed distances."}}


@router.get("/redistribution/surplus", summary="Hospitals with safely transferable surplus")
def surplus(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = get_context(db)
    scope = scope_hospitals(user)
    rows = list_surplus(ctx)
    if scope is not None:   # hospital users see their own surplus only (partner supply appears inside proposals)
        rows = [r for r in rows if r["hospital_id"] in scope]
    return {"items": rows, "total": len(rows)}


# ------------------------------------------------------ procurement (AI 4) ---
@router.get("/procurement/recommendations", summary="Intelligent procurement recommendations")
def procurement(hospital_id: int | None = None, priority: str | None = None, user: User = Depends(get_current_user),
                db: Session = Depends(get_db)):
    _check_hospital(user, hospital_id)
    scope = scope_hospitals(user)
    items = [r for r in generate_recommendations_procurement(get_context(db))
             if (scope is None or r["hospital_id"] in scope) and (not hospital_id or r["hospital_id"] == hospital_id)
             and (not priority or r["priority"] == priority)]
    return {"items": items, "summary": {
        "total": len(items), "to_order": sum(1 for r in items if r["recommended_quantity"] > 0),
        "deferred": sum(1 for r in items if r["status"] == "DEFERRED_TO_REDISTRIBUTION"),
        "estimated_cost": round(sum(r["estimated_cost"] for r in items), 2),
        "order_now": sum(1 for r in items if r["order_now"] and r["recommended_quantity"] > 0)}}


@router.get("/procurement/orders", summary="Purchase orders")
def list_orders(status: str | None = None, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    pos = po_svc.list_pos(db, scope_hospitals(user), status)
    return {"items": [po_svc.serialize_po(p, user) for p in pos], "total": len(pos)}


def _po_call(fn):
    try:
        return fn()
    except po_svc.ProcurementError as exc:
        raise HTTPException(exc.status, str(exc)) from exc


@router.post("/procurement/orders", status_code=201, summary="Raise a purchase request (needs approval)")
def create_order(body: POCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    po = _po_call(lambda: po_svc.create_po(db, user, body))
    db.commit()
    return po_svc.serialize_po(po, user)


@router.post("/procurement/orders/{po_id}/approve")
def approve_order(po_id: int, body: DecisionIn = DecisionIn(), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    po = _po_call(lambda: po_svc.approve_po(db, user, po_id, body.note))
    db.commit()
    return po_svc.serialize_po(po, user)


@router.post("/procurement/orders/{po_id}/reject")
def reject_order(po_id: int, body: RejectIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    po = _po_call(lambda: po_svc.reject_po(db, user, po_id, body.reason))
    db.commit()
    return po_svc.serialize_po(po, user)


@router.post("/procurement/orders/{po_id}/receive", summary="Receive goods against an approved PO (adds a batch)")
def receive_order(po_id: int, body: POReceive, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    po = _po_call(lambda: po_svc.receive_po(db, user, po_id, body))
    db.commit()
    return po_svc.serialize_po(po, user)


# ------------------------------------------------------- assistant (AI 5) ---
@router.get("/assistant/overview", summary="Top risks overview")
def assistant_overview(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = get_context(db)
    scope = scope_hospitals(user)
    res = assistant.overview(ctx, scope)
    res["suggestions"] = assistant.suggested_questions(ctx, scope)
    return res


@router.get("/assistant/explain", summary="Explain a hospital + medicine situation from system data")
def assistant_explain(hospital_id: int, medicine_id: int, user: User = Depends(get_current_user),
                      db: Session = Depends(get_db)):
    assert_hospital_access(user, hospital_id)
    res = assistant.explain_pair(get_context(db), hospital_id, medicine_id)
    if res is None:
        raise HTTPException(404, "This hospital does not stock this medicine")
    return res


@router.post("/assistant/ask", summary="Ask a question in plain language (answers are built from system data only)")
def assistant_ask(body: AskIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if body.hospital_id:
        assert_hospital_access(user, body.hospital_id)
    return assistant.ask(get_context(db), body.question, scope_hospitals(user), user.hospital_id, body.hospital_id)
