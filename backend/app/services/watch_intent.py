"""Bounded, explicit visual commands. Ordinary questions stay in the assistant."""

from dataclasses import dataclass
import re

from app.services.ai.time_query import NUMBER, UNIT, _duration, _normalize


@dataclass(frozen=True)
class WatchIntent:
    action: str
    target: str = ""
    conditions: tuple[str, ...] = ()
    mode: str = "condition"
    repeat: bool = False
    independent: bool = False
    transition: bool = False
    interval: int = 0
    delay: int = 0
    duration: int = 0
    revisit: bool = False
    edges: tuple[bool, ...] = ()


# Keep accepted wake spellings aligned with mobile voice-commands.ts. The observed
# "hey saw that" transcription is repaired only before an explicit alert request.
WAKE = (
    r"^(?:(?:hey|he|hay|hi|hé|eh|اي|يا|هاي|هي|هيا)\s*"
    r"(?:sora|sara|sarah|sorra|saura|soura|sura|sorah|zora|sorta|so(?:\s+ra)?|[سص]ور[ايهة]|سار[اهة])"
    r"|he\s+saw\s+the"
    r"|(?:hey|he)\s+saw\s+that(?=\s+(?:(?:alert|notify|tell|warn)\s+me|let\s+me\s+know)"
    r"\s+(?:when|if|whenever|once|on|upon)\b))[\s,،:;.!?؟]+"
)
CONDITION = r"(?:tell me|let me know|alert me|notify me|previens[- ]moi|dis[- ]moi|avertis[- ]moi|خبرني|اخبرني|نبهني)"
WHEN = r"(?:when|whenever|every time|if|quand|lorsque|chaque fois que|si|لما|عندما|اذا|كلما)"
REPEATING = ("whenever", "every time", "chaque fois que", "كلما")
REPORT = r"(?:check|read|tell me what|verifie|lis|dis[- ]moi ce que|افحص|اقرا|خبرني شو|اخبرني ماذا)"
VISUAL_TARGET = r"(?:display|screen|indicator|panel|sign|gauge|dial|afficheur|ecran|voyant|panneau|شاش|مؤشر|ضو|عداد|لافت)"
PREDICATE = (
    r"(?:shows?|displays?(?!\s+(?:shows?|reads?|says?|is|are|changes?|displays?)\b)|reads?|says?|"
    r"appears?|opens?|closes?|changes?|turns?|is|are|looks?|finishes|moves?|flashes|"
    r"affiche|indique|devient|change|s'ouvre|se ferme|est|semble|termine|bouge|"
    r"يعرض|تعرض|بيطلع|يظهر|بتظهر|يفتح|ينفتح|ينقفل|يتغير|تتغير|بيفتح|بيسكر|بيصير|يصير|بتصير|يصبح|تظهر|بتخلص|بتحرك)"
)
AMOUNT = rf"(?P<n>{NUMBER})\s*(?P<u>{UNIT})"
DURATION = re.compile(rf"\s+(?:for(?: the next| another)?|pendant(?: encore)?|لمدة|لمده|كمان)\s+{AMOUNT}$")
PERIOD = re.compile(rf"\s+(?P<when>every|in|toutes? les?|dans|كل|بعد)\s+{AMOUNT}$")
LIST = re.compile(r"what are you watching|list (?:my |active )?watches|que surveilles[- ]tu|qu[' ]est[- ]ce que tu surveilles|liste (?:mes |les )?surveillances|شو عم تراقب|ماذا تراقب|اعرض المراقبات")
STOP = re.compile(r"(?:stop watching|arrete de surveiller|(?:اريد ايقاف|وقف|اوقف) مراقب[ةه])\s+(.+)")
STOP_ALL = re.compile(r"stop all watches|arrete toutes les surveillances|(?:وقف|اوقف) كل المراقبات")
EXTEND = re.compile(r"(?:keep watching|continue (?:a )?surveiller|تابع مراقبة|كمل مراقبه|كمل مراقبة)\s+(.+)")
RECHECK = re.compile(r"check\s+(.+?)\s+again|(?:verifie a nouveau|reverifie|افحص مجددا|ارجع افحص)\s+(.+)")
WATCH = re.compile(rf"(?:watch|surveille|راقب)\s+(.+?)\s+(?:and|puis|et|و)\s*{CONDITION}\s+({WHEN})\s+(.+)")
ON = re.compile(rf"{CONDITION}\s+({WHEN})\s+(.+)")
VISUAL = re.compile(rf"(.+?)\s+({PREDICATE})(?:\s+(.*))?$")
EDGE = re.compile(
    r"^(?:(?:it|il|elle)\s+)?(?:opens?|closes?|turns?|changes?|s'ouvre|se ferme|devient|"
    r"يفتح|بيفتح|يتغير|تتغير|بيصير)(?:\s|$)"
)
REVISIT = re.compile(r"\s+(?:when i return|quand je reviens|لما ارجع|عندما اعود)$")
UNSAFE = re.compile(
    r"\b(?:safe|safety|medically|internally|road crossing|cooked through|sans danger|bien cuit)\b|"
    r"امن|امنه|سلامة|سلامه|ناضج من الداخل|عبور الطريق"
)


def seconds(match):
    value = _duration(match["n"], match["u"])
    return int(value.total_seconds()) if value else 0


def normalized_target(text):
    return re.sub(r"^(?:(?:a|an|the|le|la|les|un|une)\s+|l'|ال)", "", _normalize(text)).strip()


def parse_watch(text: str) -> WatchIntent | None:
    text = _normalize(re.sub(WAKE, "", text.strip(), flags=re.I)).rstrip(" .!?؟")
    text = re.sub(r"\b(for(?: the next| another)?) (hour|minute)$", r"\1 one \2", text)
    if LIST.fullmatch(text):
        return WatchIntent("list")
    if STOP_ALL.fullmatch(text):
        return WatchIntent("stop_all")
    if match := STOP.fullmatch(text):
        return WatchIntent("stop", match[1])
    if match := RECHECK.fullmatch(text):
        return WatchIntent("recheck", match[1] or match[2])
    duration_match = DURATION.search(text)
    duration = seconds(duration_match) if duration_match else 0
    if duration_match:
        text = text[:duration_match.start()]
    if match := EXTEND.fullmatch(text):
        return WatchIntent("extend", match[1], duration=duration) if duration else WatchIntent("clarify")

    changes = re.search(r"\s+(?:and tell me if it changes|et dis-moi si (?:ca|il) change|وخبرني اذا تغير)$", text)
    if changes:
        text = text[:changes.start()]
    period = PERIOD.search(text)
    if period:
        delay = seconds(period)
        text = text[:period.start()]
        repeats = period["when"] in ("every", "tous les", "toutes les", "كل")
        if match := re.fullmatch(rf"{REPORT}\s+(.+)", text):
            if not delay or not re.search(VISUAL_TARGET, match[1]):
                return WatchIntent("clarify")
            return WatchIntent(
                "create", match[1], mode="change" if changes else "report",
                repeat=repeats, interval=delay if repeats else 0, delay=delay, duration=duration,
            )

    explicit = WATCH.fullmatch(text)
    simple = ON.fullmatch(text)
    if explicit:
        target, trigger, phrase = explicit.groups()
    elif simple:
        trigger, phrase = simple.groups()
        match = VISUAL.fullmatch(phrase)
        if not match:
            if period or duration_match:
                return WatchIntent("clarify")
            return None  # Legacy presence commands are parsed by detection_memory.
        target, predicate, value = match.groups()
        phrase = " ".join(filter(None, (predicate, value)))
    else:
        return WatchIntent("clarify") if re.match(r"^(?:watch|surveille|راقب)\s", text) else None
    revisit = bool(REVISIT.search(phrase))
    phrase = REVISIT.sub("", phrase)
    if simple and trigger in ("if", "si", "اذا") and not (revisit or period or duration or EDGE.search(phrase)
            or re.search(r"\b(?:moves?|bouge)\b|يتحرك|بتحرك", phrase)):
        return None  # An undelayed request about a visible state can be a current-view question.
    if re.search(r'(?:["“”«»]|[?؟]\S)', target + phrase) or UNSAFE.search(target + " " + phrase):
        return WatchIntent("clarify")
    if re.match(r"^(?:you\s+)?(?:see|detect|spot|notice|find)\b|^(?:tu\s|تشوف|ترى)", target):
        return None
    alternative = re.search(r"\s+(?:or|ou|او)\s+", phrase)
    independent = re.search(rf"\s+(?:and|et|و)\s*{WHEN}\s+", phrase)
    if alternative and independent:
        return WatchIntent("clarify")
    separator = (r"\s+(?:or|ou|او)\s+" if alternative else rf"\s+(?:and|et|و)\s*{WHEN}\s+")
    conditions = tuple(re.split(separator, phrase))
    if not 1 <= len(conditions) <= 3 or any(
        len(condition) > 160 or not re.match(rf"(?:(?:it|il|elle)\s+)?{PREDICATE}(?:\s|$)", condition)
        for condition in conditions
    ):
        return WatchIntent("clarify")
    # A visible display can show completion. Never ask for an inference about appliance internals.
    conditions = tuple(
        "visible completion indicator or display reading END" if re.fullmatch(r"(?:it )?finishes", condition) else condition
        for condition in conditions
    )
    edges = tuple(bool(EDGE.search(condition)) for condition in conditions)
    if re.fullmatch(r"(?:changes?|change|يتغير|تتغير)", phrase):
        return WatchIntent("create", target, mode="change", repeat=trigger in REPEATING, duration=duration,
                           revisit=revisit, delay=seconds(period) if period else 0,
                           interval=seconds(period) if period and period["when"] in ("every", "tous les", "toutes les", "كل") else 0)
    if re.search(r"\b(?:moves?|movement|bouge|mouvement)\b|يتحرك|بتحرك", target + " " + phrase):
        if not re.fullmatch(r"something|anything|movement|quelque chose|mouvement|شي|شيء|حركة|حركه", target):
            return WatchIntent("clarify")
        return WatchIntent("create", target, mode="motion", repeat=trigger in REPEATING, duration=duration, revisit=revisit)
    return WatchIntent(
        "create", target, conditions, repeat=trigger in REPEATING,
        independent=bool(independent), transition=any(edges), duration=duration, revisit=revisit,
        edges=edges,
        delay=seconds(period) if period else 0,
        interval=seconds(period) if period and period["when"] in ("every", "tous les", "toutes les", "كل") else 0,
    )
