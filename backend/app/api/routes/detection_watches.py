from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import or_, select, update
from sqlalchemy.exc import IntegrityError

from app.core.auth import current_user
from app.core.config import settings
from app.db.auth_models import User
from app.db.models import CaptureSession, DetectionWatch, WatchNotice
from app.db.models.frame import now
from app.db.session import SessionFactory
from app.schemas import Language
from app.services.detection_memory import active_presence, target_key
from app.services.streaming.session import streams
from app.services.watch import TERMINAL, dismiss_confirmation, enabled, handle, live_rows, recheck, status_for, utc
from app.services.watch_intent import parse_watch

router = APIRouter()


class WatchEdit(BaseModel):
    target: str = Field(min_length=1, max_length=200)

    @field_validator("target")
    @classmethod
    def meaningful(cls, value):
        value = " ".join(value.split())
        if not value:
            raise ValueError("Name an object or sign to watch for")
        return value


class WatchCommand(BaseModel):
    command: str = Field(min_length=1, max_length=500)
    language: Language = "en"


@router.post("/commands")
async def command(body: WatchCommand, user: User = Depends(current_user)):
    intent = parse_watch(body.command)
    if intent is None:
        raise HTTPException(422, "Use an explicit visual monitoring command")
    session = SimpleNamespace(owner_id=user.id)
    if intent.action == "create":
        async with SessionFactory() as db:
            session = await db.scalar(select(CaptureSession).where(
                CaptureSession.owner_id == user.id, CaptureSession.status == "active",
                CaptureSession.consent.is_(True), CaptureSession.expires_at > now(),
            ).order_by(CaptureSession.created_at.desc()).limit(1)) or session
    answer, uncertain, _, warnings = await handle(session, intent, body.language, user.id)
    return {"answer": answer, "uncertain": uncertain, "warnings": warnings}


@router.get("/notices")
async def notices(user: User = Depends(current_user)):
    async with SessionFactory() as db:
        rows = list(await db.scalars(select(WatchNotice).where(
            WatchNotice.owner_id == user.id, WatchNotice.heard_at.is_(None),
        ).order_by(WatchNotice.created_at, WatchNotice.id).limit(30)))
        return [{"id": row.id, "target": row.target, "message": row.message, "code": row.code,
                 "language": row.language, "created_at": utc(row.created_at),
                 "observed_at": utc(row.observed_at) if row.observed_at else None} for row in rows]


@router.post("/notices/{notice_id}/heard", status_code=204)
async def mark_heard(notice_id: UUID, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        changed = await db.execute(update(WatchNotice).where(
            WatchNotice.id == notice_id, WatchNotice.owner_id == user.id,
        ).values(heard_at=now()))
        if not changed.rowcount:
            raise HTTPException(404, "Result not found")
        await db.commit()
    return Response(status_code=204)


@router.get("")
async def list_watches(user: User = Depends(current_user)):
    at = now()
    async with SessionFactory() as db:
        rows = (await db.scalars(select(DetectionWatch).where(
            DetectionWatch.owner_id == user.id,
            or_(active_presence(), DetectionWatch.mode != "presence"),
        ).order_by(DetectionWatch.created_at.desc(), DetectionWatch.id).limit(100))).all()
        sessions = list(await db.scalars(select(CaptureSession).where(
            CaptureSession.id.in_([sid for sid in streams.states if streams.fresh_snapshot(sid)]),
            CaptureSession.owner_id == user.id, CaptureSession.status == "active",
            CaptureSession.consent.is_(True), CaptureSession.expires_at > at,
        )))
        camera = any(enabled(session) for session in sessions)
        return [{
            "id": row.id, "target": row.target, "created_at": utc(row.created_at), "mode": row.mode,
            "status": status_for(row, camera, at), "next_at": utc(row.next_at) if row.next_at else None,
            "observed_at": (row.details or {}).get("observed_at"),
            "last_event_at": (row.details or {}).get("last_event_at"),
            "last_result": (row.details or {}).get("last_result"),
            "conditions": (row.details or {}).get("conditions", []),
            "status_code": (row.details or {}).get("status_code"),
            "expires_at": utc(row.expires_at) if row.expires_at else (
                utc(row.created_at) + timedelta(days=settings.detection_watch_retention_days)
            ),
        } for row in rows]


@router.put("/{watch_id}", status_code=204)
async def edit_watch(watch_id: UUID, body: WatchEdit, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        await db.scalar(select(User.id).where(User.id == user.id).with_for_update())
        row = await db.scalar(select(DetectionWatch).where(
            DetectionWatch.id == watch_id, DetectionWatch.owner_id == user.id,
            active_presence(),
        ).with_for_update())
        if row is None:
            raise HTTPException(404, "Request not found or expired")
        # Replace the ID so an in-flight assessment of the old target cannot consume the edit.
        created = row.created_at
        await db.delete(row)
        await db.flush()
        db.add(DetectionWatch(
            owner_id=user.id, target=body.target, target_key=target_key(body.target), created_at=created,
            expires_at=row.expires_at,
        ))
        try:
            await db.commit()
        except IntegrityError as exc:
            await db.rollback()
            raise HTTPException(409, "You already have this pending request") from exc
    return Response(status_code=204)


@router.post("/{watch_id}/recheck", status_code=204)
async def recheck_watch(watch_id: UUID, user: User = Depends(current_user)):
    at = now()
    async with SessionFactory() as db:
        row = await db.scalar(select(DetectionWatch).where(
            DetectionWatch.id == watch_id, *live_rows(user.id, at),
        ).with_for_update())
        if row is None:
            raise HTTPException(404, "Request not found or expired")
        await recheck(db, row, at)
        await db.commit()
    return Response(status_code=204)


@router.delete("", status_code=204)
async def clear_watches(user: User = Depends(current_user)):
    async with SessionFactory() as db:
        ids = (await db.scalars(update(DetectionWatch).where(
            *live_rows(user.id, now()),
        ).values(status="cancelled", version=DetectionWatch.version + 1).returning(DetectionWatch.id))).all()
        await dismiss_confirmation(db, user.id, ids, now())
        await db.commit()
    return Response(status_code=204)


@router.delete("/{watch_id}", status_code=204)
async def cancel_watch(watch_id: UUID, user: User = Depends(current_user)):
    async with SessionFactory() as db:
        result = await db.execute(update(DetectionWatch).where(
            DetectionWatch.id == watch_id, DetectionWatch.owner_id == user.id, DetectionWatch.status.not_in(TERMINAL),
        ).values(status="cancelled", version=DetectionWatch.version + 1))
        if not result.rowcount:
            raise HTTPException(404, "Request not found")
        await dismiss_confirmation(db, user.id, [watch_id], now())
        await db.commit()
    return Response(status_code=204)
