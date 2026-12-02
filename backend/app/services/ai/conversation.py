"""Recall previous completed turns from the authorized capture session."""
import re

from sqlalchemy import select

from app.db.models import QuestionAnswer
from app.db.models.frame import now
from app.db.session import SessionFactory
from app.services.ai.history import stamp, time_tail
from app.services.ai.object_finder import normalized
from app.services.ai.time_query import interpret_time


INTENT = re.compile(
    r"(?P<answer>what did you (?:say|tell me)|what was your (?:last|previous) answer|"
    r"repeat (?:your |the )?(?:last|previous) answer|"
    r"qu as tu (?:dit|repondu)|qu est ce que tu m as dit|quelle etait ta derniere reponse|repete (?:ta|la) derniere reponse|"
    r"(?:ماذا|شو) (?:قلت(?: لي)?|خبرتني|قلتلي)|ما (?:هو )?(?:اخر جواب|اخر رد)|اعد (?:(?:الجواب|الرد) الاخير|الاجابة الاخيرة))|"
    r"(?P<question>what did i ask(?: you)?|what was my (?:last|previous) question|"
    r"qu est ce que je t ai demande|quelle etait ma derniere question|"
    r"(?:ماذا|شو) (?:سالتك|سالت)|ما (?:هو )?اخر سوال لي|شو كان اخر سوال الي)"
)
VAGUE = re.compile(r"(?:earlier|before|previously|last time|tout a l heure|avant|precedemment|قبل شوي|سابقا|قبل قليل)$")
TOPIC = re.compile(r"^(?:about|regarding|on|au sujet de|a propos de|sur|عن|بخصوص) (.+)$")
ARTICLES = {"the", "a", "an", "my", "le", "la", "les", "l", "un", "une", "du", "de", "des", "mon", "ma"}


def intent(question, timezone_name, asked_at, time_query):
    text = re.sub(r" (?:please|s il te plait|لو سمحت|من فضلك)$", "", normalized(question))
    match = INTENT.match(text)
    if not match or (match.end() < len(text) and text[match.end()] != " "):
        return None
    tail = text[match.end():].strip()
    topic = TOPIC.fullmatch(tail)
    if topic:
        terms = VAGUE.sub("", topic[1]).strip().split()
        if time_query:
            # Bounds come from the original question. Only strip a suffix that
            # starts a time expression, leaving the topic's own words intact.
            for token in re.finditer(r"\S+", question):
                suffix = question[token.start():]
                words = normalized(suffix).split()
                if (0 < len(words) < len(terms) and terms[-len(words):] == words
                        and time_tail(" ".join(words), timezone_name, timed=True)
                        and interpret_time(suffix, timezone_name, asked_at) == time_query):
                    terms = terms[:-len(words)]
                    break
        terms = [term for term in terms if term not in ARTICLES]
        if not terms:
            return None
    elif tail and not (VAGUE.fullmatch(tail) or time_query):
        return None
    else:
        terms = []
    return ("question" if match["question"] else "answer"), terms


def _matches(row, terms):
    if not terms:
        return True
    words = set(normalized(f"{row.question} {row.answer}").split())
    return all(term in words or term + "s" in words or term.rstrip("s") in words for term in terms)


COPY = {
    "en": ("You asked", "I answered", "I couldn’t find a matching exchange in this session’s saved history."),
    "fr": ("Vous avez demandé", "J’ai répondu", "Je n’ai trouvé aucun échange correspondant dans l’historique de cette session."),
    "ar": ("كان سؤالك", "كان جوابي", "لم أجد محادثة مطابقة في السجل المحفوظ لهذه الجلسة."),
}


async def recall(session_id, session, requester_id, request, language, asked_at, time_query, kind, terms):
    from fastapi import HTTPException

    if requester_id is None or requester_id != session.owner_id:
        raise HTTPException(404, "Session not found")
    filters = [QuestionAnswer.session_id == session_id, QuestionAnswer.expires_at > now(),
               QuestionAnswer.created_at < asked_at, QuestionAnswer.source != "recall"]
    if request.since:
        filters.append(QuestionAnswer.created_at >= request.since)
    if request.until:
        filters.append(QuestionAnswer.created_at <= request.until)
    order = [QuestionAnswer.created_at.desc(), QuestionAnswer.id.desc()]
    # There are usually only a few records within the parser's tolerance. Compare
    # actual turn timestamps in Python so SQLite and PostgreSQL use the same rule.
    target = time_query.target if time_query else None
    best = None
    distance = None
    async with SessionFactory() as db:
        rows = await db.stream_scalars(select(QuestionAnswer).where(*filters).order_by(*order)
                                      .execution_options(yield_per=50))
        async for row in rows:
            if not _matches(row, terms):
                continue
            if target is None:
                best = row
                break
            at = row.created_at.replace(tzinfo=target.tzinfo) if row.created_at.tzinfo is None else row.created_at
            delta = abs(at - target)
            if distance is None or delta < distance:
                best, distance = row, delta
    asked, answered, missing = COPY[language]
    warnings = ["conversation_recall"]
    if best is None:
        return missing, True, [], warnings
    time = f" ({stamp(best.created_at, request.timezone)})" if request.since or request.until else ""
    return (f"{asked if kind == 'question' else answered}{time}: {best.question if kind == 'question' else best.answer}",
            kind == "answer" and best.uncertain, [], warnings)
