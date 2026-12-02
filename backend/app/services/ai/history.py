"""Answer simple memory requests from retained observations."""
from datetime import timedelta, timezone
import re
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import select

from app.core.config import settings
from app.db.models.detection_watch import DetectionWatch, WatchNotice
from app.db.models.frame import now
from app.db.session import SessionFactory
from app.services.ai.live_answer import LABELS, is_overview
from app.services.ai.object_finder import normalized, query
from app.services.ai.retrieval import retrieve_frames
from app.services.ai.safety import blocked_text
from app.services.ai.time_query import NUMBER_WORDS, interpret_time
from app.services.watch_intent import parse_watch


GENERIC = re.compile(
    r"(?P<lead>what (?:objects? )?did (?:i|you|we) (?:see|detect|pass)|"
    r"qu (?:ai je|as tu|avez vous) (?:vu|detecte)|quels objets? (?:ai je|as tu) (?:vus?|detectes?)|"
    r"(?:ماذا|شو) (?:رأيت|رايت|شفت|رصدت)|ما (?:الاجسام|الأجسام|الأشياء) التي (?:رأيتها|رصدتها))"
    r"(?: (?P<when>.+))?"
)
VAGUE_TIME = {"earlier", "before", "previously", "tout a l heure", "avant", "قبل", "سابقا", "قبل شوي"}
OBSERVATION = re.compile(
    r"(?P<verb>(?:when|at (?:which|what) time) did (?:i|you|we) (?:last )?(?:see|detect|spot)|"
    r"did (?:i|we|you) (?:see|detect|spot)|where (?:was|were)|"
    r"quand (?:ai je|as tu|avez vous) (?:vu|detecte)|(?:ai je|as tu) (?:vu|detecte)|"
    r"(?:متى|امتى) (?:رأيت|رايت|شفت|رصدت)|(?:هل|وين) (?:رأيت|رايت|شفت|كانت|كان)) (?P<target>.+)"
)
TIMESTAMP = re.compile(r"^(?:when|at |quand|متى|امتى)")
SIMPLE_OCR = re.compile(
    r"(?:what did (?:the |a )?(?:sign|label|notice|display) say|read (?:the )?(?:text|sign)|"
    r"que disait (?:le panneau|l etiquette)|lis le texte|(?:ماذا كان مكتوبا|شو كان مكتوب)(?: على اللافتة)?)"
    r"(?: (earlier|before|previously|tout a l heure|avant|قبل|سابقا))?"
)


def time_tail(value, timezone_name, timed):
    return (value in VAGUE_TIME or
            (timed and re.match(r"^(?:at|around|between|a|vers|entre|حوالي|بين|الساعه|الساعة) \d", value)) or
            ((value.split()[0] in NUMBER_WORDS or value[0].isdigit() or
              re.match(r"^(?:at |around |between |in the |for the |il y a |hier|yesterday|قبل|منذ|من |حوالي|امس)", value))
             and interpret_time(value, timezone_name, now()) is not None))


def intent(question, timezone_name=None, *, timed=False):
    text = normalized(question)
    if match := GENERIC.fullmatch(text):
        tail = match["when"]
        if not tail or time_tail(tail, timezone_name, timed):
            return ("objects" if re.search(r"\b(?:objects?|objets?|detect|detectes?)\b|(?:الأجسام|الاجسام|الأشياء|رصد)", match["lead"]) else "summary", None)
    if is_overview(question):
        return "objects", None
    if SIMPLE_OCR.fullmatch(text):
        return "text", None
    if match := OBSERVATION.fullmatch(text):
        target = match["target"].split()
        for cut in range(len(target), 0, -1):
            found = query("Find " + " ".join(target[:cut]))
            if found and found.detector_label and (cut == len(target) or time_tail(" ".join(target[cut:]), timezone_name, timed)):
                verb = match["verb"]
                kind = "timestamp" if TIMESTAMP.match(verb) else "location" if verb.startswith(("where", "وين")) else "presence"
                return kind, found.detector_label
    return None


def stamp(value, timezone_name):
    try:
        zone = ZoneInfo(timezone_name) if timezone_name else timezone.utc
    except (ValueError, ZoneInfoNotFoundError):
        zone = timezone.utc
    aware = value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value
    return aware.astimezone(zone).strftime("%Y-%m-%d %H:%M:%S %Z")


def summarize(frames, language, *, objects_only=False):
    chosen = []
    labels = {}
    captions = []
    for frame in frames:
        fresh = {obj["label"]: LABELS[obj["label"]][language] for obj in frame.detected_objects
                 if obj.get("label") in LABELS and obj["label"] not in labels}
        caption = frame.caption.strip() if not objects_only and not {"scene_uncertain", "caption_safety_filtered"}.intersection(frame.processing_warnings) else ""
        if caption and blocked_text(caption):
            caption = ""
        if fresh or (caption and caption not in captions and len(captions) < 1):
            chosen.append(frame)
            labels.update(fresh)
            if caption and not captions:
                captions.append(caption[:240])
    parts = []
    if labels:
        parts.append({"en": "Saved object detections: ", "fr": "Objets détectés dans les images conservées : ",
                      "ar": "الأجسام المرصودة في الصور المحفوظة: "}[language] + ", ".join(list(labels.values())[:8]) + ".")
    if captions:
        parts.append({"en": "Saved caption: ", "fr": "Description conservée : ", "ar": "الوصف المحفوظ: "}[language] + captions[0])
    if not parts and not objects_only:
        if frame := next((item for item in frames if item.ocr_text.strip()), None):
            return {"en": "Saved text: ", "fr": "Texte conservé : ", "ar": "النص المحفوظ: "}[language] + frame.ocr_text[:240], [frame]
    return " ".join(parts), chosen


async def answer_metadata(session_id, request, language, kind, label, target=None):
    frames, warnings, _ = await retrieve_frames(
        session_id, request.question, "memory", request.since, request.until,
        target=target, metadata=True, object_label=label, limit=12 if kind == "text" else None,
    )
    if kind == "text":
        frame = next((item for item in frames if item.ocr_text.strip()), None)
        if frame:
            answer = {"en": "Saved text: ", "fr": "Texte conservé : ", "ar": "النص المحفوظ: "}[language] + frame.ocr_text[:400]
            return answer, True, [str(frame.id)], warnings + ["metadata_history"]
        if frames:
            warnings.append("ocr_unreadable")
    elif label and frames:
        frame = frames[0]
        time = stamp(frame.captured_at, request.timezone)
        answer = {
            "en": "A {} was detected in a saved image at {}.",
            "fr": "Objet détecté dans une image conservée : {}, à {}.",
            "ar": "رُصد {} في صورة محفوظة عند {}.",
        }[language].format(LABELS[label][language], time)
        return answer, False, [str(frame.id)], warnings + ["metadata_history"]
    elif kind == "location":
        return None  # A verified saved image may still provide a qualified description.
    elif frames:
        answer, chosen = summarize(frames, language, objects_only=kind == "objects")
        if chosen:
            if target or request.since or request.until:
                answer += " (" + stamp(chosen[0].captured_at, request.timezone) + ")"
            return answer, False, [str(frame.id) for frame in chosen], warnings + ["metadata_history"]
    return {
        "en": "I don’t have retained evidence that answers that question.",
        "fr": "Les observations conservées ne permettent pas de répondre à cette question.",
        "ar": "لا تتوفر ملاحظات محفوظة تجيب عن هذا السؤال.",
    }[language], True, [], warnings + ["no_relevant_evidence", "metadata_history"]


async def watch_observation(question, request, session, requester_id, language):
    match = OBSERVATION.fullmatch(normalized(question))
    if not match or not TIMESTAMP.match(match["verb"]) or not session.owner_id or requester_id != session.owner_id:
        return None
    subject = re.sub(r"\b(lights?) (on|off)$", r"\1 turn \2", match["target"])
    intent = parse_watch("Tell me when " + subject)
    if not intent or intent.mode != "condition" or intent.action != "create" or len(intent.conditions) != 1:
        return None
    filters = [WatchNotice.owner_id == requester_id, DetectionWatch.owner_id == requester_id,
               WatchNotice.code == "condition", WatchNotice.observed_at.is_not(None),
               WatchNotice.created_at > now() - timedelta(days=settings.detection_watch_retention_days)]
    if request.since:
        filters.append(WatchNotice.observed_at >= request.since)
    if request.until:
        filters.append(WatchNotice.observed_at <= request.until)
    async with SessionFactory() as db:
        rows = await db.execute(select(WatchNotice, DetectionWatch).join(
            DetectionWatch, DetectionWatch.id == WatchNotice.watch_id
        ).where(*filters).order_by(WatchNotice.observed_at.desc()).limit(100))
        for notice, watch in rows:
            conditions = (watch.details or {}).get("conditions", [])
            actual = re.sub(r"\blights\b", "light", normalized(notice.target))
            expected = re.sub(r"\blights\b", "light", normalized(intent.target))
            same_condition = len(conditions) == 1 and (
                re.sub(r"\bturns\b", "turn", normalized(conditions[0]))
                == re.sub(r"\bturns\b", "turn", normalized(intent.conditions[0]))
            )
            if actual == expected and same_condition:
                answer = {"en": "Your Sora Watch confirmed that condition at ",
                          "fr": "Votre surveillance Sora a confirmé cette condition à ",
                          "ar": "أكدت مراقبة سورا هذا الشرط عند "}[language] + stamp(notice.observed_at, request.timezone) + "."
                return answer, False, [], ["watch_history"]
    return {
        "en": "I don’t have a retained Sora Watch result confirming that condition.",
        "fr": "Aucun résultat conservé de Sora Watch ne confirme cette condition.",
        "ar": "لا توجد نتيجة محفوظة من مراقبة سورا تؤكد هذا الشرط.",
    }[language], True, [], ["watch_history", "no_relevant_evidence"]
