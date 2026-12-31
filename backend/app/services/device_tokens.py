"""Device tokens (V3): named, revocable credentials for the house's devices.

The vision's decision 9: one permanent token per device, with its own
name, revocable from the host. Only the token's SHA-256 ever reaches
the database — the plain token exists in the creation response and in
the device's own storage, nowhere else.

Trust model (the minimum that makes the system strictly better than
today's no-authentication backend): loopback clients ARE the host and
need no token; every non-loopback request to the API needs a valid
device token (or the operator's master `API_TOKEN`, whose contract
predates this piece and is unchanged); issuing, listing and revoking
tokens is loopback-only, enforced by the API layer.

Portability (V8): the registry itself is exportable as one versioned
document and importable into a fresh host. Only hashes travel — the
hash IS the verifier, so the imported rows authenticate the very
same plain tokens on the new host and no device re-pairs. Export and
import are loopback-only too: a hash list is credential material.
"""
from __future__ import annotations

import hashlib
import secrets
import uuid
from datetime import datetime, timezone
from typing import List, Optional, Tuple

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.core.errors import DomainError
from backend.app.core.utils import utc_now_naive
from backend.app.models.device_token import DeviceToken
from backend.app.schemas.device import (
    DeviceRegistryDocument,
    DeviceRegistryEntry,
)

#: Recognisable prefix of every device token. The network guard uses
#: it to tell a device credential (answered 401 when it fails) apart
#: from any other Bearer value (the master token's established path).
TOKEN_PREFIX = "ca_dev_"

#: 32 random bytes = 256 bits of entropy, base64url-encoded.
_TOKEN_ENTROPY_BYTES = 32

MAX_NAME_LENGTH = 120


class DeviceTokenError(DomainError):
    """A device-token operation failed for a reason the API reports verbatim.

    Catch type only: it is never raised directly — each subclass
    carries the code and status that surface, so the base declares
    none of its own.
    """


class DeviceNameTakenError(DeviceTokenError):
    """An ACTIVE device already carries that name."""

    code = "DEVICE_NAME_TAKEN"
    http_status = 409


class DeviceNotFoundError(DeviceTokenError):
    """No device token row exists with that id."""

    code = "DEVICE_NOT_FOUND"
    http_status = 404


class DeviceNameInvalidError(DeviceTokenError):
    """The proposed device name is empty or too long."""

    code = "DEVICE_NAME_INVALID"
    http_status = 400


class DeviceRegistryError(DeviceTokenError):
    """A registry document is not one this host can import."""

    code = "DEVICE_REGISTRY_UNSUPPORTED"
    http_status = 400


#: Format tag and version of the portable registry document (V8).
REGISTRY_FORMAT = "crossedarts-device-registry"
REGISTRY_VERSION = 1


def generate_device_token() -> str:
    """A fresh plain token: prefix + 256 bits of `secrets` entropy."""
    return TOKEN_PREFIX + secrets.token_urlsafe(_TOKEN_ENTROPY_BYTES)


def hash_device_token(token: str) -> str:
    """The only form of a token that may be stored: its SHA-256 hex."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def is_device_token(value: Optional[str]) -> bool:
    """True when a Bearer value presents itself as a device token."""
    if not value:
        return False
    return value.startswith(TOKEN_PREFIX)


def create_device_token(session: Session, name: str) -> Tuple[DeviceToken, str]:
    """Issue a token for `name`. Returns the row and the PLAIN token.

    The plain token is returned exactly here and never stored; the
    caller shows it once and forgets it. Raises DeviceNameTakenError
    when an active device already carries the name (a revoked device's
    name is free again: the partial unique index agrees).
    """
    cleaned = (name or "").strip()
    if not cleaned or len(cleaned) > MAX_NAME_LENGTH:
        raise DeviceNameInvalidError(
            "El nombre del dispositivo no puede estar vacío ni superar "
            f"los {MAX_NAME_LENGTH} caracteres."
        )
    existing = session.scalars(
        select(DeviceToken).where(
            DeviceToken.name == cleaned,
            DeviceToken.revoked_at.is_(None),
        )
    ).first()
    if existing is not None:
        raise DeviceNameTakenError(
            f"Ya hay un dispositivo activo llamado «{cleaned}». "
            "Revoca el anterior o elige otro nombre."
        )
    plain = generate_device_token()
    row = DeviceToken(name=cleaned, token_hash=hash_device_token(plain))
    session.add(row)
    session.commit()
    session.refresh(row)
    return row, plain


def list_device_tokens(session: Session) -> List[DeviceToken]:
    """Every device ever issued, oldest first, revoked ones included."""
    return list(
        session.scalars(
            select(DeviceToken).order_by(DeviceToken.created_at, DeviceToken.id)
        ).all()
    )


def revoke_device_token(session: Session, device_id: uuid.UUID) -> DeviceToken:
    """Revoke a device: the row stays as history with `revoked_at` set.

    Revoking an already-revoked device is a no-op that returns the
    row (the DELETE stays idempotent); a missing id is a 404.
    """
    row = session.get(DeviceToken, device_id)
    if row is None:
        raise DeviceNotFoundError(f"El dispositivo con ID {device_id} no existe.")
    if row.revoked_at is None:
        row.revoked_at = utc_now_naive()
        session.commit()
        session.refresh(row)
    return row


def find_device_token(session: Session, plain: str) -> Optional[DeviceToken]:
    """The row a plain token belongs to (any state), or None."""
    return session.scalars(
        select(DeviceToken).where(DeviceToken.token_hash == hash_device_token(plain))
    ).first()


def check_device_token(
    session: Session, plain: str
) -> Tuple[Optional[DeviceToken], Optional[str]]:
    """Validate a presented device token and stamp its last use.

    Returns `(row, None)` when the token exists and is not revoked —
    with `last_used_at` advanced — and `(None, code)` otherwise, the
    code distinguishing an unknown token (`DEVICE_TOKEN_INVALID`)
    from a revoked one (`DEVICE_TOKEN_REVOKED`) so the network guard
    can answer each with its own 401.
    """
    row = find_device_token(session, plain)
    if row is None:
        return None, "DEVICE_TOKEN_INVALID"
    if row.revoked_at is not None:
        return None, "DEVICE_TOKEN_REVOKED"
    row.last_used_at = utc_now_naive()
    session.commit()
    return row, None


def _as_naive(value: datetime) -> datetime:
    """Registry rows store naive datetimes (the house convention).

    A hand-carried document may carry offsets; convert to UTC and
    drop the tzinfo so the stored value means the same instant in
    the same convention as every other row.
    """
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def export_device_registry(session: Session) -> DeviceRegistryDocument:
    """The whole registry as one portable document (V8).

    Every row travels — revoked ones included, with their
    `revoked_at` — so the destination ends up with the same history,
    not a quietly resurrected subset. Hashes only: the plain tokens
    exist solely on the devices themselves.
    """
    return DeviceRegistryDocument(
        format=REGISTRY_FORMAT,
        version=REGISTRY_VERSION,
        devices=[
            DeviceRegistryEntry(
                id=row.id,
                name=row.name,
                token_hash=row.token_hash,
                created_at=row.created_at,
                last_used_at=row.last_used_at,
                revoked_at=row.revoked_at,
            )
            for row in list_device_tokens(session)
        ],
    )


def import_device_registry(
    session: Session, document: DeviceRegistryDocument
) -> Tuple[int, int]:
    """Take in a registry document, skipping what already exists.

    A row is skipped — never overwritten — when its id or its token
    hash is already registered here, or when it is ACTIVE under a
    name an active local row already carries (the partial unique
    index's rule). A revoked incoming row keeps its `revoked_at`:
    importing never resurrects a credential, and an active local
    device is never displaced by an import. Returns
    `(imported, skipped)`; the batch commits once, at the end.
    """
    if document.format != REGISTRY_FORMAT or document.version != REGISTRY_VERSION:
        raise DeviceRegistryError(
            "Este documento no es un registro de dispositivos de "
            f"CrossedArts v{REGISTRY_VERSION} (formato "
            f"«{document.format}», versión {document.version})."
        )

    known_ids = set(session.scalars(select(DeviceToken.id)).all())
    known_hashes = set(session.scalars(select(DeviceToken.token_hash)).all())
    active_names = set(
        session.scalars(
            select(DeviceToken.name).where(DeviceToken.revoked_at.is_(None))
        ).all()
    )

    imported = 0
    skipped = 0
    for entry in document.devices:
        if entry.id in known_ids or entry.token_hash in known_hashes:
            skipped += 1
            continue
        if entry.revoked_at is None and entry.name in active_names:
            skipped += 1
            continue
        session.add(
            DeviceToken(
                id=entry.id,
                name=entry.name,
                token_hash=entry.token_hash,
                created_at=_as_naive(entry.created_at),
                last_used_at=(
                    _as_naive(entry.last_used_at)
                    if entry.last_used_at is not None
                    else None
                ),
                revoked_at=(
                    _as_naive(entry.revoked_at)
                    if entry.revoked_at is not None
                    else None
                ),
            )
        )
        known_ids.add(entry.id)
        known_hashes.add(entry.token_hash)
        if entry.revoked_at is None:
            active_names.add(entry.name)
        imported += 1
    session.commit()
    return imported, skipped
