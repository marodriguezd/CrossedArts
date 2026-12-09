"""Canonical MIME type resolution from a file name. Single deterministic function: per-service resolution used to mistype every video as `video/mp4`."""

from pathlib import Path
from typing import Union
import mimetypes

# Curated extension -> canonical MIME type map.
#
# Takes precedence over `mimetypes.guess_type` because stdlib values depend on
# the OS registry: e.g. `.mkv` or `.md` do not resolve the same on every
# install. Pinning them here keeps typing reproducible on any machine and OS.
_CANONICAL_MIME: dict[str, str] = {
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
    ".m4v": "video/x-m4v",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".pdf": "application/pdf",
    ".epub": "application/epub+zip",
    ".txt": "text/plain",
    ".md": "text/markdown",
}

# Prefixes/types accepted from the stdlib.
#
# `mimetypes.guess_type` consults the OS registry, so it can return irrelevant
# and machine-inconsistent types (e.g. `.xyz` -> `chemical/x-xyz`). Only media/
# document types relevant to a learning library are accepted; the rest falls
# back to the generic binary type, which is deterministic.
_ACCEPTED_MIME_PREFIXES = ("video/", "audio/", "image/", "text/")
_ACCEPTED_MIME_TYPES = frozenset(
    {
        "application/pdf",
        "application/epub+zip",
        "application/zip",
        "application/json",
    }
)

DEFAULT_MIME_TYPE = "application/octet-stream"


def _is_acceptable_mime(mime: str) -> bool:
    return mime.startswith(_ACCEPTED_MIME_PREFIXES) or mime in _ACCEPTED_MIME_TYPES


def guess_mime_type(filename: Union[str, Path]) -> str:
    """Return the MIME type of `filename` deterministically."""
    name = Path(filename).name
    suffix = Path(name).suffix.lower()

    canonical = _CANONICAL_MIME.get(suffix)
    if canonical is not None:
        return canonical

    guessed, _ = mimetypes.guess_type(name)
    if guessed and _is_acceptable_mime(guessed):
        return guessed
    return DEFAULT_MIME_TYPE
