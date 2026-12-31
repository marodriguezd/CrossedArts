"""Queued-write merge (V6a, vision decision 5).

Personal writes a device makes against the host's catalogue — today
exactly one class, the playback mark (V5b) — queue on the device
while the host is away and merge when it comes back. The merge is
last-writer-wins PER ASSET by the write's own timestamp: a device
mark applies only when it is strictly newer than the stored one;
ties and older marks are `superseded`, because on a tie the host's
stored mark is the one already agreed on. The catalogue itself is
never touched: no asset is created here, an unknown asset is a
verdict (`unknown_asset`), not an error, and an unknown write kind
is a per-write `rejected` that never aborts the batch.

The applied row keeps the DEVICE's timestamp as its `updated_at`
(stored naive-UTC, like every timestamp in this backend): the next
merge must compare against the mark that won, not against the
moment the server happened to apply it — otherwise a slow queue
flush would look newer than a fresher mark made afterwards on the
host itself.

One sanity cap guards that comparison (Miguel, 31 Dec 2026,
option A): a mark further ahead of the host's own clock than
`MAX_FUTURE_SKEW` comes from a broken device clock, not from the
future, and is `rejected` without touching the stored row —
stored, it would win every later merge forever and supersede
every honest mark made after it.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import List, Optional

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.core.logging import get_logger
from backend.app.models.activity import MediaProgress
from backend.app.models.resource import MediaAsset
from backend.app.schemas.sync import ProgressWriteIn

logger = get_logger("services.write_sync")

#: The only write class that merges today.
KIND_PROGRESS = "progress"

VERDICT_APPLIED = "applied"
VERDICT_SUPERSEDED = "superseded"
VERDICT_UNKNOWN_ASSET = "unknown_asset"
VERDICT_REJECTED = "rejected"

#: Played fraction that marks the medium as watched — the same rule
#: the progress endpoint applies (`MEDIA_WATCHED_THRESHOLD` in
#: api/media): a merge never derives more than the endpoint would.
WATCHED_FRACTION = 0.90

#: Sanity cap (Miguel, 31 Dec 2026, option A): a mark further than this ahead of the host's clock is a broken device clock — `rejected`, never stored.
MAX_FUTURE_SKEW = timedelta(hours=24)


def _naive_utc(moment: datetime) -> datetime:
    """A write's timestamp in the backend's naive-UTC convention."""
    if moment.tzinfo is not None:
        return moment.astimezone(timezone.utc).replace(tzinfo=None)
    return moment


def _verdict(write: ProgressWriteIn, verdict: str) -> dict:
    return {
        "media_asset_id": str(write.media_asset_id),
        "kind": write.kind,
        "device_name": write.device_name,
        "verdict": verdict,
    }


def merge_writes(db: Session, writes: List[ProgressWriteIn]) -> List[dict]:
    """Merge a batch of queued writes; one verdict per write, in order.

    A single commit closes the batch: every verdict describes a
    decision that needs no partial rollback (a superseded or
    rejected write changed nothing), so the applied ones land
    together or not at all.
    """
    # The host's clock is read once for the whole batch, so every
    # write is judged against the same "now" by the sanity cap.
    server_now = _naive_utc(datetime.now(timezone.utc))
    verdicts: List[dict] = []
    for write in writes:
        if write.kind != KIND_PROGRESS:
            verdicts.append(_verdict(write, VERDICT_REJECTED))
            continue
        device_moment = _naive_utc(write.updated_at)
        if device_moment > server_now + MAX_FUTURE_SKEW:
            # A broken clock leaves no trace: nothing is stored, so
            # the mark cannot supersede honest writes made later,
            # once the device's clock is fixed and it retries.
            verdicts.append(_verdict(write, VERDICT_REJECTED))
            continue
        asset = db.get(MediaAsset, write.media_asset_id)
        if asset is None:
            verdicts.append(_verdict(write, VERDICT_UNKNOWN_ASSET))
            continue

        row: Optional[MediaProgress] = db.scalars(
            select(MediaProgress).where(
                MediaProgress.media_asset_id == write.media_asset_id
            )
        ).first()
        if (
            row is not None
            and row.updated_at is not None
            and device_moment <= row.updated_at
        ):
            verdicts.append(_verdict(write, VERDICT_SUPERSEDED))
            continue

        if row is None:
            row = MediaProgress(
                media_asset_id=write.media_asset_id,
                last_position=write.position,
                duration=write.duration,
                is_watched=False,
            )
            db.add(row)
        else:
            row.last_position = write.position
            row.duration = write.duration
        # The endpoint's rule, verbatim in effect: watched is set at
        # the threshold and never unset by a later, shorter mark.
        if write.duration > 0 and (write.position / write.duration) >= WATCHED_FRACTION:
            row.is_watched = True
        # The winning mark's own moment becomes the stored one (see
        # the module docstring): an explicit value, so the mixin's
        # onupdate does not replace it with the server's clock.
        row.updated_at = device_moment
        verdicts.append(_verdict(write, VERDICT_APPLIED))

    db.commit()
    return verdicts
