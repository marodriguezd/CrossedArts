import uuid
from datetime import datetime
from typing import Optional
from pydantic import BaseModel, Field, field_validator, model_validator
from backend.app.schemas.common import BaseResponse


class NoteResponse(BaseResponse):
    """Note response."""
    id: uuid.UUID
    resource_id: Optional[uuid.UUID] = None
    lesson_id: Optional[uuid.UUID] = None
    title: str
    content: str
    tags: Optional[str] = None
    created_at: datetime
    updated_at: datetime


class CreateNoteRequest(BaseModel):
    """Note creation."""
    resource_id: Optional[uuid.UUID] = None
    lesson_id: Optional[uuid.UUID] = None
    title: Optional[str] = Field(None, max_length=255)
    content: str = Field(..., min_length=1)
    tags: Optional[str] = None

    @field_validator("title")
    @classmethod
    def blank_title_means_derive(cls, value: Optional[str]) -> Optional[str]:
        """A blank title is the same as no title."""
        if value is None:
            return None
        return value.strip() or None


class UpdateNoteRequest(BaseModel):
    """Partial note update."""
    content: Optional[str] = Field(None, min_length=1)
    title: Optional[str] = Field(None, max_length=255)
    tags: Optional[str] = None

    @field_validator("title")
    @classmethod
    def title_cannot_be_blank(cls, value: Optional[str]) -> Optional[str]:
        """`title` can never become empty, not even with whitespace."""
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("El título no puede quedar vacío.")
        return stripped

    @model_validator(mode="after")
    def require_at_least_one_field(self) -> "UpdateNoteRequest":
        if self.content is None and self.title is None and self.tags is None:
            raise ValueError(
                "La actualización debe incluir al menos uno de content, title o tags."
            )
        return self
