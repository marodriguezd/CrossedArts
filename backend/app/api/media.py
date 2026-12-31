import os
import uuid
from pathlib import Path
from fastapi import APIRouter, Depends, status
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy.orm import Session
from sqlalchemy import select

from backend.app.core.database import get_db
from backend.app.core.library_paths import resolve_stored_path
from backend.app.core.logging import get_logger
from backend.app.core.security import is_safe_path
from backend.app.models.resource import MediaAsset
from backend.app.models.activity import MediaProgress
from backend.app.api.dependencies import get_http_exception
from backend.app.schemas.media import PlaybackTicketRequest
from backend.app.services import media_probe, playback_tickets, stream_ladder
from backend.app.services.media_probe import Rung

logger = get_logger("api.media")

router = APIRouter(prefix="/media", tags=["Media"])

#: Played fraction that marks the medium as consumed. It is a property of the
#: PLAYBACK, not of the lesson: learning completion is never inferred from it.
MEDIA_WATCHED_THRESHOLD = 0.90

#: Media types the playback ladder (V5a) applies to. Anything else
#: (PDF, EPUB…) is served as-is and has no playback plan.
PLAYABLE_MEDIA_TYPES = {"video", "audio"}

_STREAM_VIAS = (media_probe.VIA_SERVE, media_probe.VIA_REMUX, media_probe.VIA_TRANSCODE)


def _asset_payload(asset: MediaAsset) -> dict:
    return {
        "id": asset.id,
        "resource_id": asset.resource_id,
        "lesson_id": asset.lesson_id,
        "media_type": asset.media_type,
        "file_name": asset.file_name,
        "file_size": asset.file_size,
        "mime_type": asset.mime_type
    }


def _get_asset(media_id: uuid.UUID, db: Session) -> MediaAsset:
    asset = db.get(MediaAsset, media_id)
    if not asset:
        raise get_http_exception("MEDIA_NOT_FOUND", f"El archivo de medios {media_id} no existe.")
    return asset


def _resolve_asset_file(asset: MediaAsset) -> Path:
    """The asset's file on disk, with the stream's established guards."""
    path = str(resolve_stored_path(asset.file_path))
    if not is_safe_path(path):
        raise get_http_exception("FORBIDDEN_PATH", "Acceso denegado a la ruta del archivo especificado.")
    if not os.path.exists(path):
        raise get_http_exception("FILE_NOT_FOUND", f"El archivo físico en la ruta {path} no se encuentra disponible.")
    return Path(path)


def _probe_for(asset: MediaAsset, path: Path):
    """Probe an asset's file; non-playable types are never probed."""
    if asset.media_type not in PLAYABLE_MEDIA_TYPES:
        return None, "El activo no es audio ni vídeo."
    return media_probe.probe_media(path)


def _rung_for(rungs: list[Rung], via: str) -> Rung:
    return next(rung for rung in rungs if rung.via == via)


@router.get("/{media_id}")
def get_media_info(media_id: uuid.UUID, db: Session = Depends(get_db)):
    """Return a specific MediaAsset's metadata."""
    return _asset_payload(_get_asset(media_id, db))


@router.get("/{media_id}/playback")
def get_playback_plan(media_id: uuid.UUID, db: Session = Depends(get_db)):
    """The playback ladder for one asset (V5a): probe, rungs, occupancy.

    The plan is a decision the client can show BEFORE playing: which
    rung is recommended for this file on this host, which rungs can
    run at all, and how busy the pipe is right now. Piped rungs are
    live ffmpeg tubes — no Range, no seeking — and the plan is where
    that is declared; serve keeps the Range-capable FileResponse.
    """
    asset = _get_asset(media_id, db)
    path = _resolve_asset_file(asset)
    probe, reason = _probe_for(asset, path)
    rungs = media_probe.plan_rungs(probe, ffmpeg_ok=media_probe.ffmpeg_available())
    return {
        "asset": _asset_payload(asset),
        "probe": probe.as_dict() if probe is not None else None,
        "probe_unavailable_reason": reason,
        "rungs": [rung.as_dict() for rung in rungs],
        "active_streams": stream_ladder.stream_slots.snapshot(),
    }


@router.post("/{media_id}/ticket")
def create_playback_ticket(
    media_id: uuid.UUID,
    payload: PlaybackTicketRequest,
    db: Session = Depends(get_db),
):
    """Mint a playback ticket for one rung of one asset (V5a).

    A `<video>` element cannot send the Bearer, so the guarded API
    exchanges it here — under the caller's normal credential — for a
    short-lived signed URL that opens ONLY this asset's stream on
    this rung. The network guard judges the ticket; see
    `services/playback_tickets`.
    """
    asset = _get_asset(media_id, db)
    via = payload.via
    if via not in _STREAM_VIAS:
        raise get_http_exception(
            "INVALID_STREAM_VIA",
            f"Peldaño de emisión desconocido: {via!r}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if via != media_probe.VIA_SERVE:
        path = _resolve_asset_file(asset)
        probe, _reason = _probe_for(asset, path)
        rung = _rung_for(
            media_probe.plan_rungs(probe, ffmpeg_ok=media_probe.ffmpeg_available()),
            via,
        )
        if not rung.available:
            raise get_http_exception(
                "STREAM_VIA_UNAVAILABLE",
                f"El peldaño {via!r} no está disponible para este archivo en este anfitrión.",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
    ticket, expires_at = playback_tickets.mint_ticket(asset.id, via)
    return {
        "url": f"/api/v1/media/{asset.id}/stream?via={via}&ticket={ticket}",
        "expires_at": expires_at.isoformat(),
    }


@router.get("/{media_id}/stream")
def stream_media(
    media_id: uuid.UUID,
    via: str = media_probe.VIA_SERVE,
    db: Session = Depends(get_db)
):
    """Stream the asset, as-is by default, or through the ladder (V5a).

    No `via` (or `via=serve`) is the historical behaviour, untouched:
    the local file with range-request support (HTTP Range Requests),
    required for fast seeking/rewind in browsers. `via=remux` and
    `via=transcode` are live ffmpeg pipes (no Range): the slot is
    taken BEFORE ffmpeg starts, so a busy host answers 429 instead of
    piling up processes.
    """
    asset = _get_asset(media_id, db)
    path = _resolve_asset_file(asset)

    if via == media_probe.VIA_SERVE:
        return FileResponse(
            str(path),
            media_type=asset.mime_type,
            headers={"Accept-Ranges": "bytes"}
        )
    if via not in _STREAM_VIAS:
        raise get_http_exception(
            "INVALID_STREAM_VIA",
            f"Peldaño de emisión desconocido: {via!r}.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    probe, _reason = _probe_for(asset, path)
    binary = media_probe.ffmpeg_binary()
    rung = _rung_for(
        media_probe.plan_rungs(probe, ffmpeg_ok=binary is not None),
        via,
    )
    if not rung.available or binary is None or probe is None:
        raise get_http_exception(
            "STREAM_VIA_UNAVAILABLE",
            f"El peldaño {via!r} no está disponible para este archivo en este anfitrión.",
            status_code=status.HTTP_400_BAD_REQUEST,
        )
    if not stream_ladder.stream_slots.acquire(via):
        raise get_http_exception(
            "STREAM_BUSY",
            "El anfitrión ya está emitiendo al máximo de su capacidad: inténtalo de nuevo en un rato.",
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        )
    try:
        proc = stream_ladder.start_pipe(binary, path, via, rung, probe)
    except Exception as e:
        stream_ladder.stream_slots.release(via)
        logger.error("No se pudo arrancar ffmpeg para %s (%s): %s", media_id, via, e)
        raise get_http_exception(
            "STREAM_START_FAILED",
            "El anfitrión no pudo arrancar la emisión.",
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        )
    return StreamingResponse(
        stream_ladder.pipe_stream(proc, via),
        media_type=rung.media_type,
    )


@router.post("/{media_id}/progress")
def update_media_progress(
    media_id: uuid.UUID,
    position: float,  # position in seconds or page number
    duration: float,  # duration in seconds or total pages
    db: Session = Depends(get_db)
):
    """
    Save a playback mark: resume position, duration and the watched flag.

    This endpoint is CONSUMPTION TELEMETRY ONLY. It used to mark the linked
    lesson as completed past 90%, which made the server derive learner
    presence from bytes served: a health-check or any other client aborting a
    `Range` request would have completed the lesson without anyone watching
    it. Learning state belongs to the client (AGENTS.md: the backend is never
    the source of truth for learner progress), so this endpoint reports what
    the player says and touches nothing else.
    """
    asset = db.get(MediaAsset, media_id)
    if not asset:
        raise get_http_exception("MEDIA_NOT_FOUND", f"El archivo de medios con ID {media_id} no existe.")

    stmt = select(MediaProgress).where(MediaProgress.media_asset_id == media_id)
    progress = db.scalars(stmt).first()

    if not progress:
        progress = MediaProgress(
            id=uuid.uuid4(),
            media_asset_id=media_id,
            last_position=position,
            duration=duration,
            is_watched=False
        )
    else:
        progress.last_position = position
        progress.duration = duration

    if duration > 0 and (position / duration) >= MEDIA_WATCHED_THRESHOLD:
        progress.is_watched = True

    db.add(progress)
    db.commit()

    return {
        "media_id": media_id,
        "last_position": progress.last_position,
        "duration": progress.duration,
        "is_watched": progress.is_watched
    }


@router.get("/{media_id}/progress")
def get_media_progress(media_id: uuid.UUID, db: Session = Depends(get_db)):
    """Get a MediaAsset's saved resume mark."""
    stmt = select(MediaProgress).where(MediaProgress.media_asset_id == media_id)
    progress = db.scalars(stmt).first()
    if not progress:
        return {"last_position": 0, "duration": 0, "is_watched": False}
    return {
        "last_position": progress.last_position,
        "duration": progress.duration,
        "is_watched": progress.is_watched
    }
