"""Database engine, session handling and the analysis-cache invalidation hook."""
from __future__ import annotations

import threading
from typing import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings

settings = get_settings()
DATABASE_URL = settings.resolved_database_url
IS_SQLITE = DATABASE_URL.startswith("sqlite")

_connect_args = {"check_same_thread": False} if IS_SQLITE else {}
engine: Engine = create_engine(DATABASE_URL, connect_args=_connect_args, pool_pre_ping=True)


if IS_SQLITE:
    @event.listens_for(engine, "connect")
    def _sqlite_pragmas(dbapi_conn, _record):  # pragma: no cover - trivial
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA foreign_keys=ON")
        cur.execute("PRAGMA journal_mode=WAL")
        cur.close()


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# --------------------------------------------------------------------------
# Data version: the AI engines cache their (comparatively expensive) analysis
# per data version. Any commit that touches a table the analysis depends on
# bumps the version, which invalidates the cache.
# --------------------------------------------------------------------------
_ANALYSIS_TABLES = {
    "hospitals", "medicines", "stock_policies", "inventory_batches",
    "consumption_records", "purchase_orders", "transfers", "transfer_allocations",
    "app_settings",
}
_version_lock = threading.Lock()
_data_version = 0


def current_data_version() -> int:
    return _data_version


def bump_data_version() -> None:
    global _data_version
    with _version_lock:
        _data_version += 1


@event.listens_for(Session, "after_flush")
def _track_changes(session: Session, _ctx) -> None:
    for obj in list(session.new) + list(session.dirty) + list(session.deleted):
        table = getattr(obj, "__tablename__", None)
        if table in _ANALYSIS_TABLES:
            session.info["analysis_dirty"] = True
            return


@event.listens_for(Session, "after_commit")
def _bump_on_commit(session: Session) -> None:
    if session.info.pop("analysis_dirty", False):
        bump_data_version()


@event.listens_for(Session, "after_rollback")
def _clear_on_rollback(session: Session) -> None:
    session.info.pop("analysis_dirty", None)
