"""Light duplicate package (V4a): the library, minus the media bytes.

The vision's duplicate doctrine (decision 2): what travels to a
device is the catalogue — data, knowledge graph, progress, covers
and subtitles — while video is NEVER copied, only streamed (V5).
This module builds that package on demand as a single ZIP:

- `manifest.json` — format, version, generation time and counts.
  `covers_missing` counts resources whose stored cover reference
  produced no package entry (the file is absent on disk, or the
  reference is a remote URL this package cannot carry).
- `catalogue.json` — resources, course structure and media assets
  as METADATA ONLY: an asset contributes its id, parent resource,
  stored path, name, size and mime — never its bytes.
- `graph.json` — concepts and knowledge connections.
- `progress.json` — per-asset progress (the backend is a
  single-household store, so it is exported whole).
- `covers/<file>` — the cover files the catalogue references,
  deduplicated by file: two references to one file share an
  entry, while two distinct files that share a name get
  disambiguated entries (`cover-2.jpg`, `-3`, …) so no resource
  ever wears another's cover. A reference only produces an entry
  if it resolves — lexically, without following the reference
  itself out — to an image file under the covers dir or the
  bundled static dir; anything else counts in `covers_missing`.
- `subtitles/<asset-id>.vtt` — each asset's transcript rendered to
  WebVTT from its segments.

Serialisation is explicit, field by field: the package is a stable
contract for other devices, so nothing here dumps an ORM row raw.
"""
import io
import json
import os
import zipfile
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Optional

from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from backend.app.models.activity import MediaProgress
from backend.app.models.content import Transcript
from backend.app.models.course_structure import Lesson, Module, Task
from backend.app.models.knowledge import Concept, KnowledgeConnection
from backend.app.models.resource import Book, Course, LearningResource, MediaAsset
from backend.app.services.thumbnail import COVER_PROXY_PREFIX

PACKAGE_FORMAT = "crossedarts-duplicate"
PACKAGE_VERSION = 1

# The app's own cover-image set (ALLOWED_COVER_EXTENSIONS in
# api/ingestion.py): a reference that does not name an image is
# not a cover, whatever it points at. Defined here rather than
# imported — the api layer imports the services, never the other
# way round — but the set is that one.
COVER_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}


def _iso(value: Optional[datetime]) -> Optional[str]:
    return value.isoformat() if value is not None else None


def _enum_value(value: object) -> object:
    return value.value if isinstance(value, Enum) else value


def format_vtt_timestamp(seconds: float) -> str:
    """Seconds → `HH:MM:SS.mmm`, the WebVTT timestamp shape."""
    total_ms = max(0, int(round(seconds * 1000)))
    hours, remainder = divmod(total_ms, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    secs, millis = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{secs:02d}.{millis:03d}"


def render_transcript_vtt(transcript: Transcript) -> str:
    """Render one transcript to WebVTT from its segments, in time order."""
    lines = ["WEBVTT", ""]
    segments = sorted(
        transcript.segments, key=lambda segment: (segment.start_time, str(segment.id))
    )
    for segment in segments:
        lines.append(
            f"{format_vtt_timestamp(segment.start_time)} --> "
            f"{format_vtt_timestamp(segment.end_time)}"
        )
        lines.append(segment.text)
        lines.append("")
    return "\n".join(lines)


def _is_within(path: Path, root: Path) -> bool:
    """Lexical containment: `path` is `root` itself or lives under it."""
    return path == root or root in path.parents


def resolve_cover_file(
    cover_path: Optional[str],
    *,
    covers_dir: Path,
    static_dir: Path,
) -> Optional[Path]:
    """Resolve a stored cover reference to a local file, or None.

    Mirrors how the app itself resolves covers (see
    `services/thumbnail.py` and the cover-image route): the proxy
    prefix and `/static/covers/` name a file in `covers_dir`, other
    `/static/` paths live under the bundled static dir, and an
    absolute path is the file itself (ingestion stores covers that
    way). Remote URLs are not local files and resolve to None, as
    does anything whose file is absent on disk.

    Whatever the branch, the candidate must then pass two gates
    before a single byte is read — this package copies bytes
    straight from disk, so it confines at least as strictly as the
    routes that serve covers over HTTP:

    - **Image extension**: the suffix must be one of the app's
      cover extensions, so a reference pointing at media (an
      `.mp4`, an `.epub`) or at any other file produces no entry —
      the duplicate never carries media bytes, not even disguised
      as a cover.
    - **Lexical confinement**: the candidate, normalised
      lexically with NO symlink resolution, must live under
      `covers_dir` or `static_dir`. A reference that escapes
      lexically — a `/static/../` traversal, an absolute path
      elsewhere on disk — resolves to None. Symlinks INSIDE those
      roots keep the app's own stance (`serve_cover_image` follows
      them, and so does this package); what is closed is the
      reference escaping, not the symlink.
    """
    if not cover_path:
        return None
    if cover_path.startswith("http://") or cover_path.startswith("https://"):
        return None

    candidate: Optional[Path] = None
    if cover_path.startswith(COVER_PROXY_PREFIX + "/"):
        filename = cover_path[len(COVER_PROXY_PREFIX) + 1:]
        if filename and "/" not in filename and ".." not in filename:
            candidate = covers_dir / filename
    elif cover_path.startswith("/static/covers/"):
        filename = cover_path[len("/static/covers/"):]
        if filename and "/" not in filename and ".." not in filename:
            candidate = covers_dir / filename
    elif cover_path.startswith("/static/"):
        candidate = static_dir / cover_path[len("/static/"):]
    elif Path(cover_path).is_absolute():
        candidate = Path(cover_path)
    elif "/" not in cover_path and ".." not in cover_path:
        candidate = covers_dir / cover_path

    if candidate is None:
        return None
    if candidate.suffix.lower() not in COVER_IMAGE_EXTENSIONS:
        return None
    # abspath normalises lexically (`.`/`..` folded, made absolute)
    # without resolving symlinks — the confinement above is judged
    # on exactly that form.
    normalized = Path(os.path.abspath(candidate))
    roots = (Path(os.path.abspath(covers_dir)), Path(os.path.abspath(static_dir)))
    if not any(_is_within(normalized, root) for root in roots):
        return None
    if normalized.is_file():
        return normalized
    return None


def _resource_payload(resource: LearningResource, cover_entry: Optional[str]) -> dict:
    payload: dict = {
        "id": str(resource.id),
        "type": resource.type,
        "title": resource.title,
        "description": resource.description,
        "cover_path": resource.cover_path,
        "cover_entry": cover_entry,
        "category": resource.category,
        "status": _enum_value(resource.status),
        "source_path": resource.source_path,
        "created_at": _iso(resource.created_at),
        "updated_at": _iso(resource.updated_at),
    }
    if isinstance(resource, Course):
        payload["difficulty"] = _enum_value(resource.difficulty)
    elif isinstance(resource, Book):
        payload["author"] = resource.author
        payload["reading_percentage"] = resource.reading_percentage
    return payload


def _module_payload(module: Module) -> dict:
    return {
        "id": str(module.id),
        "course_id": str(module.course_id),
        "title": module.title,
        "order_index": module.order_index,
    }


def _lesson_payload(lesson: Lesson) -> dict:
    return {
        "id": str(lesson.id),
        "module_id": str(lesson.module_id),
        "title": lesson.title,
        "description": lesson.description,
        "duration_minutes": lesson.duration_minutes,
        "is_completed": lesson.is_completed,
        "lesson_type": _enum_value(lesson.lesson_type),
        "order_index": lesson.order_index,
    }


def _task_payload(task: Task) -> dict:
    return {
        "id": str(task.id),
        "course_id": str(task.course_id),
        "title": task.title,
        "description": task.description,
        "is_completed": task.is_completed,
        "completed_at": _iso(task.completed_at),
    }


def _asset_payload(asset: MediaAsset) -> dict:
    """An asset as metadata ONLY — its bytes never enter the package."""
    return {
        "id": str(asset.id),
        "resource_id": str(asset.resource_id),
        "lesson_id": str(asset.lesson_id) if asset.lesson_id is not None else None,
        "media_type": asset.media_type,
        "file_path": asset.file_path,
        "file_name": asset.file_name,
        "file_size": asset.file_size,
        "mime_type": asset.mime_type,
        "created_at": _iso(asset.created_at),
    }


def _concept_payload(concept: Concept) -> dict:
    return {
        "id": str(concept.id),
        "name": concept.name,
        "description": concept.description,
        "created_at": _iso(concept.created_at),
        "updated_at": _iso(concept.updated_at),
    }


def _connection_payload(connection: KnowledgeConnection) -> dict:
    return {
        "id": str(connection.id),
        "source_id": str(connection.source_id),
        "source_type": connection.source_type,
        "target_id": str(connection.target_id),
        "target_type": connection.target_type,
        "connection_type": connection.connection_type,
        "weight": connection.weight,
        "created_at": _iso(connection.created_at),
        "updated_at": _iso(connection.updated_at),
    }


def _progress_payload(progress: MediaProgress) -> dict:
    return {
        "media_asset_id": str(progress.media_asset_id),
        "last_position": progress.last_position,
        "duration": progress.duration,
        "is_watched": progress.is_watched,
        "updated_at": _iso(progress.updated_at),
    }


def _json_entry(payload: object) -> bytes:
    return json.dumps(payload, ensure_ascii=False, indent=2).encode("utf-8")


def build_duplicate_package(
    db: Session,
    *,
    covers_dir: Path,
    static_dir: Path,
    generated_at: Optional[datetime] = None,
) -> bytes:
    """Build the light-duplicate ZIP for the whole catalogue.

    On demand and in memory (household scale; no cache in this
    piece). The manifest travels first so a reader meets the counts
    before the payload.
    """
    generated = generated_at or datetime.now(timezone.utc)

    resources = db.scalars(
        select(LearningResource).order_by(
            LearningResource.created_at, LearningResource.id
        )
    ).all()
    modules = db.scalars(
        select(Module).order_by(Module.course_id, Module.order_index, Module.id)
    ).all()
    lessons = db.scalars(
        select(Lesson).order_by(Lesson.module_id, Lesson.order_index, Lesson.id)
    ).all()
    tasks = db.scalars(select(Task).order_by(Task.course_id, Task.id)).all()
    assets = db.scalars(
        select(MediaAsset).order_by(MediaAsset.created_at, MediaAsset.id)
    ).all()
    concepts = db.scalars(
        select(Concept).order_by(Concept.created_at, Concept.id)
    ).all()
    connections = db.scalars(
        select(KnowledgeConnection).order_by(
            KnowledgeConnection.created_at, KnowledgeConnection.id
        )
    ).all()
    progress_rows = db.scalars(
        select(MediaProgress).order_by(
            MediaProgress.created_at, MediaProgress.id
        )
    ).all()
    transcripts = db.scalars(
        select(Transcript)
        .options(selectinload(Transcript.segments))
        .order_by(Transcript.created_at, Transcript.id)
    ).all()

    # Covers: one ZIP entry per distinct FILE; every resource
    # points at the entry its own reference produced (or None).
    # Two references to the same file share its entry; two distinct
    # files that share a name are disambiguated deterministically
    # (`cover-2.jpg`, `-3`, … in resource processing order) so a
    # resource never silently wears another file's cover.
    cover_entries: dict[str, Path] = {}
    entry_by_file: dict[Path, str] = {}
    cover_entry_by_resource: dict[str, Optional[str]] = {}
    covers_missing = 0
    for resource in resources:
        entry: Optional[str] = None
        if resource.cover_path:
            resolved = resolve_cover_file(
                resource.cover_path, covers_dir=covers_dir, static_dir=static_dir
            )
            if resolved is None:
                covers_missing += 1
            elif resolved in entry_by_file:
                entry = entry_by_file[resolved]
            else:
                entry = f"covers/{resolved.name}"
                suffix_number = 2
                while entry in cover_entries:
                    entry = (
                        f"covers/{resolved.stem}-{suffix_number}{resolved.suffix}"
                    )
                    suffix_number += 1
                cover_entries[entry] = resolved
                entry_by_file[resolved] = entry
        cover_entry_by_resource[str(resource.id)] = entry

    catalogue = {
        "resources": [
            _resource_payload(resource, cover_entry_by_resource[str(resource.id)])
            for resource in resources
        ],
        "modules": [_module_payload(module) for module in modules],
        "lessons": [_lesson_payload(lesson) for lesson in lessons],
        "tasks": [_task_payload(task) for task in tasks],
        "assets": [_asset_payload(asset) for asset in assets],
    }
    graph = {
        "concepts": [_concept_payload(concept) for concept in concepts],
        "connections": [
            _connection_payload(connection) for connection in connections
        ],
    }
    progress = [_progress_payload(row) for row in progress_rows]

    manifest = {
        "format": PACKAGE_FORMAT,
        "version": PACKAGE_VERSION,
        "generated_at": generated.isoformat(),
        "counts": {
            "resources": len(resources),
            "assets": len(assets),
            "concepts": len(concepts),
            "connections": len(connections),
            "progress": len(progress_rows),
            "covers": len(cover_entries),
            "covers_missing": covers_missing,
            "subtitles": len(transcripts),
        },
    }

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as package:
        package.writestr("manifest.json", _json_entry(manifest))
        package.writestr("catalogue.json", _json_entry(catalogue))
        package.writestr("graph.json", _json_entry(graph))
        package.writestr("progress.json", _json_entry(progress))
        for entry_name in sorted(cover_entries):
            package.write(cover_entries[entry_name], entry_name)
        for transcript in transcripts:
            package.writestr(
                f"subtitles/{transcript.media_asset_id}.vtt",
                render_transcript_vtt(transcript),
            )
    return buffer.getvalue()
