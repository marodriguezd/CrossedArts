import uuid
from datetime import datetime
from typing import Optional

from sqlalchemy import DateTime, Index, String, func, text
from sqlalchemy.orm import Mapped, mapped_column

from backend.app.core.database import Base, GUID


class DeviceToken(Base):
    """A named, revocable credential for one device of the house (V3).

    Only the SHA-256 of the token is stored: the plain token is shown
    exactly once, in the creation response, and never persisted or
    logged. Revocation keeps the row as history (`revoked_at`); the
    name is unique only among ACTIVE tokens, so a revoked device's
    name can be issued again to its replacement.
    """

    __tablename__ = "device_tokens"

    # Declared on the model so `Base.metadata.create_all()` produces
    # the SAME indexes the Alembic chain builds (57b9fa3ce8e2).
    __table_args__ = (
        Index("ix_device_tokens_token_hash", "token_hash"),
        Index(
            "uq_device_tokens_active_name",
            "name",
            unique=True,
            sqlite_where=text("revoked_at IS NULL"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(GUID, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    token_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime,
        default=func.now(),
        server_default=func.now(),
        nullable=False,
    )
    last_used_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)
    revoked_at: Mapped[Optional[datetime]] = mapped_column(DateTime, nullable=True)

    @property
    def is_active(self) -> bool:
        return self.revoked_at is None
