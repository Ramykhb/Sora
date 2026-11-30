from datetime import datetime, timezone
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas import Language


class ContactNickname(BaseModel):
    model_config = ConfigDict(extra="forbid")
    nickname: str = Field(max_length=80)

    @field_validator("nickname", mode="before")
    @classmethod
    def collapse_whitespace(cls, value):
        return " ".join(value.split()) if isinstance(value, str) else value


class ContactOut(BaseModel):
    """One side's view: the other person's identity and the name the viewer gave them."""

    id: UUID
    user_id: UUID
    display_name: str
    nickname: str
    email: str
    status: Literal["pending", "accepted"]
    incoming: bool
    unread: int


class MessageOut(BaseModel):
    """One side's view of a message."""

    id: UUID
    contact_id: UUID
    sender_id: UUID
    sender_name: str
    text: str
    language: Language
    has_audio: bool
    outgoing: bool
    created_at: datetime
    heard_at: datetime | None
    replied_at: datetime | None

    @field_validator("created_at", "heard_at", "replied_at")
    @classmethod
    def as_utc(cls, value):
        # SQLite drops the zone; clients would then read UTC times as local ones.
        if value is not None and value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)
        return value


class InboxOut(BaseModel):
    requests: list[ContactOut]
    contacts: list[ContactOut]
    messages: list[MessageOut]
