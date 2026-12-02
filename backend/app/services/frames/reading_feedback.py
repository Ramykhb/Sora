"""Classify explicit OCR attempts using retained, privacy-processed evidence."""
from datetime import timedelta, timezone

from sqlalchemy import Text, select

from app.core.config import settings
from app.db.models import Frame
from app.db.models.frame import now
from app.services.frames.selection import reading_quality

OCR_FAILURES = {"ocr_busy", "ocr_unavailable", "ocr_timeout"}
INCOMPLETE_TEXT = {"ocr_partial", "ocr_possible_crop", "ocr_low_confidence", "ocr_unreadable"}
WEAK_READING = INCOMPLETE_TEXT | {"ocr_no_text"}
TIP_CODES = ("too_dark", "too_blurry", "ocr_possible_crop", "ocr_text_small", "ocr_low_contrast")


def assess_reading(image, analysis, warnings):
    if OCR_FAILURES.intersection(warnings):
        return
    has_text = bool(analysis.ocr_text.strip())
    if has_text and not max(75, settings.ocr_min_word_confidence) <= analysis.ocr_confidence <= 100:
        warnings.append("ocr_low_confidence")
    if not has_text and not {"ocr_no_text", "ocr_unreadable"}.intersection(warnings):
        warnings.append("ocr_no_text")
    if not has_text or INCOMPLETE_TEXT.intersection(warnings):
        issue = reading_quality(image)
        if issue:
            warnings.append(issue)


def reading_issue(warnings):
    if OCR_FAILURES.intersection(warnings):
        return None
    return next((code for code in (*TIP_CODES, "ocr_partial", "ocr_low_confidence", "ocr_unreadable", "ocr_no_text")
                 if code in warnings), None)


async def compare_reading(db, frame, marker):
    """Compare only recent explicit attempts in the same session and capture mode."""
    warnings = frame.processing_warnings
    issue = reading_issue(warnings)
    if OCR_FAILURES.intersection(warnings):
        return
    timestamp = frame.captured_at
    rows = await db.execute(
        select(Frame.captured_at, Frame.processing_warnings).where(
            Frame.session_id == frame.session_id, Frame.expires_at > now(),
            Frame.captured_at >= timestamp - timedelta(seconds=60), Frame.captured_at <= timestamp,
            Frame.processing_warnings.cast(Text).contains(f'"{marker}"', autoescape=True),
        ).order_by(Frame.captured_at.desc()).limit(30)
    )
    first = True
    for captured, previous in rows:
        if "ocr_feedback_same_view" in previous or OCR_FAILURES.intersection(previous):
            continue
        previous_issue = reading_issue(previous)
        if first:
            first = False
            if (captured if captured.tzinfo else captured.replace(tzinfo=timezone.utc)) == timestamp:
                warnings.append("ocr_feedback_same_view")
            elif WEAK_READING.intersection(previous) and not issue and frame.ocr_text.strip():
                warnings.append("ocr_readability_improved")
        if issue and issue == previous_issue:
            warnings.append("ocr_feedback_repeat")
            break
        if not issue or not WEAK_READING.intersection(previous):
            break
