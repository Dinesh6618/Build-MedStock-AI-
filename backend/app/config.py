"""Application configuration (environment driven)."""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BASE_DIR = Path(__file__).resolve().parent.parent  # backend/
DEMO_PASSWORD = "MedStock@2026"  # shared password of the clearly-labelled demo accounts


class Settings(BaseSettings):
    app_name: str = "MedStock AI"
    app_version: str = "1.0.0"

    # Database: SQLite by default (zero setup). For PostgreSQL use e.g.
    #   postgresql+psycopg://medstock:medstock@localhost:5432/medstock
    database_url: str = "sqlite:///./medstock.db"

    # Auth
    secret_key: str = "dev-only-secret-change-me-before-any-real-deployment"
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 480

    # CORS (comma separated): the local dev server and the deployed website.
    # The CORS_ORIGINS environment variable, when set, replaces this list.
    cors_origins: str = "http://localhost:5173,http://127.0.0.1:5173,https://medstock-ai-beta.vercel.app"

    # Demo behaviour
    demo_mode: bool = True          # shows demo credentials on the login page
    auto_seed: bool = True          # seed simulated data on first start (empty DB)
    run_migrations_on_start: bool = True

    model_config = SettingsConfigDict(env_file=str(BASE_DIR / ".env"), extra="ignore")

    @property
    def resolved_database_url(self) -> str:
        url = self.database_url
        # Resolve relative SQLite paths against backend/ so the DB location
        # does not depend on the directory uvicorn is launched from.
        if url.startswith("sqlite:///") and not url.startswith("sqlite:////") and ":memory:" not in url:
            rel = url[len("sqlite:///"):]
            if not Path(rel).is_absolute() and not (len(rel) > 1 and rel[1] == ":"):
                return "sqlite:///" + (BASE_DIR / rel).resolve().as_posix()
        return url

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
