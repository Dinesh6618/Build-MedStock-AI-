from __future__ import annotations

import time
from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session

from ..config import DEMO_PASSWORD, get_settings
from ..database import get_db
from ..deps import get_current_user
from ..models import Role, User, utcnow
from ..schemas import LoginRequest, PasswordChange, TokenResponse, UserOut
from ..utils.audit import log_action
from ..utils.security import create_access_token, hash_password, verify_password

router = APIRouter(prefix="/auth", tags=["Authentication"])
settings = get_settings()

_failures: dict[str, list[float]] = defaultdict(list)
MAX_ATTEMPTS, WINDOW_SECONDS = 8, 300


def user_out(user: User) -> UserOut:
    out = UserOut.model_validate(user)
    out.hospital_name = user.hospital.name if user.hospital else None
    return out


def _authenticate(db: Session, email: str, password: str) -> User:
    email = email.strip().lower()
    now = time.time()
    _failures[email] = [t for t in _failures[email] if now - t < WINDOW_SECONDS]
    if len(_failures[email]) >= MAX_ATTEMPTS:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Too many failed attempts. Try again in a few minutes.")
    user = db.query(User).filter(User.email == email).first()
    if user is None or not user.is_active or not verify_password(password, user.password_hash):
        _failures[email].append(now)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect email or password")
    _failures.pop(email, None)
    user.last_login_at = utcnow()
    log_action(db, user, "LOGIN", "user", user.id, f"{user.email} signed in")
    db.commit()
    return user


@router.post("/login", response_model=TokenResponse, summary="Sign in with email and password")
def login(body: LoginRequest, db: Session = Depends(get_db)):
    user = _authenticate(db, body.email, body.password)
    token, expires = create_access_token(user.id, user.role)
    return TokenResponse(access_token=token, expires_in=expires, user=user_out(user))


@router.post("/token", include_in_schema=True, summary="OAuth2 password flow (used by Swagger 'Authorize')")
def token(form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = _authenticate(db, form.username, form.password)
    access, _ = create_access_token(user.id, user.role)
    return {"access_token": access, "token_type": "bearer"}


@router.get("/me", response_model=UserOut)
def me(user: User = Depends(get_current_user)):
    return user_out(user)


@router.post("/change-password")
def change_password(body: PasswordChange, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    if user.is_demo and settings.demo_mode:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Demo accounts cannot change their password")
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, "Current password is incorrect")
    user.password_hash = hash_password(body.new_password)
    log_action(db, user, "PASSWORD_CHANGED", "user", user.id, "Password changed")
    db.commit()
    return {"ok": True}


@router.get("/demo-accounts", summary="Demo credentials (only when DEMO_MODE=true)")
def demo_accounts(db: Session = Depends(get_db)):
    if not settings.demo_mode:
        return {"demo_mode": False, "accounts": []}
    users = db.query(User).filter(User.is_demo.is_(True), User.is_active.is_(True)).order_by(User.id).all()
    order = {Role.SUPER_ADMIN.value: 0, Role.HOSPITAL_ADMIN.value: 1, Role.INVENTORY_MANAGER.value: 2}
    users.sort(key=lambda u: (order.get(u.role, 9), u.id))
    return {"demo_mode": True, "accounts": [
        {"role": u.role, "email": u.email, "password": DEMO_PASSWORD, "name": u.full_name,
         "hospital": u.hospital.name if u.hospital else "All hospitals (network-wide)"} for u in users]}

