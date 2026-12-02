"""Scheduled and conditional evaluations for the existing detection watches."""

import asyncio
from dataclasses import replace
from datetime import timedelta, timezone
import logging
from time import monotonic
import re

from sqlalchemy import func, or_, select, update

from app.core.config import settings
from app.db.auth_models import User
from app.db.models import CaptureSession, DetectionWatch, WatchNotice
from app.db.models.frame import now
from app.db.session import SessionFactory
from app.services.ai import gemini
from app.services.ai.safety import blocked_text
from app.services.detection_memory import MAX_PENDING, oldest_active, target_key
from app.services.watch_intent import normalized_target

logger = logging.getLogger(__name__)
TERMINAL = ("completed", "expired", "cancelled", "missed")
SCHEDULE_GRACE = timedelta(seconds=25)

MESSAGES = {
    "clarify": ("Name the target and a visible condition, such as a display reading END.",
                "Nommez la cible et une condition visible, comme un écran affichant END.",
                "سمّ الهدف والحالة المرئية، مثل ظهور END على الشاشة."),
    "registered": ("Watch saved for {target}. It checks when a live camera view is available.",
                   "Surveillance enregistrée pour {target}. Elle fonctionne avec une vue caméra en direct.",
                   "تم حفظ مراقبة {target}. يبدأ الفحص عند توفر صورة مباشرة من الكاميرا."),
    "active_camera_required": ("Start a live camera session to create a watch.",
                               "Démarrez une session caméra en direct pour créer une surveillance.",
                               "ابدأ جلسة كاميرا مباشرة لإنشاء مراقبة."),
    "missing": ("The watch could not see {target}.", "La cible {target} n’était pas visible.",
                "لم يظهر الهدف {target} في الكاميرا."),
    "uncertain": ("The watch could not verify {target}.", "La surveillance n’a pas pu vérifier {target}.",
                  "تعذّر التحقق من {target}."),
    "camera_unavailable": ("The scheduled check of {target} was missed because a fresh camera view was unavailable.",
                           "Vérification de {target} manquée faute de vue récente.",
                           "فات فحص {target} المجدول لعدم توفر صورة حديثة."),
    "confirm_target": ("Point at the intended {target} and ask me to check it again to continue watching.",
                       "Pointez vers {target}, puis demandez une nouvelle vérification.",
                       "وجّه الكاميرا إلى {target} المقصود واطلب فحصه مجدداً."),
    "found": ("Detected: {target}.", "Détection : {target}.", "تم اكتشاف: {target}."),
    "condition": ("At the check, {target} matched: {value}.",
                  "Lors de la vérification, {target} correspondait à : {value}.",
                  "وقت الفحص، طابق {target} الحالة التالية: {value}."),
    "report": ("Observed on {target}: {value}.", "Observation sur {target} : {value}.",
               "الملاحظة على {target}: {value}."),
    "expired": ("The watch for {target} expired.", "La surveillance de {target} a expiré.",
                "انتهت مدة مراقبة {target}."),
    "full": ("Cancel a pending watch before adding another.", "Annulez une surveillance avant d’en ajouter une.",
             "ألغِ مراقبة معلّقة قبل إضافة أخرى."),
    "unconfigured": ("Visual monitoring is not configured on the server.",
                     "La surveillance visuelle n’est pas configurée sur le serveur.",
                     "المراقبة المرئية غير مهيأة على الخادم."),
    "limit": ("Use a duration within the watch limits and an interval of at least one minute.",
              "Utilisez une durée autorisée et un intervalle d’au moins une minute.",
              "اختر مدة ضمن الحدود وفاصلاً لا يقل عن دقيقة."),
    "none": ("No active watches.", "Aucune surveillance active.", "لا توجد مراقبات نشطة."),
    "listed": ("Registered watches: {target}.", "Surveillances enregistrées : {target}.",
               "المراقبات المسجلة: {target}."),
    "choose": ("Name one matching watch exactly or use Settings.", "Nommez une surveillance précise ou utilisez les réglages.",
               "اذكر اسم المراقبة بالتحديد أو استخدم الإعدادات."),
    "stopped": ("Watch cancelled: {target}.", "Surveillance annulée : {target}.", "أُلغيت مراقبة {target}."),
    "stopped_all": ("All watches cancelled.", "Toutes les surveillances sont annulées.", "أُلغيت كل المراقبات."),
    "extended": ("Watch extended: {target}.", "Surveillance prolongée : {target}.", "تم تمديد مراقبة {target}."),
    "recheck": ("Ready to check {target} again when a fresh view is available.",
                "Prêt à revérifier {target} dès qu’une vue récente sera disponible.",
                "سأعيد فحص {target} عند توفر صورة حديثة."),
}


def message(code, language, target="", value=""):
    return MESSAGES[code][("en", "fr", "ar").index(language)].format(target=target, value=value)


def utc(value):
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def enabled(session):
    value = getattr(session, "watches_enabled", None)
    return session.alerts_enabled if value is None else value


def live_rows(owner_id, at):
    return (
        DetectionWatch.owner_id == owner_id,
        DetectionWatch.status.not_in(TERMINAL),
        or_(DetectionWatch.expires_at > at, (
            DetectionWatch.expires_at.is_(None) & (DetectionWatch.created_at >= oldest_active())
        )),
    )


def notice(row, code, at=None, value=""):
    language = (row.details or {}).get("language", "en")
    return WatchNotice(
        owner_id=row.owner_id, watch_id=row.id, target=row.target, code=code, language=language,
        message=message(code, language, row.target, value)[:600], observed_at=at,
    )


def status_for(row, camera, at):
    if row.expires_at and utc(row.expires_at) <= at and row.status not in TERMINAL:
        return "expired"
    if row.status in TERMINAL:
        return row.status
    if (row.details or {}).get("confirm"):
        return "unavailable"
    if row.next_at and (row.details or {}).get("delay") and utc(row.next_at) > at:
        return "scheduled"
    if not camera:
        return "paused"
    return row.status


async def dismiss_confirmation(db, owner_id, watch_ids, at):
    await db.execute(update(WatchNotice).where(
        WatchNotice.owner_id == owner_id, WatchNotice.watch_id.in_(watch_ids),
        WatchNotice.code == "confirm_target", WatchNotice.heard_at.is_(None),
    ).values(heard_at=at))


async def recheck(db, row, at):
    if row.mode != "presence":
        row.details = {**row.details, "confirm": False, "lost": False, "connection": None, "status_code": None}
        if row.details["transition"]:
            row.details["states"] = [
                "unknown" if edge else state
                for edge, state in zip(row.details.get("edges", []), row.details.get("states", []))
            ]
        row.status = "waiting"
        row.next_at = at
        await dismiss_confirmation(db, row.owner_id, [row.id], at)
    row.version += 1


async def handle(session, intent, language, requester_id):
    if session.owner_id is None or requester_id not in (None, session.owner_id):
        from app.core.errors import BackendError

        raise BackendError("Watch belongs to the session owner", 403, "alert_memory_forbidden")
    key = intent.action
    target = intent.target.strip()
    at = now()
    if key == "clarify" or len(target) > 200:
        return message("clarify", language), True, [], ["watch_clarification"]
    if key == "create" and (getattr(session, "status", None) != "active" or not getattr(session, "consent", False)):
        return message("active_camera_required", language), True, [], ["watch_camera_required"]
    if key == "create" and intent.mode != "motion" and not gemini.obstacles_configured():
        return message("unconfigured", language), True, [], ["gemini_not_configured"]
    async with SessionFactory() as db:
        await db.scalar(select(User.id).where(User.id == session.owner_id).with_for_update())
        query = select(DetectionWatch).where(*live_rows(session.owner_id, at)).order_by(DetectionWatch.created_at)
        if key == "create":
            status = await register(db, session.owner_id, target, intent, language, at)
            return message(status, language, target), status != "registered", [], []
        rows = list(await db.scalars(query.with_for_update()))
        if key == "list":
            names = ", ".join(row.target for row in rows)
            return message("listed" if names else "none", language, names), False, [], []
        if key == "stop_all":
            for row in rows:
                row.status = "cancelled"
                row.version += 1
            await dismiss_confirmation(db, session.owner_id, [row.id for row in rows], at)
            await db.commit()
            return message("stopped_all", language), False, [], []
        matches = [row for row in rows if normalized_target(row.target) == normalized_target(target)]
        if len(matches) != 1:
            return message("choose", language), True, [], ["watch_clarification"]
        row = matches[0]
        if key == "stop":
            row.status = "cancelled"
            await dismiss_confirmation(db, row.owner_id, [row.id], at)
            status = "stopped"
        elif key == "extend":
            prior = utc(row.expires_at) if row.expires_at else utc(row.created_at) + timedelta(
                days=settings.detection_watch_retention_days,
            )
            limit = at + timedelta(seconds=settings.watch_max_duration_seconds)
            expiry = prior + timedelta(seconds=intent.duration)
            if (row.mode == "presence" and intent.duration > settings.watch_max_duration_seconds
                    or row.mode != "presence" and expiry > limit):
                return message("limit", language), True, [], []
            row.expires_at = expiry
            status = "extended"
        else:  # An explicit recheck grants a new, narrow target association.
            await recheck(db, row, at)
            status = "recheck"
        if key != "recheck":
            row.version += 1
        await db.commit()
        return message(status, language, row.target), False, [], []


async def register(db, owner_id, target, intent, language, at):
    duration = intent.duration or (3600 if intent.interval else max(1800, intent.delay + 60))
    if intent.interval and intent.interval < 60 or not 0 <= intent.delay < duration <= settings.watch_max_duration_seconds:
        return "limit"
    identity = target_key(repr(replace(intent, target=normalized_target(target))))
    existing = await db.scalar(select(DetectionWatch).where(
        DetectionWatch.owner_id == owner_id, DetectionWatch.target_key == identity,
    ).with_for_update())
    if existing and existing.status not in TERMINAL and utc(existing.expires_at) > at:
        return "registered"
    count = await db.scalar(select(func.count()).select_from(DetectionWatch).where(*live_rows(owner_id, at)))
    if count >= MAX_PENDING:
        return "full"
    if existing:
        await db.delete(existing)
        await db.flush()
    row = DetectionWatch(
        owner_id=owner_id, target=target, target_key=identity, mode=intent.mode,
        status="unavailable" if intent.revisit else ("scheduled" if intent.delay else "waiting"),
        expires_at=at + timedelta(seconds=duration),
        next_at=None if intent.revisit else at + timedelta(seconds=intent.delay),
        details={
            "language": language, "conditions": list(intent.conditions), "repeat": intent.repeat,
            "independent": intent.independent, "transition": intent.transition,
            "edges": list(intent.edges), "interval": intent.interval, "delay": intent.delay,
            "confirm": intent.revisit, "status_code": "confirm_target" if intent.revisit else None,
        },
    )
    db.add(row)
    if intent.revisit:
        await db.flush()
        db.add(notice(row, "confirm_target"))
    await db.commit()
    return "registered"


def next_check(row, at, backoff=1):
    interval = row.details["interval"]
    if not interval:
        return at + timedelta(seconds=settings.watch_check_seconds * backoff)
    due = utc(row.next_at)
    # Keep the original cadence, skipping every elapsed slot.
    return due + timedelta(seconds=(max(0, (at - due) // timedelta(seconds=interval)) + 1) * interval)


def observation_result(row, observation, captured_at, connection, at):
    """Return state updates and notices together for a single optimistic commit."""
    details = dict(row.details)
    if details.get("confirm"):
        return {}, []
    updates = {"next_at": next_check(row, at), "status": "active", "details": details}
    signals = []
    previous_code = details.get("status_code")
    if captured_at is not None:
        details["checked_at"] = captured_at.isoformat()
    if observation is None:
        code = "camera_unavailable"
    elif observation.visibility != "visible":
        code = {"not_visible": "missing", "ambiguous": "confirm_target"}.get(observation.visibility, "uncertain")
    elif details.get("connection") and (details["connection"] != connection or details.get("lost")):
        code = "confirm_target"
    elif row.mode in ("report", "change") and not observation.reading.strip():
        code = "uncertain"
    elif row.mode in ("condition", "motion") and all(value == "unknown" for value in observation.conditions):
        code = "uncertain"
    else:
        code = None
    details["status_code"] = code
    if code:
        if code == "missing" and details.get("connection"):
            details["lost"] = True
        updates["status"] = "unavailable"
        updates["next_at"] = next_check(row, at, 1 if row.mode == "motion" else 3)
        if code == "confirm_target":
            details["confirm"] = True
            updates["next_at"] = None
        if previous_code != code and (row.mode != "motion" or code != "uncertain"):
            signals.append(notice(row, code))
        if code != "confirm_target" and details.get("delay") and not details["interval"]:
            updates.update(status="missed", next_at=None)
        return updates, signals

    details["connection"] = connection
    if captured_at is not None:
        details["observed_at"] = captured_at.isoformat()
    completed = False
    if row.mode in ("report", "change"):
        value = " ".join(observation.reading.split())
        reading = value.casefold()
        prior = details.get("reading")
        if row.mode == "report" or (prior is not None and prior != reading):
            signals.append(notice(row, "report", captured_at, value))
        details["reading"] = reading
        completed = (row.mode == "report" and not details["interval"]) or bool(signals and not details["repeat"])
    else:
        prior = details.get("states") or ["unknown"] * len(observation.conditions)
        states = list(prior)
        fired = set(details.get("fired", []))
        names = details["conditions"] or [{
            "en": "visible movement", "fr": "mouvement visible", "ar": "حركة مرئية",
        }[details["language"]]]
        matched = []
        edges = details.get("edges") or [details["transition"]] * len(prior)
        for index, value in enumerate(observation.conditions):
            if value == "unknown":
                continue
            states[index] = value
            ready = prior[index] == "no" or (not edges[index] and prior[index] == "unknown")
            if value == "yes" and ready and (details["repeat"] or index not in fired):
                matched.append(names[index])
                fired.add(index)
        if matched:
            value = observation.reading or ", ".join(matched)
            signals.append(notice(row, "condition", captured_at, value))
        details.update(states=states, fired=sorted(fired))
        completed = bool(signals and not details["repeat"]
                         and (not details["independent"] or len(fired) == len(states)))
    if completed:
        updates.update(status="completed", next_at=None)
    if signals:
        details.update(last_result=signals[-1].message, last_event_at=captured_at.isoformat())
    return updates, signals


async def apply(row, updates, signals, *, session_id=None, current=lambda: True):
    if not updates:
        return
    async with SessionFactory() as db:
        if session_id is not None:
            camera = await db.scalar(select(CaptureSession).where(
                CaptureSession.id == session_id, CaptureSession.owner_id == row.owner_id,
                CaptureSession.status == "active", CaptureSession.expires_at > now(),
                CaptureSession.consent.is_(True),
            ).with_for_update())
            if camera is None or not enabled(camera) or not current() or utc(row.expires_at) <= now():
                return
        changed = await db.execute(update(DetectionWatch).where(
            DetectionWatch.id == row.id, DetectionWatch.version == row.version,
            DetectionWatch.status.not_in(TERMINAL),
        ).values(**updates, version=row.version + 1))
        if changed.rowcount:
            db.add_all(signals)
            await db.commit()


class WatchChecks:
    """One in-flight batch per process, with no inference queue."""

    def __init__(self):
        self.task = None
        self.connection_id = None
        self.next_cloud = 0.0
        self.motion_frames = {}
        self.prefer_search = False

    def offer(self, session_id, state, manager):
        if self.motion_frames:
            cutoff = now() - timedelta(seconds=2 * settings.watch_check_seconds)
            self.motion_frames = {key: item for key, item in self.motion_frames.items() if item[1] >= cutoff}
        if self.task is not None and not self.task.done():
            return
        if self.next_cloud > monotonic():
            return
        if state.watch_probe_at > monotonic():
            return
        state.watch_probe_at = monotonic() + min(5, settings.watch_check_seconds)
        self.connection_id = state.connection_id
        self.task = asyncio.create_task(self.run(session_id, state, manager))

    def disconnect(self, connection_id):
        self.motion_frames.pop(connection_id, None)
        if self.connection_id == connection_id and self.task and not self.task.done():
            self.task.cancel()

    async def run(self, session_id, state, manager):
        from app.services.streaming import guided_search

        try:
            candidate = guided_search.cloud_candidate(session_id, state, manager)
            if candidate and self.prefer_search:
                await self.run_search(session_id, state, manager, candidate)
                return
            reserved = self.next_cloud
            await self.evaluate(session_id, state, manager)
            if self.next_cloud > reserved:
                self.prefer_search = True
            elif candidate := guided_search.cloud_candidate(session_id, state, manager):
                await self.run_search(session_id, state, manager, candidate)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("Watch check unavailable: %s", type(exc).__name__)

    async def run_search(self, session_id, state, manager, candidate):
        from app.services.streaming.guided_search import check_cloud

        self.prefer_search = False
        self.next_cloud = monotonic() + settings.watch_check_seconds
        await check_cloud(session_id, state, manager, candidate)

    async def evaluate(self, session_id, state, manager):
        from app.services.ai.cloud_view import cloud_image
        from app.services.sessions import get_session
        from app.services.watch_motion import motion_frame, motion_observation

        session = await get_session(session_id, active=True)
        if not enabled(session) or not session.consent or session.owner_id is None:
            return
        at = now()
        async with SessionFactory() as db:
            rows = list(await db.scalars(select(DetectionWatch).where(
                *live_rows(session.owner_id, at), DetectionWatch.mode != "presence",
                DetectionWatch.next_at <= at,
            ).order_by(DetectionWatch.next_at, DetectionWatch.id).limit(MAX_PENDING)))
        snapshot = manager.fresh_snapshot(session_id)
        if not rows or snapshot is None or manager.states.get(session_id) is not state:
            return
        content, captured_at = snapshot
        other_views = {other.connection_id for sid, other in manager.states.items()
                       if sid != session_id and manager.fresh_snapshot(sid)}
        rows = [row for row in rows if (
            row.details.get("connection") not in other_views
            and (not row.details.get("delay") or utc(row.next_at) <= captured_at <= utc(row.next_at) + SCHEDULE_GRACE)
            and (not row.details.get("checked_at") or captured_at.isoformat() > row.details["checked_at"])
        )][:settings.watch_batch_size]
        if not rows:
            return
        self.next_cloud = monotonic() + settings.watch_check_seconds
        observations = {}
        cloud = [row for row in rows if row.mode != "motion"]
        if cloud and gemini.obstacles_configured():
            try:
                image = await asyncio.to_thread(cloud_image, content, False)
                async with asyncio.timeout(settings.gemini_walking_max_age_seconds):
                    observations = await gemini.ask_watch(image, [{
                        "id": str(row.id), "target": row.target, "mode": row.mode,
                        "conditions": row.details["conditions"], "language": row.details["language"],
                    } for row in cloud])
            except Exception as exc:
                logger.info("Watch provider unavailable: %s", type(exc).__name__)
        if any(row.mode == "motion" for row in rows):
            current_frame = await asyncio.to_thread(motion_frame, content)
            previous = self.motion_frames.get(state.connection_id)
            if previous and (captured_at - previous[1]).total_seconds() <= settings.watch_check_seconds * 2:
                valid, moving = await asyncio.to_thread(motion_observation, previous[0], current_frame)
            else:
                valid, moving = False, False
            if manager.states.get(session_id) is state and current_frame is not None:
                self.motion_frames[state.connection_id] = (current_frame, captured_at)
            for row in rows:
                if row.mode == "motion":
                    observations[str(row.id)] = gemini.WatchObservation(
                        id=str(row.id), visibility="visible" if valid else "uncertain",
                        conditions=["yes" if moving else "no"] if valid else ["unknown"],
                    )
        checked = await get_session(session_id, active=True)
        if (manager.states.get(session_id) is not state or not enabled(checked) or not checked.consent
                or checked.owner_id != session.owner_id
                or (now() - captured_at).total_seconds() >= settings.gemini_walking_max_age_seconds):
            return
        for row in rows:
            if utc(row.expires_at) <= now():
                continue
            result = observations.get(str(row.id)) or gemini.WatchObservation(id=str(row.id), visibility="uncertain")
            if blocked_text(result.reading) or re.search(r"\b(?:safe|medically|internally)\b|آمن|sans danger", result.reading, re.I):
                result = gemini.WatchObservation(id=str(row.id), visibility="uncertain")
            changes, signals = observation_result(row, result, captured_at, state.connection_id, now())
            await apply(
                row, changes, signals, session_id=session_id,
                current=lambda: manager.states.get(session_id) is state
                and now() - captured_at < timedelta(seconds=settings.gemini_walking_max_age_seconds),
            )


checks = WatchChecks()


async def sweep():
    """Record missed checks and expiry without inferring from saved frames."""
    at = now()
    async with SessionFactory() as db:
        rows = list(await db.scalars(select(DetectionWatch).where(
            DetectionWatch.mode != "presence", DetectionWatch.status.not_in(TERMINAL),
            or_(DetectionWatch.expires_at <= at, (
                (DetectionWatch.details["delay"].as_integer() > 0)
                & (DetectionWatch.next_at <= at - SCHEDULE_GRACE)
            )),
        ).order_by(DetectionWatch.next_at).limit(100)))
    for row in rows:
        if row.details.get("delay") and row.next_at and utc(row.next_at) <= at - SCHEDULE_GRACE:
            changes, signals = observation_result(row, None, None, None, at)
            if utc(row.expires_at) <= at:
                changes.update(status="missed", next_at=None)
        elif utc(row.expires_at) <= at:
            changes, signals = {"status": "expired", "next_at": None}, [notice(row, "expired")]
        else:
            continue
        await apply(row, changes, signals)
