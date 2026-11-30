"""Fresh, retained, privacy-blurred evidence for bounded cloud questions."""
import asyncio
from datetime import timezone

import cv2
import numpy as np

from app.core.config import settings
from app.core.errors import BackendError
from app.db.models.frame import now
from app.services.ai import depth, gemini, object_finder
from app.services.ai.retrieval import retrieve_frames
from app.services.ai.safety import STALE, guard_answer
from app.services.frames.ingestion import ingest_bytes
from app.services.frames.privacy import PRIVACY_VERSION
from app.services.frames.processing import jpeg, prepare_image
from app.services.storage.object_store import get_image
from app.services.streaming.session import streams


def cloud_image(content, privacy_checked):
    if not privacy_checked:
        content = prepare_image(content).processed
    image = cv2.imdecode(np.frombuffer(content, np.uint8), cv2.IMREAD_COLOR)
    if image is None:
        raise BackendError("Camera image unavailable", 422, "invalid_image")
    scale = min(1, settings.gemini_image_max_side / max(image.shape[:2]))
    if scale < 1:
        image = cv2.resize(image, (max(1, round(image.shape[1] * scale)), max(1, round(image.shape[0] * scale))), interpolation=cv2.INTER_AREA)
    return jpeg(image)


async def answer_cloud_view(session_id, request, language, *, walking=False, finding=None):
    snapshot = streams.fresh_snapshot(session_id) if not (request.since or request.until) else None
    warnings = []
    if snapshot:
        # Retain evidence through the shared privacy path. Object-only saves do
        # not wait for OCR, detector inference, embeddings or the local model gate.
        result = await ingest_bytes(
            snapshot[0], session_id, captured_at=snapshot[1], filename="cloud-view.jpg",
            force=True, objects_only=True, detected_objects=[], emit_alerts=False,
        )
        frame = result.frame
    else:
        frames, warnings, _ = await retrieve_frames(session_id, request.question, "recent", request.since, request.until)
        frame = frames[0] if frames else None
    if frame is None:
        return STALE[language], True, [], warnings
    timestamp = frame.captured_at
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=timezone.utc)
    max_age = settings.detection_max_age_seconds if walking or finding else settings.recent_evidence_seconds
    if (now() - timestamp).total_seconds() > max_age:
        raise BackendError("Camera evidence is stale", 409, "gemini_evidence_stale")
    # Fetch the exact retained, redacted processed variant. The API owns the
    # evidence ID; the external model cannot invent IDs or storage locations.
    from app.db.models import Frame
    from app.db.session import SessionFactory
    async with SessionFactory() as db:
        row = await db.get(Frame, frame.id)
        if row is None:
            return STALE[language], True, [], warnings
        content = await asyncio.to_thread(get_image, row.processed_object_key)
    image = await asyncio.to_thread(cloud_image, content, PRIVACY_VERSION in frame.enhancements)
    result = await gemini.ask_image(image, request.question, language)
    # The input must be fresh, but cloud processing takes longer than one local
    # detection interval. Bound total snapshot age separately after inference.
    result_max_age = settings.gemini_walking_max_age_seconds if walking else max_age
    if finding:
        result_max_age = settings.object_finder_max_age_seconds
    if (now() - timestamp).total_seconds() > result_max_age:
        raise BackendError("Camera evidence became stale", 409, "gemini_evidence_stale")
    text = result.answer
    uncertain = result.uncertain or "quality_override" in frame.processing_warnings
    if finding:
        status = result.object_status or "uncertain"
        horizontal, vertical = result.object_horizontal or "unknown", result.object_vertical or "unknown"
        if uncertain or (status == "visible" and "unknown" in (horizontal, vertical)):
            status = "uncertain"
        uncertain = uncertain or status != "visible"
        if status == "not_visible":
            warnings.append("target_not_visible")
        text = object_finder.cloud_prefix(
            status, horizontal, vertical, language, result.object_distance,
        ) + " " + text
    if walking:
        assessment = result.visible_path or "unknown"
        # Missing ground may leave other hazards unknown without invalidating
        # an observed forward blocker. Uncertainty can never promote clear space.
        if "quality_override" in frame.processing_warnings or (result.uncertain and assessment == "unobstructed"):
            assessment = "unknown"
        uncertain = uncertain or assessment == "unknown"
        distance = (depth.text(result.visible_path_distance, language, short=True)
                    if result.visible_path_distance not in (None, "unknown") else "")
        if assessment == "blocked":
            prefix = {
                "en": "An obstacle or hazard is visible in the path, {distance}." if distance
                      else "An obstacle or hazard is visible in the path; its distance is unclear.",
                "fr": "Un obstacle ou un danger est visible sur le passage, {distance}." if distance
                      else "Un obstacle ou un danger est visible sur le passage ; sa distance est indéterminée.",
                "ar": "يوجد عائق أو خطر ظاهر في المسار، {distance}." if distance
                      else "يوجد عائق أو خطر ظاهر في المسار؛ المسافة غير واضحة.",
            }[language].format(distance=distance)
        else:
            prefix = {
                "en": {
                    "unobstructed": "The visible path appears unobstructed.",
                    "unknown": "Not sure from this view.",
                },
                "fr": {
                    "unobstructed": "La partie visible du passage semble dégagée.",
                    "unknown": "Impossible de déterminer avec cette image.",
                },
                "ar": {
                    "unobstructed": "يبدو الجزء الظاهر من المسار خالياً من العوائق.",
                    "unknown": "لا يمكن التحديد من هذه الصورة.",
                },
            }[language][assessment]
        text = prefix + " " + text
    evidence = [str(frame.id)]
    answer, uncertain = guard_answer(text, uncertain, language, evidence)
    if uncertain:
        warnings.extend(code for code in frame.processing_warnings if code in ("too_dark", "too_blurry"))
    return answer, uncertain, evidence, warnings
