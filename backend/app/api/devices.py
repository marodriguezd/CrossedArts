"""Device management (V3): issue, list and revoke device tokens.

Loopback-only BY CLIENT ADDRESS: a device on the LAN — even one
holding a valid device token — can never mint or revoke credentials;
that is the host's own surface. The check reads the connecting
address (`request.client.host`), never `X-Forwarded-For`: the backend
is served directly, with no reverse proxy in the design, so a
forwarding header is a claim anyone can type and it buys nothing.

The registry export/import (V8) rides the same loopback wall: the
export carries token HASHES (credential material — the hash is the
verifier), so it is a move-day operation the host performs on
itself, never a surface the LAN can reach.
"""
import uuid
from typing import List

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy.orm import Session

from backend.app.api.dependencies import get_http_exception
from backend.app.core.database import get_db
from backend.app.core.network_security import is_loopback_client
from backend.app.schemas.device import (
    CreateDeviceRequest,
    DeviceCreatedResponse,
    DeviceRegistryDocument,
    DeviceRegistryImportResponse,
    DeviceResponse,
)
from backend.app.services import device_tokens as device_token_service
from backend.app.services.device_tokens import DeviceTokenError

router = APIRouter(prefix="/devices", tags=["Devices"])


def require_loopback_client(request: Request) -> None:
    """403 unless the connecting client is the host itself."""
    client_host = request.client.host if request.client else ""
    if not is_loopback_client(client_host):
        raise get_http_exception(
            "DEVICE_MANAGEMENT_LOCAL_ONLY",
            "Los tokens de dispositivo solo se emiten, listan y revocan "
            "desde el propio anfitrión (loopback).",
            status_code=status.HTTP_403_FORBIDDEN,
        )


@router.post(
    "",
    response_model=DeviceCreatedResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_loopback_client)],
)
def create_device(payload: CreateDeviceRequest, db: Session = Depends(get_db)):
    """Issue a token for a named device; the plain token shows ONCE, here."""
    try:
        row, plain = device_token_service.create_device_token(db, payload.name)
    except DeviceTokenError as e:
        raise get_http_exception(e.code, str(e), status_code=e.http_status)
    return DeviceCreatedResponse(
        id=row.id,
        name=row.name,
        created_at=row.created_at,
        last_used_at=row.last_used_at,
        revoked_at=row.revoked_at,
        token=plain,
    )


@router.get(
    "",
    response_model=List[DeviceResponse],
    dependencies=[Depends(require_loopback_client)],
)
def list_devices(db: Session = Depends(get_db)):
    """Every device ever issued (revoked included), without hashes or tokens."""
    return device_token_service.list_device_tokens(db)


@router.get(
    "/export",
    response_model=DeviceRegistryDocument,
    dependencies=[Depends(require_loopback_client)],
)
def export_devices(db: Session = Depends(get_db)):
    """The whole registry as one portable document (V8): hashes only.

    Carried by hand to the new host on move day; the plain tokens
    never appear (they exist only on the devices), yet the imported
    hashes authenticate those same tokens over there.
    """
    return device_token_service.export_device_registry(db)


@router.post(
    "/import",
    response_model=DeviceRegistryImportResponse,
    dependencies=[Depends(require_loopback_client)],
)
def import_devices(
    payload: DeviceRegistryDocument, db: Session = Depends(get_db)
):
    """Take in a registry document: new rows in, collisions skipped."""
    try:
        imported, skipped = device_token_service.import_device_registry(
            db, payload
        )
    except DeviceTokenError as e:
        raise get_http_exception(e.code, str(e), status_code=e.http_status)
    return DeviceRegistryImportResponse(imported=imported, skipped=skipped)


@router.delete(
    "/{device_id}",
    response_model=DeviceResponse,
    dependencies=[Depends(require_loopback_client)],
)
def revoke_device(device_id: uuid.UUID, db: Session = Depends(get_db)):
    """Revoke a device: its token stops working, the row stays as history."""
    try:
        return device_token_service.revoke_device_token(db, device_id)
    except DeviceTokenError as e:
        raise get_http_exception(e.code, str(e), status_code=e.http_status)
