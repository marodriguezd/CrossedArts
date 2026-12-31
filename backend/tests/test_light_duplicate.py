"""V4a «Duplicado ligero»: el paquete del catálogo sin bytes de media.

Contrato verificado aquí:
- `GET /api/v1/library/duplicate` devuelve un ZIP con manifest.json
  (formato, versión y conteos exactos), catalogue.json (recursos,
  estructura y activos SOLO como metadatos), graph.json y
  progress.json, las portadas referenciadas deduplicadas en
  `covers/` y las transcripciones renderizadas a WebVTT en
  `subtitles/<asset-id>.vtt`.
- El vídeo NUNCA viaja: ni una entrada con sus bytes ni su nombre
  como fichero de media; su metadato sí está en catalogue.json.
- Una portada referenciada que no produce entrada (fichero ausente
  en disco o URL remota) se omite y se cuenta en `covers_missing`.
- La autorización es la del guard existente: desde la LAN, sin
  token → 401; con token de dispositivo válido → 200. Es la carga
  para la que V3 existe, y queda pineada sobre ESTE endpoint.
"""
import io
import json
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

import backend.app.main as main_module
from backend.app.core import network_security as ns
from backend.app.core.database import get_db
from backend.app.core.settings import CrossedArtsSettings, settings
from backend.app.main import app
from backend.app.models.activity import MediaProgress
from backend.app.models.content import Transcript, TranscriptSegment
from backend.app.models.course_structure import Lesson, Module
from backend.app.models.knowledge import Concept, KnowledgeConnection
from backend.app.models.resource import Book, Course, MediaAsset

LAN_ADDRESS = ("192.168.99.20", 40000)
LOOPBACK_ADDRESS = ("127.0.0.1", 40001)

VIDEO_BYTES = b"\x00\x01FAKE-VIDEO-BYTES-V4A\x02\x03"
COVER_BYTES = b"\xff\xd8\xff\xe0FAKE-COVER-BYTES"


@pytest.fixture(name="api")
def api_fixture(db: Session, monkeypatch):
    """Loopback and LAN test clients over the same isolated test DB.

    Same isolation as the device-token suite: local configuration
    pinned (no master token, no network mode) and a generous rate
    limiter, so the guard's device contract is what gets measured.
    """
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


@pytest.fixture(name="covers_dir")
def covers_dir_fixture(tmp_path: Path, monkeypatch) -> Path:
    """A throwaway covers dir standing in for `settings.covers_dir`."""
    covers = tmp_path / "covers"
    covers.mkdir()
    monkeypatch.setattr(
        CrossedArtsSettings, "covers_dir", property(lambda self: covers)
    )
    return covers


def _seed_catalogue(db: Session, covers_dir: Path) -> dict:
    """A small, complete synthetic catalogue; returns the ids that matter."""
    cover_file = covers_dir / "portada.jpg"
    cover_file.write_bytes(COVER_BYTES)

    course = Course(
        title="Curso de Vídeo",
        description="Un curso sintético",
        category="General",
        # Ingestion stores the resolved absolute path.
        cover_path=str(cover_file),
        source_path="Curso de Vídeo",
    )
    db.add(course)
    db.flush()

    module = Module(course_id=course.id, title="Módulo 1", order_index=0)
    db.add(module)
    db.flush()

    lesson = Lesson(
        module_id=module.id,
        title="Lección 1",
        duration_minutes=12,
        order_index=0,
    )
    db.add(lesson)
    db.flush()

    asset = MediaAsset(
        resource_id=course.id,
        lesson_id=lesson.id,
        media_type="video",
        file_path="Curso de Vídeo/01 intro.mp4",
        file_name="01 intro.mp4",
        file_size=len(VIDEO_BYTES),
        mime_type="video/mp4",
    )
    db.add(asset)
    db.flush()

    # The SAME cover file, referenced the legacy /static/covers/ way:
    # the package must carry it exactly once.
    book = Book(
        title="Libro de Ejemplo",
        author="Autora Sintética",
        category="General",
        cover_path="/static/covers/portada.jpg",
        reading_percentage=25.0,
    )
    db.add(book)

    # Two references that produce no entry, for two different reasons:
    # a file absent on disk and a remote URL.
    missing_cover_course = Course(
        title="Curso con portada ausente",
        category="General",
        cover_path=str(covers_dir / "ausente.jpg"),
    )
    db.add(missing_cover_course)
    remote_cover_book = Book(
        title="Libro con portada remota",
        category="General",
        cover_path="https://example.com/cover.jpg",
    )
    db.add(remote_cover_book)

    transcript = Transcript(media_asset_id=asset.id, language="es")
    db.add(transcript)
    db.flush()
    db.add_all(
        [
            TranscriptSegment(
                transcript_id=transcript.id,
                start_time=0.0,
                end_time=1.5,
                text="Hola.",
            ),
            TranscriptSegment(
                transcript_id=transcript.id,
                start_time=61.25,
                end_time=62.0,
                text="Un minuto después.",
            ),
            TranscriptSegment(
                transcript_id=transcript.id,
                start_time=3661.5,
                end_time=3662.25,
                text="Una hora después.",
            ),
        ]
    )

    db.add(
        MediaProgress(
            media_asset_id=asset.id,
            last_position=42.5,
            duration=100.0,
            is_watched=False,
        )
    )

    concept = Concept(name="Concepto A", description="Un concepto sintético")
    db.add(concept)
    db.flush()
    db.add(
        KnowledgeConnection(
            source_id=concept.id,
            source_type="concept",
            target_id=course.id,
            target_type="resource",
            connection_type="related_to",
            weight=1.0,
        )
    )
    db.commit()
    return {"course": course, "asset": asset, "book": book, "concept": concept}


def _open_package(response) -> zipfile.ZipFile:
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/zip"
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("attachment;")
    assert "crossedarts-duplicate-" in disposition
    assert disposition.endswith('.zip"')
    return zipfile.ZipFile(io.BytesIO(response.content))


def _read_json(package: zipfile.ZipFile, name: str) -> dict:
    return json.loads(package.read(name).decode("utf-8"))


# ---------------------------------------------------------------------------
# El paquete completo
# ---------------------------------------------------------------------------

def test_duplicate_package_carries_the_whole_catalogue_without_media(api, db, covers_dir):
    loopback, _ = api
    seeded = _seed_catalogue(db, covers_dir)
    asset_id = str(seeded["asset"].id)

    package = _open_package(loopback.get("/api/v1/library/duplicate"))

    assert set(package.namelist()) == {
        "manifest.json",
        "catalogue.json",
        "graph.json",
        "progress.json",
        "covers/portada.jpg",
        f"subtitles/{asset_id}.vtt",
    }

    manifest = _read_json(package, "manifest.json")
    assert manifest["format"] == "crossedarts-duplicate"
    assert manifest["version"] == 1
    assert manifest["generated_at"]
    assert manifest["counts"] == {
        "resources": 4,
        "assets": 1,
        "concepts": 1,
        "connections": 1,
        "progress": 1,
        "covers": 1,
        "covers_missing": 2,
        "subtitles": 1,
    }

    catalogue = _read_json(package, "catalogue.json")
    resources = {entry["title"]: entry for entry in catalogue["resources"]}
    assert set(resources) == {
        "Curso de Vídeo",
        "Libro de Ejemplo",
        "Curso con portada ausente",
        "Libro con portada remota",
    }
    # Both references to the same file land on the single shared entry.
    assert resources["Curso de Vídeo"]["cover_entry"] == "covers/portada.jpg"
    assert resources["Libro de Ejemplo"]["cover_entry"] == "covers/portada.jpg"
    assert resources["Curso con portada ausente"]["cover_entry"] is None
    assert resources["Libro con portada remota"]["cover_entry"] is None
    # Type-specific fields ride along.
    assert resources["Curso de Vídeo"]["difficulty"] == "BEGINNER"
    assert resources["Libro de Ejemplo"]["author"] == "Autora Sintética"
    assert resources["Libro de Ejemplo"]["reading_percentage"] == 25.0

    assert [entry["title"] for entry in catalogue["modules"]] == ["Módulo 1"]
    assert [entry["title"] for entry in catalogue["lessons"]] == ["Lección 1"]
    assert catalogue["tasks"] == []

    # The video is present as metadata — and ONLY as metadata.
    (asset_entry,) = catalogue["assets"]
    assert asset_entry["id"] == asset_id
    assert asset_entry["file_name"] == "01 intro.mp4"
    assert asset_entry["file_path"] == "Curso de Vídeo/01 intro.mp4"
    assert asset_entry["file_size"] == len(VIDEO_BYTES)
    assert asset_entry["mime_type"] == "video/mp4"
    for name in package.namelist():
        assert VIDEO_BYTES not in package.read(name)
        assert not name.endswith("01 intro.mp4")

    assert package.read("covers/portada.jpg") == COVER_BYTES

    graph = _read_json(package, "graph.json")
    assert [entry["name"] for entry in graph["concepts"]] == ["Concepto A"]
    (connection,) = graph["connections"]
    assert connection["source_id"] == str(seeded["concept"].id)
    assert connection["target_id"] == str(seeded["course"].id)
    assert connection["connection_type"] == "related_to"

    progress = _read_json(package, "progress.json")
    (progress_entry,) = progress
    assert progress_entry["media_asset_id"] == asset_id
    assert progress_entry["last_position"] == 42.5
    assert progress_entry["duration"] == 100.0
    assert progress_entry["is_watched"] is False
    assert progress_entry["updated_at"]

    vtt = package.read(f"subtitles/{asset_id}.vtt").decode("utf-8")
    assert vtt.startswith("WEBVTT")
    assert "00:00:00.000 --> 00:00:01.500" in vtt
    assert "Hola." in vtt
    assert "00:01:01.250 --> 00:01:02.000" in vtt
    assert "Un minuto después." in vtt
    assert "01:01:01.500 --> 01:01:02.250" in vtt
    assert "Una hora después." in vtt


def test_duplicate_package_of_an_empty_library_is_valid_and_zeroed(api):
    loopback, _ = api

    package = _open_package(loopback.get("/api/v1/library/duplicate"))

    assert set(package.namelist()) == {
        "manifest.json",
        "catalogue.json",
        "graph.json",
        "progress.json",
    }
    manifest = _read_json(package, "manifest.json")
    assert manifest["counts"] == {
        "resources": 0,
        "assets": 0,
        "concepts": 0,
        "connections": 0,
        "progress": 0,
        "covers": 0,
        "covers_missing": 0,
        "subtitles": 0,
    }
    catalogue = _read_json(package, "catalogue.json")
    assert catalogue == {
        "resources": [],
        "modules": [],
        "lessons": [],
        "tasks": [],
        "assets": [],
    }
    assert _read_json(package, "graph.json") == {"concepts": [], "connections": []}
    assert _read_json(package, "progress.json") == []


# ---------------------------------------------------------------------------
# Autorización: la carga para la que V3 existe
# ---------------------------------------------------------------------------

def test_duplicate_from_lan_without_a_token_gets_401(api, db, covers_dir):
    _, lan = api
    _seed_catalogue(db, covers_dir)

    response = lan.get("/api/v1/library/duplicate")

    assert response.status_code == 401


def test_duplicate_from_lan_with_a_device_token_gets_the_package(api, db, covers_dir):
    loopback, lan = api
    _seed_catalogue(db, covers_dir)

    issued = loopback.post("/api/v1/devices", json={"name": "iPad de prueba"})
    assert issued.status_code == 201, issued.text
    token = issued.json()["token"]

    response = lan.get(
        "/api/v1/library/duplicate",
        headers={"Authorization": f"Bearer {token}"},
    )

    package = _open_package(response)
    assert "manifest.json" in package.namelist()
