"""Contacts grant messaging only; they never widen access to sessions, images or alerts."""

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError

from app.auth_schemas import EmailRequest
from app.core.auth import current_user
from app.db.auth_models import User
from app.db.models import Contact, Message
from app.db.models.frame import now
from app.db.session import SessionFactory
from app.message_schemas import ContactNickname, ContactOut
from app.services.authentication import throttle
from app.services.account_messages import ClientSide, account_channel, is_account_channel, peer_name
from app.workers.retention import drain_deletions, enqueue_message_objects

router = APIRouter()
SENT = {"status": "sent"}


async def member_contact(db, contact_id: UUID, user_id: UUID) -> Contact:
    row = await db.scalar(select(Contact).where(
        Contact.id == contact_id,
        or_(Contact.requester_id == user_id, Contact.recipient_id == user_id),
    ))
    if row is None:
        raise HTTPException(404, "Contact not found")
    return row


async def contacts_out(db, rows, user_id: UUID, side=None) -> list[ContactOut]:
    others = {
        row.id: row.recipient_id if row.requester_id == user_id else row.requester_id
        for row in rows
    }
    users = {
        user.id: user
        for user in await db.scalars(select(User).where(User.id.in_(others.values())))
    }
    unread = dict((await db.execute(
        select(Message.contact_id, func.count()).where(
            Message.contact_id.in_(others),
            Message.recipient_id == user_id,
            Message.heard_at.is_(None),
            Message.expires_at > now(),
            *([Message.sender_client != side] if side else []),
        ).group_by(Message.contact_id)
    )).all())
    result = []
    for row in rows:
        other = users[others[row.id]]
        requested = row.requester_id == user_id
        result.append(ContactOut(
            id=row.id,
            user_id=other.id,
            display_name=peer_name(side) if is_account_channel(row) else other.display_name,
            nickname=(row.requester_nickname if side == "dashboard" else row.recipient_nickname)
            if is_account_channel(row) else (row.requester_nickname if requested else row.recipient_nickname),
            email=other.email,
            status=row.status,
            incoming=not requested,
            unread=unread.get(row.id, 0),
        ))
    return result


@router.get("", response_model=list[ContactOut])
async def list_contacts(side: ClientSide = None, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        if side:
            row = await account_channel(db, user.id)
            return await contacts_out(db, [row], user.id, side)
        # A requester never sees their pending request, so it reveals nothing about the address.
        rows = (await db.scalars(select(Contact).where(Contact.requester_id != Contact.recipient_id, or_(
            Contact.recipient_id == user.id,
            and_(Contact.requester_id == user.id, Contact.status == "accepted"),
        )).order_by(Contact.created_at, Contact.id))).all()
        return await contacts_out(db, rows, user.id)


@router.post("", status_code=202)
async def request_contact(body: EmailRequest, request: Request, side: ClientSide = None, user: User = Depends(current_user)):
    if side:
        raise HTTPException(405, "Messaging connects your dashboard and mobile automatically")
    await throttle(request, "contact", str(user.id), limit=10)
    async with SessionFactory() as db:
        other = await db.scalar(select(User.id).where(
            User.email == body.email, User.is_active.is_(True),
        ))
        if other is not None and other != user.id:
            db.add(Contact(
                requester_id=user.id,
                recipient_id=other,
                pair_key=":".join(sorted((str(user.id), str(other)))),
            ))
            try:
                await db.commit()
            except IntegrityError:
                # Already requested or accepted, from either side. Answer as for any address.
                await db.rollback()
    return SENT


@router.post("/{contact_id}/accept", response_model=ContactOut)
async def accept_contact(contact_id: UUID, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        row = await member_contact(db, contact_id, user.id)
        if row.recipient_id != user.id:
            raise HTTPException(404, "Contact not found")
        row.status = "accepted"
        await db.commit()
        return (await contacts_out(db, [row], user.id))[0]


@router.patch("/{contact_id}", response_model=ContactOut)
async def rename_contact(
    contact_id: UUID, body: ContactNickname, side: ClientSide = None, user: User = Depends(current_user),
):
    async with SessionFactory() as db:
        row = await member_contact(db, contact_id, user.id)
        if row.status != "accepted":
            raise HTTPException(403, "Approve this contact request before naming the contact")
        if is_account_channel(row) and not side:
            raise HTTPException(404, "Conversation not found")
        if (side == "dashboard" if is_account_channel(row) else row.requester_id == user.id):
            row.requester_nickname = body.nickname
        else:
            row.recipient_nickname = body.nickname
        await db.commit()
        return (await contacts_out(db, [row], user.id, side))[0]


@router.delete("/{contact_id}", status_code=204)
async def delete_contact(contact_id: UUID, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        row = await member_contact(db, contact_id, user.id)
        if is_account_channel(row):
            raise HTTPException(405, "Your account conversation cannot be removed as a contact")
        messages = await db.scalars(select(Message).where(Message.contact_id == row.id))
        await enqueue_message_objects(db, messages.all())
        # The cascade removes the messages themselves.
        await db.delete(row)
        await db.commit()
    await drain_deletions()
    return Response(status_code=204)
