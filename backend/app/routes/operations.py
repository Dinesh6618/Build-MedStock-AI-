from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import Response
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import assert_hospital_access, get_current_user, scope_hospitals
from ..models import Notification, User
from ..schemas import DecisionIn, RejectIn, TransferCreate
from ..services import transfer_service as tsvc
from ..services.analysis import get_context
from ..services.dashboard_service import build_dashboard
from ..services.notifications import PRIORITY_ORDER, TYPE_LABELS, refresh_alerts
from ..services.report_service import REPORT_TYPES, build_report
from ..utils.csvtools import to_csv

router = APIRouter(tags=["Operations"])


# --------------------------------------------------------------- dashboard ---
@router.get("/dashboard", summary="Dashboard aggregates (all values computed from the database)")
def dashboard(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    refresh_alerts(db)
    return build_dashboard(db, get_context(db), scope_hospitals(user))


# --------------------------------------------------------------- transfers ---
def _t_call(fn):
    try:
        return fn()
    except tsvc.TransferError as exc:
        raise HTTPException(exc.status, str(exc)) from exc


def _scoped_transfer(db: Session, user: User, transfer_id: int):
    t = _t_call(lambda: tsvc._load(db, transfer_id))
    scope = scope_hospitals(user)
    if scope is not None and not ({t.source_hospital_id, t.destination_hospital_id} & scope):
        raise HTTPException(403, "This transfer does not involve your hospital")
    return t


@router.get("/transfers", summary="Transfers with lifecycle status")
def transfers(status: str | None = Query(None, pattern="^(PENDING|APPROVED|DISPATCHED|RECEIVED|REJECTED)$"),
              q: str | None = None, hospital_id: int | None = None, user: User = Depends(get_current_user),
              db: Session = Depends(get_db)):
    if hospital_id:
        assert_hospital_access(user, hospital_id)
    rows = tsvc.list_transfers(db, user, scope_hospitals(user), status, q, hospital_id)
    counts: dict[str, int] = {}
    for t in tsvc.list_transfers(db, user, scope_hospitals(user)):
        counts[t.status] = counts.get(t.status, 0) + 1
    return {"items": [tsvc.serialize(t, user) for t in rows], "total": len(rows), "counts": counts}


@router.get("/transfers/{transfer_id}", summary="Transfer detail with evidence and batch allocation")
def transfer_detail(transfer_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = _scoped_transfer(db, user, transfer_id)
    return tsvc.serialize(t, user, detail=True)


@router.post("/transfers", status_code=201, summary="Propose a transfer (validated server-side; moves no stock)")
def create_transfer(body: TransferCreate, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    t = _t_call(lambda: tsvc.create_transfer(db, user, body))
    db.commit()
    return tsvc.serialize(t, user, detail=True)


@router.post("/transfers/{transfer_id}/approve", summary="Approve - reserves stock, does not move it")
def approve(transfer_id: int, body: DecisionIn = DecisionIn(), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _scoped_transfer(db, user, transfer_id)
    t = _t_call(lambda: tsvc.approve_transfer(db, user, transfer_id, body.note))
    db.commit()
    return tsvc.serialize(t, user, detail=True)


@router.post("/transfers/{transfer_id}/reject")
def reject(transfer_id: int, body: RejectIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _scoped_transfer(db, user, transfer_id)
    t = _t_call(lambda: tsvc.reject_transfer(db, user, transfer_id, body.reason))
    db.commit()
    return tsvc.serialize(t, user, detail=True)


@router.post("/transfers/{transfer_id}/dispatch", summary="Confirm dispatch - deducts stock from the source hospital")
def dispatch(transfer_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _scoped_transfer(db, user, transfer_id)
    t = _t_call(lambda: tsvc.dispatch_transfer(db, user, transfer_id))
    db.commit()
    return tsvc.serialize(t, user, detail=True)


@router.post("/transfers/{transfer_id}/receive", summary="Confirm receipt - adds stock to the destination hospital")
def receive(transfer_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _scoped_transfer(db, user, transfer_id)
    t = _t_call(lambda: tsvc.receive_transfer(db, user, transfer_id))
    db.commit()
    return tsvc.serialize(t, user, detail=True)


# ----------------------------------------------------------- notifications ---
def _ser_notification(n: Notification) -> dict:
    return {"id": n.id, "type": n.type, "type_label": TYPE_LABELS.get(n.type, n.type), "priority": n.priority,
            "title": n.title, "message": n.message, "link": n.link, "is_read": n.is_read,
            "is_resolved": n.is_resolved, "created_at": n.created_at, "hospital_id": n.hospital_id,
            "hospital_name": n.hospital.name if n.hospital else None, "medicine_id": n.medicine_id,
            "medicine_name": n.medicine.name if n.medicine else None, "transfer_id": n.transfer_id}


def _notification_query(db: Session, user: User):
    q = db.query(Notification)
    scope = scope_hospitals(user)
    if scope is not None:
        q = q.filter(Notification.hospital_id.in_(scope))
    return q


@router.get("/notifications", summary="Notification centre (AI alerts + workflow events)")
def notifications(priority: str | None = None, type: str | None = None, unread_only: bool = False,
                  include_resolved: bool = False, hospital_id: int | None = None, limit: int = Query(200, ge=1, le=500),
                  user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    refresh_alerts(db)
    q = _notification_query(db, user)
    if hospital_id:
        assert_hospital_access(user, hospital_id)
        q = q.filter(Notification.hospital_id == hospital_id)
    if not include_resolved:
        q = q.filter(Notification.is_resolved.is_(False))
    if priority:
        q = q.filter(Notification.priority == priority)
    if type:
        q = q.filter(Notification.type == type)
    if unread_only:
        q = q.filter(Notification.is_read.is_(False))
    rows = q.all()
    rows.sort(key=lambda n: (n.is_read, -PRIORITY_ORDER.get(n.priority, 0), -n.created_at.timestamp()))
    base = _notification_query(db, user).filter(Notification.is_resolved.is_(False))
    summary = {"total": base.count(), "unread": base.filter(Notification.is_read.is_(False)).count(),
               "critical": base.filter(Notification.priority == "CRITICAL").count()}
    return {"summary": summary, "types": TYPE_LABELS, "items": [_ser_notification(n) for n in rows[:limit]]}


@router.get("/notifications/unread-count")
def unread_count(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    refresh_alerts(db)
    base = _notification_query(db, user).filter(Notification.is_resolved.is_(False), Notification.is_read.is_(False))
    return {"unread": base.count(), "critical": base.filter(Notification.priority == "CRITICAL").count()}


@router.post("/notifications/{notification_id}/read")
def mark_read(notification_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    n = _notification_query(db, user).filter(Notification.id == notification_id).first()
    if n is None:
        raise HTTPException(404, "Notification not found")
    n.is_read = True
    db.commit()
    return _ser_notification(n)


@router.post("/notifications/read-all")
def mark_all_read(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    count = (_notification_query(db, user).filter(Notification.is_read.is_(False))
             .update({Notification.is_read: True}, synchronize_session=False))
    db.commit()
    return {"updated": count}


# ----------------------------------------------------------------- reports ---
@router.get("/reports", summary="Available reports")
def report_types(user: User = Depends(get_current_user)):
    return {"items": [{"key": k, "title": v} for k, v in REPORT_TYPES.items()]}


@router.get("/reports/{report_type}", summary="Generate a report (JSON preview or CSV export)")
def report(report_type: str, format: str = Query("json", pattern="^(json|csv)$"), hospital_id: int | None = None,
           days: int = Query(30, ge=7, le=90), user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if hospital_id:
        assert_hospital_access(user, hospital_id)
    try:
        data = build_report(db, get_context(db), user, scope_hospitals(user), report_type, hospital_id, days)
    except KeyError:
        raise HTTPException(404, f"Unknown report '{report_type}'")
    if format == "csv":
        preamble = [f"MedStock AI - {data['title']}", f"Generated {data['generated_at']} (data as of {data['as_of']})",
                    data["disclaimer"]]
        body = to_csv(data["columns"], data["rows"], preamble)
        stamp = datetime.utcnow().strftime("%Y%m%d")
        return Response(body, media_type="text/csv",
                        headers={"Content-Disposition": f'attachment; filename="medstock_{report_type}_{stamp}.csv"'})
    return data
