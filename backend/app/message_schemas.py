from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator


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
