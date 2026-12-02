"""Transient visual search using the live detector and the shared cloud slot."""

from dataclasses import dataclass, field
from datetime import datetime, timedelta
import asyncio
import logging
import math
import re
from uuid import UUID, uuid4

import cv2
import numpy as np
from fastapi import HTTPException

from app.core.config import settings
from app.db.models.frame import now
from app.services.ai import gemini, object_finder
from app.services.ai.safety import blocked_text
from app.services.ai.time_query import interpret_time
from app.services.events import events
from app.services.watch_intent import WAKE

logger = logging.getLogger(__name__)

START = re.compile(
    r"(?P<verb>help me (?:find|locate)|guide me to|keep looking for|"
    r"aide[z]?[- ]moi (?:à|a) (?:trouver|chercher)|guide[- ]moi vers|continue (?:à|a) chercher|"
    r"ساعدني (?:في )?(?:ألاقي|الاقي|لاقي|إيجاد|ايجاد|العثور على)|دلني على|ضل دور على|كمل دور على)\s+(?P<target>.+)", re.I,
)
# "Guide me to" is also an existing navigation command. Reserve it for
# familiar visual targets and use "help me find" for arbitrary descriptions.
AMBIGUOUS_GUIDE = {"guide me to", "guide-moi vers", "guide moi vers", "دلني على"}
GUIDE_TARGET = re.compile(
    r"(?:(?:my|the|a|an|mon|ma|mes|le|la|les|un|une) )?"
    r"(?:laptops?|bottles?|chairs?|backpacks?|(?:cell |mobile )?phones?|keys|glasses|"
    r"ordinateur(?: portable)?|ordi|bouteille|chaise|sac a dos|telephone|cles|lunettes|"
    r"(?:ال)?(?:لابتوب|لاب توب|قنينه|زجاجه|كرسي|شنطه ظهر|موبايل|تلفون|مفاتيح))"
)
COMMANDS = {
    "stop": r"stop searching|cancel (?:the )?search|arrête de chercher|arrete de chercher|annule la recherche|وقف البحث|وقف تدور|وقف التفتيش|أوقف البحث|اوقف البحث",
    "pause": r"pause (?:the )?search|mets la recherche en pause|وقف البحث مؤقتا|علق البحث",
    "continue": r"(?:continue|resume|keep) searching|continue (?:à|a) chercher|reprends la recherche|كمل البحث|كمل دور|تابع البحث",
    "status": r"what are you looking for|where is the search target|how is the search going|que cherches[- ]tu|où est la cible|شو عم تدور عليه|شو عم تفتش عليه|وين الهدف",
    "left": r"(?:choose|select) (?:the one on )?(?:the )?left|choisis (?:celui|celle) (?:à|a) gauche|اختار (?:اللي|يلي) (?:عاليسار|عالشمال)",
    "center": r"(?:choose|select) (?:the one in )?(?:the )?center|choisis (?:celui|celle) au centre|اختار اللي بالنص|اختار يلي بالنص",
    "right": r"(?:choose|select) (?:the one on )?(?:the )?right|choisis (?:celui|celle) (?:à|a) droite|اختار (?:اللي|يلي) عاليمين",
}
NON_LIVE = re.compile(
    r"\b(?:earlier|yesterday|ago|previously|before|last|remember|hier|précédent|avant|restaurant|hospital|pharmacy|"
    r"station|airport|street|address|directions|route|home|work|maison|hôpital|pharmacie|gare|rue|"
    r"nearest|closest|nearby|near me|plus proche|près de moi)\b|"
    r"أمس|امبارح|البارحة|قبل|سابق|الطريق|المسار|للبيت|مستشفى|صيدلية|شارع|عنوان", re.I,
)
MESSAGES = {
    "searching": ("Searching for {target}.", "Je cherche {target}.", "أبحث عن {target}."),
    "visible": ("A match for {target} is visible {position} in the camera view.",
                "Un objet correspondant à {target} est visible {position} de l’image.",
                "يظهر جسم مطابق لـ {target} {position} في صورة الكاميرا."),
    "reacquired": ("A match for {target} is visible again, {position} in the camera view.",
                   "Un objet correspondant à {target} est de nouveau visible {position} de l’image.",
                   "ظهر مجدداً جسم مطابق لـ {target} {position} في صورة الكاميرا."),
    "centered": ("A match for {target} is centered in the camera view.",
                 "Un objet correspondant à {target} est centré dans l’image.",
                 "يظهر جسم مطابق لـ {target} في وسط صورة الكاميرا."),
    "possible": ("I see a possible match for {target}. A clearer view would help.",
                 "Je vois un objet qui pourrait correspondre à {target}. Une vue plus nette aiderait.",
                 "أرى جسماً قد يطابق {target}. حاول توضيح صورة الكاميرا."),
    "uncertain": ("I can't verify {target} from this view.",
                  "Je ne peux pas identifier {target} dans cette vue.",
                  "لا أستطيع التحقق من {target} في هذه الصورة."),
    "dark": ("The image is too dark to verify {target}. Try showing it in better light.",
             "L’image est trop sombre pour identifier {target}. Essayez avec plus de lumière.",
             "الصورة مظلمة جداً للتحقق من {target}. جرّب إضاءة أقوى."),
    "blur": ("I can’t verify {target} clearly. Hold the camera steady and let it focus.",
             "Je ne peux pas identifier {target} clairement. Tenez la caméra immobile et laissez-la faire la mise au point.",
             "لا أستطيع التحقق من {target} بوضوح. ثبّت الكاميرا وانتظر ضبط التركيز."),
    "multiple": ("I see several possible matches for {target}.",
                 "Je vois plusieurs objets pouvant correspondre à {target}.",
                 "أرى عدة أجسام قد تطابق {target}."),
    "choose": ("You can say which match to choose by its side in the image.",
               "Vous pouvez préciser le côté de l’objet dans l’image.",
               "يمكنك تحديد جهة الجسم في صورة الكاميرا."),
    "lost": ("I’ve lost sight of the match for {target}.",
             "J’ai perdu de vue l’objet correspondant à {target}.",
             "لم يعد الجسم المطابق لـ {target} ظاهراً في الكاميرا."),
    "unavailable": ("I need a fresh camera view to search.", "Il me faut une vue récente pour chercher.",
                    "يلزم توفر صورة حديثة من الكاميرا للبحث."),
    "waiting_frame": ("Waiting for an updated camera view.", "En attente d’une image récente.",
                      "بانتظار صورة حديثة من الكاميرا."),
    "evidence_expired": ("The view became too old during analysis. Hold the camera steady for the next check.",
                         "L’image est devenue trop ancienne. Tenez la caméra immobile pour la prochaine vérification.",
                         "أصبحت الصورة قديمة أثناء التحليل. ثبّت الكاميرا حتى الفحص التالي."),
    "camera_moved": ("The camera view changed during the check. Pause on the area you want me to search.",
                     "La vue a changé pendant la vérification. Stabilisez la caméra sur la zone à examiner.",
                     "تغيّرت صورة الكاميرا أثناء الفحص. ثبّت الكاميرا على المنطقة التي تريد البحث فيها."),
    "cloud_timeout": ("Detailed search took too long. I’ll try again on the next check.",
                      "La recherche détaillée a pris trop de temps. Je réessaierai au prochain contrôle.",
                      "استغرق البحث التفصيلي وقتاً طويلاً. سأحاول مجدداً في الفحص التالي."),
    "cloud_unavailable": ("Detailed object search is temporarily unavailable.",
                          "La recherche détaillée est temporairement indisponible.",
                          "البحث التفصيلي عن الأجسام غير متاح مؤقتاً."),
    "cloud_quota": ("Detailed search reached its service limit. Sora will try again on the next check.",
                    "La recherche détaillée a atteint la limite du service. Sora réessaiera au prochain contrôle.",
                    "بلغ البحث التفصيلي حدّ الخدمة. سيحاول سورا مجدداً عند الفحص التالي."),
    "not_visible": ("I can’t see {target} yet. Slowly scan the camera view.",
                    "Je ne vois pas encore {target}. Balayez lentement la scène avec la caméra.",
                    "لا يظهر {target} بعد. حرّك الكاميرا ببطء عبر المشهد."),
    "camera_ended": ("The camera stopped. The search has ended.", "La caméra s’est arrêtée. La recherche est terminée.",
                     "توقفت الكاميرا، وانتهى البحث."),
    "paused": ("Search paused.", "Recherche en pause.", "تم إيقاف البحث مؤقتاً."),
    "cancelled": ("Search stopped.", "Recherche arrêtée.", "توقف البحث."),
    "expired": ("Time is up. The search for {target} has ended.",
                "Le temps est écoulé. La recherche de {target} est terminée.",
                "انتهى وقت البحث عن {target}."),
    "none": ("There is no active search.", "Il n’y a pas de recherche en cours.", "لا يوجد بحث جارٍ."),
    "unsupported": ("I can't check those visual details with the available detector.",
                    "Je ne peux pas vérifier ces détails visuels avec le détecteur disponible.",
                    "لا أستطيع التحقق من هذه التفاصيل المرئية بواسطة الكاشف المتاح."),
    "invalid": ("Say “Help me find” followed by an object you can show the camera.",
                "Dites « Aide-moi à trouver » suivi d’un objet que vous pouvez montrer à la caméra.",
                "قل «ساعدني لاقي» ثم سمّ جسماً يمكنك إظهاره للكاميرا."),
}
TERMINAL = {"cancelled", "expired", "camera_ended"}


def text(code, language, target="", position=""):
    return MESSAGES[code][("en", "fr", "ar").index(language)].format(target=target, position=position)


def intent(command):
    value = re.sub(WAKE, "", command.strip(), flags=re.I).rstrip(".?!؟ ").strip()
    value = re.sub(r"[\u0610-\u061a\u064b-\u065f\u0670\u0640]", "", value)
    for action, pattern in COMMANDS.items():
        if re.fullmatch(pattern, value, re.I):
            return action, None
    match = START.fullmatch(value)
    if not match:
        return None, None
    target = match["target"]
    if (NON_LIVE.search(target) or blocked_text(target) or interpret_time(value, None, now()) is not None
            or any(char in target for char in '"“”«»!?؟')):
        return None, None
    if match["verb"].casefold() in AMBIGUOUS_GUIDE and not GUIDE_TARGET.fullmatch(
        object_finder.normalized(target).replace("ة", "ه")
    ):
        return None, None
    finding = object_finder.query("Find " + target)
    return ("start", finding) if finding else (None, None)


def axis(value, current, sides):
    low = .39 if current == sides[0] else .29 if current == sides[1] else .34
    high = .61 if current == sides[2] else .71 if current == sides[1] else .66
    return sides[0] if value < low else sides[2] if value > high else sides[1]


def overlap(a, b):
    intersection = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - intersection
    return intersection / union if union else 0


def candidates(observation, label):
    width, height = observation["width"], observation["height"]
    if min(width, height) <= 0:
        return [], False
    matches = []
    weak = False
    for item in observation["detected_objects"]:
        if item.get("label") != label:
            continue
        try:
            confidence = float(item["confidence"])
            x1, y1, x2, y2 = (float(v) for v in item["box"])
        except (KeyError, TypeError, ValueError):
            continue
        if not math.isfinite(confidence) or not (0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height):
            continue
        if confidence >= max(.65, settings.yolo_confidence):
            matches.append((x1 / width, y1 / height, x2 / width, y2 / height))
        elif confidence >= settings.yolo_confidence:
            weak = True
    return matches, weak


def side(box):
    return axis((box[0] + box[2]) / 2, None, ("left", "center", "right"))


@dataclass
class Search:
    owner_id: UUID
    finding: object_finder.ObjectQuery
    language: str
    started: datetime
    deadline: datetime
    id: UUID = field(default_factory=uuid4)
    status: str = "searching"
    horizontal: str | None = None
    vertical: str | None = None
    revision: int = 1
    sample: datetime | None = None
    valid_until: datetime | None = None
    pending: tuple | None = None
    count: int = 0
    had_match: bool = False
    ambiguous: bool = False
    choice_boxes: list = field(default_factory=list)
    choice_until: datetime | None = None
    lock: tuple | None = None
    continuity: tuple | None = None
    reacquired: bool = False
    quality_hint: str | None = None
    reason: str | None = None
    last_cloud: datetime | None = None
    epoch: int = 0
    updated_at: datetime = field(default_factory=now)

    def update(self, status, h=None, v=None, expiry=None, *, reason=None):
        self.updated_at = now()
        if status != "uncertain":
            self.quality_hint = None
        semantic = (status, h, v)
        if semantic != (self.status, self.horizontal, self.vertical) or reason != self.reason:
            self.reacquired = self.status == "lost" and status in ("visible", "centered")
            self.status, self.horizontal, self.vertical = semantic
            self.revision += 1
        self.reason = reason
        self.valid_until = expiry

    def confirm(self, status, h, v, expiry):
        self.updated_at = now()
        current = (self.status, self.horizontal, self.vertical)
        observed = (status, h, v)
        if current == observed:
            self.pending, self.count = None, 0
            self.valid_until = expiry
            return
        self.valid_until = None  # Obsolete queued speech must not use the previous side.
        if observed != self.pending:
            self.pending, self.count = observed, 0
        self.count += 1
        threshold = 3 if status in ("centered", "lost") else 2
        if self.count >= threshold:
            self.update(*observed, expiry=expiry)
            self.pending, self.count = None, 0
            if status in ("visible", "centered"):
                self.had_match = True

    def missing(self, expiry, weak=False):
        if weak:
            self.confirm("possible", None, None, expiry)
        elif self.had_match:
            self.confirm("lost", None, None, expiry)
        else:
            self.pending, self.count = None, 0
            self.update("searching")

    def local(self, observation):
        captured = datetime.fromisoformat(observation["captured_at"])
        expiry = datetime.fromisoformat(observation["expires_at"])
        if self.status == "paused" or expiry <= now() or captured < self.started or (self.sample and captured <= self.sample):
            return False
        self.sample = captured
        if min(observation["width"], observation["height"]) <= 0:
            self.confirm("uncertain", None, None, expiry)
            return True
        matches, weak = candidates(observation, self.finding.detector_label)
        self.choice_boxes, self.choice_until = matches[:12], expiry
        box = matches[0] if len(matches) == 1 and not self.ambiguous else None
        if self.lock is not None:
            ranked = sorted(((overlap(self.lock, item), item) for item in matches), reverse=True)
            box = ranked[0][1] if ranked and ranked[0][0] >= .18 and (
                len(ranked) == 1 or ranked[0][0] - ranked[1][0] >= .12
            ) else None
        elif box and self.continuity and self.had_match and overlap(self.continuity, box) < .12:
            # A lone box in a different part of the view may be a different
            # physical object. A reliable loss or an explicit choice resets this.
            self.continuity = None
            self.missing(expiry, weak)
            return True
        if box is None:
            if len(matches) > 1 or (matches and self.ambiguous):
                self.ambiguous = True
                self.confirm("multiple", None, None, expiry)
            else:
                self.missing(expiry, weak)
            return True
        if self.lock is not None:
            self.lock = box
        self.continuity = box
        x, y = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
        h = axis(x, self.horizontal, ("left", "center", "right"))
        v = axis(y, self.vertical, ("top", "middle", "bottom"))
        margin = .17 if self.status == "centered" else .12
        centered = abs(x - .5) <= margin and abs(y - .5) <= margin
        if centered:
            self.confirm("centered", "center", "middle", expiry)
        else:
            self.confirm("visible", h, v, expiry)
        return True

    def choose(self, direction, at):
        if (self.status != "multiple" or self.valid_until is None or self.valid_until <= at
                or self.choice_until is None or self.choice_until <= at):
            return False
        choices = [box for box in self.choice_boxes if side(box) == direction]
        if len(choices) != 1:
            return False
        self.lock = choices[0]
        self.ambiguous = False
        self.pending, self.count = None, 0
        self.update("searching")
        return True

    def reset(self, at):
        self.epoch += 1
        self.sample = at
        self.pending, self.count = None, 0
        self.had_match = self.ambiguous = False
        self.lock = self.continuity = self.choice_until = None
        self.choice_boxes = []
        self.update("searching")

    def wire(self):
        sides = [side(box) for box in self.choice_boxes] if self.status == "multiple" else []
        positions = [value for value in ("left", "center", "right") if sides.count(value) == 1]
        position = object_finder.position(self.horizontal, self.vertical, self.language) if self.horizontal and self.vertical else ""
        if self.status == "visible" and (self.horizontal, self.vertical) == ("center", "middle"):
            position = {"en": "near the center", "fr": "près du centre", "ar": "بالقرب من الوسط"}[self.language]
        code = "reacquired" if self.reacquired and self.status == "visible" else self.status
        if code == "uncertain" and self.quality_hint:
            code = self.quality_hint
        if self.reason:
            code = self.reason
        message = text(code, self.language, self.finding.target, position)
        if positions:
            locations = ", ".join(object_finder.position(value, "middle", self.language) for value in positions)
            message += f" {locations}. " + text("choose", self.language)
        return {
            "id": str(self.id), "target": self.finding.target, "language": self.language,
            "mode": "local" if self.finding.detector_label else "cloud", "status": self.status,
            "horizontal": self.horizontal, "vertical": self.vertical, "choices": positions, "message": message,
            "revision": self.revision, "expires_at": self.deadline.isoformat(),
            "evidence_until": self.valid_until.isoformat() if self.valid_until else None,
            "observed_at": self.sample.isoformat() if self.sample else None,
            "updated_at": self.updated_at.isoformat(), "reacquired": self.reacquired,
            "reason": self.reason,
        }


def event(search, observation=None):
    return {**(observation or {"type": "guided_search"}), "guided_search": search.wire(),
            "_guided_owner": str(search.owner_id)}


def end(session_id, state, code):
    search = state.guided_search
    if search is None:
        return None
    state.guided_search = None
    search.update(code)
    message = event(search)
    events.publish(session_id, message)
    return message["guided_search"]


def maintain(session_id, state, manager):
    search = state.guided_search
    if search is None:
        return
    if now() >= search.deadline:
        end(session_id, state, "expired")
    elif search.status != "paused" and search.reason != "waiting_frame" and (
        manager.fresh_snapshot(session_id) is None or
        (search.finding.detector_label and manager.fresh_detected_snapshot(session_id) is None
         and now() - search.started > timedelta(seconds=settings.detection_max_age_seconds))
    ):
        search.pending, search.count = None, 0
        search.update("unavailable", reason="waiting_frame")
        events.publish(session_id, event(search))


def observe(session_id, state, observation):
    search = state.guided_search
    if search is None:
        return observation
    if now() >= search.deadline:
        end(session_id, state, "expired")
        return observation
    if search.finding.detector_label and search.local(observation):
        return event(search, observation)
    return observation


def cloud_candidate(session_id, state, manager):
    search = state.guided_search
    snapshot = manager.fresh_snapshot(session_id) if search and not search.finding.detector_label else None
    if (not snapshot or not gemini.configured() or search.status == "paused" or
            manager.states.get(session_id) is not state or now() >= search.deadline):
        return None
    content, captured = snapshot
    if (captured < search.started or (search.sample and captured <= search.sample)
            or (search.last_cloud and captured <= search.last_cloud)):
        return None
    return search, content, captured


async def check_cloud(session_id, state, manager, candidate):
    from app.services.frames.processing import prepare_image
    from app.services.frames.selection import reading_quality
    from app.services.sessions import get_session

    search, content, captured = candidate
    epoch = search.epoch

    def current():
        return (manager.states.get(session_id) is state and state.guided_search is search
                and search.epoch == epoch and search.status != "paused" and now() < search.deadline)

    session = await get_session(session_id, active=True)
    if not current() or session.owner_id != search.owner_id or not session.consent:
        return
    if snapshot := manager.fresh_snapshot(session_id):
        if snapshot[1] > captured:
            content, captured = snapshot
    if now() - captured > timedelta(seconds=settings.detection_max_age_seconds):
        search.update("unavailable", reason="waiting_frame")
        events.publish(session_id, event(search))
        return
    search.last_cloud = captured
    # The previous deadline was measured from capture, consuming the speech
    # lifetime while privacy preparation and the provider were still running.
    analysis_seconds = min(10, max(settings.object_finder_max_age_seconds, settings.gemini_http_timeout_seconds + 4))
    deadline = min(search.deadline, captured + timedelta(seconds=analysis_seconds))
    result = None
    hint = None
    failure = None
    provider_started = False

    def prepare():
        # This evidence is transient. Redact at the resolution Gemini receives.
        prepared = prepare_image(content, max_side=settings.gemini_image_max_side, retain_original=False)
        quality = prepared.quality
        if quality and quality.brightness < 38 and quality.shadow_fraction >= .85:
            return None, "dark"
        return prepared.processed, "blur" if reading_quality(prepared) == "too_blurry" else None

    try:
        # Bound the whole cloud check from capture, including privacy processing.
        async with asyncio.timeout(max(0, (deadline - now()).total_seconds())):
            image, hint = await asyncio.to_thread(prepare)
            if not current():
                return
            if now() >= deadline:
                failure = "evidence_expired"
            elif image is not None:
                provider_started = True
                result = await gemini.ask_image(image, "Find " + search.finding.target, search.language, guided=True)
    except TimeoutError:
        failure = "cloud_timeout" if provider_started else "evidence_expired"
    except Exception as exc:  # Provider or redaction failures are never negative observations.
        failure = {"gemini_quota_exhausted": "cloud_quota", "gemini_timeout": "cloud_timeout"}.get(
            getattr(exc, "code", None), "cloud_unavailable")
    if not current():
        return
    session = await get_session(session_id, active=True)
    if not current() or session.owner_id != search.owner_id or not session.consent:
        return
    latest = manager.fresh_snapshot(session_id)
    expiry = None
    if not failure and now() >= deadline:
        failure = "cloud_timeout" if provider_started else "evidence_expired"
    if not failure:
        if latest is None:
            failure = "waiting_frame"
        elif latest[1] > captured and not await asyncio.to_thread(same_camera_view, content, latest[0]):
            failure = "camera_moved"
        else:
            expiry = min(search.deadline, latest[1] + timedelta(seconds=min(4, settings.object_finder_max_age_seconds)))
            if expiry <= now():
                failure = "evidence_expired"
    if not current():
        return
    if failure:
        search.pending, search.count = None, 0
        search.update("unavailable", reason=failure)
        logger.info("Guided search check unavailable reason=%s elapsed_ms=%.0f", failure, (now() - captured).total_seconds() * 1000)
    elif result is None or blocked_text(result.answer):
        search.quality_hint = "dark" if hint == "dark" else None
        search.confirm("uncertain", None, None, expiry)
    elif result.object_status == "ambiguous":
        search.ambiguous = True
        search.confirm("multiple", None, None, expiry)
    elif result.object_status == "not_visible" and not result.uncertain:
        if search.had_match:
            search.missing(expiry)
        else:
            search.confirm("not_visible", None, None, expiry)
    elif result.object_status == "visible" and not result.uncertain and not search.ambiguous and (
        result.object_horizontal in ("left", "center", "right") and result.object_vertical in ("top", "middle", "bottom")
    ):
        h, v = result.object_horizontal, result.object_vertical
        search.confirm("centered" if (h, v) == ("center", "middle") else "visible", h, v, expiry)
    else:
        search.quality_hint = hint
        search.confirm("uncertain", None, None, expiry)
    search.sample = captured
    events.publish(session_id, event(search))


def same_camera_view(first: bytes, latest: bytes) -> bool:
    if first == latest:
        return True
    # Compare locally at coarse resolution. Areas of large change prevent an
    # old positional result even when most of the background stayed still.
    views = [cv2.imdecode(np.frombuffer(content, dtype=np.uint8), cv2.IMREAD_REDUCED_COLOR_4)
             for content in (first, latest)]
    if any(view is None for view in views) or views[0].shape != views[1].shape:
        return False
    reduced = [cv2.resize(view, (64, 64), interpolation=cv2.INTER_AREA) for view in views]
    difference = cv2.absdiff(*reduced).max(axis=2)
    tile_means = difference.reshape(8, 8, 8, 8).mean(axis=(1, 3))
    return difference.mean() <= 8 and (difference > 32).mean() <= .06 and tile_means.max() <= 22


def command(session_id, session, manager, phrase, language):
    action, finding = intent(phrase)
    state = manager.states.get(session_id)
    at = now()
    if state is not None:
        maintain(session_id, state, manager)
    search = state.guided_search if state is not None else None
    if search and search.owner_id != session.owner_id:
        raise HTTPException(404, "Session not found")
    if action is None:
        return {"search": None, "message": text("invalid", language), "language": language}
    if action == "start":
        if state is None:
            return {"search": None, "message": text("unavailable", language), "language": language}
        if manager.fresh_snapshot(session_id) is None:
            return {"search": None, "message": text("waiting_frame", language), "language": language}
        if finding.detector_label is None and not gemini.configured():
            return {"search": None, "message": text("unsupported", language), "language": language}
        if (search and search.status != "paused"
                and object_finder.normalized(search.finding.target) == object_finder.normalized(finding.target)):
            active = search.wire()
            return {"search": active, "message": active["message"], "language": search.language}
        duration = min(settings.guided_search_seconds, settings.guided_search_max_seconds)
        search = state.guided_search = Search(session.owner_id, finding, language, at, at + timedelta(seconds=duration))
    elif search is None:
        return {"search": None, "message": text("none", language), "language": language}
    elif action == "stop":
        ended = end(session_id, state, "cancelled")
        return {"search": ended, "message": ended["message"], "language": search.language}
    elif action == "pause":
        search.epoch += 1
        search.update("paused")
    elif action == "continue":
        if manager.fresh_snapshot(session_id) is None:
            return {"search": search.wire(), "message": text("unavailable", language), "language": language}
        search.deadline = max(search.deadline, min(
            at + timedelta(seconds=settings.guided_search_seconds),
            search.started + timedelta(seconds=settings.guided_search_max_seconds),
        ))
        search.reset(at)
    elif action in ("left", "center", "right"):
        if search.status == "paused" or not search.choose(action, at):
            return {"search": search.wire(), "message": text("uncertain", language, search.finding.target), "language": language}
    wire = event(search)
    if action != "status":
        events.publish(session_id, wire)
    result = wire["guided_search"]
    message = result["message"]
    if action == "status" and (search.valid_until is None or search.valid_until <= at) and search.status in (
        "visible", "centered", "multiple", "possible", "uncertain", "lost", "not_visible",
    ):
        message = text("searching", search.language, search.finding.target)
    return {"search": result, "message": message, "language": search.language}
