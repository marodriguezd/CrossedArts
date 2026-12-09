import uuid
from datetime import date, datetime
from typing import List, Literal, Optional
from pydantic import BaseModel

class DashboardSummaryResponse(BaseModel):
    total_resources: int
    courses_count: int
    books_count: int
    completed_resources: int
    in_progress_resources: int
    pending_tasks_count: int
    total_study_time_minutes: int

class RecentActivityItem(BaseModel):
    """One entry of the unified recent-activity feed. Identifiers are honest: `resource_id` is a real resource id or `None`, never the activity's own id; `scope` is the session's EFFECTIVE scope and `None` for notes."""
    id: uuid.UUID
    #: Closed domain: this feed only reports sessions and notes.
    activity_type: Literal["session", "note"]
    timestamp: datetime
    #: Headline of the entry itself (note title, resource title or scope label).
    title: str
    description: Optional[str] = None
    #: Sessions only: effective scope (`global`/`resource`/`lesson`), never a
    #: fourth value and never an invented type. `None` on notes.
    scope: Optional[Literal["global", "resource", "lesson"]] = None
    #: Nullable by contract: an unlinked session or a standalone note has no
    # resource and must still be representable (see Note in models/activity.py).
    resource_id: Optional[uuid.UUID] = None
    resource_title: Optional[str] = None
    resource_type: Optional[str] = None
    lesson_id: Optional[uuid.UUID] = None
    lesson_title: Optional[str] = None
    duration_minutes: Optional[int] = None

class StudyTimeDayReport(BaseModel):
    date: date
    minutes: int

class StudyTimeReportResponse(BaseModel):
    history: List[StudyTimeDayReport]
