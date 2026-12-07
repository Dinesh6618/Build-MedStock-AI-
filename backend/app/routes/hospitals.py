from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import assert_hospital_access, get_current_user, is_super, require_roles, scope_hospitals
from ..models import Hospital, Role, User
from ..schemas import HospitalIn, HospitalOut
from ..services.analysis import get_context
from ..utils.audit import log_action

router = APIRouter(prefix="/hospitals", tags=["Hospitals"])


def _stats(ctx, hospital_id: int) -> dict:
    preds = [p for p in ctx.predictions.values() if p.hospital_id == hospital_id]
    return {
        "medicines": len(preds),
        "units": sum(p.on_hand for p in preds),
        "low_stock": sum(1 for p in preds if p.stock_status in ("OUT_OF_STOCK", "BELOW_MIN")),
        "at_risk": sum(1 for p in preds if p.risk in ("CRITICAL", "HIGH")),
        "critical": sum(1 for p in preds if p.risk == "CRITICAL"),
        "surplus": sum(1 for p in preds if p.stock_status == "OVERSTOCK"),
    }


def _next_code(db: Session) -> str:
    n = (db.query(func.max(Hospital.id)).scalar() or 0) + 1
    while db.query(Hospital.id).filter(Hospital.code == f"H{n:03d}").first():
        n += 1
    return f"H{n:03d}"


@router.get("", summary="Hospital directory (stats only for hospitals you may access)")
def list_hospitals(q: str | None = None, city: str | None = None, hospital_type: str | None = None,
                   include_inactive: bool = False, user: User = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    query = db.query(Hospital)
    if not (include_inactive and is_super(user)):
        query = query.filter(Hospital.is_active.is_(True))
    if q:
        like = f"%{q.lower()}%"
        query = query.filter(func.lower(Hospital.name).like(like) | func.lower(Hospital.city).like(like)
                             | func.lower(Hospital.code).like(like))
    if city:
        query = query.filter(func.lower(Hospital.city) == city.lower())
    if hospital_type:
        query = query.filter(Hospital.hospital_type == hospital_type)
    ctx = get_context(db)
    scope = scope_hospitals(user)
    out = []
    for h in query.order_by(Hospital.name).all():
        item = HospitalOut.model_validate(h).model_dump()
        accessible = scope is None or h.id in scope
        item["is_own"] = (user.hospital_id == h.id)
        item["stats"] = _stats(ctx, h.id) if accessible else None
        out.append(item)
    return {"items": out, "total": len(out),
            "cities": sorted({h["city"] for h in out if h["city"]}),
            "types": sorted({h["hospital_type"] for h in out})}


@router.get("/{hospital_id}", summary="Hospital detail with hospital-wise medicine availability")
def hospital_detail(hospital_id: int, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    h = db.get(Hospital, hospital_id)
    if h is None:
        raise HTTPException(404, "Hospital not found")
    item = HospitalOut.model_validate(h).model_dump()
    scope = scope_hospitals(user)
    accessible = scope is None or hospital_id in scope
    item["is_own"] = user.hospital_id == hospital_id
    item["stats"] = None
    item["inventory"] = []
    if accessible:
        ctx = get_context(db)
        item["stats"] = _stats(ctx, hospital_id)
        rows = []
        for p in ctx.predictions.values():
            if p.hospital_id != hospital_id:
                continue
            m = ctx.medicines[p.medicine_id]
            rows.append({"medicine_id": m.id, "code": m.code, "medicine": m.name, "category": m.category,
                         "unit": m.unit, "usable_stock": p.usable_stock, "min_stock": p.min_stock,
                         "max_stock": p.max_stock, "status": p.stock_status, "risk": p.risk,
                         "days_remaining": p.days_remaining, "avg_daily": p.avg_daily_30})
        rows.sort(key=lambda r: ({"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3, "SAFE": 4}[r["risk"]], r["medicine"]))
        item["inventory"] = rows
    return item


@router.post("", response_model=HospitalOut, status_code=status.HTTP_201_CREATED, summary="Add a hospital (Super Admin)")
def create_hospital(body: HospitalIn, user: User = Depends(require_roles(Role.SUPER_ADMIN)), db: Session = Depends(get_db)):
    code = (body.code or "").strip().upper() or _next_code(db)
    if db.query(Hospital.id).filter(Hospital.code == code).first():
        raise HTTPException(409, f"Hospital code {code} is already in use")
    if db.query(Hospital.id).filter(func.lower(Hospital.name) == body.name.strip().lower()).first():
        raise HTTPException(409, "A hospital with this name already exists")
    h = Hospital(**{**body.model_dump(exclude={"code"}), "code": code, "is_simulated": False})
    db.add(h)
    db.flush()
    log_action(db, user, "HOSPITAL_CREATED", "hospital", h.id, f"Added hospital {h.name}", hospital_id=h.id)
    db.commit()
    return h


@router.put("/{hospital_id}", response_model=HospitalOut, summary="Edit a hospital")
def update_hospital(hospital_id: int, body: HospitalIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    h = db.get(Hospital, hospital_id)
    if h is None:
        raise HTTPException(404, "Hospital not found")
    if not is_super(user):
        if user.role != Role.HOSPITAL_ADMIN.value or user.hospital_id != hospital_id:
            raise HTTPException(403, "Only the Super Admin or this hospital's administrator can edit it")
    clash = db.query(Hospital.id).filter(func.lower(Hospital.name) == body.name.strip().lower(), Hospital.id != hospital_id).first()
    if clash:
        raise HTTPException(409, "Another hospital already uses this name")
    data = body.model_dump(exclude={"code"})
    if not is_super(user):
        data.pop("is_active", None)      # only Super Admin may (de)activate
    if is_super(user) and body.code and body.code.strip().upper() != h.code:
        if db.query(Hospital.id).filter(Hospital.code == body.code.strip().upper(), Hospital.id != hospital_id).first():
            raise HTTPException(409, "Hospital code already in use")
        h.code = body.code.strip().upper()
    for k, v in data.items():
        setattr(h, k, v)
    log_action(db, user, "HOSPITAL_UPDATED", "hospital", h.id, f"Updated hospital {h.name}", hospital_id=h.id)
    db.commit()
    return h
