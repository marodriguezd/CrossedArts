"""Library magic surface (V1 status; V2a history, manual scan, import).

The watched root catalogues on its own (V1). These routes make that
magic visible and operable: the recent passes with their origin, a
manual pass on demand, and the loose-file import — files land under
`<root>/<folder>/` and the pass the import triggers catalogues them.
All passes run through the watcher's single execution path, so what
the history shows is everything that ran, whoever triggered it.

V4a adds the light duplicate: the catalogue as a downloadable
package (data, graph, progress, covers, subtitles — never media
bytes), the payload the device tokens of V3 exist to carry.
"""
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO, Optional

from fastapi import APIRouter, Depends, File, Form, Response, UploadFile, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from backend.app.api.dependencies import get_http_exception
from backend.app.api.ingestion import (
    CHUNK_SIZE,
    MAX_TOTAL_IMPORT_SIZE,
    MAX_UPLOAD_FILE_SIZE,
)
from backend.app.core.database import get_db
from backend.app.core.logging import get_logger
from backend.app.core.settings import settings
from backend.app.services.library_watcher import (
    ORIGIN_IMPORT,
    ORIGIN_MANUAL,
    ScanPassRecord,
    library_watcher,
)
from backend.app.services.light_duplicate import build_duplicate_package
from backend.app.services.scanner import ScanResult

logger = get_logger("api.library")

router = APIRouter(prefix="/library", tags=["Library"])

HTTP_413_TOO_LARGE = getattr(status, "HTTP_413_CONTENT_TOO_LARGE", 413)


def _scan_summary(result: ScanResult) -> dict:
    """The pass summary the API answers with.

    `already_known` is derived here, never stored: what a pass
    discovered that was neither created nor updated was already
    catalogued — the duplicate signal of the watched-folder gate
    (dropping the same content again counts it, never duplicates it).

    The count inherits the scanner's per-resource granularity: it
    counts resources re-encountered without metadata changes, and a
    resource that gains files without changing its metadata (a new
    lesson inside an already-catalogued course) also lands here —
    the scanner does not mark such a resource `updated` for that
    alone, so «already known» can include fresh content inside an
    old resource.
    """
    return {
        "discovered": result.discovered,
        "created": result.created,
        "updated": result.updated,
        "already_known": result.discovered - result.created - result.updated,
        "errors": result.errors,
        "warnings": result.warnings,
    }


def _pass_payload(record: ScanPassRecord) -> dict:
    return {
        "scanned_at": record.scanned_at.isoformat(),
        "origin": record.origin,
        "scan": _scan_summary(record.result) if record.result is not None else None,
        "error": record.error,
    }


@router.get("/status")
def library_status():
    """Library status: root, watcher, last pass (V1 shape, plus its origin)."""
    result = library_watcher.last_result
    return {
        "library_root": str(library_watcher.root),
        "watching": library_watcher.is_running,
        "last_scan_at": (
            library_watcher.last_scan_at.isoformat()
            if library_watcher.last_scan_at
            else None
        ),
        "last_scan": (
            {
                "discovered": result.discovered,
                "created": result.created,
                "updated": result.updated,
                "errors": result.errors,
                "warnings": result.warnings,
                "origin": library_watcher.last_origin,
            }
            if result is not None
            else None
        ),
        "last_error": library_watcher.last_error,
    }


@router.get("/duplicate")
def library_duplicate(db: Session = Depends(get_db)):
    """The light duplicate (V4a): the whole catalogue as one ZIP.

    Data, knowledge graph, progress, covers and subtitles travel;
    media bytes never do (an asset is metadata in the package and
    its video is streamed, V5). Built on demand, in memory. The
    network guard is what authorises the download — from the LAN it
    takes a device token (V3); loopback is the host itself.
    """
    payload = build_duplicate_package(
        db,
        covers_dir=settings.covers_dir,
        static_dir=settings.static_dir,
    )
    filename = (
        f"crossedarts-duplicate-"
        f"{datetime.now(timezone.utc).date().isoformat()}.zip"
    )
    return Response(
        content=payload,
        media_type="application/zip",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/scans")
def library_scans():
    """Recent passes over the library root, newest first (V2a)."""
    return [_pass_payload(record) for record in library_watcher.history]


@router.post("/scan")
def library_scan_now():
    """Run one pass over the root now, recorded with origin `manual`."""
    result = library_watcher.run_scan(origin=ORIGIN_MANUAL)
    if result is None:
        raise get_http_exception(
            "SCAN_FAILED",
            f"La pasada de biblioteca falló: {library_watcher.last_error}",
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
    return _scan_summary(result)


def _validate_segment(raw: str, *, what: str) -> str:
    """One strict path segment: no separators, no `..`, no controls.

    The import writes under `<root>/<folder>/<basename>` and nowhere
    else; these checks are what make «nowhere else» true before the
    filesystem is touched at all.
    """
    cleaned = raw.strip()
    if not cleaned or cleaned in (".", ".."):
        raise get_http_exception(
            "INVALID_NAME",
            f"{what} no es un nombre válido: {raw!r}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if "/" in cleaned or "\\" in cleaned:
        raise get_http_exception(
            "INVALID_NAME",
            f"{what} ha de ser un solo nombre, sin separadores: {raw!r}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if any(ord(c) < 32 or ord(c) == 127 for c in cleaned):
        raise get_http_exception(
            "INVALID_NAME",
            f"{what} contiene caracteres de control: {raw!r}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    return cleaned


def _upload_basename(filename: Optional[str]) -> str:
    """The file's own name, stripped of any client-sent directories."""
    raw = (filename or "").replace("\\", "/")
    return _validate_segment(raw.rsplit("/", 1)[-1], what="El nombre de archivo")


def _claim_destination(directory: Path, name: str) -> tuple[Path, BinaryIO]:
    """Claim the first free path for `name` in `directory`, atomically.

    Choosing the name and creating the file are one operation: the
    candidate is opened with exclusive creation ("xb"), so two
    imports of the same name racing each other can never be handed
    the same destination — the loser gets FileExistsError and moves
    on to the next numeric suffix (`tema.mp4` → `tema (2).mp4`).
    Nothing is ever overwritten, so re-importing the same file keeps
    both copies on disk and the scan decides what each one is.
    Returns the claimed path and its open binary handle.
    """
    stem, suffix = Path(name).stem, Path(name).suffix
    counter = 1
    while True:
        candidate = directory / (name if counter == 1 else f"{stem} ({counter}){suffix}")
        try:
            return candidate, open(candidate, "xb")
        except FileExistsError:
            counter += 1


@router.post("/import", status_code=status.HTTP_201_CREATED)
async def import_loose_files(
    files: list[UploadFile] = File(..., description="Loose files to land in the library"),
    folder: str = Form(..., description="Single folder name under the library root"),
):
    """Land loose files under `<root>/<folder>/` and catalogue them.

    Size limits are the repo's upload pattern (see api/ingestion):
    2 GB per file, 10 GB per batch, chunked writes that count as
    they go. The pass that catalogues the landing is the watcher's
    own, recorded with origin `import`; its summary is the answer.
    """
    folder_name = _validate_segment(folder, what="La carpeta")
    # Every name is validated BEFORE anything touches the disk, so a
    # bad name aborts the whole batch with nothing written.
    basenames = [_upload_basename(upload.filename) for upload in files]

    root = library_watcher.root
    target_dir = root / folder_name
    if target_dir.resolve().parent != root.resolve():
        raise get_http_exception(
            "INVALID_NAME",
            f"La carpeta {folder_name!r} cae fuera de la raíz de la biblioteca.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    folder_existed = target_dir.exists()
    target_dir.mkdir(parents=True, exist_ok=True)

    written: list[Path] = []
    total_size = 0
    try:
        for upload, basename in zip(files, basenames):
            if upload.size and upload.size > MAX_UPLOAD_FILE_SIZE:
                raise get_http_exception(
                    "FILE_TOO_LARGE",
                    f"El archivo '{basename}' supera el límite permitido de 2 GB.",
                    status_code=HTTP_413_TOO_LARGE,
                )

            def write_file_with_limit(
                upload: UploadFile = upload,
                basename: str = basename,
                base_total: int = total_size,
            ) -> tuple[Path, int]:
                # The destination is claimed (created) before a single
                # byte lands, so its name cannot be handed out twice;
                # a failed write removes its own claim.
                dest, buffer = _claim_destination(target_dir, basename)
                file_size = 0
                try:
                    with buffer:
                        while True:
                            chunk = upload.file.read(CHUNK_SIZE)
                            if not chunk:
                                break
                            file_size += len(chunk)
                            if file_size > MAX_UPLOAD_FILE_SIZE:
                                raise get_http_exception(
                                    "FILE_TOO_LARGE",
                                    f"El archivo '{basename}' supera el límite permitido de 2 GB.",
                                    status_code=HTTP_413_TOO_LARGE,
                                )
                            if base_total + file_size > MAX_TOTAL_IMPORT_SIZE:
                                raise get_http_exception(
                                    "TOTAL_IMPORT_TOO_LARGE",
                                    "El tamaño total de los archivos subidos supera el límite de 10 GB.",
                                    status_code=HTTP_413_TOO_LARGE,
                                )
                            buffer.write(chunk)
                except Exception:
                    dest.unlink(missing_ok=True)
                    raise
                return dest, file_size

            try:
                dest, file_size = await run_in_threadpool(write_file_with_limit)
            finally:
                await upload.close()
            total_size += file_size
            written.append(dest)
    except Exception:
        # A failed batch leaves nothing behind: what this request
        # wrote goes away, and so does the folder if it created it.
        for path in written:
            path.unlink(missing_ok=True)
        if not folder_existed:
            shutil.rmtree(target_dir, ignore_errors=True)
        raise

    result = await run_in_threadpool(library_watcher.run_scan, origin=ORIGIN_IMPORT)
    return {
        "folder": folder_name,
        "landed": [path.name for path in written],
        "scan": _scan_summary(result) if result is not None else None,
        "scan_error": library_watcher.last_error if result is None else None,
    }
