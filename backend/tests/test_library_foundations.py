"""V1 «Cimientos» de la visión: raíz única de biblioteca, rutas
relativas y carpeta vigilada que cataloga sola.

Decisiones que se pinean aquí:
- Lo que vive bajo la raíz se guarda RELATIVO a ella (decisión 10 del
  grill: mover la carpeta entera a otro anfitrión y que el catálogo
  siga resolviendo, sin duplicar al re-escanear).
- Lo de fuera de la raíz conserva su forma absoluta histórica.
- El vigilante (watchdog) cataloga lo que aterriza en la raíz sin
  llamada manual, con UNA pasada por ráfaga (debounce) y en su propia
  sesión; una pasada fallida no lo mata (la pasada es atómica, P2).
- `relativize_stored_paths` es mantenimiento MANUAL: reescribe a
  relativas las filas bajo la raíz sin perder ninguna.
- Una BD anterior a V1 (todo guardado en absoluto) re-escaneada con
  la raíz ya sobre la biblioteca NO duplica aunque el mantenimiento
  no se haya ejecutado: la búsqueda casa la forma guardada y la
  resuelta.
"""
import shutil
import time
import uuid
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.core.library_paths import (
    library_root,
    relativize_stored_paths,
    resolve_stored_path,
    store_path,
)
from backend.app.core.settings import CrossedArtsSettings, settings
from backend.app.models.resource import Book, Course, MediaAsset
from backend.app.services.library_watcher import LibraryWatcher, _CoalescingHandler
from backend.app.services.scanner import ScannerManager


class _CollectingBackgroundTasks:
    """Como en test_scan_batch: la extracción queda encolada, no ejecutada."""

    def __init__(self):
        self.tasks = []

    def add_task(self, func, *args, **kwargs):
        self.tasks.append((func, args, kwargs))


def _make_library(root: Path) -> Path:
    course_dir = root / "Courses" / "Curso Bueno"
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    (course_dir / "02 tema.mp4").write_bytes(b"fake video")
    book_dir = root / "Libros"
    book_dir.mkdir(parents=True)
    (book_dir / "libro.pdf").write_bytes(b"fake pdf")
    return root


def _make_course(root: Path, name: str = "Curso Vigilado") -> Path:
    course_dir = root / "Courses" / name
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    return course_dir


def _set_root(monkeypatch, root: Path) -> None:
    monkeypatch.setattr(settings, "library_root", str(root))


# ---------------------------------------------------------------------------
# Ajuste y helpers de rutas
# ---------------------------------------------------------------------------

def test_library_root_default_is_data_dir_library():
    fresh = CrossedArtsSettings()
    assert fresh.library_root == str(fresh.data_dir / "library")


def test_library_root_env_override(tmp_path: Path, monkeypatch):
    custom = tmp_path / "mi-biblioteca"
    monkeypatch.setenv("LIBRARY_ROOT", str(custom))
    fresh = CrossedArtsSettings()
    assert fresh.library_root == str(custom)


def test_store_and_resolve_roundtrip(tmp_path: Path, monkeypatch):
    root = tmp_path / "library"
    inside = root / "Curso" / "01.mp4"
    inside.parent.mkdir(parents=True)
    inside.write_bytes(b"x")
    _set_root(monkeypatch, root)

    assert library_root() == root.resolve()
    stored = store_path(inside)
    assert stored == str(Path("Curso") / "01.mp4")
    assert resolve_stored_path(stored) == inside.resolve()

    outside = tmp_path / "fuera.mp4"
    outside.write_bytes(b"x")
    assert store_path(outside) == str(outside.resolve())
    assert resolve_stored_path(str(outside.resolve())) == outside.resolve()


# ---------------------------------------------------------------------------
# El escáner guarda con store_path
# ---------------------------------------------------------------------------

def test_scanner_stores_relative_paths_under_root(db: Session, tmp_path: Path, monkeypatch):
    root = _make_library(tmp_path / "library")
    _set_root(monkeypatch, root)

    result = ScannerManager(db).scan_directory(
        str(root), background_tasks=_CollectingBackgroundTasks()
    )
    assert result.errors == []
    assert result.created == 2

    course = db.scalars(select(Course)).first()
    assert course is not None
    assert course.source_path == str(Path("Courses") / "Curso Bueno")

    book = db.scalars(select(Book)).first()
    assert book is not None
    assert book.source_path == "Libros"

    stored_paths = sorted(a.file_path for a in db.scalars(select(MediaAsset)).all())
    assert stored_paths == [
        str(Path("Courses") / "Curso Bueno" / "01 intro.mp4"),
        str(Path("Courses") / "Curso Bueno" / "02 tema.mp4"),
        str(Path("Libros") / "libro.pdf"),
    ]
    for asset in db.scalars(select(MediaAsset)).all():
        assert not Path(asset.file_path).is_absolute()
        assert resolve_stored_path(asset.file_path).exists()


def test_scanner_stores_absolute_paths_outside_root(db: Session, tmp_path: Path, monkeypatch):
    _set_root(monkeypatch, tmp_path / "otra-raiz")
    library = _make_library(tmp_path / "externa")

    result = ScannerManager(db).scan_directory(
        str(library), background_tasks=_CollectingBackgroundTasks()
    )
    assert result.errors == []

    course = db.scalars(select(Course)).first()
    assert course is not None
    assert course.source_path == str((library / "Courses" / "Curso Bueno").resolve())
    for asset in db.scalars(select(MediaAsset)).all():
        assert Path(asset.file_path).is_absolute()
        assert resolve_stored_path(asset.file_path).exists()


# ---------------------------------------------------------------------------
# Portabilidad (decisión 10): mover la raíz entera
# ---------------------------------------------------------------------------

def test_portability_move_root_rescan_no_duplicates(db: Session, tmp_path: Path, monkeypatch):
    root_a = _make_library(tmp_path / "origen" / "library")
    _set_root(monkeypatch, root_a)

    first = ScannerManager(db).scan_directory(
        str(root_a), background_tasks=_CollectingBackgroundTasks()
    )
    assert first.errors == []
    counts_before = (
        len(db.scalars(select(Course)).all()),
        len(db.scalars(select(Book)).all()),
        len(db.scalars(select(MediaAsset)).all()),
    )
    assert counts_before == (1, 1, 3)

    root_b = tmp_path / "destino" / "library"
    root_b.parent.mkdir(parents=True)
    shutil.move(str(root_a), str(root_b))
    _set_root(monkeypatch, root_b)

    # El catálogo sigue resolviendo contra la ubicación nueva.
    for asset in db.scalars(select(MediaAsset)).all():
        resolved = resolve_stored_path(asset.file_path)
        assert resolved.exists()
        assert str(resolved).startswith(str(root_b.resolve()))

    second = ScannerManager(db).scan_directory(
        str(root_b), background_tasks=_CollectingBackgroundTasks()
    )
    assert second.errors == []
    assert second.created == 0
    counts_after = (
        len(db.scalars(select(Course)).all()),
        len(db.scalars(select(Book)).all()),
        len(db.scalars(select(MediaAsset)).all()),
    )
    assert counts_after == counts_before


# ---------------------------------------------------------------------------
# Mantenimiento: relativizar lo ya guardado
# ---------------------------------------------------------------------------

def test_relativize_stored_paths(db: Session, tmp_path: Path, monkeypatch):
    library = _make_library(tmp_path / "library")
    # Escanear con la raíz apuntando a otra parte: todo queda absoluto,
    # como en una biblioteca anterior a la raíz.
    _set_root(monkeypatch, tmp_path / "otra-raiz")
    result = ScannerManager(db).scan_directory(
        str(library), background_tasks=_CollectingBackgroundTasks()
    )
    assert result.errors == []
    assert all(
        Path(a.file_path).is_absolute()
        for a in db.scalars(select(MediaAsset)).all()
    )

    _set_root(monkeypatch, library)
    changed = relativize_stored_paths(db)

    # 3 activos + source_path del curso y del libro.
    assert changed == 5
    assert len(db.scalars(select(MediaAsset)).all()) == 3
    for asset in db.scalars(select(MediaAsset)).all():
        assert not Path(asset.file_path).is_absolute()
        assert resolve_stored_path(asset.file_path).exists()
    course = db.scalars(select(Course)).first()
    assert course is not None
    assert course.source_path == str(Path("Courses") / "Curso Bueno")
    # Idempotente: una segunda pasada no toca nada.
    assert relativize_stored_paths(db) == 0


def test_legacy_absolute_rows_rescan_without_duplicates(
    db: Session, tmp_path: Path, monkeypatch
):
    library = _make_library(tmp_path / "library")
    # BD anterior a V1: al escanear, la raíz apuntaba a otra parte y
    # todo quedó guardado en forma absoluta.
    _set_root(monkeypatch, tmp_path / "otra-raiz")
    first = ScannerManager(db).scan_directory(
        str(library), background_tasks=_CollectingBackgroundTasks()
    )
    assert first.errors == []
    assert all(
        Path(a.file_path).is_absolute()
        for a in db.scalars(select(MediaAsset)).all()
    )

    # La raíz ya está sobre la biblioteca y el mantenimiento NO se
    # ejecuta: el re-escaneo casa ambas formas (guardada y resuelta)
    # y no crea duplicados; las filas se siguen resolviendo.
    _set_root(monkeypatch, library)
    second = ScannerManager(db).scan_directory(
        str(library), background_tasks=_CollectingBackgroundTasks()
    )
    assert second.errors == []
    assert second.created == 0
    counts = (
        len(db.scalars(select(Course)).all()),
        len(db.scalars(select(Book)).all()),
        len(db.scalars(select(MediaAsset)).all()),
    )
    assert counts == (1, 1, 3)
    for asset in db.scalars(select(MediaAsset)).all():
        assert resolve_stored_path(asset.file_path).exists()


# ---------------------------------------------------------------------------
# Vigilante
# ---------------------------------------------------------------------------

def _wait_for_scan(watcher: LibraryWatcher, timeout: float = 5.0) -> bool:
    deadline = time.monotonic() + timeout
    while watcher.last_result is None and time.monotonic() < deadline:
        time.sleep(0.05)
    return watcher.last_result is not None


def test_watcher_handler_direct_catalogs(tmp_path: Path, monkeypatch, isolated_background_sessions):
    from watchdog.events import FileCreatedEvent

    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)
    watcher = LibraryWatcher(
        root=root,
        session_factory=isolated_background_sessions,
        debounce_seconds=0.2,
    )
    _make_course(root)

    handler = _CoalescingHandler(watcher)
    handler.on_any_event(FileCreatedEvent(str(root / "Courses")))

    assert _wait_for_scan(watcher)
    assert watcher.last_result is not None
    assert watcher.last_result.errors == []
    assert watcher.last_error is None

    check = isolated_background_sessions()
    try:
        assets = check.scalars(select(MediaAsset)).all()
        assert len(assets) == 1
        assert assets[0].file_path == str(
            Path("Courses") / "Curso Vigilado" / "01 intro.mp4"
        )
    finally:
        check.close()


def test_watcher_real_observer_catalogs_dropped_course(
    tmp_path: Path, monkeypatch, isolated_background_sessions
):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)
    watcher = LibraryWatcher(
        root=root,
        session_factory=isolated_background_sessions,
        debounce_seconds=0.3,
    )
    watcher.start()
    try:
        assert watcher.is_running
        _make_course(root)

        deadline = time.monotonic() + 10
        found = False
        while time.monotonic() < deadline and not found:
            check = isolated_background_sessions()
            try:
                found = len(check.scalars(select(MediaAsset)).all()) >= 1
            finally:
                check.close()
            if not found:
                time.sleep(0.1)
        assert found, "el vigilante no catalogó la carpeta soltada en la raíz"
        assert watcher.last_result is not None
        assert watcher.last_result.errors == []
    finally:
        watcher.stop()
    assert not watcher.is_running


def test_watcher_survives_failed_pass(tmp_path: Path, monkeypatch, isolated_background_sessions):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)

    def broken_factory():
        raise RuntimeError("fábrica rota de prueba")

    watcher = LibraryWatcher(root=root, session_factory=broken_factory)
    # La sesión ni siquiera se puede abrir: el vigilante lo registra y sigue.
    assert watcher.run_scan() is None
    assert watcher.last_error == "fábrica rota de prueba"
    assert watcher.last_scan_at is not None


def test_watcher_burst_coalesces_to_one_pass(
    tmp_path: Path, monkeypatch, isolated_background_sessions
):
    from watchdog.events import FileCreatedEvent

    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)
    watcher = LibraryWatcher(
        root=root,
        session_factory=isolated_background_sessions,
        debounce_seconds=0.3,
    )

    passes = 0
    original_run_scan = watcher.run_scan

    def counting_run_scan():
        nonlocal passes
        passes += 1
        return original_run_scan()

    monkeypatch.setattr(watcher, "run_scan", counting_run_scan)

    _make_course(root)
    handler = _CoalescingHandler(watcher)
    # Ráfaga: 5 eventos dentro de la ventana de calma (cada uno la
    # rearma) han de coalescer en UNA sola pasada.
    for _ in range(5):
        handler.on_any_event(FileCreatedEvent(str(root / "Courses")))
        time.sleep(0.05)

    deadline = time.monotonic() + 5
    while passes < 1 and time.monotonic() < deadline:
        time.sleep(0.05)
    assert passes == 1
    # Calma extra: la ráfaga no deja ninguna pasada rezagada.
    time.sleep(0.7)
    assert passes == 1
    assert watcher.last_result is not None
    assert watcher.last_result.errors == []

    # Un evento posterior, ya en otra ventana, dispara una segunda.
    handler.on_any_event(FileCreatedEvent(str(root / "Courses")))
    deadline = time.monotonic() + 5
    while passes < 2 and time.monotonic() < deadline:
        time.sleep(0.05)
    assert passes == 2


# ---------------------------------------------------------------------------
# Estado mínimo: GET /api/v1/library/status
# ---------------------------------------------------------------------------

def test_library_status_endpoint(client, tmp_path: Path, monkeypatch):
    root = tmp_path / "library"
    root.mkdir()
    _set_root(monkeypatch, root)

    response = client.get("/api/v1/library/status")
    assert response.status_code == 200
    data = response.json()
    assert data["library_root"] == str(root.resolve())
    assert isinstance(data["watching"], bool)
    assert "last_scan_at" in data
    assert "last_scan" in data
    assert "last_error" in data


# ---------------------------------------------------------------------------
# V7a: la MAC de Wake-on-LAN viaja en el estado de la biblioteca
# ---------------------------------------------------------------------------

def test_library_status_publishes_wake_mac(client, monkeypatch):
    # getnode devuelve la MAC como entero de 48 bits; el estado la
    # trae formateada en minúsculas, lista para guardarla en el
    # dispositivo que la aprende.
    monkeypatch.setattr(uuid, "getnode", lambda: 0xAABBCCDDEEFF)

    data = client.get("/api/v1/library/status").json()
    assert data["wake_mac"] == "aa:bb:cc:dd:ee:ff"


def test_library_status_wake_mac_null_when_getnode_fabricates(client, monkeypatch):
    # Sin una MAC real, getnode inventa una con el bit multicast
    # puesto: eso NO es la dirección de nadie y el estado debe decir
    # null, nunca presentarla como MAC (el campo existe siempre).
    monkeypatch.setattr(uuid, "getnode", lambda: 0x010203040506)

    data = client.get("/api/v1/library/status").json()
    assert "wake_mac" in data
    assert data["wake_mac"] is None


def test_library_status_wake_mac_null_when_getnode_is_zero(client, monkeypatch):
    monkeypatch.setattr(uuid, "getnode", lambda: 0)

    data = client.get("/api/v1/library/status").json()
    assert data["wake_mac"] is None


def test_host_wake_mac_helper_contract(monkeypatch):
    from backend.app.core.utils import host_wake_mac

    # Unicast administrada localmente (02:…) es una MAC válida.
    monkeypatch.setattr(uuid, "getnode", lambda: 0x02468ACE1357)
    assert host_wake_mac() == "02:46:8a:ce:13:57"

    # Multicast (01:…) y cero: ninguna es la dirección del anfitrión.
    monkeypatch.setattr(uuid, "getnode", lambda: 0x01005E000001)
    assert host_wake_mac() is None
    monkeypatch.setattr(uuid, "getnode", lambda: 0)
    assert host_wake_mac() is None
