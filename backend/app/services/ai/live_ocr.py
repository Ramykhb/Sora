"""Read an explicitly requested current view without a visual model."""
import re

from app.core.errors import BackendError
from app.services.ai.object_finder import normalized
from app.services.ai.safety import STALE
from app.services.frames.ingestion import ingest_bytes
from app.services.frames.privacy import PRIVACY_VERSION
from app.services.frames.reading_feedback import INCOMPLETE_TEXT, reading_issue


READ = re.compile(
    r"(?:please )?(?:can you )?(?:read|scan|transcribe) (?:(?:this|that)|(?:(?:this|that|the|any) )?"
    r"(?:visible )?(?:text|label|sign|screen|display|document|page|notice|writing|menu)"
    r"(?: on (?:this |that |the )?(?:label|sign|screen|display|document|page|notice|menu))?)|"
    r"what (?:is written(?: on (?:this |that |the )?(?:label|sign|screen|display|document|page|notice|menu))?|"
    r"does (?:this|that|the)(?: (?:label|sign|screen|display|document|page|notice|menu|text))? says?)|"
    r"(?:lis|lire|peux tu lire) (?:ce|cet|cette|le|la|l) (?:texte|etiquette|panneau|ecran|document|page|menu)|"
    r"(?:que dit|qu est ce qui est ecrit sur|qu est il ecrit sur) (?:ce|cet|cette|le|la|l) "
    r"(?:texte|etiquette|panneau|ecran|document|page|menu)|qu est ce qui est ecrit|"
    r"(?:اقرا|اقري)(?: لي)? (?:هذا النص|هيدا النص|النص|الملصق|اللافته|الشاشه|هذه اللافته|المكتوب|هيدا)|"
    r"(?:شو مكتوب|ما المكتوب|ماذا يقول|ماذا يوجد مكتوبا)(?: (?:على|ع|في) "
    r"(?:الملصق|اللافته|الشاشه|الورقه|الصفحه))?"
)


def is_read_request(question):
    return bool(READ.fullmatch(normalized(question).replace("ة", "ه")))


COPY = {
    "en": ("The text reads: ", "I can read part of the text: ", "No readable text detected.",
           "Text reading is temporarily unavailable. Try again in a moment.", "Text reading timed out. Try again in a moment."),
    "fr": ("Le texte indique : ", "Je peux lire une partie du texte : ", "Aucun texte lisible détecté.",
           "La lecture de texte est temporairement indisponible. Réessayez dans un instant.", "Le délai de lecture est dépassé. Réessayez dans un instant."),
    "ar": ("النص المكتوب: ", "أستطيع قراءة جزء من النص: ", "لم أجد نصاً مقروءاً.",
           "قراءة النص غير متاحة مؤقتاً. حاول مجدداً بعد قليل.", "انتهت مهلة القراءة. حاول مجدداً بعد قليل."),
}
TIPS = {
    "too_dark": ("More light is needed.", "Il faut plus de lumière.", "تحتاج إلى إضاءة أقوى."),
    "too_blurry": ("Hold the camera steady and let it focus.", "Stabilisez la caméra et laissez-la faire la mise au point.", "ثبّت الكاميرا وانتظر ضبط التركيز."),
    "ocr_possible_crop": ("Part of the text may be outside the image. Center it in the frame.", "Une partie du texte peut être hors champ. Centrez-le.", "قد يكون جزء من النص خارج الصورة. ضعه في وسط الإطار."),
    "ocr_text_small": ("Move the camera closer while keeping the text in view.", "Rapprochez la caméra en gardant le texte dans le cadre.", "قرّب الكاميرا مع إبقاء النص داخل الإطار."),
    "ocr_low_contrast": ("Try more even light and avoid glare.", "Essayez un éclairage uniforme et évitez les reflets.", "جرّب إضاءة متساوية وتجنّب الانعكاسات."),
}
READABILITY = {
    "en": ("I can read the text in this view now.", "Some words may be inaccurate: ",
           "I can see text, but I can’t read it clearly.", "Keep the text in the frame, let the camera focus, and try again."),
    "fr": ("Je peux maintenant lire le texte dans cette vue.", "Certains mots peuvent être inexacts : ",
           "Je vois du texte, mais je ne peux pas le lire clairement.", "Gardez le texte dans le cadre, laissez la caméra faire la mise au point et réessayez."),
    "ar": ("أستطيع الآن قراءة النص في هذه الصورة.", "قد تكون بعض الكلمات غير دقيقة: ",
           "أرى نصاً، لكنني لا أستطيع قراءته بوضوح.", "أبقِ النص في الإطار وانتظر ضبط التركيز ثم حاول مجدداً."),
}


async def answer_read_request(session_id, session, language):
    from app.services.streaming.session import streams

    markers = ["explicit_ocr", "task_handles_feedback"]
    snapshot = streams.fresh_snapshot(session_id)
    if snapshot is None or session.status != "active" or not session.consent:
        return STALE[language], True, [], [*markers, "current_view_unavailable"]
    read, partial, empty, unavailable, timeout = COPY[language]
    try:
        result = await ingest_bytes(snapshot[0], session_id, captured_at=snapshot[1], force=True,
                                    text_only=True, emit_alerts=False)
    except BackendError as exc:
        return unavailable, True, [], [*markers, exc.code]
    frame = result.frame
    if frame is None or PRIVACY_VERSION not in frame.enhancements:
        return unavailable, True, [], [*markers, "evidence_privacy_unverified"]
    warnings = [*markers, *frame.processing_warnings]
    evidence = [str(frame.id)]
    text = frame.ocr_text.strip()
    if "ocr_timeout" in warnings:
        return timeout, True, evidence, warnings
    if {"ocr_busy", "ocr_unavailable"}.intersection(warnings):
        return unavailable, True, evidence, warnings
    recovery, uncertain_words, unreadable, generic_tip = READABILITY[language]
    incomplete = bool(INCOMPLETE_TEXT.intersection(warnings))
    main_issue = reading_issue(warnings)
    if text:
        if "ocr_readability_improved" in warnings:
            return recovery + "\n\n" + text, False, evidence, warnings
        prefix = (partial if {"ocr_partial", "ocr_possible_crop"}.intersection(warnings)
                  else uncertain_words if incomplete else read)
        answer = prefix + text
    else:
        answer = unreadable if {"ocr_unreadable", "ocr_possible_crop", "ocr_text_small"}.intersection(warnings) else empty
    if (not text or incomplete) and "ocr_feedback_repeat" not in warnings:
        specific = TIPS.get(main_issue)
        answer += "\n\n" + (specific[("en", "fr", "ar").index(language)] if specific else generic_tip)
        warnings.append("ocr_feedback_tip")
    return answer, not text or incomplete, evidence, warnings
