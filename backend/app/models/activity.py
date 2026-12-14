import uuid
from datetime import datetime
from typing import TYPE_CHECKING, Literal, Optional, cast
from sqlalchemy import CheckConstraint, ColumnElement, ForeignKey, Index, String, Integer, DateTime, Boolean, Float, Text, event
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.app.core.database import Base, GUID
from backend.app.core.utils import utc_now_naive
from backend.app.models.base import TimestampMixin

if TYPE_CHECKING:
    from backend.app.models.course_structure import Lesson
    from backend.app.models.resource import LearningResource, MediaAsset

#: Canonical study-session scopes. Match the frontend (SQLite WASM):
#: `frontend/src/services/sessionScope.ts`. SINGLE domain rule shared by both layers.
SessionScope = Literal["global", "resource", "lesson"]
SESSION_SCOPES: tuple[SessionScope, ...] = ("global", "resource", "lesson")


def resolve_effective_session_scope(
    declared_scope: Optional[str],
    resource_id: Optional[uuid.UUID] = None,
    lesson_id: Optional[uuid.UUID] = None,
) -> SessionScope:
    """
    EFFECTIVE scope of an already persisted session.

    Mirrors `resolveEffectiveStudySessionScope` in
    `frontend/src/services/sessionScope.ts`. Takes the declared (persisted)
    scope plus the anchors actually present: when the declared scope can no
    longer be represented because `ON DELETE SET NULL` unlinked its anchor,
    re-derives from the remaining anchors. Deterministic, no title guessing.
    """
    derived = resolve_session_scope(resource_id, lesson_id)
    if declared_scope not in SESSION_SCOPES:
        return derived
    if declared_scope == "lesson" and lesson_id is None:
        return derived
    if declared_scope == "resource" and resource_id is None:
        return derived
    if declared_scope == "global" and (resource_id is not None or lesson_id is not None):
        return derived
    # The guards above already proved membership in the domain; a bare `str`
    # cannot be narrowed to the Literal by `in`, so the cast states the rule.
    return cast(SessionScope, declared_scope)


def resolve_session_scope(
    resource_id: Optional[uuid.UUID] = None,
    lesson_id: Optional[uuid.UUID] = None,
) -> SessionScope:
    """
    Derive a session's scope from its present anchors.

    - `lesson`   -> session started on a lesson (resource optional).
    - `resource` -> session started on a resource, not on a lesson.
    - `global`   -> cross-library review: NO anchors.

    Scope is explicit and first-class: a global session is not a session
    "without scope", and no session may declare `global` while carrying
    anchors. Never inferred from missing data: always derived from anchors.
    """
    if lesson_id is not None:
        return "lesson"
    if resource_id is not None:
        return "resource"
    return "global"


class LearningSession(Base):
    __tablename__ = "learning_session"

    # Domain contract (mirrors the frontend SQLite WASM): a session is scoped to
    # a LESSON, a RESOURCE, or is GLOBAL (cross-cutting review without anchors).
    # Scope is persisted explicitly in `scope`.
    #
    # The DB only enforces the value domain and that a `global` scope never
    # carries an anchor. It deliberately does NOT require an anchor for
    # `resource` or `lesson`: `ON DELETE SET NULL` unlinks either anchor from an
    # ALREADY-FINALIZED session (history is preserved) and SQLite evaluates
    # CHECK constraints on that internal UPDATE, so an anchor-requiring CHECK
    # would make deleting a resource fail instead of unlinking it. Write paths
    # still validate the declared scope; the effective scope is re-derived from
    # anchors on read by `resolve_effective_session_scope`.
    __table_args__ = (
        CheckConstraint(
            "scope IN ('global', 'resource', 'lesson')",
            name="ck_learning_session_scope_values",
        ),
        CheckConstraint(
            "scope <> 'global' OR (resource_id IS NULL AND lesson_id IS NULL)",
            name="ck_learning_session_scope",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(GUID, primary_key=True, default=uuid.uuid4)
    resource_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        GUID,
        ForeignKey("learning_resource.id", ondelete="SET NULL"),
        nullable=True,
        index=True
    )
    lesson_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        GUID,
        ForeignKey("lesson.id", ondelete="SET NULL"),
        nullable=True,
        index=True
    )
    # Scope is derived by `before_insert`/`before_update` from the real anchors
    # (see below): no Python `default` can see sibling columns.
    scope: Mapped[str] = mapped_column(
        String(10),
        nullable=False,
        server_default="global",
    )
    mode: Mapped[str] = mapped_column(String(20), default="flashcards", nullable=False)
    started_at: Mapped[datetime] = mapped_column(
        DateTime,
        default=utc_now_naive,
        nullable=False,
        index=True
    )
    ended_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True, index=True)
    #: FORMAL session finalization. `ended_at` is also touched by the heartbeat
    #: as a last-activity stamp, so `SessionService.end_session` idempotency
    #: relies on this explicit flag: repeating finalization neither rewrites
    #: duration nor re-applies goals.
    finalized: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    duration_minutes: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    inactive_seconds: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    resource: Mapped[Optional["LearningResource"]] = relationship("LearningResource", back_populates="sessions")
    lesson: Mapped[Optional["Lesson"]] = relationship("Lesson")


def finalized_session_conditions() -> tuple[ColumnElement[bool], ColumnElement[bool]]:
    """Canonical «counts as study time» predicate (frontend contract F1,
    `frontend/src/db/dao/sessionQueries.ts`): formally finalized AND with
    an end timestamp. `ended_at` alone is not enough — the heartbeat
    stamps it as last-activity on live sessions — and a cancelled session
    keeps its `duration_minutes` as history without being study time.
    Every study-time aggregate in the backend filters through this;
    before, the session totals and the insights sums counted every
    session ever started and disagreed with the dashboard.
    """
    return (
        LearningSession.finalized.is_(True),
        LearningSession.ended_at.is_not(None),
    )


@event.listens_for(LearningSession, "before_insert", propagate=True)
@event.listens_for(LearningSession, "before_update", propagate=True)
def _derive_session_scope(mapper, connection, target: "LearningSession") -> None:
    """Keep `scope` consistent with the row's real anchors.

    Deriving scope in the model itself avoids relying on every caller
    remembering to write it, and guarantees a global scope never declares
    anchors. A `resource` scope whose resource was unlinked is a legitimate
    post-deletion state (history survives the resource), so it is not rewritten
    here: `resolve_effective_session_scope` reclassifies it on read.
    """
    if target.scope not in SESSION_SCOPES or (
        target.scope == "global" and (target.resource_id is not None or target.lesson_id is not None)
    ):
        target.scope = resolve_session_scope(target.resource_id, target.lesson_id)


#: Neutral title for a note whose content has no usable text.
DEFAULT_NOTE_TITLE = "Nota"


def derive_note_title(content: str) -> str:
    """Title a note gets when the caller does not provide one.

    Mirrors the canonical schema's `title NOT NULL`: the first non-empty line of
    the content is a real, human-readable title; only content without any usable
    text falls back to the neutral default. Never returns an empty string.

    SINGLE implementation for the backend; the same rule lives in
    `frontend/src/db/dao/notes.ts` (`deriveNoteTitle`) and in the
    `d2e3f4a5b6c7` migration backfill (which cannot import application code).
    Changing it means changing all of them.
    """
    for line in (content or "").splitlines():
        stripped = line.strip()
        if stripped:
            return stripped[:255]
    return DEFAULT_NOTE_TITLE


class Note(Base, TimestampMixin):
    """
    User note.

    DOMAIN CONTRACT (mirrors the frontend SQLite WASM): a note can be
    STANDALONE, linked to a resource, or to a lesson. `resource_id` is nullable
    because a standalone note is a first-class concept (`note.resource_id IS
    NULL` in the browser schema), not invalid data. No placeholder resources
    are created to "fix" the link.

    Deleting a resource or lesson never destroys the note: it unlinks it
    (`ON DELETE SET NULL`), same as the frontend. User work always survives
    library reorganization.

    `title` is part of the contract, not a display hint: the browser schema
    declares `note.title` NOT NULL, so a note created through the backend keeps
    a real title even when the caller omits it (derived from the first non-empty
    line of the content). `tags` stays optional, exactly like the frontend.
    """

    __tablename__ = "note"

    # Matches the index owned by a1b2c3d4e5f6, so create_all and migrations agree.
    __table_args__ = (
        Index("ix_note_created_at", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(GUID, primary_key=True, default=uuid.uuid4)
    resource_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        GUID,
        ForeignKey("learning_resource.id", ondelete="SET NULL"),
        nullable=True
    )
    lesson_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        GUID,
        ForeignKey("lesson.id", ondelete="SET NULL"),
        nullable=True
    )
    # `title` is contract, not decoration: the listeners below derive it from
    # the content when the caller sent none, so this default is only the last
    # resort for content with no usable text.
    title: Mapped[str] = mapped_column(String(255), nullable=False, default=DEFAULT_NOTE_TITLE)
    content: Mapped[str] = mapped_column(String(5000), nullable=False)
    tags: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    resource: Mapped[Optional["LearningResource"]] = relationship("LearningResource", back_populates="notes")
    lesson: Mapped[Optional["Lesson"]] = relationship("Lesson", back_populates="notes")


@event.listens_for(Note, "before_insert", propagate=True)
@event.listens_for(Note, "before_update", propagate=True)
def _derive_note_title_on_write(mapper, connection, target: "Note") -> None:
    """Keep `title` derived from the content for EVERY construction path.

    `NoteService` derives it, but a `Note(content=...)` built directly kept the
    column default and stored the placeholder as a title, so the same note had
    two different headlines depending on how it was written. Deriving it in the
    model is the same reason `_derive_session_scope` exists: the contract cannot
    depend on every caller remembering it. A real title is never replaced.
    """
    if not (target.title or "").strip():
        target.title = derive_note_title(target.content)


class MediaProgress(Base, TimestampMixin):
    __tablename__ = "media_progress"

    id: Mapped[uuid.UUID] = mapped_column(GUID, primary_key=True, default=uuid.uuid4)
    media_asset_id: Mapped[uuid.UUID] = mapped_column(
        GUID,
        ForeignKey("media_asset.id", ondelete="CASCADE"),
        nullable=False,
        unique=True
    )
    last_position: Mapped[float] = mapped_column(Float, default=0.0)  # Seconds or page number
    duration: Mapped[float] = mapped_column(Float, default=0.0)  # Seconds or total pages
    is_watched: Mapped[bool] = mapped_column(Boolean, default=False)

    media_asset: Mapped["MediaAsset"] = relationship("MediaAsset", back_populates="progress")
