"""V8 «Portabilidad»: mover la biblioteca es mover una carpeta.

Decisiones que se pinean aquí:
- La ingesta converge con el escáner (deuda LOW-1 de V1): guarda
  `source_path` y `file_path` con `store_path` — relativos bajo la
  raíz — y el casado de duplicados reconoce AMBAS formas (la
  relativa guardada y la absoluta legada). Antes, una carpeta ya
  catalogada por el escáner podía importarse otra vez como
  duplicado, y una fila de ingesta no se reconocía tras la mudanza.
- La mudanza de punta a punta: biblioteca construida en la raíz A
  (escaneo, progreso, portada por el camino normal), árbol movido
  a la raíz B, raíz reapuntada — el catálogo responde igual, el
  stream sirve los bytes desde B, el progreso sigue asociado y el
  re-escaneo no crea ni actualiza nada. Sin pasar por la
  relativización de mantenimiento.
- Lo que NO se mueve con la raíz queda pineado también: la portada
  vive en `data_dir` (estado del anfitrión) y su referencia sigue
  sirviéndose tras mover solo la raíz.
- El registro de dispositivos es portable: exportar de una BD e
  importar en otra fresca deja autenticando el token en claro
  ORIGINAL (el hash es el verificador), el revocado llega revocado,
  y lo que choca (id, hash o nombre activo con otro hash) se salta
  y se cuenta — nunca se sobrescribe ni se resucita nada.
"""
import hashlib
import shutil
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

import backend.app.main as main_module
from backend.app.core import database as database_module
from backend.app.core import network_security as ns
from backend.app.core.database import Base, get_db
from backend.app.core.library_paths import resolve_stored_path
from backend.app.core.settings import CrossedArtsSettings, settings
from backend.app.main import app
from backend.app.models.resource import Book, Course, MediaAsset
from backend.app.schemas.ingestion import ImportResourceRequest
from backend.app.services.ingestion import IngestionService
from backend.app.services.scanner import ScannerManager

LAN_ADDRESS = ("192.168.99.20", 40000)
LOOPBACK_ADDRESS = ("127.0.0.1", 40001)


class _CollectingBackgroundTasks:
    """La extracción queda encolada, no ejecutada (patrón de la casa)."""

    def __init__(self):
        self.tasks = []

    def add_task(self, func, *args, **kwargs):
        self.tasks.append((func, args, kwargs))


@pytest.fixture(name="data_dir")
def data_dir_fixture(tmp_path: Path, monkeypatch) -> Path:
    """data_dir temporal: lo que cuelga de él es «espacio de la app»
    para el guardarraíl de rutas (patrón de test_streaming_ladder)."""
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    monkeypatch.setattr(
        CrossedArtsSettings, "data_dir", property(lambda self: data_dir)
    )
    return data_dir


def _set_root(monkeypatch, root: Path) -> None:
    monkeypatch.setattr(settings, "library_root", str(root))


def _import(db: Session, source: Path, title: str, resource_type: str = "course"):
    request = ImportResourceRequest(
        title=title,
        resource_type=resource_type,
        category="General",
        source_path=str(source.resolve()),
        storage_strategy="reference",
        structure_strategy="flat",
    )
    return IngestionService(db).import_resource(
        request, background_tasks=_CollectingBackgroundTasks()
    )


# ---------------------------------------------------------------------------
# 1. Convergencia de la ingesta (LOW-1 de V1)
# ---------------------------------------------------------------------------

def test_ingestion_stores_relative_paths_under_root(
    db: Session, data_dir: Path, monkeypatch
):
    root = data_dir / "library"
    course_dir = root / "Cursos" / "Curso Ingesta"
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    book_dir = root / "Libros" / "Libro Ingesta"
    book_dir.mkdir(parents=True)
    (book_dir / "libro.pdf").write_bytes(b"fake pdf")
    _set_root(monkeypatch, root)

    _import(db, course_dir, "Curso Ingesta")
    _import(db, book_dir, "Libro Ingesta", resource_type="book")

    course = db.scalars(select(Course)).one()
    assert course.source_path == str(Path("Cursos") / "Curso Ingesta")
    book = db.scalars(select(Book)).one()
    assert book.source_path == str(Path("Libros") / "Libro Ingesta")
    for asset in db.scalars(select(MediaAsset)).all():
        assert not Path(asset.file_path).is_absolute()
        assert resolve_stored_path(asset.file_path).exists()


def test_ingestion_recognises_a_scanned_folder_as_already_imported(
    db: Session, data_dir: Path, monkeypatch
):
    """El bug LOW-1, pineado: escaneado ≠ importable otra vez."""
    root = data_dir / "library"
    course_dir = root / "Courses" / "Curso Escaneado"
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    _set_root(monkeypatch, root)

    scan = ScannerManager(db).scan_directory(
        str(root), background_tasks=_CollectingBackgroundTasks()
    )
    assert scan.errors == []
    assert scan.created == 1

    with pytest.raises(ValueError, match="Ya existe un recurso registrado"):
        _import(db, course_dir, "Curso Escaneado")
    assert len(db.scalars(select(Course)).all()) == 1


def test_ingested_row_is_recognised_after_the_root_moves(
    db: Session, data_dir: Path, monkeypatch
):
    root_a = data_dir / "origen" / "library"
    course_dir = root_a / "Cursos" / "Curso Ingesta"
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    _set_root(monkeypatch, root_a)
    _import(db, course_dir, "Curso Ingesta")

    root_b = data_dir / "destino" / "library"
    root_b.parent.mkdir(parents=True)
    shutil.move(str(root_a), str(root_b))
    _set_root(monkeypatch, root_b)

    moved_dir = root_b / "Cursos" / "Curso Ingesta"
    with pytest.raises(ValueError, match="Ya existe un recurso registrado"):
        _import(db, moved_dir, "Curso Ingesta")
    course = db.scalars(select(Course)).one()
    assert resolve_stored_path(course.source_path).is_dir()


# ---------------------------------------------------------------------------
# 2. La mudanza de punta a punta
# ---------------------------------------------------------------------------

def test_move_library_root_end_to_end(
    client: TestClient, db: Session, data_dir: Path, monkeypatch
):
    root_a = data_dir / "origen" / "library"
    course_dir = root_a / "Courses" / "Curso Movible"
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"video-uno")
    (course_dir / "02 tema.mp4").write_bytes(b"video-dos")
    book_dir = root_a / "Libros"
    book_dir.mkdir(parents=True)
    (book_dir / "libro.pdf").write_bytes(b"pdf-bytes")
    _set_root(monkeypatch, root_a)

    scan = ScannerManager(db).scan_directory(
        str(root_a), background_tasks=_CollectingBackgroundTasks()
    )
    assert scan.errors == []
    assert scan.created == 2

    course = db.scalars(select(Course)).one()
    asset = db.scalars(
        select(MediaAsset)
        .where(MediaAsset.resource_id == course.id)
        .order_by(MediaAsset.file_name)
    ).first()
    assert asset is not None

    # Progreso por el camino normal (el endpoint de V5).
    saved = client.post(
        f"/api/v1/media/{asset.id}/progress",
        params={"position": 42.0, "duration": 100.0},
    )
    assert saved.status_code == 200

    # Portada por el camino normal: subida (vive en data_dir) y
    # asignación al recurso. NO cuelga de la raíz — es estado del
    # anfitrión, y la mudanza de la raíz no debe ni tocarla.
    upload = client.post(
        "/api/v1/content/upload-cover",
        files={"file": ("portada.png", b"\x89PNG\r\n\x1a\n" + b"0" * 32, "image/png")},
    )
    assert upload.status_code == 200, upload.text
    cover_path = upload.json()["cover_path"]
    patched = client.patch(
        f"/api/v1/resources/{course.id}", json={"cover_path": cover_path}
    )
    assert patched.status_code == 200, patched.text

    def catalogue_snapshot():
        rows = client.get("/api/v1/resources").json()
        return sorted(
            (r["id"], r["title"], r["source_path"], r["cover_path"]) for r in rows
        )

    before = catalogue_snapshot()
    served = client.get(f"/api/v1/media/{asset.id}/stream")
    assert served.status_code == 200
    assert served.content == b"video-uno"

    # LA MUDANZA: el árbol entero a la raíz B y la raíz reapuntada.
    root_b = data_dir / "destino" / "library"
    root_b.parent.mkdir(parents=True)
    shutil.move(str(root_a), str(root_b))
    _set_root(monkeypatch, root_b)

    # El catálogo responde igual (las rutas guardadas no cambian:
    # son relativas, y la portada sigue referenciada tal cual).
    assert catalogue_snapshot() == before

    # El stream sirve los bytes desde B.
    assert str(resolve_stored_path(asset.file_path)).startswith(
        str(root_b.resolve())
    )
    served_after = client.get(f"/api/v1/media/{asset.id}/stream")
    assert served_after.status_code == 200
    assert served_after.content == b"video-uno"

    # El progreso sigue asociado al mismo activo.
    progress = client.get(f"/api/v1/media/{asset.id}/progress")
    assert progress.status_code == 200
    assert progress.json()["last_position"] == 42.0
    assert progress.json()["duration"] == 100.0

    # La portada (estado del anfitrión, en data_dir) se sigue sirviendo.
    cover_name = Path(cover_path).name
    cover = client.get(f"/api/v1/content/cover-image/{cover_name}")
    assert cover.status_code == 200

    # Re-escanear B no crea ni actualiza nada: todo casa en relativo.
    rescan = ScannerManager(db).scan_directory(
        str(root_b), background_tasks=_CollectingBackgroundTasks()
    )
    assert rescan.errors == []
    assert rescan.created == 0
    assert rescan.updated == 0
    counts = (
        len(db.scalars(select(Course)).all()),
        len(db.scalars(select(Book)).all()),
        len(db.scalars(select(MediaAsset)).all()),
    )
    assert counts == (1, 1, 3)


# ---------------------------------------------------------------------------
# 2b. La descripción de un libro converge (el defecto que destapó
#     la mudanza, cerrado del todo en la ronda de la crítica fresca)
# ---------------------------------------------------------------------------

def _scan_tree(db: Session, root: Path):
    return ScannerManager(db).scan_directory(
        str(root), background_tasks=_CollectingBackgroundTasks()
    )


def test_book_user_description_survives_rescans_without_metadata(
    db: Session, tmp_path: Path
):
    """B1: descripción real guardada (la que el usuario escribió) y
    carpeta sin metadata — el escaneo no trae descripción, así que
    no participa: no marca «actualizado» nunca y se conserva."""
    book_dir = tmp_path / "Libro del usuario"
    book_dir.mkdir()
    (book_dir / "libro.pdf").write_bytes(b"pdf")

    first = _scan_tree(db, tmp_path)
    assert first.created == 1

    book = db.scalars(select(Book)).one()
    assert book.description == "Archivo: libro.pdf"  # la sintética
    book.description = "Descripción escrita por el usuario"
    db.commit()

    for _ in range(2):
        rescan = _scan_tree(db, tmp_path)
        assert rescan.created == 0
        assert rescan.updated == 0
    db.refresh(book)
    assert book.description == "Descripción escrita por el usuario"


def test_book_first_file_change_does_not_mark_updated_forever(
    db: Session, tmp_path: Path
):
    """B3: la sintética guardada nombra el primer fichero del
    momento de la creación; si la carpeta gana un fichero que pasa
    a ser el primero, la descripción (ausente en el escaneo) no
    puede seguir marcando el libro «actualizado» en cada pasada."""
    book_dir = tmp_path / "Libro cambiante"
    book_dir.mkdir()
    (book_dir / "b.pdf").write_bytes(b"pdf-b")

    first = _scan_tree(db, tmp_path)
    assert first.created == 1
    book = db.scalars(select(Book)).one()
    assert book.description == "Archivo: b.pdf"

    (book_dir / "a.pdf").write_bytes(b"pdf-a")

    for _ in range(2):
        rescan = _scan_tree(db, tmp_path)
        assert rescan.created == 0
        assert rescan.updated == 0


def test_book_real_description_change_is_written_once_and_converges(
    db: Session, tmp_path: Path
):
    """B2: un cambio real de descripción vía metadata.json se
    detecta, se escribe una vez y la pasada siguiente converge."""
    book_dir = tmp_path / "Libro con metadata"
    book_dir.mkdir()
    (book_dir / "libro.pdf").write_bytes(b"pdf")
    metadata_file = book_dir / "metadata.json"

    metadata_file.write_text(
        '{"resource_type": "book", "description": "Real A"}',
        encoding="utf-8",
    )
    first = _scan_tree(db, tmp_path)
    assert first.created == 1
    book = db.scalars(select(Book)).one()
    assert book.description == "Real A"

    metadata_file.write_text(
        '{"resource_type": "book", "description": "Real B"}',
        encoding="utf-8",
    )
    changed = _scan_tree(db, tmp_path)
    assert changed.updated == 1
    db.refresh(book)
    assert book.description == "Real B"

    settled = _scan_tree(db, tmp_path)
    assert settled.created == 0
    assert settled.updated == 0


# ---------------------------------------------------------------------------
# 3. Registro de dispositivos portable
# ---------------------------------------------------------------------------

class _Host:
    """Un anfitrión de ensayo: su propia BD en memoria y sus clientes.

    La app es una sola y hay DOS cosas globales que apuntar a la BD
    del anfitrión activo: el override de `get_db` (los endpoints) y
    `SessionLocal` (el guard de red valida los tokens con su propia
    sesión, resuelta al llamar — el comentario de `main` lo dice:
    «tests patch SessionLocal»). Cada anfitrión se «activa» antes
    de operar; los helpers de abajo lo hacen por él.
    """

    def __init__(self, monkeypatch):
        # Un engine EN MEMORIA propio por anfitrión (jamás el de la
        # aplicación: la guarda de test_database_isolation vigila
        # hasta el nombre de la variable).
        host_engine = create_engine(
            "sqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=host_engine)
        self._session_factory = sessionmaker(
            autocommit=False, autoflush=False, bind=host_engine
        )
        self.db = self._session_factory()
        self._monkeypatch = monkeypatch

        def override_get_db():
            yield self.db

        self._override_get_db = override_get_db
        self.loopback = TestClient(app, client=LOOPBACK_ADDRESS)
        self.lan = TestClient(app, client=LAN_ADDRESS)
        self.activate()

    def activate(self):
        app.dependency_overrides[get_db] = self._override_get_db
        self._monkeypatch.setattr(
            database_module, "SessionLocal", self._session_factory
        )

    def close(self):
        self.db.close()


@pytest.fixture(name="hosts")
def hosts_fixture(monkeypatch):
    """Dos anfitriones aislados (origen y destino) sobre la misma app."""
    monkeypatch.setattr(settings, "host", "127.0.0.1")
    monkeypatch.setattr(settings, "allow_network_access", False)
    monkeypatch.setattr(settings, "api_token", "")
    monkeypatch.setattr(
        main_module,
        "_rate_limiter",
        ns.RateLimiter(max_requests=1000, window_seconds=60),
    )
    source, target = _Host(monkeypatch), _Host(monkeypatch)
    yield source, target
    target.close()
    source.close()
    app.dependency_overrides.clear()


def _issue(host: _Host, name: str) -> dict:
    host.activate()
    response = host.loopback.post("/api/v1/devices", json={"name": name})
    assert response.status_code == 201, response.text
    return response.json()


def _revoke(host: _Host, device_id: str) -> None:
    host.activate()
    response = host.loopback.delete(f"/api/v1/devices/{device_id}")
    assert response.status_code == 200, response.text


def _list(host: _Host) -> list:
    host.activate()
    response = host.loopback.get("/api/v1/devices")
    assert response.status_code == 200, response.text
    return response.json()


def _export(host: _Host) -> dict:
    host.activate()
    response = host.loopback.get("/api/v1/devices/export")
    assert response.status_code == 200, response.text
    return response.json()


def _import_registry(host: _Host, document: dict):
    host.activate()
    return host.loopback.post("/api/v1/devices/import", json=document)


def _lan_get(host: _Host, token: str):
    host.activate()
    return host.lan.get(
        "/api/v1/resources",
        headers={"Authorization": f"Bearer {token}"},
    )


def test_registry_roundtrip_authenticates_the_original_tokens(hosts):
    source, target = hosts
    ipad = _issue(source, "iPad de Clara")
    old_phone = _issue(source, "Móvil viejo")
    assert _lan_get(source, ipad["token"]).status_code == 200
    _revoke(source, old_phone["id"])

    document = _export(source)
    assert document["format"] == "crossedarts-device-registry"
    assert document["version"] == 1
    assert len(document["devices"]) == 2
    # Viajan los hashes (el verificador), jamás un token en claro.
    assert ipad["token"] not in str(document)
    assert old_phone["token"] not in str(document)
    by_name = {d["name"]: d for d in document["devices"]}
    assert by_name["iPad de Clara"]["token_hash"] == hashlib.sha256(
        ipad["token"].encode("utf-8")
    ).hexdigest()
    assert by_name["iPad de Clara"]["last_used_at"] is not None
    assert by_name["Móvil viejo"]["revoked_at"] is not None

    result = _import_registry(target, document)
    assert result.status_code == 200, result.text
    assert result.json() == {"imported": 2, "skipped": 0}

    # El token ORIGINAL autentica en el destino, sin re-emparejar.
    assert _lan_get(target, ipad["token"]).status_code == 200
    # Y el revocado llega revocado.
    revoked = _lan_get(target, old_phone["token"])
    assert revoked.status_code == 401
    assert revoked.json()["detail"]["error"]["code"] == "DEVICE_TOKEN_REVOKED"

    # La historia viaja: último uso y revocación quedan en el destino.
    (target_ipad,) = [
        d for d in _list(target) if d["name"] == "iPad de Clara"
    ]
    assert target_ipad["last_used_at"] is not None
    assert target_ipad["id"] == ipad["id"]

    # Importar dos veces: la segunda, todo saltado.
    again = _import_registry(target, document)
    assert again.json() == {"imported": 0, "skipped": 2}


def test_import_skips_an_active_name_with_another_hash(hosts):
    source, target = hosts
    from_source = _issue(source, "iPad de Clara")
    own = _issue(target, "iPad de Clara")
    assert from_source["token"] != own["token"]

    result = _import_registry(target, _export(source))
    assert result.json() == {"imported": 0, "skipped": 1}

    # El bueno del destino sigue siendo el suyo; el ajeno no entra.
    assert _lan_get(target, own["token"]).status_code == 200
    foreign = _lan_get(target, from_source["token"])
    assert foreign.status_code == 401
    assert foreign.json()["detail"]["error"]["code"] == "DEVICE_TOKEN_INVALID"


def test_import_of_a_revoked_row_never_displaces_an_active_one(hosts):
    source, target = hosts
    retired = _issue(source, "Tablet del salón")
    _revoke(source, retired["id"])
    own = _issue(target, "Tablet del salón")

    result = _import_registry(target, _export(source))
    assert result.json() == {"imported": 1, "skipped": 0}

    # El activo del destino sigue mandando; el importado queda revocado.
    assert _lan_get(target, own["token"]).status_code == 200
    incoming = _lan_get(target, retired["token"])
    assert incoming.status_code == 401
    assert incoming.json()["detail"]["error"]["code"] == "DEVICE_TOKEN_REVOKED"


def test_registry_endpoints_are_loopback_only(hosts):
    source, _ = hosts
    created = _issue(source, "iPad de Clara")
    source.activate()
    headers = {"Authorization": f"Bearer {created['token']}"}

    exported = source.lan.get("/api/v1/devices/export", headers=headers)
    assert exported.status_code == 403
    assert (
        exported.json()["detail"]["error"]["code"]
        == "DEVICE_MANAGEMENT_LOCAL_ONLY"
    )
    imported = source.lan.post(
        "/api/v1/devices/import",
        json={"format": "crossedarts-device-registry", "version": 1, "devices": []},
        headers=headers,
    )
    assert imported.status_code == 403
    assert (
        imported.json()["detail"]["error"]["code"]
        == "DEVICE_MANAGEMENT_LOCAL_ONLY"
    )


def test_import_rejects_an_unsupported_document(hosts):
    _, target = hosts
    response = _import_registry(
        target, {"format": "otra-cosa", "version": 99, "devices": []}
    )
    assert response.status_code == 400
    assert (
        response.json()["detail"]["error"]["code"]
        == "DEVICE_REGISTRY_UNSUPPORTED"
    )
    assert _list(target) == []
