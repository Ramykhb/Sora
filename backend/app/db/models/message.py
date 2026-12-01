from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import DateTime, ForeignKey, String, UniqueConstraint, Uuid
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.db.models.frame import now


class Contact(Base):
    """A conversation: an account pair, or a legacy permission between two accounts."""

    __tablename__ = "contacts"
    __table_args__ = (UniqueConstraint("pair_key", name="uq_contact_pair"),)
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    # Indexed: every inbox and contact list looks a user up on either side.
    requester_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    recipient_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    # Both user IDs, sorted: one row per pair whichever side asked first.
    pair_key: Mapped[str] = mapped_column(String(73))
    status: Mapped[str] = mapped_column(String(10), default="pending")  # pending | accepted
    # The name each side gave the other.
    requester_nickname: Mapped[str] = mapped_column(String(80), default="", server_default="")
    recipient_nickname: Mapped[str] = mapped_column(String(80), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        UniqueConstraint("sender_id", "client_id", name="uq_message_sender_client"),
    )
    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    contact_id: Mapped[UUID] = mapped_column(
        ForeignKey("contacts.id", ondelete="CASCADE"), index=True
    )
    sender_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    recipient_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )
    # Dashboard/mobile direction for an account conversation; legacy messages are null.
    sender_client: Mapped[str | None] = mapped_column(String(10), nullable=True)
    client_id: Mapped[UUID] = mapped_column(Uuid)
    text: Mapped[str] = mapped_column(String(1000))
    language: Mapped[str] = mapped_column(String(2))
    audio_key: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    audio_type: Mapped[str | None] = mapped_column(String(100), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    heard_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    replied_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
