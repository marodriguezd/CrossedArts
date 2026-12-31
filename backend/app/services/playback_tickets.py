"""Playback tickets (V5a): a scoped, expiring stand-in for the Bearer.

A `<video>` element cannot send an `Authorization` header, so a
device that wants to play from the host needs its credential in the
stream URL itself. The ticket is that credential, deliberately
narrow: an HMAC-SHA256-signed payload naming ONE media asset and ONE
ladder rung, valid for five minutes. It opens exactly
`GET /api/v1/media/<that asset>/stream?via=<that rung>` — minted
through the normally-guarded ticket endpoint, judged by the network
guard — and nothing else in the API.

The signing secret is the backend's own: 256 random bits generated on
first use and persisted under the data dir with 0600 permissions, so
tickets survive restarts but never travel anywhere.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional, Tuple

from backend.app.core.settings import settings

TICKET_TTL_SECONDS = 300

_SECRET_FILENAME = ".playback-ticket-secret"
_SECRET_BYTES = 32

CODE_INVALID = "PLAYBACK_TICKET_INVALID"
CODE_EXPIRED = "PLAYBACK_TICKET_EXPIRED"

_cached_secret: Optional[bytes] = None


def _secret_path() -> Path:
    return settings.data_dir / _SECRET_FILENAME


def load_or_create_secret() -> bytes:
    """The signing secret, generated and persisted (0600) on first use."""
    global _cached_secret
    if _cached_secret is not None:
        return _cached_secret
    path = _secret_path()
    try:
        raw = path.read_bytes().strip()
        if raw:
            _cached_secret = bytes.fromhex(raw.decode("ascii"))
            return _cached_secret
    except (OSError, ValueError, UnicodeDecodeError):
        pass  # Missing or unreadable: (re)create it below.
    secret = secrets.token_bytes(_SECRET_BYTES)
    try:
        # Exclusive creation with the final permissions from the
        # start: the secret never sits in a world-readable file, and
        # a racing process keeps the winner's secret instead of
        # overwriting it.
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            os.write(fd, secret.hex().encode("ascii"))
        finally:
            os.close(fd)
        _cached_secret = secret
    except FileExistsError:
        raw = path.read_bytes().strip()
        _cached_secret = bytes.fromhex(raw.decode("ascii"))
    return _cached_secret


def _b64encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64decode(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def mint_ticket(
    asset_id: uuid.UUID, via: str, *, now: Optional[float] = None
) -> Tuple[str, datetime]:
    """A fresh ticket for (asset, rung); returns it and its expiry."""
    issued = int(time.time() if now is None else now)
    expires = issued + TICKET_TTL_SECONDS
    payload = {"a": str(asset_id), "v": via, "e": expires}
    payload_b64 = _b64encode(
        json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    )
    signature = hmac.new(
        load_or_create_secret(), payload_b64.encode("ascii"), hashlib.sha256
    ).digest()
    ticket = f"{payload_b64}.{_b64encode(signature)}"
    return ticket, datetime.fromtimestamp(expires, tz=timezone.utc)


def verify_ticket(
    ticket: str, asset_id: uuid.UUID, via: str, *, now: Optional[float] = None
) -> Optional[str]:
    """None when the ticket opens (asset, rung); an error code otherwise.

    The signature is checked first and in constant time; scope (asset
    and rung) and expiry are judged only on a ticket whose signature
    is genuinely ours.
    """
    try:
        payload_b64, signature_b64 = (ticket or "").split(".", 1)
        expected = hmac.new(
            load_or_create_secret(), payload_b64.encode("ascii"), hashlib.sha256
        ).digest()
        if not hmac.compare_digest(expected, _b64decode(signature_b64)):
            return CODE_INVALID
        payload = json.loads(_b64decode(payload_b64).decode("utf-8"))
    except Exception:
        return CODE_INVALID
    if payload.get("a") != str(asset_id) or payload.get("v") != via:
        return CODE_INVALID
    try:
        expires = int(payload.get("e"))
    except (TypeError, ValueError):
        return CODE_INVALID
    current = int(time.time() if now is None else now)
    if current >= expires:
        return CODE_EXPIRED
    return None
