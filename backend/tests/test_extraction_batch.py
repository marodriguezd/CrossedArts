"""P1 (pasada de optimización): extracción en lote.

El lote extrae muchos assets en una sesión con un solo commit, savepoint
por asset (un asset malo no mata el lote ni pierde los demás) y el mismo
registro de error por asset que la vía unitaria. El escaneo de directorio
recoge los ids durante la pasada y corre UN lote al final (una tarea de
fondo por pasada); el scan() directo sin manager conserva el
comportamiento por asset.
"""
import uuid
from pathlib import Path
from unittest import mock

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session

import backend.app.services.extractor as extractor_module
from backend.app.models.base import ResourceStatus
from backend.app.models.content import ExtractedMetadata
from backend.app.models.resource import Book, Course, MediaAsset
from backend.app.services.extractor import ContentIntelligenceManager
from backend.app.services.scanner import CourseScanner, ScannerManager


def _write_pdf(path: Path, title: str, author: str) -> Path:
    from pypdf import PdfWriter

    writer = PdfWriter()
    writer.add_blank_page(width=72, height=72)
    writer.add_metadata({"/Title": title, "/Author": author})
    with open(path, "wb") as f:
        writer.write(f)
    return path


def _make_book_with_pdf(db: Session, pdf_path: Path) -> MediaAsset:
    book = Book(id=uuid.uuid4(), title="Libro", status=ResourceStatus.NOT_STARTED)
    db.add(book)
    db.commit()
    asset = MediaAsset(
        id=uuid.uuid4(),
        resource_id=book.id,
        media_type="pdf",
        file_path=str(pdf_path.resolve()),
        file_name=pdf_path.name,
        mime_type="application/pdf",
    )
    db.add(asset)
    db.commit()
    return asset


class _CollectingBackgroundTasks:
    def __init__(self):
        self.tasks = []

    def add_task(self, func, *args, **kwargs):
        self.tasks.append((func, args, kwargs))

    def run_all(self):
        for func, args, kwargs in self.tasks:
            func(*args, **kwargs)


def test_extract_batch_extracts_all_with_one_commit(db: Session, tmp_path: Path):
    assets = [
        _make_book_with_pdf(db, _write_pdf(tmp_path / f"libro_{i}.pdf", f"Título {i}", "Autora"))
        for i in range(3)
    ]

    engine = db.get_bind()
    commits = []
    listener = lambda conn: commits.append(1)  # noqa: E731
    event.listen(engine, "commit", listener)
    try:
        extracted = ContentIntelligenceManager(db).extract_batch([a.id for a in assets])
    finally:
        event.remove(engine, "commit", listener)

    assert extracted == 3
    assert len(commits) == 1
    metas = db.scalars(select(ExtractedMetadata)).all()
    assert {m.title for m in metas} == {"Título 0", "Título 1", "Título 2"}
    assert all(m.page_count == 1 for m in metas)


def test_extract_batch_bad_asset_neither_kills_batch_nor_loses_others(
    db: Session, tmp_path: Path
):
    good_a = _make_book_with_pdf(db, _write_pdf(tmp_path / "bueno_a.pdf", "Bueno A", "Autora"))
    bad_path = tmp_path / "roto.pdf"
    bad_path.write_bytes(b"esto no es un pdf")
    bad = _make_book_with_pdf(db, bad_path)
    good_b = _make_book_with_pdf(db, _write_pdf(tmp_path / "bueno_b.pdf", "Bueno B", "Autora"))

    with mock.patch.object(extractor_module.logger, "error") as mock_error:
        extracted = ContentIntelligenceManager(db).extract_batch([good_a.id, bad.id, good_b.id])

    assert extracted == 2
    # El error del asset malo se registra con el mismo logger y mensaje
    # que la vía unitaria extract_and_index.
    assert mock_error.call_count == 1
    fmt, path_arg, _err = mock_error.call_args.args
    assert fmt == "Error extrayendo metadatos de %s: %s"
    assert str(path_arg) == str(bad_path)

    metas = db.scalars(select(ExtractedMetadata)).all()
    assert {m.title for m in metas} == {"Bueno A", "Bueno B"}


def test_extract_batch_empty_list_is_a_no_op(db: Session):
    assert ContentIntelligenceManager(db).extract_batch([]) == 0


def _make_library(tmp_path: Path) -> Path:
    root = tmp_path / "Biblioteca"
    course_dir = root / "Courses" / "Curso Vídeo"
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    (course_dir / "02 tema.mp4").write_bytes(b"fake video")
    book_dir = root / "Libros"
    book_dir.mkdir(parents=True)
    _write_pdf(book_dir / "libro.pdf", "Libro Escaneado", "Autora")
    return root


def test_scan_directory_registers_one_background_task_per_pass(db: Session, tmp_path: Path):
    root = _make_library(tmp_path)
    tasks = _CollectingBackgroundTasks()

    result = ScannerManager(db).scan_directory(str(root), background_tasks=tasks)

    assert result.errors == []
    # 3 assets (2 vídeos + 1 pdf) -> UNA tarea de lote por pasada.
    assert len(tasks.tasks) == 1
    assert db.scalars(select(ExtractedMetadata)).first() is None

    tasks.run_all()
    meta = db.scalars(select(ExtractedMetadata)).first()
    assert meta is not None
    assert meta.title == "Libro Escaneado"


def test_scan_directory_sync_extracts_before_returning(db: Session, tmp_path: Path):
    root = _make_library(tmp_path)

    result = ScannerManager(db).scan_directory(str(root))

    assert result.errors == []
    meta = db.scalars(select(ExtractedMetadata)).first()
    assert meta is not None
    assert meta.title == "Libro Escaneado"


def test_direct_scan_keeps_per_asset_background_tasks(db: Session, tmp_path: Path):
    """Sin manager no hay pasada: el scan() directo programa por asset."""
    course_dir = tmp_path / "Curso Suelto"
    course_dir.mkdir()
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    (course_dir / "02 tema.mp4").write_bytes(b"fake video")
    tasks = _CollectingBackgroundTasks()

    created, _ = CourseScanner().scan(db, course_dir, None, tasks)

    assert created is True
    assert len(tasks.tasks) == 2


@pytest.mark.parametrize("missing", [True, False])
def test_extract_batch_skips_missing_or_gone_assets(db: Session, tmp_path: Path, missing: bool):
    good = _make_book_with_pdf(db, _write_pdf(tmp_path / "bueno.pdf", "Bueno", "Autora"))
    if missing:
        ghost_id = uuid.uuid4()
    else:
        gone_path = tmp_path / "borrado.pdf"
        gone_path.write_bytes(b"x")
        gone = _make_book_with_pdf(db, gone_path)
        gone_path.unlink()
        ghost_id = gone.id

    extracted = ContentIntelligenceManager(db).extract_batch([ghost_id, good.id])

    assert extracted == 1
    meta = db.scalars(select(ExtractedMetadata)).first()
    assert meta is not None and meta.title == "Bueno"


def test_extract_and_index_commit_failure_returns_false_and_logs(
    db: Session, tmp_path: Path
):
    """Un fallo en el commit final de la vía unitaria se captura como en main:
    se registra con el mensaje histórico y extract_and_index devuelve False."""
    pdf_path = _write_pdf(tmp_path / "libro.pdf", "Libro", "Autora")
    asset = _make_book_with_pdf(db, pdf_path)

    with mock.patch.object(
        Session, "commit", side_effect=RuntimeError("fallo de commit")
    ), mock.patch.object(extractor_module.logger, "error") as mock_error:
        result = ContentIntelligenceManager(db).extract_and_index(asset.id)

    assert result is False
    assert mock_error.call_count == 1
    fmt, path_arg, err = mock_error.call_args.args
    assert fmt == "Error extrayendo metadatos de %s: %s"
    assert str(path_arg) == str(pdf_path.resolve())
    assert isinstance(err, RuntimeError)
