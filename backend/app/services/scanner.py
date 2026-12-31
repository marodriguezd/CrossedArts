import os
import json
import yaml
import uuid
from abc import ABC, abstractmethod
from typing import List, Optional, Dict, Any, Iterator
from pathlib import Path
from pydantic import BaseModel
from sqlalchemy.orm import Session
from sqlalchemy import select

from backend.app.core.library_paths import INBOX_DIRNAME, resolve_stored_path, store_path
from backend.app.core.logging import get_logger
from backend.app.core.mime import guess_mime_type
from backend.app.models.resource import Course, Book, MediaAsset
from backend.app.models.base import ResourceStatus, CourseDifficulty

logger = get_logger("services.scanner")

VIDEO_EXTENSIONS = [".mp4", ".webm", ".mov", ".mkv", ".avi"]
BOOK_EXTENSIONS = [".pdf", ".epub"]

DEFAULT_MAX_DEPTH = 3
MAX_SCAN_DEPTH = 8
RESOURCE_FILE_DEPTH = 3

# Legacy organizer-folder hints (compatibility). Used as a fallback ONLY when no
# metadata exists, never as the sole signal: primary detection is direct content
# (videos / pdf / epub) or explicit metadata.
COURSE_FOLDER_HINTS = {"courses", "cursos"}


def iter_files_bounded(
    path: Path, extensions: List[str], max_depth: int
) -> Iterator[Path]:
    """Walk `path` in a bounded, sorted way, yielding files with the given extensions."""
    path = Path(path)
    if not path.is_dir():
        return
    yield from _iter_dir_bounded(path, extensions, max_depth, depth=0)


def _iter_dir_bounded(
    dirpath: Path, extensions: List[str], max_depth: int, depth: int
) -> Iterator[Path]:
    """scandir twin of the historical os.walk loop: same order, same policy.

    Pre-order depth-first: a directory's matching files first (sorted
    by name), then its subdirectories (sorted by name). Files are
    yielded from depths 0..max_depth; descent stops at max_depth.
    Directory symlinks are never followed, and a directory that cannot
    be read is skipped in silence — both inherited from os.walk called
    without onerror. Classification matches os.walk too: an entry whose
    is_dir() fails counts as a file. File symlinks are the one decided
    divergence from os.walk: they are never yielded (see the per-file
    loop below).
    """
    try:
        with os.scandir(dirpath) as it:
            entries = list(it)
    except OSError:
        return
    subdirs: List[os.DirEntry[str]] = []
    files: List[os.DirEntry[str]] = []
    for entry in entries:
        try:
            is_dir = entry.is_dir()
        except OSError:
            is_dir = False
        if is_dir:
            if not entry.is_symlink():
                subdirs.append(entry)
        else:
            files.append(entry)
    # Per-file policy lives in this loop. File symlinks are skipped
    # before any extension classification (P5, decision by Miguel,
    # 2026-12-29 — the same policy directories already had): a linked
    # file and its target resolve to the same persisted file_path, so
    # yielding both violates UNIQUE media_asset.file_path and rolls
    # back the whole resource scan. The target itself is still yielded
    # when the walk reaches it by its own path.
    # The suffix comes from pathlib itself, never a hand-rolled rule:
    # its edge semantics ('..mp4', 'clip.') changed in Python 3.14,
    # and the contract is whatever the running pathlib does.
    for entry in sorted(files, key=lambda e: e.name):
        if entry.is_symlink():
            continue
        if Path(entry.name).suffix.lower() in extensions:
            yield dirpath / entry.name
    if depth >= max_depth:
        return
    for entry in sorted(subdirs, key=lambda e: e.name):
        yield from _iter_dir_bounded(
            dirpath / entry.name, extensions, max_depth, depth + 1
        )


class ScanResult(BaseModel):
    discovered: int = 0
    created: int = 0
    updated: int = 0
    errors: List[str] = []
    warnings: List[str] = []


class _PassAborted(Exception):
    """Internal control flow: a resource scan failed mid-pass.

    The error is already recorded in the ScanResult; the atomic pass
    stops here and scan_directory rolls everything back.
    """


class BaseScanner(ABC):
    def __init__(self, resource_type: str):
        self.resource_type = resource_type
        # Set by ScannerManager for the duration of a scan_directory pass:
        # asset ids are collected here and extracted as ONE batch at the
        # end of the pass. None (direct scan() calls) keeps the per-asset
        # scheduling behavior.
        self._extraction_queue: Optional[List[uuid.UUID]] = None
        # True while a ScannerManager pass owns the session: the manager
        # runs the whole pass in ONE transaction (commits once at the
        # end, rolls back everything if the pass recorded an error), so
        # a managed scanner must not commit per resource — see _commit.
        # False (direct scan() calls) keeps the historical per-resource
        # commit behavior.
        self._managed_pass: bool = False

    @abstractmethod
    def can_handle(self, path: Path, metadata: Optional[Dict[str, Any]]) -> bool:
        """Whether this scanner can handle the given directory."""
        pass

    @abstractmethod
    def scan(self, db: Session, path: Path, metadata: Optional[Dict[str, Any]], background_tasks: Optional[Any] = None) -> tuple[bool, bool]:
        """Procesa el recurso de aprendizaje en el path dado."""
        pass

    def load_metadata(self, path: Path) -> Optional[Dict[str, Any]]:
        """
        Carga la metadata de forma priorizada: metadata.json > metadata.yaml.
        """
        json_path = path / "metadata.json"
        yaml_path = path / "metadata.yaml"

        if json_path.is_file():
            try:
                with open(json_path, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception as e:
                raise ValueError(f"Error parseando metadata.json en {path}: {str(e)}")

        if yaml_path.is_file():
            try:
                with open(yaml_path, "r", encoding="utf-8") as f:
                    return yaml.safe_load(f)
            except Exception as e:
                raise ValueError(f"Error parseando metadata.yaml en {path}: {str(e)}")

        return None

    def _commit(self, db: Session) -> None:
        """Commit at a resource boundary — or only flush inside a pass.

        During a ScannerManager pass the manager owns the transaction
        and commits once when the pass ends, so the scanner just
        flushes: its rows stay visible to the rest of the pass and are
        covered by the pass-level commit (or by its rollback when the
        pass fails — atomic pass, P2). Outside a pass, a direct scan()
        commits exactly as it always has.
        """
        if self._managed_pass:
            db.flush()
        else:
            db.commit()

    @staticmethod
    def _has_parent_hint(path: Path, hints: set) -> bool:
        """Does any parent folder carry a legacy organizer name?"""
        return any(part.lower() in hints for part in path.parts[:-1])

    def _schedule_extraction(self, db: Session, asset_id, background_tasks: Optional[Any]) -> None:
        """Schedule (or run) content extraction for an asset.

        During a ScannerManager pass the id is queued and the manager
        runs ONE batched extraction when the pass ends; outside a pass
        (direct scan() calls) the per-asset behavior is unchanged.
        """
        if self._extraction_queue is not None:
            self._extraction_queue.append(asset_id)
            return
        if background_tasks is not None:
            def run_background_extraction(asset_id=asset_id):
                # Importada al llamar: los tests parchean la factoría con su BD.
                from backend.app.core.database import SessionLocal
                from backend.app.services.extractor import ContentIntelligenceManager
                db_local = SessionLocal()
                try:
                    manager = ContentIntelligenceManager(db_local)
                    manager.extract_and_index(asset_id, commit=True)
                finally:
                    db_local.close()
            background_tasks.add_task(run_background_extraction)
        else:
            from backend.app.services.extractor import ContentIntelligenceManager
            ContentIntelligenceManager(db).extract_and_index(asset_id, commit=True)


class CourseScanner(BaseScanner):
    def __init__(self):
        super().__init__("course")

    def can_handle(self, path: Path, metadata: Optional[Dict[str, Any]]) -> bool:
        if metadata and metadata.get("resource_type") == "course":
            return True
        if metadata and metadata.get("resource_type") not in (None, "course"):
            return False
        if not path.is_dir():
            return False
        if any(p.suffix.lower() in VIDEO_EXTENSIONS for p in path.iterdir() if p.is_file()):
            return True
        # 3. Compatibility: folder under a legacy container (Courses/...). The
        # container itself is never classified (its direct files would already
        # have matched in step 2).
        if self._has_parent_hint(path, COURSE_FOLDER_HINTS):
            return True
        return False

    def scan(self, db: Session, path: Path, metadata: Optional[Dict[str, Any]], background_tasks: Optional[Any] = None) -> tuple[bool, bool]:
        # Stored form (relative under the library root) is the identity;
        # the legacy absolute form is matched too, so libraries scanned
        # before the root existed keep matching until the maintenance
        # pass relativizes them.
        source_path = store_path(path)
        resolved_source = str(path.resolve())

        stmt = select(Course).where(Course.source_path.in_([source_path, resolved_source]))
        course = db.scalars(stmt).first()

        created = False
        updated = False

        title = path.name
        description = None
        category = "General"
        difficulty = CourseDifficulty.BEGINNER

        if metadata:
            title = metadata.get("title", title)
            description = metadata.get("description", description)
            category = metadata.get("category", category)
            diff_str = metadata.get("difficulty", "beginner").upper()
            if diff_str in CourseDifficulty.__members__:
                difficulty = CourseDifficulty[diff_str]

        if not course:
            course = Course(
                id=uuid.uuid4(),
                title=title,
                description=description,
                category=category,
                status=ResourceStatus.NOT_STARTED,
                source_path=source_path,
                difficulty=difficulty
            )
            db.add(course)
            created = True
        else:
            # The description only takes part when the scan
            # actually carries one (same rule the book scanner
            # follows). A user can write a real description via
            # the API after the course is catalogued; comparing it
            # against the ABSENT scan value marked the course
            # updated on the rescan — and the write below stored
            # the absent value, erasing the user's text. A scan
            # without a description neither compares nor
            # overwrites the stored one; a scan with one compares
            # honestly, and a real change is written once and then
            # converges.
            if (course.title != title or
                (description is not None and course.description != description) or
                course.category != category or
                 course.difficulty != difficulty):
                course.title = title
                if description is not None:
                    course.description = description
                course.category = category
                course.difficulty = difficulty
                db.add(course)
                updated = True

        self._commit(db)

        # Bounded walk: the filesystem is never traversed without a limit.
        video_files = list(iter_files_bounded(path, VIDEO_EXTENSIONS, RESOURCE_FILE_DEPTH))

        # Cache all existing media assets for this course to avoid N+1 queries in loops.
        # Keyed by RESOLVED path: the stored form may be relative (under
        # the library root) while the walk yields absolute paths.
        existing_assets_list = db.scalars(
            select(MediaAsset).where(MediaAsset.resource_id == course.id)
        ).all()
        existing_assets_by_path = {str(resolve_stored_path(a.file_path)): a for a in existing_assets_list}

        from backend.app.models.course_structure import Module, Lesson

        stmt_modules = select(Module).where(Module.course_id == course.id)
        existing_modules = db.scalars(stmt_modules).all()

        if not existing_modules and path.is_dir():
            default_mod = Module(id=uuid.uuid4(), course_id=course.id, title="Contenido Principal", order_index=1)
            db.add(default_mod)
            self._commit(db)

            for idx, vf in enumerate(video_files, start=1):
                lesson_title = vf.stem
                lesson = Lesson(
                    id=uuid.uuid4(),
                    module_id=default_mod.id,
                    title=lesson_title,
                    is_completed=False,
                    order_index=idx
                )
                db.add(lesson)
                db.flush()

                asset = MediaAsset(
                    id=uuid.uuid4(),
                    resource_id=course.id,
                    lesson_id=lesson.id,
                    media_type="video",
                    file_path=store_path(vf),
                    file_name=vf.name,
                    file_size=vf.stat().st_size if vf.exists() else 0,
                    mime_type=guess_mime_type(vf)
                )
                db.add(asset)
                db.flush()
                self._schedule_extraction(db, asset.id, background_tasks)

        else:
            # Lessons already exist: preload them ONCE (avoids N+1 in the loop).
            stmt_les = (
                select(Lesson)
                .join(Lesson.module)
                .where(Lesson.module.has(course_id=course.id))
            )
            course_lessons = db.scalars(stmt_les).all()

            for file_path in video_files:
                existing_asset = existing_assets_by_path.get(str(file_path.resolve()))
                if existing_asset:
                    if not existing_asset.extracted_metadata:
                        self._schedule_extraction(db, existing_asset.id, background_tasks)
                    continue

                lesson_match = self._match_lesson(course_lessons, file_path)

                asset = MediaAsset(
                    id=uuid.uuid4(),
                    resource_id=course.id,
                    lesson_id=lesson_match.id if lesson_match else None,
                    media_type="video",
                    file_path=store_path(file_path),
                    file_name=file_path.name,
                    file_size=file_path.stat().st_size if file_path.exists() else 0,
                    mime_type=guess_mime_type(file_path)
                )
                db.add(asset)
                db.flush()
                existing_assets_by_path[str(resolve_stored_path(asset.file_path))] = asset
                self._schedule_extraction(db, asset.id, background_tasks)

        self._commit(db)
        return created, updated

    @staticmethod
    def _normalize_title(value: str) -> str:
        import re
        import unicodedata

        text = unicodedata.normalize("NFD", str(value))
        text = "".join(c for c in text if unicodedata.category(c) != "Mn").lower()
        text = re.sub(r"^[\d\s._-]+", "", text)
        return re.sub(r"[^a-z0-9]+", " ", text).strip()

    def _match_lesson(self, lessons: list, file_path: Path):
        """Match a video file to a lesson from the course's preloaded list. Never invents relations: leading number -> `order_index`, else normalized title."""
        import re

        match = re.search(r"^\d+", file_path.name)
        if match:
            order_num = int(match.group())
            for lesson in lessons:
                if lesson.order_index == order_num:
                    return lesson

        normalized_stem = self._normalize_title(file_path.stem)
        if normalized_stem:
            for lesson in lessons:
                if self._normalize_title(lesson.title) == normalized_stem:
                    return lesson
        return None



class BookScanner(BaseScanner):
    def __init__(self):
        super().__init__("book")

    def can_handle(self, path: Path, metadata: Optional[Dict[str, Any]]) -> bool:
        if metadata and metadata.get("resource_type") == "book":
            return True
        if metadata and metadata.get("resource_type") not in (None, "book"):
            return False
        if not path.is_dir():
            return False
        return any(p.suffix.lower() in BOOK_EXTENSIONS for p in path.iterdir() if p.is_file())

    def scan(self, db: Session, path: Path, metadata: Optional[Dict[str, Any]], background_tasks: Optional[Any] = None) -> tuple[bool, bool]:
        # Same identity rule as CourseScanner: stored form first,
        # legacy absolute form matched as fallback.
        source_path = store_path(path)
        resolved_source = str(path.resolve())

        stmt = select(Book).where(Book.source_path.in_([source_path, resolved_source]))
        book = db.scalars(stmt).first()

        created = False
        updated = False

        title = path.name
        description = None
        category = "General"
        author = "Desconocido"

        book_files = list(iter_files_bounded(path, BOOK_EXTENSIONS, RESOURCE_FILE_DEPTH))

        if metadata:
            title = metadata.get("title", title)
            description = metadata.get("description", description)
            category = metadata.get("category", category)
            author = metadata.get("author", author)

        if not book:
            book = Book(
                id=uuid.uuid4(),
                title=title,
                description=description if description is not None else (f"Archivo: {book_files[0].name}" if book_files else None),
                category=category,
                status=ResourceStatus.NOT_STARTED,
                source_path=source_path,
                author=author,
                reading_percentage=0.0
            )
            db.add(book)
            created = True
        else:
            # The description only takes part when the scan
            # actually carries one. Creation defaults the stored
            # description to «Archivo: <first file>» when the
            # metadata has none, and a user can replace it with a
            # real one afterwards; comparing either against the
            # ABSENT scan value marked the book updated on EVERY
            # rescan, forever — and the write below never stores
            # an absent value, so the comparison could never
            # converge. A scan without a description neither
            # compares nor overwrites the stored one; a scan with
            # one compares honestly, and a real change is written
            # once and then converges. Both writes (the creation
            # default above and the write below) key on the same
            # `is not None` as this comparison, so an explicitly
            # empty description in the metadata is stored as-is
            # and converges too, instead of marking the book
            # updated on every rescan.
            if (book.title != title or
                (description is not None and book.description != description) or
                book.category != category or
                 book.author != author):
                book.title = title
                book.category = category
                book.author = author
                if description is not None:
                    book.description = description
                db.add(book)
                updated = True

        self._commit(db)

        # Cache all existing media assets for this book to avoid N+1 queries in loop.
        # Keyed by RESOLVED path, like CourseScanner: stored may be relative.
        existing_assets_list = db.scalars(
            select(MediaAsset).where(MediaAsset.resource_id == book.id)
        ).all()
        existing_assets_by_path = {str(resolve_stored_path(a.file_path)): a for a in existing_assets_list}

        for p in book_files:
            # Evitar duplicados por ruta resuelta.
            existing_asset = existing_assets_by_path.get(str(p.resolve()))

            if existing_asset:
                if not existing_asset.extracted_metadata:
                    self._schedule_extraction(db, existing_asset.id, background_tasks)
                continue

            mtype = "pdf" if p.suffix.lower() == ".pdf" else "epub"
            mime = guess_mime_type(p)

            asset = MediaAsset(
                id=uuid.uuid4(),
                resource_id=book.id,
                lesson_id=None,
                media_type=mtype,
                file_path=store_path(p),
                file_name=p.name,
                file_size=p.stat().st_size if p.exists() else 0,
                mime_type=mime
            )
            db.add(asset)
            db.flush()
            existing_assets_by_path[str(resolve_stored_path(asset.file_path))] = asset
            self._schedule_extraction(db, asset.id, background_tasks)

        self._commit(db)
        return created, updated


class ScannerManager:
    def __init__(self, db: Session):
        self.db = db
        self.scanners: List[BaseScanner] = [
            CourseScanner(),
            BookScanner()
        ]

    def scan_directory(
        self,
        library_path: str,
        background_tasks: Optional[Any] = None,
        max_depth: int = DEFAULT_MAX_DEPTH,
    ) -> ScanResult:
        """Scan the root directory, delegating detection to the scanners."""
        result = ScanResult()
        root = Path(library_path)

        if not root.is_dir():
            result.errors.append(f"El directorio raíz {library_path} no es un directorio válido.")
            return result

        try:
            bounded_depth = max(1, min(int(max_depth), MAX_SCAN_DEPTH))
        except (TypeError, ValueError):
            bounded_depth = DEFAULT_MAX_DEPTH

        # Collect every extraction scheduled during the pass and run them
        # as ONE batch when the walk ends (see _run_queued_extractions).
        # The whole pass runs in ONE transaction owned here (P2, atomic
        # pass — decision by Miguel, 2026-12-29): scanners only flush
        # while _managed_pass is set, this method commits once at the
        # end, and the first resource failure aborts the pass and rolls
        # back everything — no partial progress persists, unlike the
        # historical per-resource commits. (Continuing the walk past a
        # failure would need per-resource savepoints, but on SQLite the
        # first SAVEPOINT *is* the transaction and its RELEASE commits,
        # so savepoints cannot isolate resources inside a pass on this
        # stack.) Counters and error strings in the ScanResult are
        # unchanged: they describe the pass up to the failure.
        extraction_queue: List[uuid.UUID] = []
        for scanner in self.scanners:
            scanner._extraction_queue = extraction_queue
            scanner._managed_pass = True
        try:
            self._walk_directory(root, depth=0, max_depth=bounded_depth, result=result, background_tasks=background_tasks)
        except _PassAborted:
            pass  # The failing resource's error is already in result.
        except Exception as e:
            logger.error("Error durante el escaneo de %s: %s", library_path, e)
            result.errors.append(f"Error durante el escaneo de directorios: {str(e)}")
        finally:
            for scanner in self.scanners:
                scanner._extraction_queue = None
                scanner._managed_pass = False

        if result.errors:
            self.db.rollback()
        else:
            try:
                self.db.commit()
            except Exception as e:
                self.db.rollback()
                logger.error("Error durante el escaneo de %s: %s", library_path, e)
                result.errors.append(f"Error durante el escaneo de directorios: {str(e)}")

        # A rolled-back pass has no assets to extract: its queued ids
        # point at rows that no longer exist.
        if extraction_queue and not result.errors:
            self._run_queued_extractions(extraction_queue, background_tasks)

        return result

    def _run_queued_extractions(
        self, asset_ids: List[uuid.UUID], background_tasks: Optional[Any]
    ) -> None:
        """Run the pass's queued extractions as a single batch.

        With background tasks this is ONE task (one session, one commit
        for the whole batch) instead of one task per asset; without
        them it runs synchronously in the scan session before
        scan_directory returns.
        """
        if background_tasks is not None:
            def run_background_extraction_batch(asset_ids: List[uuid.UUID] = asset_ids):
                # Importada al llamar: los tests parchean la factoría con su BD.
                from backend.app.core.database import SessionLocal
                from backend.app.services.extractor import ContentIntelligenceManager
                db_local = SessionLocal()
                try:
                    ContentIntelligenceManager(db_local).extract_batch(asset_ids)
                finally:
                    db_local.close()
            background_tasks.add_task(run_background_extraction_batch)
        else:
            from backend.app.services.extractor import ContentIntelligenceManager
            try:
                ContentIntelligenceManager(self.db).extract_batch(asset_ids)
            except Exception as e:
                logger.error("Error durante la extracción en lote: %s", e)

    def _walk_directory(
        self,
        path: Path,
        depth: int,
        max_depth: int,
        result: ScanResult,
        background_tasks: Optional[Any] = None,
    ) -> None:
        """Walk `path`; once a scanner claims it, stop descending."""
        handled = self._process_directory(path, result, background_tasks)
        if handled:
            return

        if depth >= max_depth:
            return

        try:
            children = sorted(
                (child for child in path.iterdir() if child.is_dir() and not child.is_symlink()),
                key=lambda p: p.name.lower(),
            )
        except OSError as e:
            result.warnings.append(f"No se pudo leer {path}: {str(e)}")
            return

        for child in children:
            # The device inbox (V6a) sits directly under the scanned
            # root and is never walked: its content awaits the host's
            # review and must not catalogue itself. The exclusion is
            # by exact name and only at the root — a folder that
            # happens to share the name deeper in the tree is
            # ordinary content.
            if depth == 0 and child.name == INBOX_DIRNAME:
                continue
            self._walk_directory(child, depth + 1, max_depth, result, background_tasks)

    def _process_directory(self, path: Path, result: ScanResult, background_tasks: Optional[Any] = None) -> bool:
        """Try the available scanners on a directory."""
        try:
            metadata = self.scanners[0].load_metadata(path)
        except Exception as e:
            result.warnings.append(str(e))
            metadata = None

        for scanner in self.scanners:
            if scanner.can_handle(path, metadata):
                try:
                    result.discovered += 1
                    created, updated = scanner.scan(self.db, path, metadata, background_tasks)
                    if created:
                        result.created += 1
                    if updated:
                        result.updated += 1
                    return True
                except Exception as e:
                    # Historical error surface, verbatim — but the
                    # pass is atomic now: record it and stop, the
                    # manager rolls back the whole pass.
                    result.errors.append(f"Error escaneando {path} con {scanner.__class__.__name__}: {str(e)}")
                    raise _PassAborted() from e

        if metadata:
            result.warnings.append(
                f"Directorio {path} contiene metadata pero ningún scanner registrado pudo procesarlo."
            )
        return False
