from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import JSON, DateTime, ForeignKey, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.models.frame import now


class DetectionWatch(Base):
    __tablename__ = "detection_watches"
    __table_args__ = (
        UniqueConstraint("owner_id", "target_key", name="uq_detection_watch_owner_target"),
    )
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    target: Mapped[str] = mapped_column(String(200))
    target_key: Mapped[str] = mapped_column(String(64))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    mode: Mapped[str] = mapped_column(String(12), default="presence", server_default="presence")
    status: Mapped[str] = mapped_column(String(16), default="waiting", server_default="waiting")
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    next_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    version: Mapped[int] = mapped_column(default=0, server_default="0")
    details: Mapped[dict | None] = mapped_column(JSON)


class WatchNotice(Base):
    __tablename__ = "watch_notices"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    watch_id: Mapped[UUID | None] = mapped_column(ForeignKey("detection_watches.id", ondelete="SET NULL"), index=True)
    target: Mapped[str] = mapped_column(String(200))
    language: Mapped[str] = mapped_column(String(2))
    code: Mapped[str] = mapped_column(String(24))
    message: Mapped[str] = mapped_column(String(600))
    observed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    heard_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
