from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from ..config import get_settings
from ..database import get_db
from ..deps import get_current_user, is_super, require_roles, scope_hospitals
from ..models import AuditLog, Hospital, Role, User
from ..schemas import SettingsUpdate, UserCreate, UserUpdate
from ..services.analysis import get_context
from ..services.config_service import config_as_list, load_config, save_config
from ..routes.auth import user_out
from ..utils.audit import log_action
from ..utils.security import hash_password

router = APIRouter(tags=["Settings & Administration"])
settings = get_settings()


@router.get("/system/status", summary="System status, data freshness and disclaimers")
def system_status(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    ctx = get_context(db)
    return {
        "app": settings.app_name, "version": settings.app_version, "demo_mode": settings.demo_mode,
        "database": "PostgreSQL" if not settings.resolved_database_url.startswith("sqlite") else "SQLite (local)",
        "today": date.today().isoformat(),
        "data_through": ctx.series_end.isoformat() if ctx.series_end else None,
        "stale_days": ctx.stale_days,
        "hospitals": len(ctx.hospitals), "medicines": len(ctx.medicines), "series_modelled": len(ctx.predictions),
        "fallback_series": sum(1 for p in ctx.predictions.values() if p.forecast.is_fallback),
        "data_is_simulated": True,
        "disclaimer": ("All hospitals, inventories and consumption histories in this environment are SIMULATED for "
                       "demonstration. Forecasts are not clinically validated; all actions need human approval."),
    }


@router.get("/settings", summary="System parameters used by the AI engines")
def get_config(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {"items": config_as_list(load_config(db)), "editable": is_super(user)}


@router.put("/settings", summary="Update system parameters (Super Admin)")
def update_config(body: SettingsUpdate, user: User = Depends(require_roles(Role.SUPER_ADMIN)), db: Session = Depends(get_db)):
    try:
        cfg = save_config(db, body.values)
    except ValueError as exc:
        db.rollback()
        raise HTTPException(422, str(exc)) from exc
    log_action(db, user, "SETTINGS_UPDATED", "settings", "", "Updated system parameters: " + ", ".join(body.values))
    db.commit()
    return {"items": config_as_list(cfg), "editable": True}


# ------------------------------------------------------------------- users ---
@router.get("/users", summary="List users (Super Admin)")
def list_users(user: User = Depends(require_roles(Role.SUPER_ADMIN)), db: Session = Depends(get_db)):
    return [user_out(u) for u in db.query(User).order_by(User.id).all()]


@router.post("/users", status_code=201, summary="Create a user (Super Admin)")
def create_user(body: UserCreate, user: User = Depends(require_roles(Role.SUPER_ADMIN)), db: Session = Depends(get_db)):
    if db.query(User.id).filter(User.email == body.email).first():
        raise HTTPException(409, "A user with this email already exists")
    if body.role != Role.SUPER_ADMIN.value and db.get(Hospital, body.hospital_id) is None:
        raise HTTPException(404, "Hospital not found")
    u = User(email=body.email, full_name=body.full_name, password_hash=hash_password(body.password), role=body.role,
             hospital_id=None if body.role == Role.SUPER_ADMIN.value else body.hospital_id)
    db.add(u)
    db.flush()
    log_action(db, user, "USER_CREATED", "user", u.id, f"Created user {u.email} ({u.role})")
    db.commit()
    return user_out(u)


@router.patch("/users/{user_id}", summary="Update a user (Super Admin)")
def update_user(user_id: int, body: UserUpdate, admin: User = Depends(require_roles(Role.SUPER_ADMIN)), db: Session = Depends(get_db)):
    u = db.get(User, user_id)
    if u is None:
        raise HTTPException(404, "User not found")
    data = body.model_dump(exclude_unset=True)
    if u.id == admin.id and (data.get("is_active") is False or (data.get("role") and data["role"] != u.role)):
        raise HTTPException(422, "You cannot deactivate or demote your own account")
    if "password" in data:
        u.password_hash = hash_password(data.pop("password"))
    if "hospital_id" in data and data["hospital_id"] is not None and db.get(Hospital, data["hospital_id"]) is None:
        raise HTTPException(404, "Hospital not found")
    for k, v in data.items():
        setattr(u, k, v)
    if u.role != Role.SUPER_ADMIN.value and not u.hospital_id:
        raise HTTPException(422, "Hospital users must be assigned to a hospital")
    log_action(db, admin, "USER_UPDATED", "user", u.id, f"Updated user {u.email}")
    db.commit()
    return user_out(u)


# --------------------------------------------------------------- audit log ---
@router.get("/audit-logs", summary="Audit trail of user actions")
def audit_logs(limit: int = Query(100, ge=1, le=500), offset: int = Query(0, ge=0), action: str | None = None,
               user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.role == Role.INVENTORY_MANAGER.value:
        raise HTTPException(403, "Audit logs are available to administrators")
    q = db.query(AuditLog)
    scope = scope_hospitals(user)
    if scope is not None:
        q = q.filter(AuditLog.hospital_id.in_(scope))
    if action:
        q = q.filter(AuditLog.action == action)
    total = q.count()
    rows = q.order_by(AuditLog.created_at.desc(), AuditLog.id.desc()).offset(offset).limit(limit).all()
    return {"total": total, "items": [{"id": a.id, "created_at": a.created_at, "user": a.user_email, "action": a.action,
                                       "summary": a.summary, "entity": f"{a.entity_type} {a.entity_id}".strip()} for a in rows]}


@router.post("/system/reseed", summary="Reset to freshly generated SIMULATED demo data (Super Admin, demo mode only)")
def reseed(user: User = Depends(require_roles(Role.SUPER_ADMIN)), db: Session = Depends(get_db)):
    if not settings.demo_mode:
        raise HTTPException(403, "Re-seeding is disabled outside demo mode")
    from ..seed import reset_and_seed   # local import: seed pulls in the whole service layer
    summary = reset_and_seed(db)
    return {"ok": True, **summary}
