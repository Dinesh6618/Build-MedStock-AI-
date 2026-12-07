"""Audit-log helper (every state-changing action is recorded)."""
from __future__ import annotations

import json
from datetime import datetime

from sqlalchemy.orm import Session

from ..models import AuditLog, User


def log_action(db: Session, user: User | None, action: str, entity_type: str = "", entity_id: str | int = "",
               summary: str = "", hospital_id: int | None = None, detail: dict | None = None,
               at: datetime | None = None) -> AuditLog:
    entry = AuditLog(
        user_id=user.id if user else None,
        user_email=user.email if user else "system",
        hospital_id=hospital_id if hospital_id is not None else (user.hospital_id if user else None),
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id),
        summary=summary[:300],
        detail=json.dumps(detail, default=str) if detail else "",
    )
    if at is not None:
        entry.created_at = at
    db.add(entry)
    return entry
