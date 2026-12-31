import uuid
from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, Field


class ProgressWriteIn(BaseModel):
    """One queued personal write from a device (V6a).

    Only `kind="progress"` exists today — the write a device
    generates against the host's catalogue is its playback mark
    (V5b). Unknown kinds are not a schema error: the merge answers
    a per-write `rejected` verdict and the rest of the batch still
    lands, so `kind` stays a plain string here.
    """

    kind: str = Field(..., description="Write class: only 'progress' merges today")
    media_asset_id: uuid.UUID = Field(..., description="Asset the mark belongs to")
    position: float = Field(..., description="Resume position in seconds or pages")
    duration: float = Field(..., description="Total duration in the same unit")
    updated_at: datetime = Field(
        ..., description="When the device made the mark (its own clock)"
    )
    device_name: Optional[str] = Field(
        default=None, description="Informational: the device reporting the write"
    )


class SyncWritesRequest(BaseModel):
    """A batch of queued writes to merge into the host (V6a)."""

    writes: List[ProgressWriteIn] = Field(default_factory=list)
