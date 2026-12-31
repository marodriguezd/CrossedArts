import uuid
from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, Field

from backend.app.schemas.common import BaseResponse


class DeviceResponse(BaseResponse):
    """One issued device, as the host may see it: never the hash, never the token."""

    id: uuid.UUID
    name: str
    created_at: datetime
    last_used_at: Optional[datetime] = None
    revoked_at: Optional[datetime] = None


class DeviceCreatedResponse(DeviceResponse):
    """The creation answer: the ONLY place the plain token ever appears."""

    token: str


class CreateDeviceRequest(BaseModel):
    """Issue a token for a named device."""

    name: str = Field(..., max_length=120)


class DeviceRegistryEntry(BaseModel):
    """One registry row in the portable document (V8).

    Unlike `DeviceResponse`, the entry DOES carry the token hash:
    the hash is the verifier, so moving it to the new host moves the
    pairing itself — the devices keep presenting the plain tokens
    they already hold and never re-pair. That is why the document
    endpoints are loopback-only, like the rest of device management.
    """

    id: uuid.UUID
    name: str = Field(..., max_length=120)
    token_hash: str = Field(..., pattern=r"^[0-9a-f]{64}$")
    created_at: datetime
    last_used_at: Optional[datetime] = None
    revoked_at: Optional[datetime] = None


class DeviceRegistryDocument(BaseModel):
    """The whole device registry as one versioned, portable document."""

    format: str
    version: int
    devices: List[DeviceRegistryEntry] = []


class DeviceRegistryImportResponse(BaseModel):
    """Import summary: rows taken in, rows skipped on collision."""

    imported: int
    skipped: int
