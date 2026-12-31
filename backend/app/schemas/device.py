import uuid
from datetime import datetime
from typing import Optional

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
