"""V2a «Ver la magia»: historial de pasadas, escaneo manual e
importación de sueltos sobre la biblioteca vigilada (V1).

Decisiones que se pinean aquí:
- TODA pasada (automática, manual o de importación) pasa por el
  mismo `run_scan` del vigilante y queda registrada en un historial
  en memoria acotado (20, recientes primero) con su origen.
- «Ya conocidos» = discovered − created − updated, derivado en la
  API: re-escanear o re-importar lo ya catalogado lo cuenta, nunca
  lo duplica.
- La importación aterriza bajo `<raíz>/<folder>/` y en ningún otro
  sitio: folder de un solo segmento, ficheros por su basename,
  colisiones sin sobrescribir (sufijo numérico) y límites de subida
  del patrón del repo (2 GB/fichero, 10 GB/lote). El destino se
  reclama atómicamente (creación exclusiva al elegir el nombre),
  así que dos importaciones simultáneas del mismo nombre nunca
  comparten destino ni se pisan.
- Los orígenes del webview de Tauri están en el CORS por defecto.
"""
import threading
from pathlib import Path

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.api.library import _claim_destination, _validate_segment
from backend.app.core.settings import settings
from backend.app.models.resource import Course, MediaAsset
from backend.app.services.library_watcher import (
    HISTORY_LIMIT,
    LibraryWatcher,
)


def _set_root(monkeypatch, root: Path) -> None:
    monkeypatch.setattr(settings, "library_root", str(root))


def _make_course(root: Path, name: str = "Curso Suelto") -> Path:
    course_dir = root / name
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    return course_dir


def _counts(check: Session):
    return (
        len(check.scalars(select(Course)).all()),
        len(check.scalars(select(MediaAsset)).all()),
    )


# ---------------------------------------------------------------------------
# Historial: mismo camino de ejecución, registro con origen
# ---------------------------------------------------------------------------

def test_history_records_every_origin_newest_first(
    tmp_path: Path, monkeypatch, isolated_background_sessions
):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)
    watcher = LibraryWatcher(
        root=root, session_factory=isolated_background_sessions, debounce_seconds=0.2
    )

    assert watcher.run_scan() is not None  # watcher (defecto)
    assert watcher.run_scan(origin="manual") is not None
    assert watcher.run_scan(origin="import") is not None

    history = watcher.history
    assert [record.origin for record in history] == ["import", "manual", "watcher"]
    assert all(record.result is not None for record in history)
    assert all(record.error is None for record in history)
    assert watcher.last_origin == "import"


def test_history_is_bounded_and_drops_the_oldest(
    tmp_path: Path, monkeypatch, isolated_background_sessions
):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)
    watcher = LibraryWatcher(
        root=root, session_factory=isolated_background_sessions, debounce_seconds=0.2
    )

    for _ in range(HISTORY_LIMIT + 5):
        assert watcher.run_scan() is not None

    history = watcher.history
    assert len(history) == HISTORY_LIMIT
    stamps = [record.scanned_at for record in history]
    assert stamps == sorted(stamps, reverse=True)


def test_history_records_a_failed_pass_with_its_error(
    tmp_path: Path, monkeypatch
):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)

    def broken_factory():
        raise RuntimeError("fábrica rota de prueba")

    watcher = LibraryWatcher(root=root, session_factory=broken_factory)
    assert watcher.run_scan(origin="manual") is None

    (record,) = watcher.history
    assert record.origin == "manual"
    assert record.result is None
    assert record.error == "fábrica rota de prueba"


# ---------------------------------------------------------------------------
# Escaneo manual: POST /api/v1/library/scan + GET /scans + status
# ---------------------------------------------------------------------------

def test_manual_scan_endpoint_records_and_returns_summary(
    client, tmp_path: Path, monkeypatch
):
    root = tmp_path / "library"
    root.mkdir()
    _make_course(root)
    _set_root(monkeypatch, root)

    response = client.post("/api/v1/library/scan")
    assert response.status_code == 200
    summary = response.json()
    assert summary["discovered"] == 1
    assert summary["created"] == 1
    assert summary["updated"] == 0
    assert summary["already_known"] == 0
    assert summary["errors"] == []

    scans = client.get("/api/v1/library/scans")
    assert scans.status_code == 200
    latest = scans.json()[0]
    assert latest["origin"] == "manual"
    assert latest["scan"]["created"] == 1
    assert latest["error"] is None
    assert latest["scanned_at"]

    status_data = client.get("/api/v1/library/status").json()
    assert status_data["last_scan"]["origin"] == "manual"
    assert status_data["last_scan"]["created"] == 1

    # Re-escanear lo mismo: nada se crea; lo descubierto ya se conocía.
    second = client.post("/api/v1/library/scan").json()
    assert second["created"] == 0
    assert second["already_known"] == 1


# ---------------------------------------------------------------------------
# Importar sueltos: POST /api/v1/library/import
# ---------------------------------------------------------------------------

def test_import_lands_and_catalogs(
    client, tmp_path: Path, monkeypatch, isolated_background_sessions
):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)

    response = client.post(
        "/api/v1/library/import",
        files=[("files", ("01 intro.mp4", b"fake video", "video/mp4"))],
        data={"folder": "Suelto"},
    )
    assert response.status_code == 201
    payload = response.json()
    assert payload["folder"] == "Suelto"
    assert payload["landed"] == ["01 intro.mp4"]
    assert payload["scan"]["created"] == 1
    assert payload["scan"]["errors"] == []
    assert payload["scan_error"] is None

    landed_file = root / "Suelto" / "01 intro.mp4"
    assert landed_file.read_bytes() == b"fake video"

    check = isolated_background_sessions()
    try:
        assert _counts(check) == (1, 1)
        asset = check.scalars(select(MediaAsset)).first()
        assert asset is not None
        assert asset.file_path == str(Path("Suelto") / "01 intro.mp4")
    finally:
        check.close()

    latest = client.get("/api/v1/library/scans").json()[0]
    assert latest["origin"] == "import"
    assert latest["scan"]["created"] == 1


def test_reimport_counts_already_known_without_duplicates(
    client, tmp_path: Path, monkeypatch, isolated_background_sessions
):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)
    upload = [("files", ("01 intro.mp4", b"fake video", "video/mp4"))]

    first = client.post("/api/v1/library/import", files=upload, data={"folder": "Suelto"})
    assert first.status_code == 201

    second = client.post(
        "/api/v1/library/import", files=upload, data={"folder": "Suelto"}
    )
    assert second.status_code == 201
    payload = second.json()
    # El nombre ya existía en disco: aterriza con sufijo, sin sobrescribir.
    assert payload["landed"] == ["01 intro (2).mp4"]
    # La pasada no crea ningún recurso: lo descubierto ya se conocía.
    assert payload["scan"]["created"] == 0
    assert payload["scan"]["already_known"] > 0

    check = isolated_background_sessions()
    try:
        courses, _ = _counts(check)
        assert courses == 1
        stored = [a.file_path for a in check.scalars(select(MediaAsset)).all()]
        assert len(stored) == len(set(stored)), "ninguna ruta guardada dos veces"
    finally:
        check.close()


def test_import_collision_keeps_both_contents(
    client, tmp_path: Path, monkeypatch
):
    root = tmp_path / "library"
    target = root / "Suelto"
    target.mkdir(parents=True)
    (target / "tema.mp4").write_bytes(b"contenido original")
    _set_root(monkeypatch, root)

    response = client.post(
        "/api/v1/library/import",
        files=[("files", ("tema.mp4", b"contenido nuevo", "video/mp4"))],
        data={"folder": "Suelto"},
    )
    assert response.status_code == 201
    assert response.json()["landed"] == ["tema (2).mp4"]
    assert (target / "tema.mp4").read_bytes() == b"contenido original"
    assert (target / "tema (2).mp4").read_bytes() == b"contenido nuevo"


def test_claim_destination_is_atomic_under_concurrency(tmp_path: Path):
    """Reclamar un destino es atómico: la carrera check-then-write no existe.

    El reclamo crea el fichero con creación exclusiva ("xb") en el
    mismo gesto que elige el nombre, así que N reclamos simultáneos
    del mismo nombre producen N destinos distintos (el nombre y sus
    sufijos) y los N contenidos sobreviven — ningún reclamo puede
    recibir un destino que otro ya tiene en la mano.
    """
    directory = tmp_path / "Suelto"
    directory.mkdir()
    payloads = [f"contenido {i}".encode() for i in range(8)]
    claimed: list[tuple[Path, bytes]] = []
    barrier = threading.Barrier(len(payloads))

    def claim_and_write(payload: bytes) -> None:
        barrier.wait()
        dest, handle = _claim_destination(directory, "tema.mp4")
        with handle:
            handle.write(payload)
        claimed.append((dest, payload))

    threads = [
        threading.Thread(target=claim_and_write, args=(payload,))
        for payload in payloads
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert len({dest for dest, _ in claimed}) == len(payloads)
    assert sorted(dest.name for dest, _ in claimed) == sorted(
        ["tema.mp4"] + [f"tema ({i}).mp4" for i in range(2, len(payloads) + 1)]
    )
    for dest, payload in claimed:
        assert dest.read_bytes() == payload


def test_import_rejects_traversal_folders(client, tmp_path: Path, monkeypatch):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)
    upload = [("files", ("01 intro.mp4", b"fake video", "video/mp4"))]

    for folder in ("../escape", "..", ".", "a/b", "a\\b", "   "):
        response = client.post(
            "/api/v1/library/import", files=upload, data={"folder": folder}
        )
        assert response.status_code == 400, folder
    # Nada aterrizó ni dentro ni fuera de la raíz.
    assert not (tmp_path / "escape").exists()
    assert list(root.iterdir()) == []


def test_import_filename_traversal_lands_inside_as_basename(
    client, tmp_path: Path, monkeypatch
):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)

    response = client.post(
        "/api/v1/library/import",
        files=[("files", ("../../evil.mp4", b"fake video", "video/mp4"))],
        data={"folder": "Suelto"},
    )
    assert response.status_code == 201
    assert response.json()["landed"] == ["evil.mp4"]
    assert (root / "Suelto" / "evil.mp4").exists()
    assert not (root / "evil.mp4").exists()
    assert not (tmp_path / "evil.mp4").exists()


def test_import_rejects_unusable_file_name(client, tmp_path: Path, monkeypatch):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)

    response = client.post(
        "/api/v1/library/import",
        files=[("files", ("..", b"fake video", "video/mp4"))],
        data={"folder": "Suelto"},
    )
    assert response.status_code == 400
    assert list(root.iterdir()) == []


def test_validate_segment_rejects_control_characters():
    with pytest.raises(HTTPException) as excinfo:
        _validate_segment("mal\x01nombre", what="La carpeta")
    assert excinfo.value.status_code == 400
    with pytest.raises(HTTPException):
        _validate_segment("mal\x7fnombre", what="La carpeta")
    assert _validate_segment("  Nombre Bueno  ", what="La carpeta") == "Nombre Bueno"


# ---------------------------------------------------------------------------
# CORS: el webview de Tauri es un origen permitido por defecto
# ---------------------------------------------------------------------------

def test_cors_tauri_webview_origin_is_allowed(client):
    response = client.get(
        "/api/health", headers={"Origin": "https://tauri.localhost"}
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "https://tauri.localhost"


def test_cors_tauri_preflight_is_accepted(client):
    response = client.options(
        "/api/v1/library/status",
        headers={
            "Origin": "tauri://localhost",
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Content-Type",
        },
    )
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "tauri://localhost"
