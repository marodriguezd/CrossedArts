"""Media probe and playback ladder rules (V5a).

The vision's decision 4 is a ladder: serve the file as it is, remux it
on the fly, transcode only as a last resort. Deciding the rung takes
facts about the file — container and codecs — and those facts come
from `ffprobe`, an external binary the host provides (like ffmpeg,
which performs the upper rungs). This module owns both the probe
(subprocess, JSON, cached per file state) and the deterministic
recommendation matrix, so the API only ever asks and never guesses.

Without ffprobe the probe is simply unavailable — with a reason, never
an exception — and the plan degrades to the serve rung alone, which is
the behaviour the backend has always had.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from backend.app.core.logging import get_logger
from backend.app.core.settings import settings

logger = get_logger("services.media_probe")

#: Seconds a single ffprobe run may take before it counts as failed.
PROBE_TIMEOUT_SECONDS = 15.0

VIA_SERVE = "serve"
VIA_REMUX = "remux"
VIA_TRANSCODE = "transcode"
PIPE_VIAS = (VIA_REMUX, VIA_TRANSCODE)

# ---------------------------------------------------------------------------
# The recommendation matrix.
#
# "Browser-native" means the mainstream webviews/browsers this app is
# consumed from (Safari/WebKit, Chromium, Firefox) play the pair
# without help:
#   * MP4/M4V container with H.264 or AV1 video and AAC/MP3 (or no)
#     audio.
#   * WebM container with VP9/AV1/VP8 video and Opus/Vorbis (or no)
#     audio.
#   * Loose audio: MP3, AAC, Opus or Vorbis in a common audio
#     container.
# When the codecs are native but the container is not (MKV, AVI, MOV…),
# a remux — stream copy into the native container — fixes playback at
# near-zero CPU. Everything else transcodes to H.264/AAC in MP4.
# ---------------------------------------------------------------------------

_MP4_VIDEO_CODECS = {"h264", "av1"}
_MP4_AUDIO_CODECS = {"aac", "mp3"}
_WEBM_VIDEO_CODECS = {"vp9", "av1", "vp8"}
_WEBM_AUDIO_CODECS = {"opus", "vorbis"}
_NATIVE_AUDIO_CODECS = _MP4_AUDIO_CODECS | _WEBM_AUDIO_CODECS
_AUDIO_SERVE_CONTAINERS = {"mp3", "m4a", "aac", "ogg", "oga", "wav", "webm", "mp4"}


@dataclass(frozen=True)
class MediaProbe:
    """The facts about one media file the ladder decides with."""

    container: str
    video_codec: Optional[str]
    audio_codec: Optional[str]
    duration_seconds: Optional[float]

    def as_dict(self) -> dict:
        return {
            "container": self.container,
            "video_codec": self.video_codec,
            "audio_codec": self.audio_codec,
            "duration_seconds": self.duration_seconds,
        }


@dataclass(frozen=True)
class Rung:
    """One ladder rung for one asset: can it run, is it THE rung."""

    via: str
    available: bool
    recommended: bool
    target_container: Optional[str] = None
    media_type: Optional[str] = None

    def as_dict(self) -> dict:
        return {
            "via": self.via,
            "available": self.available,
            "recommended": self.recommended,
        }


def resolve_binary(configured: str, name: str) -> Optional[str]:
    """The binary to run: the configured path when it exists, else PATH."""
    candidate = (configured or "").strip()
    if candidate and Path(candidate).is_file():
        return candidate
    return shutil.which(name)


def ffmpeg_binary() -> Optional[str]:
    return resolve_binary(settings.ffmpeg_path, "ffmpeg")


def ffprobe_binary() -> Optional[str]:
    return resolve_binary(settings.ffprobe_path, "ffprobe")


def ffmpeg_available() -> bool:
    return ffmpeg_binary() is not None


def _normalize_container(format_name: str) -> str:
    """One canonical container name out of ffprobe's comma list.

    ffprobe reports families ("mov,mp4,m4a,3gp,3g2,mj2" for an MP4,
    "matroska,webm" for both MKV and WebM); the matrix wants a single
    name. A matroska file whose streams are WebM-native is treated as
    WebM only when ffprobe says so outright — otherwise it stays
    matroska and the codec rules decide (an MKV with VP9/Opus remuxes
    to WebM, it does not serve).
    """
    names = [part.strip().lower() for part in (format_name or "").split(",") if part.strip()]
    if not names:
        return ""
    if "mp4" in names:
        return "mp4"
    if names[0] == "mov":
        return "mov"
    if "matroska" in names:
        return "matroska"
    for known in ("webm", "avi", "mp3", "wav", "ogg", "flac", "aac", "m4a"):
        if known in names:
            return known
    return names[0]


def parse_ffprobe_json(payload: dict) -> MediaProbe:
    """Build a MediaProbe from ffprobe's `-show_format -show_streams` JSON."""
    format_block = payload.get("format") or {}
    container = _normalize_container(
        str(format_block.get("format_name") or format_block.get("name") or "")
    )

    video_codec: Optional[str] = None
    audio_codec: Optional[str] = None
    duration: Optional[float] = None
    for stream in payload.get("streams") or []:
        codec = str(stream.get("codec_name") or "").lower() or None
        kind = stream.get("codec_type")
        if kind == "video" and video_codec is None:
            # Attached pictures (cover art in audio files) arrive as a
            # video stream with disposition attached_pic: they are not
            # the content and must not turn an audio file into "video".
            if (stream.get("disposition") or {}).get("attached_pic") == 1:
                continue
            video_codec = codec
        elif kind == "audio" and audio_codec is None:
            audio_codec = codec
        raw_duration = stream.get("duration")
        if duration is None and raw_duration not in (None, "N/A"):
            try:
                duration = float(raw_duration)
            except (TypeError, ValueError):
                pass
    if duration is None:
        raw = (payload.get("format") or {}).get("duration")
        if raw not in (None, "N/A"):
            try:
                duration = float(raw)
            except (TypeError, ValueError):
                duration = None
    return MediaProbe(
        container=container,
        video_codec=video_codec,
        audio_codec=audio_codec,
        duration_seconds=duration,
    )


# Cache of probe outcomes per file state: a re-probe happens only when
# the file's mtime or size moves. Failures are cached too (same key),
# so a broken file costs one ffprobe run, not one per request.
_probe_cache: Dict[str, Tuple[int, int, Optional[MediaProbe], Optional[str]]] = {}


def probe_media(path: Path) -> Tuple[Optional[MediaProbe], Optional[str]]:
    """Probe `path`; returns (probe, None) or (None, reason). Never raises."""
    binary = ffprobe_binary()
    if binary is None:
        return None, "ffprobe no está instalado en el anfitrión."
    try:
        stat = path.stat()
        cache_key = str(path)
        cached = _probe_cache.get(cache_key)
        if cached is not None and cached[0] == stat.st_mtime_ns and cached[1] == stat.st_size:
            return cached[2], cached[3]
    except OSError:
        stat = None
        cached = None

    probe: Optional[MediaProbe] = None
    reason: Optional[str] = None
    try:
        completed = subprocess.run(
            [
                binary,
                "-v", "error",
                "-show_format",
                "-show_streams",
                "-of", "json",
                str(path),
            ],
            capture_output=True,
            timeout=PROBE_TIMEOUT_SECONDS,
            check=False,
        )
        if completed.returncode != 0:
            reason = "ffprobe no pudo leer el archivo."
        else:
            probe = parse_ffprobe_json(json.loads(completed.stdout.decode("utf-8")))
    except subprocess.TimeoutExpired:
        reason = "ffprobe tardó demasiado en leer el archivo."
    except Exception as e:  # a probe failure is data, not a crash
        logger.warning("La sonda de %s falló: %s", path, e)
        reason = "ffprobe no pudo leer el archivo."

    if stat is not None:
        _probe_cache[str(path)] = (stat.st_mtime_ns, stat.st_size, probe, reason)
    return probe, reason


def _classify(probe: MediaProbe) -> Tuple[bool, Optional[str]]:
    """(serves as-is, remux target container or None) for one probe.

    The remux target is the native container the EXISTING codecs can
    be copied into; None means no container makes these codecs
    native, so only transcoding remains.
    """
    video = probe.video_codec
    audio = probe.audio_codec
    if video is None:
        # Audio only.
        if audio not in _NATIVE_AUDIO_CODECS:
            return False, None
        if probe.container in _AUDIO_SERVE_CONTAINERS:
            return True, None
        return False, "mp4" if audio in _MP4_AUDIO_CODECS else "webm"

    audio_ok_mp4 = audio is None or audio in _MP4_AUDIO_CODECS
    audio_ok_webm = audio is None or audio in _WEBM_AUDIO_CODECS
    if probe.container in ("mp4", "m4v") and video in _MP4_VIDEO_CODECS and audio_ok_mp4:
        return True, None
    if probe.container == "webm" and video in _WEBM_VIDEO_CODECS and audio_ok_webm:
        return True, None
    if video in _MP4_VIDEO_CODECS and audio_ok_mp4:
        return False, "mp4"
    if video in _WEBM_VIDEO_CODECS and audio_ok_webm:
        return False, "webm"
    return False, None


def _pipe_media_type(target_container: str, has_video: bool) -> str:
    if target_container == "webm":
        return "video/webm" if has_video else "audio/webm"
    return "video/mp4" if has_video else "audio/mp4"


def plan_rungs(probe: Optional[MediaProbe], *, ffmpeg_ok: bool) -> List[Rung]:
    """The ladder for one asset, exactly one rung recommended.

    Without a probe the honest plan is the historical behaviour:
    serve is available and recommended, the pipe rungs are not (their
    target and arguments are decided FROM the probe).
    """
    if probe is None:
        return [
            Rung(via=VIA_SERVE, available=True, recommended=True),
            Rung(via=VIA_REMUX, available=False, recommended=False),
            Rung(via=VIA_TRANSCODE, available=False, recommended=False),
        ]

    serves, remux_target = _classify(probe)
    has_video = probe.video_codec is not None
    remux_available = ffmpeg_ok and remux_target is not None
    transcode_available = ffmpeg_ok

    if serves:
        recommended = VIA_SERVE
    elif remux_available:
        recommended = VIA_REMUX
    elif transcode_available:
        recommended = VIA_TRANSCODE
    else:
        # Nothing better can run (no ffmpeg): serving stays the
        # recommendation — the file may still play on the client.
        recommended = VIA_SERVE

    return [
        Rung(via=VIA_SERVE, available=True, recommended=recommended == VIA_SERVE),
        Rung(
            via=VIA_REMUX,
            available=remux_available,
            recommended=recommended == VIA_REMUX,
            target_container=remux_target,
            media_type=(
                _pipe_media_type(remux_target, has_video) if remux_target else None
            ),
        ),
        Rung(
            via=VIA_TRANSCODE,
            available=transcode_available,
            recommended=recommended == VIA_TRANSCODE,
            target_container="mp4",
            media_type=_pipe_media_type("mp4", has_video),
        ),
    ]
