"""
V3 — Dispositivos con nombre: un token permanente por dispositivo.

Contrato verificado aquí:
- La emisión devuelve el token en claro UNA vez; en la base de datos
  solo vive su SHA-256, y ni el token ni el hash aparecen jamás en la
  lista de dispositivos.
- Loopback es el anfitrión: no necesita token y es el ÚNICO origen
  que puede emitir, listar y revocar.
- Desde la LAN, un token de dispositivo válido abre la API y sella su
  último uso; sin token → 401, revocado o desconocido → 401 con el
  formato de error unificado.
- La gestión desde la LAN da 403 aunque se presente un token válido:
  un dispositivo no puede crear ni revocar credenciales.
- `X-Forwarded-For` no convierte a un cliente de LAN en loopback: el
  backend se sirve directo y la clasificación usa la dirección real
  de la conexión.
"""
import hashlib
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

import backend.app.main as main_module
from backend.app.core import network_security as ns
from backend.app.core.settings import settings
from backend.app.main import app
from backend.app.models.device_token import DeviceToken
from backend.app.services import device_tokens as service

LAN_ADDRESS = ("192.168.99.20", 40000)
LOOPBACK_ADDRESS = ("127.0.0.1", 40001)


@pytest.fixture(name="api")
def api_fixture(db: Session, monkeypatch):
    """Loopback and LAN test clients over the same isolated test DB.

    Pins the local configuration (no master token, no network mode)
    and a generous rate limiter, so the device contract is what the
    assertions measure — the same isolation the network-mode suite
    uses for its own fixture.
    """
    from backend.app.core.database import get_db

    monkeypatch.setattr(settings, "host", "127.0.0.1")
    monkeypatch.setattr(settings, "allow_network_access", False)
    monkeypatch.setattr(settings, "api_token", "")
    monkeypatch.setattr(
        main_module, "_rate_limiter", ns.RateLimiter(max_requests=1000, window_seconds=60)
    )

    def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    loopback = TestClient(app, client=LOOPBACK_ADDRESS)
    lan = TestClient(app, client=LAN_ADDRESS)
    yield loopback, lan
    app.dependency_overrides.clear()


def _issue(loopback: TestClient, name: str = "iPad de Clara") -> dict:
    response = loopback.post("/api/v1/devices", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()


# ---------------------------------------------------------------------------
# Emisión: el token en claro vive una sola vez
# ---------------------------------------------------------------------------

def test_creation_returns_the_plain_token_once_with_the_recognisable_prefix(api):
    loopback, _ = api
    created = _issue(loopback)
    assert created["token"].startswith(service.TOKEN_PREFIX)
    # 256 bits base64url tras el prefijo: nunca un secreto corto.
    assert len(created["token"]) > len(service.TOKEN_PREFIX) + 40
    assert created["name"] == "iPad de Clara"
    assert created["revoked_at"] is None
    assert created["last_used_at"] is None


def test_only_the_hash_is_stored(api, db: Session):
    loopback, _ = api
    created = _issue(loopback)
    row = db.scalars(select(DeviceToken)).one()
    expected = hashlib.sha256(created["token"].encode("utf-8")).hexdigest()
    assert row.token_hash == expected
    assert row.token_hash != created["token"]
    # El token en claro no aparece en NINGÚN campo persistido.
    for value in (row.name, row.token_hash, str(row.id)):
        assert created["token"] not in value


def test_listing_never_exposes_token_or_hash(api):
    loopback, _ = api
    created = _issue(loopback)
    row_hash = hashlib.sha256(created["token"].encode("utf-8")).hexdigest()

    response = loopback.get("/api/v1/devices")
    assert response.status_code == 200
    assert created["token"] not in response.text
    assert row_hash not in response.text
    (device,) = response.json()
    assert set(device) == {"id", "name", "created_at", "last_used_at", "revoked_at"}


def test_duplicate_active_name_conflicts_but_a_revoked_name_is_free(api):
    loopback, _ = api
    created = _issue(loopback, "Tablet del salón")

    conflict = loopback.post("/api/v1/devices", json={"name": "Tablet del salón"})
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["error"]["code"] == "DEVICE_NAME_TAKEN"

    assert loopback.delete(f"/api/v1/devices/{created['id']}").status_code == 200
    reissued = loopback.post("/api/v1/devices", json={"name": "Tablet del salón"})
    assert reissued.status_code == 201
    assert reissued.json()["token"] != created["token"]


def test_blank_name_is_rejected(api):
    loopback, _ = api
    response = loopback.post("/api/v1/devices", json={"name": "   "})
    assert response.status_code == 400
    assert response.json()["detail"]["error"]["code"] == "DEVICE_NAME_INVALID"


def test_revoking_a_missing_device_is_404(api):
    loopback, _ = api
    response = loopback.delete(f"/api/v1/devices/{uuid.uuid4()}")
    assert response.status_code == 404
    assert response.json()["detail"]["error"]["code"] == "DEVICE_NOT_FOUND"


# ---------------------------------------------------------------------------
# El bucle local es el anfitrión
# ---------------------------------------------------------------------------

def test_loopback_needs_no_token(api):
    loopback, _ = api
    assert loopback.get("/api/v1/resources").status_code == 200
    assert loopback.get("/api/v1/devices").status_code == 200


# ---------------------------------------------------------------------------
# Desde la LAN: el token de dispositivo es la credencial
# ---------------------------------------------------------------------------

def test_lan_without_a_token_gets_401(api):
    _, lan = api
    response = lan.get("/api/v1/resources")
    assert response.status_code == 401
    assert "Bearer" in response.headers.get("www-authenticate", "")


def test_lan_with_a_valid_device_token_passes_and_stamps_last_use(api):
    loopback, lan = api
    created = _issue(loopback)
    headers = {"Authorization": f"Bearer {created['token']}"}

    assert lan.get("/api/v1/resources", headers=headers).status_code == 200

    (device,) = loopback.get("/api/v1/devices").json()
    assert device["last_used_at"] is not None


def test_lan_with_a_revoked_token_gets_401_unified(api):
    loopback, lan = api
    created = _issue(loopback)
    headers = {"Authorization": f"Bearer {created['token']}"}
    assert lan.get("/api/v1/resources", headers=headers).status_code == 200
    (device,) = loopback.get("/api/v1/devices").json()
    stamped = device["last_used_at"]
    assert stamped is not None

    revoked = loopback.delete(f"/api/v1/devices/{created['id']}")
    assert revoked.status_code == 200
    assert revoked.json()["revoked_at"] is not None

    response = lan.get("/api/v1/resources", headers=headers)
    assert response.status_code == 401
    assert response.json()["detail"]["error"]["code"] == "DEVICE_TOKEN_REVOKED"

    # Una petición denegada no sella uso: el sello vive tras los fallos.
    (device,) = loopback.get("/api/v1/devices").json()
    assert device["last_used_at"] == stamped


def test_lan_with_an_unknown_device_token_gets_401_unified(api):
    _, lan = api
    forged = service.TOKEN_PREFIX + "x" * 43
    response = lan.get(
        "/api/v1/resources", headers={"Authorization": f"Bearer {forged}"}
    )
    assert response.status_code == 401
    assert response.json()["detail"]["error"]["code"] == "DEVICE_TOKEN_INVALID"


def test_lan_with_a_non_device_wrong_token_keeps_the_established_403(api):
    """El camino del token maestro no cambia: un Bearer ajeno sigue en 403."""
    _, lan = api
    response = lan.get(
        "/api/v1/resources", headers={"Authorization": "Bearer cualquier-cosa"}
    )
    assert response.status_code == 403


# ---------------------------------------------------------------------------
# La gestión es solo del anfitrión, también con credencial válida
# ---------------------------------------------------------------------------

def test_management_from_the_lan_is_403_even_with_a_valid_token(api):
    loopback, lan = api
    created = _issue(loopback)
    headers = {"Authorization": f"Bearer {created['token']}"}

    for response in (
        lan.post("/api/v1/devices", json={"name": "Intruso"}, headers=headers),
        lan.get("/api/v1/devices", headers=headers),
        lan.delete(f"/api/v1/devices/{created['id']}", headers=headers),
    ):
        assert response.status_code == 403, response.text
        assert (
            response.json()["detail"]["error"]["code"]
            == "DEVICE_MANAGEMENT_LOCAL_ONLY"
        )

    # Y el dispositivo sigue activo: la revocación intentada no cuajó.
    (device,) = loopback.get("/api/v1/devices").json()
    assert device["revoked_at"] is None


def test_forwarded_for_does_not_turn_the_lan_into_loopback(api):
    loopback, lan = api
    created = _issue(loopback)
    spoof = {"X-Forwarded-For": "127.0.0.1"}

    # Sin credencial, la cabecera falsificada no abre la API.
    assert lan.get("/api/v1/resources", headers=spoof).status_code == 401

    # Con credencial válida, la gestión sigue rechazada: la dirección
    # que cuenta es la de la conexión, no la que el cliente declara.
    headers = {**spoof, "Authorization": f"Bearer {created['token']}"}
    assert lan.get("/api/v1/devices", headers=headers).status_code == 403


# ---------------------------------------------------------------------------
# Servicio: el veredicto que consume el guard
# ---------------------------------------------------------------------------

def test_service_check_stamps_use_and_distinguishes_failure(db: Session):
    row, plain = service.create_device_token(db, "Portátil de Miguel")
    found, failure = service.check_device_token(db, plain)
    assert failure is None
    assert found is not None and found.id == row.id
    assert found.last_used_at is not None

    _, failure = service.check_device_token(db, service.TOKEN_PREFIX + "y" * 43)
    assert failure == "DEVICE_TOKEN_INVALID"

    service.revoke_device_token(db, row.id)
    _, failure = service.check_device_token(db, plain)
    assert failure == "DEVICE_TOKEN_REVOKED"


def test_generated_tokens_are_unique_and_prefixed():
    tokens = {service.generate_device_token() for _ in range(50)}
    assert len(tokens) == 50
    assert all(t.startswith(service.TOKEN_PREFIX) for t in tokens)
    assert all(service.is_device_token(t) for t in tokens)
    assert not service.is_device_token("token-secreto-de-prueba")
    assert not service.is_device_token(None)


# ---------------------------------------------------------------------------
# Migración: la tabla nace también por la cadena de Alembic
# ---------------------------------------------------------------------------

def test_migration_creates_device_tokens_with_the_partial_unique_index(tmp_path):
    import os
    import sqlite3
    import subprocess
    import sys

    database_url = f"sqlite:///{tmp_path / 'devices.db'}"
    env = os.environ.copy()
    env["DATABASE_URL"] = database_url
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "backend/alembic.ini", "upgrade", "head"],
        env=env,
        capture_output=True,
        text=True,
        cwd=os.getcwd(),
    )
    assert result.returncode == 0, f"Alembic upgrade head failed: {result.stderr}"

    connection = sqlite3.connect(tmp_path / "devices.db")
    try:
        tables = {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        assert "device_tokens" in tables
        index_sql = {
            row[0]: (row[1] or "")
            for row in connection.execute(
                "SELECT name, sql FROM sqlite_master WHERE type = 'index' "
                "AND tbl_name = 'device_tokens'"
            )
        }
        assert "ix_device_tokens_token_hash" in index_sql
        assert "uq_device_tokens_active_name" in index_sql
        assert "revoked_at IS NULL" in index_sql["uq_device_tokens_active_name"]
    finally:
        connection.close()

    # Y el downgrade la retira sin romper la cadena.
    result = subprocess.run(
        [
            sys.executable, "-m", "alembic", "-c", "backend/alembic.ini",
            "downgrade", "b9dd57761a1b",
        ],
        env=env,
        capture_output=True,
        text=True,
        cwd=os.getcwd(),
    )
    assert result.returncode == 0, f"Alembic downgrade failed: {result.stderr}"
    connection = sqlite3.connect(tmp_path / "devices.db")
    try:
        tables = {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            )
        }
        assert "device_tokens" not in tables
    finally:
        connection.close()
