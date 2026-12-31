"""El escáner de cursos no debe borrar la descripción del usuario.

Defecto preexistente verificado por la crítica fresca de V8
(sonda D): un curso con descripción escrita por el usuario (vía el
PATCH de recursos) cuya carpeta NO trae descripción en su metadata
perdía la descripción en la primera pasada de re-escaneo — quedaba
en None y la pasada marcaba «actualizado». Como el vigilante de la
biblioteca re-escanea solo (V1/V2), era pérdida de texto del
usuario en una operación rutinaria.

La semántica que se pinea aquí es la que la ronda de V8 dejó en el
escáner de libros: un escaneo que no trae descripción ni la compara
ni la sobrescribe — la guardada se conserva —; un escaneo que SÍ
trae descripción la aplica y converge (el cambio real se detecta
una vez).
"""
import json
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.models.resource import Course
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


def _make_course_dir(root: Path, name: str = "Curso del usuario") -> Path:
    course_dir = root / name
    course_dir.mkdir()
    (course_dir / "leccion.mp4").write_bytes(b"video")
    return course_dir


def test_course_user_description_survives_rescans_without_metadata(
    db: Session, tmp_path: Path
):
    """Sonda D: descripción real guardada (la que el usuario
    escribió vía PATCH) y carpeta sin metadata — el escaneo no trae
    descripción, así que no participa: no la borra ni marca
    «actualizado» nunca."""
    _make_course_dir(tmp_path)

    first = _scan_tree(db, tmp_path)
    assert first.created == 1

    course = db.scalars(select(Course)).one()
    assert course.description is None
    course.description = "Descripción escrita por el usuario"
    db.commit()

    for _ in range(2):
        rescan = _scan_tree(db, tmp_path)
        assert rescan.created == 0
        assert rescan.updated == 0
    db.refresh(course)
    assert course.description == "Descripción escrita por el usuario"


def test_course_without_description_converges(db: Session, tmp_path: Path):
    """Sin descripción en ningún sitio, la pasada sin cambios no
    crea ni actualiza nada y la descripción sigue ausente."""
    _make_course_dir(tmp_path)

    first = _scan_tree(db, tmp_path)
    assert first.created == 1

    for _ in range(2):
        rescan = _scan_tree(db, tmp_path)
        assert rescan.created == 0
        assert rescan.updated == 0
    course = db.scalars(select(Course)).one()
    assert course.description is None


def test_course_real_description_change_is_written_once_and_converges(
    db: Session, tmp_path: Path
):
    """Un cambio real de descripción vía metadata.json se detecta,
    se escribe una vez y la pasada siguiente converge."""
    course_dir = _make_course_dir(tmp_path, "Curso con metadata")
    metadata_file = course_dir / "metadata.json"

    metadata_file.write_text(
        json.dumps({"resource_type": "course", "description": "Real A"}),
        encoding="utf-8",
    )
    first = _scan_tree(db, tmp_path)
    assert first.created == 1
    course = db.scalars(select(Course)).one()
    assert course.description == "Real A"

    metadata_file.write_text(
        json.dumps({"resource_type": "course", "description": "Real B"}),
        encoding="utf-8",
    )
    changed = _scan_tree(db, tmp_path)
    assert changed.updated == 1
    db.refresh(course)
    assert course.description == "Real B"

    settled = _scan_tree(db, tmp_path)
    assert settled.created == 0
    assert settled.updated == 0
