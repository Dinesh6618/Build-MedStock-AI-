"""Authentication and role/hospital based authorisation dependencies."""
from __future__ import annotations

from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from sqlalchemy.orm import Session

from .database import get_db
from .models import Role, User
from .utils.security import decode_access_token

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/token")


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> User:
    unauthorized = HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired credentials",
                                 headers={"WWW-Authenticate": "Bearer"})
    payload = decode_access_token(token)
    if not payload or "sub" not in payload:
        raise unauthorized
    user = db.get(User, int(payload["sub"]))
    if user is None or not user.is_active:
        raise unauthorized
    return user


def require_roles(*roles: Role):
    allowed = {r.value for r in roles}

    def checker(user: User = Depends(get_current_user)) -> User:
        if user.role not in allowed:
            raise HTTPException(status.HTTP_403_FORBIDDEN,
                                f"Your role ({user.role.replace('_', ' ').title()}) is not permitted to do this")
        return user
    return checker


def is_super(user: User) -> bool:
    return user.role == Role.SUPER_ADMIN.value


def scope_hospitals(user: User) -> set[int] | None:
    """None = unrestricted (Super Admin); otherwise the set of hospital ids the user may see."""
    if is_super(user):
        return None
    return {user.hospital_id} if user.hospital_id else set()


def assert_hospital_access(user: User, hospital_id: int) -> None:
    scope = scope_hospitals(user)
    if scope is not None and hospital_id not in scope:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only access your own hospital's data")


def can_manage_inventory(user: User, hospital_id: int) -> bool:
    """Inventory writes: Super Admin anywhere; Hospital Admin / Inventory Manager at their own hospital."""
    return is_super(user) or (user.hospital_id == hospital_id)


def assert_inventory_write(user: User, hospital_id: int) -> None:
    if not can_manage_inventory(user, hospital_id):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "You can only modify your own hospital's inventory")


def can_approve(user: User, hospital_id: int) -> bool:
    """Approvals (transfers, purchase orders): Super Admin, or the Hospital Administrator of that hospital."""
    return is_super(user) or (user.role == Role.HOSPITAL_ADMIN.value and user.hospital_id == hospital_id)
