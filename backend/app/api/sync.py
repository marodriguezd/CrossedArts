"""Write sync (V6a, vision decision 5): the merge door for queued writes.

A device queues its personal writes (today: playback marks) while
the host is away and posts them here when it comes back; each write
gets its own verdict, in order. Who may call this is the network
guard's business, as for every route — a device with its token, the
host from loopback. The merge itself lives in
`services/write_sync`.
"""
from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from backend.app.core.database import get_db
from backend.app.schemas.sync import SyncWritesRequest
from backend.app.services.write_sync import merge_writes

router = APIRouter(prefix="/sync", tags=["Sync"])


@router.post("/writes")
def sync_writes(payload: SyncWritesRequest, db: Session = Depends(get_db)):
    """Merge a batch of queued device writes; verdicts in request order."""
    return {"results": merge_writes(db, payload.writes)}
