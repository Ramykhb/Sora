"""One dashboard/mobile conversation per authenticated account."""
from typing import Annotated, Literal

from fastapi import Header
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.db.models import Contact

ClientSide = Annotated[Literal['dashboard', 'mobile'] | None, Header(alias='X-Message-Client')]


def peer_name(side):
    return 'Mobile' if side == 'dashboard' else 'Dashboard'


def is_account_channel(contact):
    return contact.requester_id == contact.recipient_id


async def account_channel(db, user_id):
    pair_key = f'account:{user_id}'
    row = await db.scalar(select(Contact).where(Contact.pair_key == pair_key))
    if row is None:
        try:
            async with db.begin_nested():
                row = Contact(requester_id=user_id, recipient_id=user_id,
                              pair_key=pair_key, status='accepted')
                db.add(row)
                await db.flush()
            await db.commit()
        except IntegrityError:
            # The other client may have opened its inbox at the same time.
            row = await db.scalar(select(Contact).where(Contact.pair_key == pair_key))
            if row is None:
                raise
    return row
