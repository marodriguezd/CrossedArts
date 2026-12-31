"""V6a «Bandeja de entrada»: lo que los dispositivos envían espera
revisión en `<raíz>/_bandeja/<dispositivo>/` y solo entra en la
biblioteca cuando el anfitrión lo acepta.

Decisiones que se pinean aquí:
- La carpeta de destino la decide la CREDENCIAL presentada (el
  nombre del token de dispositivo, `anfitrion` en loopback,
  `principal` con el token maestro), nunca un campo del formulario.
- El escáner excluye `_bandeja` SOLO en la raíz: lo que espera
  revisión no se cataloga solo, y una carpeta con el mismo nombre
  más adentro es contenido ordinario.
- La gestión (listar, aceptar, descartar) es solo-loopback: desde
  la LAN da 403 aunque el token presentado sea válido, como la
  gestión de dispositivos.
- Aceptar mueve sin sobrescribir (reclamo atómico del nombre) y la
  pasada que lo cataloga es la del vigilante con origen `import`.
- El manifiesto por dispositivo (fichero, tamaño, cuándo) vive en
  su carpeta y el listado lo refleja.
"""
import json
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

import backend.app.main as main_module
from backend.app.core import network_security as ns
from backend.app.core.settings import settings
from backend.app.main import app
from backend.app.models.resource import Course, MediaAsset
from backend.app.services.scanner import ScannerManager

LAN_ADDRESS = ("192.168.99.20", 40000)
LOOPBACK_ADDRESS = ("127.0.0.1", 40001)
DEVICE_NAME = "iPad de Clara"


@pytest.fixture(name="hub")
def hub_fixture(db: Session, monkeypatch, tmp_path: Path):
    """Loopback and LAN clients over the test DB, with a tmp library root.

    Same isolation as the device-token suite: local configuration
    pinned (no master token, no network mode), generous rate limit,
    so what the assertions measure is the inbox contract.
    """
    from backend.app.core.database import get_db

    monkeypatch.setattr(settings, "host", "127.0.0.1")
    monkeypatch.setattr(settings, "allow_network_access", False)
    monkeypatch.setattr(settings, "api_token", "")
    monkeypatch.setattr(
        main_module, "_rate_limiter", ns.RateLimiter(max_requests=1000, window_seconds=60)
    )
    root = tmp_path / "library"
    root.mkdir()
    monkeypatch.setattr(settings, "library_root", str(root))

    def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    yield SimpleNamespace(
        loopback=TestClient(app, client=LOOPBACK_ADDRESS),
        lan=TestClient(app, client=LAN_ADDRESS),
        root=root,
        db=db,
    )
    app.dependency_overrides.clear()


def _issue_device(hub, name: str = DEVICE_NAME) -> str:
    response = hub.loopback.post("/api/v1/devices", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()["token"]


def _upload(client, token: str | None, files, **kwargs):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    return client.post("/api/v1/library/inbox", files=files, headers=headers, **kwargs)


def _video(name: str, content: bytes = b"fake video"):
    return ("files", (name, content, "video/mp4"))


def _counts(db: Session):
    return (
        len(db.scalars(select(Course)).all()),
        len(db.scalars(select(MediaAsset)).all()),
    )


# ---------------------------------------------------------------------------
# El escáner nunca cataloga la bandeja (y solo la bandeja de la raíz)
# ---------------------------------------------------------------------------

def test_scanner_excludes_only_the_root_inbox(hub):
    root = hub.root
    false_course = root / "_bandeja" / "iPad" / "Curso Pirata"
    false_course.mkdir(parents=True)
    (false_course / "01.mp4").write_bytes(b"fake video")
    real_course = root / "Curso Real"
    real_course.mkdir()
    (real_course / "01.mp4").write_bytes(b"fake video")
    # El mismo nombre más adentro NO es la bandeja: es contenido.
    nested = root / "Varios" / "_bandeja"
    nested.mkdir(parents=True)
    (nested / "01.mp4").write_bytes(b"fake video")

    result = ScannerManager(hub.db).scan_directory(str(root))

    assert result.errors == []
    assert result.created == 2
    titles = {course.title for course in hub.db.scalars(select(Course)).all()}
    assert titles == {"Curso Real", "_bandeja"}
    assert _counts(hub.db) == (2, 2)


def test_a_scan_after_upload_catalogues_nothing_from_the_inbox(hub):
    token = _issue_device(hub)
    response = _upload(hub.lan, token, [_video("tema.mp4")])
    assert response.status_code == 201, response.text

    scan = hub.loopback.post("/api/v1/library/scan")
    assert scan.status_code == 200, scan.text
    assert scan.json()["created"] == 0
    assert _counts(hub.db) == (0, 0)


# ---------------------------------------------------------------------------
# Subida: la credencial decide la carpeta
# ---------------------------------------------------------------------------

def test_upload_lands_under_the_token_device_name_not_the_form(hub):
    token = _issue_device(hub)
    response = _upload(
        hub.lan,
        token,
        [_video("tema.mp4", b"contenido del ipad")],
        data={"device": "evil", "folder": "evil"},
    )
    assert response.status_code == 201, response.text
    payload = response.json()
    assert payload["device"] == DEVICE_NAME
    assert payload["landed"] == ["tema.mp4"]

    landed = hub.root / "_bandeja" / DEVICE_NAME / "tema.mp4"
    assert landed.read_bytes() == b"contenido del ipad"
    assert not (hub.root / "_bandeja" / "evil").exists()

    manifest = json.loads(
        (hub.root / "_bandeja" / DEVICE_NAME / "manifest.json").read_text("utf-8")
    )
    entry = manifest["files"]["tema.mp4"]
    assert entry["size"] == len(b"contenido del ipad")
    assert entry["uploaded_at"]


def test_upload_from_loopback_is_anfitrion_and_master_token_is_principal(
    hub, monkeypatch
):
    response = _upload(hub.loopback, None, [_video("del-anfitrion.mp4")])
    assert response.status_code == 201, response.text
    assert response.json()["device"] == "anfitrion"
    assert (hub.root / "_bandeja" / "anfitrion" / "del-anfitrion.mp4").is_file()

    monkeypatch.setattr(settings, "api_token", "token-maestro-largo-y-secreto")
    response = _upload(
        hub.lan, "token-maestro-largo-y-secreto", [_video("del-maestro.mp4")]
    )
    assert response.status_code == 201, response.text
    assert response.json()["device"] == "principal"
    assert (hub.root / "_bandeja" / "principal" / "del-maestro.mp4").is_file()


def test_upload_from_lan_without_a_credential_lands_nothing(hub):
    response = _upload(hub.lan, None, [_video("tema.mp4")])
    assert response.status_code in (401, 403)
    assert not (hub.root / "_bandeja").exists()


def test_upload_collision_claims_a_suffix(hub):
    token = _issue_device(hub)
    first = _upload(hub.lan, token, [_video("tema.mp4", b"uno")])
    second = _upload(hub.lan, token, [_video("tema.mp4", b"dos")])
    assert first.json()["landed"] == ["tema.mp4"]
    assert second.json()["landed"] == ["tema (2).mp4"]
    device_dir = hub.root / "_bandeja" / DEVICE_NAME
    assert (device_dir / "tema.mp4").read_bytes() == b"uno"
    assert (device_dir / "tema (2).mp4").read_bytes() == b"dos"


def test_upload_batch_with_a_bad_name_writes_nothing(hub):
    token = _issue_device(hub)
    response = _upload(
        hub.lan, token, [_video("bueno.mp4"), ("files", ("..", b"x", "video/mp4"))]
    )
    assert response.status_code == 400
    device_dir = hub.root / "_bandeja" / DEVICE_NAME
    assert not device_dir.exists() or list(device_dir.iterdir()) == []


# ---------------------------------------------------------------------------
# Gestión: solo-loopback, listado con manifiesto
# ---------------------------------------------------------------------------

def test_management_from_lan_is_403_even_with_a_valid_token(hub):
    token = _issue_device(hub)
    assert _upload(hub.lan, token, [_video("tema.mp4")]).status_code == 201
    headers = {"Authorization": f"Bearer {token}"}

    listing = hub.lan.get("/api/v1/library/inbox", headers=headers)
    assert listing.status_code == 403
    assert listing.json()["detail"]["error"]["code"] == "DEVICE_MANAGEMENT_LOCAL_ONLY"

    accept = hub.lan.post(
        "/api/v1/library/inbox/accept",
        json={"device": DEVICE_NAME, "file": "tema.mp4", "folder": "Curso"},
        headers=headers,
    )
    assert accept.status_code == 403

    discard = hub.lan.request(
        "DELETE",
        f"/api/v1/library/inbox/{DEVICE_NAME}/tema.mp4",
        headers=headers,
    )
    assert discard.status_code == 403
    # Nada se movió ni se borró desde la LAN.
    assert (hub.root / "_bandeja" / DEVICE_NAME / "tema.mp4").is_file()


def test_listing_reports_device_file_size_and_moment(hub):
    token = _issue_device(hub)
    _upload(hub.lan, token, [_video("tema.mp4", b"12345"), _video("otro.mp4", b"xy")])

    response = hub.loopback.get("/api/v1/library/inbox")
    assert response.status_code == 200, response.text
    items = {(item["device"], item["file"]): item for item in response.json()}
    assert set(items) == {(DEVICE_NAME, "tema.mp4"), (DEVICE_NAME, "otro.mp4")}
    assert items[(DEVICE_NAME, "tema.mp4")]["size"] == 5
    assert items[(DEVICE_NAME, "otro.mp4")]["size"] == 2
    assert all(item["uploaded_at"] for item in items.values())
    # El manifiesto es el registro, no un pendiente más.
    assert all(item["file"] != "manifest.json" for item in items.values())


# ---------------------------------------------------------------------------
# Aceptar: mueve, cataloga y no sobrescribe
# ---------------------------------------------------------------------------

def test_accept_moves_the_file_and_the_pass_catalogues_it(hub):
    token = _issue_device(hub)
    _upload(hub.lan, token, [_video("01 intro.mp4")])

    response = hub.loopback.post(
        "/api/v1/library/inbox/accept",
        json={"device": DEVICE_NAME, "file": "01 intro.mp4", "folder": "Curso Aceptado"},
    )
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["landed_as"] == "01 intro.mp4"
    assert payload["scan"] is not None
    assert payload["scan"]["created"] == 1

    assert (hub.root / "Curso Aceptado" / "01 intro.mp4").is_file()
    assert not (hub.root / "_bandeja" / DEVICE_NAME / "01 intro.mp4").exists()
    assert hub.loopback.get("/api/v1/library/inbox").json() == []
    assert _counts(hub.db) == (1, 1)


def test_accept_never_overwrites_an_existing_library_file(hub):
    existing_dir = hub.root / "Curso"
    existing_dir.mkdir()
    (existing_dir / "01 intro.mp4").write_bytes(b"el original")
    token = _issue_device(hub)
    _upload(hub.lan, token, [_video("01 intro.mp4", b"el nuevo")])

    response = hub.loopback.post(
        "/api/v1/library/inbox/accept",
        json={"device": DEVICE_NAME, "file": "01 intro.mp4", "folder": "Curso"},
    )
    assert response.status_code == 200, response.text
    assert response.json()["landed_as"] == "01 intro (2).mp4"
    assert (existing_dir / "01 intro.mp4").read_bytes() == b"el original"
    assert (existing_dir / "01 intro (2).mp4").read_bytes() == b"el nuevo"


def test_accept_into_the_inbox_itself_is_rejected(hub):
    token = _issue_device(hub)
    _upload(hub.lan, token, [_video("tema.mp4")])
    response = hub.loopback.post(
        "/api/v1/library/inbox/accept",
        json={"device": DEVICE_NAME, "file": "tema.mp4", "folder": "_bandeja"},
    )
    assert response.status_code == 400
    assert (hub.root / "_bandeja" / DEVICE_NAME / "tema.mp4").is_file()


def test_accept_of_a_missing_item_is_404(hub):
    response = hub.loopback.post(
        "/api/v1/library/inbox/accept",
        json={"device": DEVICE_NAME, "file": "fantasma.mp4", "folder": "Curso"},
    )
    assert response.status_code == 404
    assert response.json()["detail"]["error"]["code"] == "INBOX_ITEM_NOT_FOUND"


# ---------------------------------------------------------------------------
# Descartar: solo la copia de la bandeja
# ---------------------------------------------------------------------------

def test_discard_deletes_only_the_inbox_copy(hub):
    token = _issue_device(hub)
    _upload(hub.lan, token, [_video("tema.mp4")])
    outside = hub.root / "Otros"
    outside.mkdir()
    (outside / "tema.mp4").write_bytes(b"el de la biblioteca")

    response = hub.loopback.request(
        "DELETE", f"/api/v1/library/inbox/{DEVICE_NAME}/tema.mp4"
    )
    assert response.status_code == 200, response.text
    assert response.json()["discarded"] is True
    assert not (hub.root / "_bandeja" / DEVICE_NAME / "tema.mp4").exists()
    assert (outside / "tema.mp4").read_bytes() == b"el de la biblioteca"
    assert hub.loopback.get("/api/v1/library/inbox").json() == []


def test_discard_of_a_missing_item_is_404(hub):
    response = hub.loopback.request(
        "DELETE", f"/api/v1/library/inbox/{DEVICE_NAME}/fantasma.mp4"
    )
    assert response.status_code == 404


# ---------------------------------------------------------------------------
# Traversal: ningún nombre sale de la bandeja ni de la raíz
# ---------------------------------------------------------------------------

def test_traversal_names_are_rejected_before_touching_anything(hub):
    token = _issue_device(hub)
    _upload(hub.lan, token, [_video("tema.mp4")])
    secret = hub.root.parent / "secret.txt"
    secret.write_text("fuera de la biblioteca")

    for payload in (
        {"device": "..", "file": "tema.mp4", "folder": "Curso"},
        {"device": DEVICE_NAME, "file": "../../secret.txt", "folder": "Curso"},
        {"device": DEVICE_NAME, "file": "tema.mp4", "folder": "../fuera"},
        {"device": DEVICE_NAME, "file": "tema.mp4", "folder": "a/b"},
    ):
        response = hub.loopback.post("/api/v1/library/inbox/accept", json=payload)
        assert response.status_code == 400, payload

    assert secret.read_text() == "fuera de la biblioteca"
    assert (hub.root / "_bandeja" / DEVICE_NAME / "tema.mp4").is_file()
    assert not (hub.root.parent / "fuera").exists()
    assert not (hub.root / "a").exists()
