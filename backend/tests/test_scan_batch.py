"""P2 (pasada de optimización): escaneo en lote — pasada atómica.

`scan_directory` corre la pasada entera en UNA transacción (decisión de
Miguel, 2026-12-29): los scanners solo hacen flush dentro de la pasada,
el manager confirma una vez al final, y el primer fallo de un recurso
detiene la pasada y la revierte entera — sin progreso parcial
persistido, a diferencia de los commits por recurso históricos. (En
SQLite el primer SAVEPOINT es la transacción y su RELEASE confirma, así
que no hay aislamiento por recurso dentro de la pasada en esta pila: la
atomicidad manda y la pasada se detiene.) La superficie de `ScanResult`
(contadores y textos de error) no cambia: describe la pasada hasta el
fallo. El scan() directo sin manager conserva los commits por recurso.
"""
from pathlib import Path
from unittest import mock

from sqlalchemy import event, select
from sqlalchemy.orm import Session

from backend.app.models.resource import Book, Course, MediaAsset
from backend.app.services.scanner import BookScanner, CourseScanner, ScannerManager


class _CollectingBackgroundTasks:
    def __init__(self):
        self.tasks = []

    def add_task(self, func, *args, **kwargs):
        self.tasks.append((func, args, kwargs))


def _make_library(tmp_path: Path) -> Path:
    root = tmp_path / "Biblioteca"
    course_dir = root / "Courses" / "Curso Bueno"
    course_dir.mkdir(parents=True)
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    (course_dir / "02 tema.mp4").write_bytes(b"fake video")
    book_dir = root / "Libros"
    book_dir.mkdir(parents=True)
    (book_dir / "libro.pdf").write_bytes(b"fake pdf")
    return root


def _count_commits(db: Session):
    """Escucha los COMMIT reales del engine mientras dura el bloque."""
    engine = db.get_bind()
    commits = []
    listener = lambda conn: commits.append(1)  # noqa: E731
    event.listen(engine, "commit", listener)
    return commits, lambda: event.remove(engine, "commit", listener)


def test_scan_directory_commits_once_per_pass(db: Session, tmp_path: Path):
    root = _make_library(tmp_path)
    tasks = _CollectingBackgroundTasks()

    commits, unlisten = _count_commits(db)
    try:
        result = ScannerManager(db).scan_directory(str(root), background_tasks=tasks)
    finally:
        unlisten()

    assert result.errors == []
    assert (result.discovered, result.created, result.updated) == (2, 2, 0)
    # 2 recursos escaneados y UNA sola confirmación: la de la pasada.
    # (Con los commits por recurso históricos serían >= 5.)
    assert len(commits) == 1
    # La extracción sigue siendo un lote por pasada (P1).
    assert len(tasks.tasks) == 1
    # Y lo confirmado es visible desde otra sesión.
    assert db.scalars(select(Course)).first() is not None
    assert db.scalars(select(Book)).first() is not None


def test_failed_pass_persists_nothing_and_records_the_error(db: Session, tmp_path: Path):
    root = _make_library(tmp_path)
    tasks = _CollectingBackgroundTasks()

    # El curso se escanea bien; el libro revienta a mitad de pasada.
    with mock.patch.object(
        BookScanner, "scan", side_effect=RuntimeError("libro roto")
    ):
        result = ScannerManager(db).scan_directory(str(root), background_tasks=tasks)

    # La superficie de error es la histórica, con el mismo formato.
    assert len(result.errors) == 1
    assert "Error escaneando" in result.errors[0]
    assert "con BookScanner: libro roto" in result.errors[0]
    # Los contadores describen la pasada intentada, como siempre.
    assert result.discovered == 2
    assert result.created == 1

    # Atomicidad: ni el curso bueno ni nada de la pasada queda persistido.
    assert db.scalars(select(Course)).all() == []
    assert db.scalars(select(Book)).all() == []
    assert db.scalars(select(MediaAsset)).all() == []
    # Sin assets persistidos no hay extracción que drenar.
    assert tasks.tasks == []


def test_warning_does_not_roll_back_the_pass(db: Session, tmp_path: Path):
    """Un aviso (metadata ilegible) no es un error: la pasada confirma."""
    root = _make_library(tmp_path)
    broken = root / "Courses" / "Curso Roto"
    broken.mkdir(parents=True)
    (broken / "metadata.json").write_text("{invalid json:}", encoding="utf-8")

    result = ScannerManager(db).scan_directory(str(root))

    assert result.errors == []
    assert len(result.warnings) == 1
    assert "Error parseando metadata.json" in result.warnings[0]
    # Curso bueno, libro y el curso del aviso (por heurística) persisten.
    assert len(db.scalars(select(Course)).all()) == 2
    assert db.scalars(select(Book)).first() is not None


def test_direct_scan_keeps_per_resource_commits(db: Session, tmp_path: Path):
    """Sin manager no hay pasada: el scan() directo confirma por recurso."""
    course_dir = tmp_path / "Curso Suelto"
    course_dir.mkdir()
    (course_dir / "01 intro.mp4").write_bytes(b"fake video")
    tasks = _CollectingBackgroundTasks()

    commits, unlisten = _count_commits(db)
    try:
        created, _ = CourseScanner().scan(db, course_dir, None, tasks)
    finally:
        unlisten()

    assert created is True
    # Curso + módulo por defecto + cierre: los 3 commits históricos.
    assert len(commits) == 3
    # Y la programación de extracción sigue por asset (P1).
    assert len(tasks.tasks) == 1
