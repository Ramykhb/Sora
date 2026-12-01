"""Account dashboard/mobile messages, with legacy approved-contact compatibility."""

import asyncio
from datetime import timedelta
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from sqlalchemy import or_, select, update
from sqlalchemy.exc import IntegrityError

from app.api.dependencies import read_upload
from app.api.routes.contacts import contacts_out, member_contact
from app.core.auth import current_user
from app.core.config import settings
from app.db.auth_models import User
from app.db.models import Contact, Message
from app.db.models.frame import now
from app.db.session import SessionFactory
from app.message_schemas import InboxOut, MessageOut
from app.schemas import Language
from app.services.message_language import detect_language
from app.services.account_messages import ClientSide, account_channel, is_account_channel
from app.services.storage.object_store import get_image, put_image

router = APIRouter()
MAX_TEXT = 1000
AUDIO_TYPES = {"audio/mp4", "audio/m4a", "audio/x-m4a", "audio/webm", "audio/wav"}


async def accepted_contact(db, contact_id: UUID, user_id: UUID, side=None) -> Contact:
    contact = await member_contact(db, contact_id, user_id)
    if bool(side) != is_account_channel(contact):
        raise HTTPException(404, "Conversation not found")
    if contact.status != "accepted":
        raise HTTPException(403, "This contact request has not been approved")
    return contact


async def member_message(db, message_id: UUID, *members) -> Message:
    """An unexpired message, visible only through one of the given membership conditions."""
    row = await db.scalar(select(Message).where(
        Message.id == message_id, Message.expires_at > now(), or_(*members),
    ))
    if row is None:
        raise HTTPException(404, "Message not found")
    return row


async def sent_before(db, sender_id: UUID, client_id: UUID) -> Message | None:
    return await db.scalar(select(Message).where(
        Message.sender_id == sender_id, Message.client_id == client_id,
    ))


async def messages_out(db, rows, user_id: UUID, side=None) -> list[MessageOut]:
    contacts = {
        contact.id: contact
        for contact in await db.scalars(
            select(Contact).where(Contact.id.in_({row.contact_id for row in rows}))
        )
    }
    names = dict((await db.execute(
        select(User.id, User.display_name).where(User.id.in_({row.sender_id for row in rows}))
    )).all())
    result = []
    for row in rows:
        contact = contacts[row.contact_id]
        paired = is_account_channel(contact)
        outgoing = row.sender_client == side if paired else row.sender_id == user_id
        nickname = "" if outgoing else (
            contact.requester_nickname
            if contact.requester_id == user_id else contact.recipient_nickname
        )
        result.append(MessageOut(
            id=row.id,
            contact_id=row.contact_id,
            sender_id=row.sender_id,
            sender_name=("Dashboard" if row.sender_client == "dashboard" else "Mobile")
            if paired else nickname or names[row.sender_id],
            text=row.text,
            language=row.language,
            has_audio=row.audio_key is not None,
            outgoing=outgoing,
            created_at=row.created_at,
            heard_at=row.heard_at,
            replied_at=row.replied_at,
        ))
    return result


async def repeated_send(db, row: Message, contact_id: UUID, user_id: UUID, side=None) -> MessageOut:
    # Answering with another contact's message would report a delivery that never happened.
    if row.contact_id != contact_id or row.sender_client != side:
        raise HTTPException(409, "This message ID was already used for another contact")
    return (await messages_out(db, [row], user_id, side))[0]


@router.get("/contacts/{contact_id}/messages", response_model=list[MessageOut])
async def list_messages(
    contact_id: UUID,
    limit: int = Query(100, ge=1, le=100),
    offset: int = Query(0, ge=0),
    side: ClientSide = None,
    user: User = Depends(current_user),
):
    async with SessionFactory() as db:
        await accepted_contact(db, contact_id, user.id, side)
        newest = (await db.scalars(
            select(Message)
            .where(Message.contact_id == contact_id, Message.expires_at > now())
            .order_by(Message.created_at.desc(), Message.id.desc())
            .limit(limit)
            .offset(offset)
        )).all()
        return await messages_out(db, newest[::-1], user.id, side)


@router.post("/contacts/{contact_id}/messages", status_code=201, response_model=MessageOut)
async def send_message(
    contact_id: UUID,
    client_id: UUID = Form(...),
    text: str = Form(""),
    language: Language | None = Form(None),
    audio: UploadFile | None = File(None),
    side: ClientSide = None,
    user: User = Depends(current_user),
):
    async with SessionFactory() as db:
        contact = await accepted_contact(db, contact_id, user.id, side)
        other = (
            contact.recipient_id if contact.requester_id == user.id else contact.requester_id
        )
        earlier = await sent_before(db, user.id, client_id)
        if earlier is not None:
            return await repeated_send(db, earlier, contact_id, user.id, side)

        text = text.strip()
        if len(text) > MAX_TEXT:
            raise HTTPException(422, f"Messages are limited to {MAX_TEXT} characters")
        message_id = uuid4()
        audio_key = audio_type = None
        if audio is not None:
            audio_type = (audio.content_type or "").split(";")[0].strip().lower()
            if audio_type not in AUDIO_TYPES:
                raise HTTPException(422, "Unsupported audio type")
            if audio.size == 0:
                raise HTTPException(422, "The recording is empty")
            content = await read_upload(audio)
            audio_key = f"messages/{message_id}"
            await asyncio.to_thread(put_image, audio_key, content, audio_type)
        elif not text:
            raise HTTPException(422, "Write a message or attach a recording")

        sent_at = now()
        row = Message(
            id=message_id,
            contact_id=contact_id,
            sender_id=user.id,
            sender_client=side,
            recipient_id=other,
            client_id=client_id,
            text=text,
            language=detect_language(text, fallback=language or "en"),
            audio_key=audio_key,
            audio_type=audio_type,
            created_at=sent_at,
            expires_at=sent_at + timedelta(days=settings.message_retention_days),
        )
        try:
            # Writing to a contact answers everything already heard from them.
            await db.execute(update(Message).where(
                Message.contact_id == contact_id,
                Message.sender_id == other,
                Message.recipient_id == user.id,
                Message.heard_at.is_not(None),
                Message.replied_at.is_(None),
                *([Message.sender_client != side] if side else []),
            ).values(replied_at=sent_at))
            db.add(row)
            await db.commit()
        except IntegrityError:
            await db.rollback()
            # Either a concurrent retry stored it first, or the contact was just removed.
            earlier = await sent_before(db, user.id, client_id)
            if earlier is None:
                raise HTTPException(404, "Contact not found") from None
            return await repeated_send(db, earlier, contact_id, user.id, side)
        return (await messages_out(db, [row], user.id, side))[0]


@router.get("/messages/inbox", response_model=InboxOut)
async def inbox(side: ClientSide = None, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        if side:
            contacts = [await account_channel(db, user.id)]
        else:
            # Older clients keep their original approved-contact conversations.
            contacts = (await db.scalars(
                select(Contact).where(
                    Contact.requester_id != Contact.recipient_id,
                    or_(Contact.recipient_id == user.id,
                        (Contact.requester_id == user.id) & (Contact.status == "accepted")),
                ).order_by(Contact.created_at, Contact.id)
            )).all()
        waiting = (await db.scalars(
            select(Message).where(
                Message.contact_id.in_([contact.id for contact in contacts]),
                Message.recipient_id == user.id,
                Message.replied_at.is_(None), Message.expires_at > now(),
                *([Message.sender_client != side] if side else []),
            ).order_by(Message.created_at, Message.id)
        )).all()
        people = await contacts_out(db, contacts, user.id, side)
        return InboxOut(
            requests=[person for person in people if person.status == "pending"],
            contacts=[person for person in people if person.status == "accepted"],
            messages=await messages_out(db, waiting, user.id, side),
        )


@router.post("/messages/{message_id}/heard", response_model=MessageOut)
async def mark_heard(message_id: UUID, side: ClientSide = None, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        row = await member_message(db, message_id, Message.recipient_id == user.id)
        await accepted_contact(db, row.contact_id, user.id, side)
        if side and row.sender_client == side:
            raise HTTPException(404, "Incoming message not found")
        # Conditional, so that the first time survives repeated and concurrent calls.
        await db.execute(update(Message).where(
            Message.id == message_id, Message.heard_at.is_(None),
        ).values(heard_at=now()))
        await db.commit()
        await db.refresh(row)
        return (await messages_out(db, [row], user.id, side))[0]


@router.get("/messages/{message_id}/audio")
async def message_audio(message_id: UUID, side: ClientSide = None, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        row = await member_message(
            db, message_id, Message.sender_id == user.id, Message.recipient_id == user.id,
        )
        await accepted_contact(db, row.contact_id, user.id, side)
    if row.audio_key is None:
        raise HTTPException(404, "This message has no recording")
    content = await asyncio.to_thread(get_image, row.audio_key)
    return Response(content, media_type=row.audio_type, headers={"Cache-Control": "no-store"})
