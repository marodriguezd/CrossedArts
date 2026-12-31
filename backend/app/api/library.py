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

V6a adds the device inbox (vision decision 7): uploads from the
house's devices land in the reserved `<root>/_bandeja/<device>/`
folder — which the scanner never walks — and only enter the
catalogue when the host accepts them from loopback into a real
folder. The folder a upload lands in is decided by the credential
presented, never by a form field.

V7a adds the host's Wake-on-LAN MAC to the library status: a device
learns it while the host is awake so that, finding it asleep, it can
offer to wake it (vision decision 2). It rides this authenticated
surface only — never the public plane.
"""
import json
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import BinaryIO, Optional

from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Request,
    Response,
    UploadFile,
    status,
)
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from backend.app.api.dependencies import get_http_exception
from backend.app.api.devices import require_loopback_client
from backend.app.api.ingestion import (
    CHUNK_SIZE,
    MAX_TOTAL_IMPORT_SIZE,
    MAX_UPLOAD_FILE_SIZE,
)
from backend.app.core.database import get_db
from backend.app.core.library_paths import INBOX_DIRNAME, inbox_dir
from backend.app.core.logging import get_logger
from backend.app.core.network_security import (
    extract_bearer_token,
    is_token_valid,
    network_auth_required,
)
from backend.app.core.settings import settings
from backend.app.core.utils import host_wake_mac
from backend.app.schemas.library import InboxAcceptRequest
from backend.app.services import device_tokens as device_token_service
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
    """Library status: root, watcher, last pass (V1 shape, plus its origin).

    V7a adds `wake_mac`, the host's Wake-on-LAN address (or null when
    no real one is readable): devices learn it here, on the
    authenticated plane, while the host is awake.
    """
    result = library_watcher.last_result
    return {
        "library_root": str(library_watcher.root),
        "wake_mac": host_wake_mac(),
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


def _write_upload_file(
    upload: UploadFile, basename: str, target_dir: Path, base_total: int
) -> tuple[Path, int]:
    """Write one upload under `target_dir`, counting against the limits.

    The destination is claimed (created) before a single byte lands,
    so its name cannot be handed out twice; a failed write removes
    its own claim. `base_total` is what previous files of the same
    batch already wrote, so the batch limit counts across files.
    Returns the claimed path and the bytes written.
    """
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

            try:
                dest, file_size = await run_in_threadpool(
                    _write_upload_file, upload, basename, target_dir, total_size
                )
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


# ---------------------------------------------------------------------------
# Bandeja de entrada (V6a, decisión 7): lo que los dispositivos envían
# espera revisión en `_bandeja/`; solo el anfitrión lo mueve a la
# biblioteca, y el escáner nunca cataloga la bandeja por su cuenta.
# ---------------------------------------------------------------------------

#: Inbox folder names for the credentials that are not a named
#: device: the host itself uploading from loopback, and the
#: operator's master token.
INBOX_HOST_FOLDER = "anfitrion"
INBOX_MASTER_FOLDER = "principal"
#: Fallback when a device's name sanitises away to nothing usable.
INBOX_UNNAMED_DEVICE_FOLDER = "dispositivo"

#: Per-device audit record inside its inbox folder: file name →
#: {size, uploaded_at}. The listing reads the folder itself (what
#: is on disk is what is pending) and takes size/moment from here;
#: a file the manifest does not know falls back to its stat, so the
#: listing never invents and never hides.
_INBOX_MANIFEST_NAME = "manifest.json"


def _device_folder_segment(device_name: str) -> str:
    """A device's display name as ONE safe path segment.

    Device names are free text («iPad de Clara») and can contain
    anything the host typed at issue time — separators included.
    Separators and control characters become `-`; a name that
    sanitises to nothing (or to `.`/`..`) lands in a shared
    fallback folder rather than escaping the inbox.
    """
    cleaned = "".join(
        "-" if (char in "/\\" or ord(char) < 32 or ord(char) == 127) else char
        for char in device_name
    ).strip()
    if cleaned in ("", ".", ".."):
        return INBOX_UNNAMED_DEVICE_FOLDER
    return cleaned


def _inbox_caller_folder(request: Request, db: Session) -> str:
    """The inbox folder the caller's uploads land in (V6a).

    The identity comes from the credential the network guard
    already judged — never from a form field a client can type: a
    device token lands under the device's own (sanitised) name, the
    master token under `principal`, and a caller the guard let
    through with no credential — loopback, the host itself — under
    `anfitrion`.
    """
    authorization = request.headers.get("authorization")
    presented = extract_bearer_token(authorization)
    if presented and device_token_service.is_device_token(presented):
        row = device_token_service.find_device_token(db, presented)
        if row is not None and row.revoked_at is None:
            return _device_folder_segment(row.name)
    if is_token_valid(authorization, settings.api_token):
        return INBOX_MASTER_FOLDER
    client_host = request.client.host if request.client else ""
    if not network_auth_required(
        client_host, settings.host, settings.allow_network_access
    ):
        return INBOX_HOST_FOLDER
    # The guard rejects every other case before the route runs;
    # this is the fail-closed backstop, not an expected path.
    raise get_http_exception(
        "CALLER_UNIDENTIFIED",
        "No se pudo identificar la credencial de la subida a la bandeja.",
        status_code=status.HTTP_401_UNAUTHORIZED,
    )


def _read_inbox_manifest(device_dir: Path) -> dict[str, dict]:
    """The device folder's audit record; `{}` when absent or unreadable."""
    try:
        data = json.loads(
            (device_dir / _INBOX_MANIFEST_NAME).read_text(encoding="utf-8")
        )
    except (OSError, ValueError):
        return {}
    files = data.get("files") if isinstance(data, dict) else None
    if not isinstance(files, dict):
        return {}
    entries: dict[str, dict] = {}
    for name, entry in files.items():
        if (
            isinstance(entry, dict)
            and isinstance(entry.get("size"), int)
            and isinstance(entry.get("uploaded_at"), str)
        ):
            entries[name] = {
                "size": entry["size"],
                "uploaded_at": entry["uploaded_at"],
            }
    return entries


def _write_inbox_manifest(device_dir: Path, entries: dict[str, dict]) -> None:
    """Replace the audit record atomically (tmp + rename in place)."""
    payload = json.dumps(
        {"files": entries}, ensure_ascii=False, indent=1, sort_keys=True
    )
    tmp = device_dir / (_INBOX_MANIFEST_NAME + ".tmp")
    tmp.write_text(payload, encoding="utf-8")
    os.replace(tmp, device_dir / _INBOX_MANIFEST_NAME)


def _forget_inbox_entry(device_dir: Path, file_name: str) -> None:
    """Drop one file from the audit record (accept/discard)."""
    entries = _read_inbox_manifest(device_dir)
    if file_name in entries:
        del entries[file_name]
        _write_inbox_manifest(device_dir, entries)


def _inbox_device_items(device_dir: Path) -> list[dict]:
    """What one device has pending: the files on disk, with their record."""
    manifest = _read_inbox_manifest(device_dir)
    items: list[dict] = []
    for path in sorted(device_dir.iterdir(), key=lambda p: p.name):
        if (
            path.name == _INBOX_MANIFEST_NAME
            or path.is_symlink()
            or not path.is_file()
        ):
            continue
        entry = manifest.get(path.name)
        if entry is not None:
            size, uploaded_at = entry["size"], entry["uploaded_at"]
        else:
            stat = path.stat()
            size = stat.st_size
            uploaded_at = datetime.fromtimestamp(
                stat.st_mtime, timezone.utc
            ).isoformat()
        items.append(
            {
                "device": device_dir.name,
                "file": path.name,
                "size": size,
                "uploaded_at": uploaded_at,
            }
        )
    return items


def _resolve_inbox_item(device: str, file: str) -> tuple[Path, Path]:
    """(device folder, pending file) for a listed inbox item, else 404.

    Both names pass the strict segment validation first (a
    traversal attempt answers 400 before anything is resolved),
    and the manifest itself is never an item: it is the record,
    not content.
    """
    device_name = _validate_segment(device, what="El dispositivo")
    file_name = _validate_segment(file, what="El nombre de archivo")
    root = library_watcher.root
    device_dir = inbox_dir(root) / device_name
    if device_dir.resolve().parent != inbox_dir(root).resolve():
        raise get_http_exception(
            "INBOX_ITEM_NOT_FOUND",
            f"La bandeja no contiene {file_name!r} de {device_name!r}.",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    source = device_dir / file_name
    if (
        file_name == _INBOX_MANIFEST_NAME
        or source.is_symlink()
        or not source.is_file()
    ):
        raise get_http_exception(
            "INBOX_ITEM_NOT_FOUND",
            f"La bandeja no contiene {file_name!r} de {device_name!r}.",
            status_code=status.HTTP_404_NOT_FOUND,
        )
    return device_dir, source


def _move_inbox_item(source: Path, target_dir: Path) -> Path:
    """Move an accepted file into its library folder, never overwriting.

    The destination name is claimed first (exclusive creation, the
    import's own mechanism) and the file then replaces OUR claimed
    placeholder atomically — a name race can never hand the same
    destination to two files, and an existing library file is never
    overwritten by an acceptance.
    """
    dest, handle = _claim_destination(target_dir, source.name)
    handle.close()
    os.replace(source, dest)
    return dest


@router.post("/inbox", status_code=status.HTTP_201_CREATED)
async def upload_to_inbox(
    request: Request,
    files: list[UploadFile] = File(
        ..., description="Files a device sends to the host's inbox"
    ),
    db: Session = Depends(get_db),
):
    """Land files in the caller's inbox folder, to await review.

    Nothing here is catalogued: the files wait in
    `<root>/_bandeja/<device>/` — a folder the scanner excludes —
    until the host accepts them (below). Landing reuses the loose
    import's discipline exactly: names validated before the disk is
    touched, atomic destination claims, the repo's upload limits,
    and a failed batch leaves nothing behind. The answer names the
    folder the CREDENTIAL chose, which is the audit trail.
    """
    device_folder = _inbox_caller_folder(request, db)
    # Every name is validated BEFORE anything touches the disk, so a
    # bad name aborts the whole batch with nothing written.
    basenames = [_upload_basename(upload.filename) for upload in files]

    root = library_watcher.root
    device_dir = inbox_dir(root) / device_folder
    if device_dir.resolve().parent != inbox_dir(root).resolve():
        raise get_http_exception(
            "INVALID_NAME",
            f"La carpeta de bandeja {device_folder!r} cae fuera de la bandeja.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    device_dir.mkdir(parents=True, exist_ok=True)

    written: list[Path] = []
    landed: list[tuple[Path, int]] = []
    total_size = 0
    try:
        for upload, basename in zip(files, basenames):
            if upload.size and upload.size > MAX_UPLOAD_FILE_SIZE:
                raise get_http_exception(
                    "FILE_TOO_LARGE",
                    f"El archivo '{basename}' supera el límite permitido de 2 GB.",
                    status_code=HTTP_413_TOO_LARGE,
                )
            try:
                dest, file_size = await run_in_threadpool(
                    _write_upload_file, upload, basename, device_dir, total_size
                )
            finally:
                await upload.close()
            total_size += file_size
            written.append(dest)
            landed.append((dest, file_size))
    except Exception:
        # A failed batch leaves nothing behind (and no record).
        for path in written:
            path.unlink(missing_ok=True)
        raise

    entries = _read_inbox_manifest(device_dir)
    stamp = datetime.now(timezone.utc).isoformat()
    for path, file_size in landed:
        entries[path.name] = {"size": file_size, "uploaded_at": stamp}
    _write_inbox_manifest(device_dir, entries)

    return {"device": device_folder, "landed": [path.name for path in written]}


@router.get("/inbox", dependencies=[Depends(require_loopback_client)])
def list_inbox():
    """Everything pending review, oldest first (host only)."""
    base = inbox_dir(library_watcher.root)
    items: list[dict] = []
    if base.is_dir():
        device_dirs = sorted(
            (
                child
                for child in base.iterdir()
                if child.is_dir() and not child.is_symlink()
            ),
            key=lambda p: p.name,
        )
        for device_dir in device_dirs:
            items.extend(_inbox_device_items(device_dir))
    items.sort(key=lambda item: (item["uploaded_at"], item["device"], item["file"]))
    return items


@router.post("/inbox/accept", dependencies=[Depends(require_loopback_client)])
async def accept_inbox_item(payload: InboxAcceptRequest):
    """Move one pending file into the library and catalogue it (host only).

    The move claims its destination name without overwriting, like
    every landing in this module; the pass that catalogues it is
    the watcher's own, recorded with origin `import` — an accepted
    upload IS an import, one the host reviewed first.
    """
    device_dir, source = _resolve_inbox_item(payload.device, payload.file)
    folder_name = _validate_segment(payload.folder, what="La carpeta")
    if folder_name == INBOX_DIRNAME:
        raise get_http_exception(
            "INVALID_NAME",
            "La bandeja no es una carpeta de destino: el fichero ya espera en ella.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    root = library_watcher.root
    target_dir = root / folder_name
    if target_dir.resolve().parent != root.resolve():
        raise get_http_exception(
            "INVALID_NAME",
            f"La carpeta {folder_name!r} cae fuera de la raíz de la biblioteca.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    target_dir.mkdir(parents=True, exist_ok=True)

    dest = await run_in_threadpool(_move_inbox_item, source, target_dir)
    _forget_inbox_entry(device_dir, source.name)

    result = await run_in_threadpool(library_watcher.run_scan, origin=ORIGIN_IMPORT)
    return {
        "device": device_dir.name,
        "file": source.name,
        "folder": folder_name,
        "landed_as": dest.name,
        "scan": _scan_summary(result) if result is not None else None,
        "scan_error": library_watcher.last_error if result is None else None,
    }


@router.delete(
    "/inbox/{device}/{file}", dependencies=[Depends(require_loopback_client)]
)
def discard_inbox_item(device: str, file: str):
    """Discard the copy a device sent (host only).

    Only the inbox copy is deleted: the file on the device that
    sent it is untouched, and nothing outside the device's inbox
    folder can be named here (strict segments, containment
    re-checked at resolution).
    """
    device_dir, source = _resolve_inbox_item(device, file)
    source.unlink()
    _forget_inbox_entry(device_dir, source.name)
    return {"device": device_dir.name, "file": source.name, "discarded": True}
