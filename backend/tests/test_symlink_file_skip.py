"""P5 regression: a file symlink inside a course must not break its scan.

Finding from the Blood study (2026-12-29): `iter_files_bounded` yielded
file symlinks, and a linked file and its target resolve to the same
persisted `file_path`, so the cold scan of the course died on
`UNIQUE constraint failed: media_asset.file_path` and rolled the whole
course back. Decision by Miguel (2026-12-29): file symlinks are
omitted from the walk — the same policy directory symlinks already
had — and the target is catalogued once, by its own path.
"""
import os
from pathlib import Path

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.models.course_structure import Lesson
from backend.app.models.resource import Course, MediaAsset
from backend.app.services.scanner import (
    VIDEO_EXTENSIONS,
    ScannerManager,
    iter_files_bounded,
)


def _touch(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\x00" * 64)


def test_walk_omits_file_symlinks_and_yields_target_by_its_own_path(
    tmp_path: Path,
):
    root = tmp_path / "lib"
    _touch(root / "01 Real.mp4")
    os.symlink(root / "01 Real.mp4", root / "02 Alias.mp4")
    os.symlink(root / "missing.mp4", root / "03 Broken.mp4")
    _touch(root / "sub" / "04 Otro.mp4")
    os.symlink(root / "01 Real.mp4", root / "sub" / "05 Alias.mp4")

    yielded = list(iter_files_bounded(root, VIDEO_EXTENSIONS, 3))

    assert yielded == [root / "01 Real.mp4", root / "sub" / "04 Otro.mp4"]


def test_cold_scan_of_course_with_file_symlink_succeeds(db: Session, tmp_path: Path):
    # The study scenario: a course whose folder holds a symlink to one
    # of its own videos. Before P5 this scan recorded the UNIQUE error
    # and persisted nothing; now the course scans clean and the real
    # file is catalogued exactly once.
    course_dir = tmp_path / "Curso Enlace"
    course_dir.mkdir()
    _touch(course_dir / "01 Real.mp4")
    os.symlink(course_dir / "01 Real.mp4", course_dir / "02 Alias.mp4")

    manager = ScannerManager(db)
    result = manager.scan_directory(str(tmp_path))

    assert result.errors == []
    assert result.discovered == 1
    assert result.created == 1

    course = db.scalars(select(Course)).one()
    assert course.title == "Curso Enlace"

    assets = db.scalars(
        select(MediaAsset).where(MediaAsset.resource_id == course.id)
    ).all()
    assert len(assets) == 1
    assert assets[0].file_name == "01 Real.mp4"
    assert assets[0].file_path == str((course_dir / "01 Real.mp4").resolve())

    lessons = db.scalars(select(Lesson)).all()
    assert len(lessons) == 1

    # A warm rescan stays clean and keeps exactly one asset.
    result2 = manager.scan_directory(str(tmp_path))
    assert result2.errors == []
    assets = db.scalars(
        select(MediaAsset).where(MediaAsset.resource_id == course.id)
    ).all()
    assert len(assets) == 1
