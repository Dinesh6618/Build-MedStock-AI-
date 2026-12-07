"""Test fixtures: an isolated SQLite database seeded with the simulated demo data."""
import os
import tempfile
from pathlib import Path

_tmp = Path(tempfile.mkdtemp(prefix="medstock_test_")) / "test.db"
os.environ["DATABASE_URL"] = f"sqlite:///{_tmp.as_posix()}"
os.environ["AUTO_SEED"] = "true"
os.environ["DEMO_MODE"] = "true"

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402

PASSWORD = "MedStock@2026"


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:      # runs lifespan: migrations + seed
        yield c


def _login(client, email):
    r = client.post("/api/auth/login", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200, r.text
    return {"Authorization": "Bearer " + r.json()["access_token"]}


@pytest.fixture(scope="session")
def super_h(client):
    return _login(client, "superadmin@medstock.demo")


@pytest.fixture(scope="session")
def adyar_admin(client):
    return _login(client, "admin.adyar@medstock.demo")


@pytest.fixture(scope="session")
def adyar_mgr(client):
    return _login(client, "manager.adyar@medstock.demo")


@pytest.fixture(scope="session")
def tambaram_admin(client):
    return _login(client, "admin.tambaram@medstock.demo")


@pytest.fixture(scope="session")
def tambaram_mgr(client):
    return _login(client, "manager.tambaram@medstock.demo")
