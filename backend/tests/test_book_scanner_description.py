"""La descripción vacía de un libro no marca «actualizado» perpetuo.

Último resto de la familia de convergencia del escáner, verificado
por la crítica fresca de la pieza de cursos (su LOW-1, sonda P4):
en `BookScanner` la comparación de la descripción usa
`is not None` pero las escrituras usaban verdad — la de creación
con `description or <sintética>` y la de actualización con
`if description:` —, así que un libro con `description: ""`
explícita en su metadata.json quedaba con la sintética guardada y
cada re-escaneo lo marcaba «actualizado» para siempre: la
comparación nunca podía converger.

La semántica que se pinea aquí es la de `CourseScanner` tras la
PR #135: la descripción participa — en la creación y en la
actualización — siempre que el escaneo traiga una (`is not None`);
la sintética «Archivo: <primer fichero>» es el valor por defecto
solo cuando la metadata no trae ninguna (None).
"""
import json
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.models.resource import Book
from backend.app.services.scanner import ScannerManager


class _CollectingBackgroundTasks:
    """La extracción queda encolada, no ejecutada (patrón de la casa)."""

    def __init__(self):
        self.tasks = []

    def add_task(self, func, *args, **kwargs):
        self.tasks.append((func, args, kwargs))


def _scan_tree(db: Session, root: Path):
    return ScannerManager(db).scan_directory(
        str(root), background_tasks=_CollectingBackgroundTasks()
    )


def _make_book_dir(root: Path, description: str) -> Path:
    book_dir = root / "Libro con metadata"
    book_dir.mkdir()
    (book_dir / "libro.pdf").write_bytes(b"pdf")
    (book_dir / "metadata.json").write_text(
        json.dumps({"resource_type": "book", "description": description}),
        encoding="utf-8",
    )
    return book_dir


def test_book_empty_description_is_stored_and_converges(
    db: Session, tmp_path: Path
):
    """Sonda P4: `description: ""` explícita en la metadata — la
    primera pasada registra el libro con la descripción que trae
    el escaneo (la vacía, no la sintética) y las pasadas
    siguientes no marcan «actualizado»: converge."""
    _make_book_dir(tmp_path, "")

    first = _scan_tree(db, tmp_path)
    assert first.created == 1
    book = db.scalars(select(Book)).one()
    assert book.description == ""

    for _ in range(2):
        rescan = _scan_tree(db, tmp_path)
        assert rescan.created == 0
        assert rescan.updated == 0
    db.refresh(book)
    assert book.description == ""


def test_book_description_emptied_by_metadata_is_written_once_and_converges(
    db: Session, tmp_path: Path
):
    """La esquina por la rama de actualización: un libro con una
    descripción real guardada cuya metadata pasa a traer "" — el
    cambio se escribe una vez y la pasada siguiente converge (con
    la escritura por verdad, la comparación marcaba «actualizado»
    en cada pasada para siempre)."""
    book_dir = _make_book_dir(tmp_path, "Real A")

    first = _scan_tree(db, tmp_path)
    assert first.created == 1
    book = db.scalars(select(Book)).one()
    assert book.description == "Real A"

    (book_dir / "metadata.json").write_text(
        json.dumps({"resource_type": "book", "description": ""}),
        encoding="utf-8",
    )
    changed = _scan_tree(db, tmp_path)
    assert changed.updated == 1
    db.refresh(book)
    assert book.description == ""

    for _ in range(2):
        rescan = _scan_tree(db, tmp_path)
        assert rescan.created == 0
        assert rescan.updated == 0
