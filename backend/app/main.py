"""MedStock AI - FastAPI application entry point."""
from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import func

from .config import BASE_DIR, get_settings
from .database import Base, SessionLocal, engine
from .models import User
from .routes import api_router
from .services.inventory_service import InventoryError

settings = get_settings()
log = logging.getLogger("medstock")
logging.basicConfig(level=logging.INFO, format="%(levelname)s  %(name)s  %(message)s")


def run_migrations() -> None:
    """Apply Alembic migrations (falls back to create_all if migrations cannot run)."""
    try:
        from alembic import command
        from alembic.config import Config
        cfg = Config(str(BASE_DIR / "alembic.ini"))
        cfg.set_main_option("script_location", str(BASE_DIR / "alembic"))
        command.upgrade(cfg, "head")
        log.info("Database migrations applied")
    except Exception as exc:  # pragma: no cover - defensive fallback
        log.warning("Alembic migration failed (%s); creating tables directly", exc)
        Base.metadata.create_all(engine)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if settings.run_migrations_on_start:
        run_migrations()
    else:
        Base.metadata.create_all(engine)
    if settings.auto_seed:
        with SessionLocal() as db:
            if (db.query(func.count(User.id)).scalar() or 0) == 0:
                from .seed import seed
                log.info("Empty database - generating SIMULATED demo data (about 20-40 s on first run)...")
                summary = seed(db)
                log.info("Seed complete: %s", summary)
    yield


app = FastAPI(
    title="MedStock AI API",
    version=settings.app_version,
    description=(
        "AI-powered medicine supply intelligence: predictive stockout forecasting, FEFO expiry intelligence, "
        "smart hospital-to-hospital redistribution, procurement planning and an explainable decision assistant.\n\n"
        "**All demo data is SIMULATED. Predictions are not clinically validated and every redistribution or "
        "procurement action requires human approval.**\n\n"
        "Authorise with a demo account (see `/api/auth/demo-accounts`)."
    ),
    lifespan=lifespan,
    openapi_tags=[{"name": n} for n in ("Authentication", "Hospitals", "Medicine Inventory", "AI Intelligence",
                                         "Operations", "Settings & Administration")],
)

app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origin_list, allow_credentials=True,
                   allow_methods=["*"], allow_headers=["*"],
                   # Lets a frontend on another origin (e.g. Vercel) read the CSV download file name.
                   expose_headers=["Content-Disposition"])


@app.exception_handler(InventoryError)
async def inventory_error_handler(_request: Request, exc: InventoryError):
    return JSONResponse(status_code=exc.status, content={"detail": str(exc)})


@app.exception_handler(RequestValidationError)
async def validation_handler(_request: Request, exc: RequestValidationError):
    """Return validation problems as a readable one-line message plus the structured list."""
    errors = exc.errors()
    parts = []
    for e in errors[:4]:
        loc = ".".join(str(p) for p in e["loc"] if p not in ("body", "query", "path"))
        msg = str(e.get("msg", "invalid")).replace("Value error, ", "")
        parts.append(f"{loc}: {msg}" if loc else msg)
    return JSONResponse(status_code=422, content={"detail": "; ".join(parts) or "Invalid request",
                                                  "errors": [{"field": ".".join(str(p) for p in e["loc"]),
                                                              "message": e["msg"]} for e in errors]})


@app.exception_handler(Exception)
async def unhandled_handler(_request: Request, exc: Exception):  # pragma: no cover
    log.exception("Unhandled error: %s", exc)
    return JSONResponse(status_code=500, content={"detail": "Unexpected server error. Please try again."})


@app.get("/api/health", tags=["Settings & Administration"], summary="Liveness check")
def health():
    return {"status": "ok", "app": settings.app_name, "version": settings.app_version}


app.include_router(api_router)
