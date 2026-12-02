"""Bounded camera-text OCR using only the already face-redacted image."""
from time import perf_counter
import unicodedata

import cv2
import numpy as np
import pytesseract

from app.core.config import settings
from app.core.errors import BackendError
from app.services.frames.ocr_result import OCRResult, text_geometry
from app.services.frames.ocr_admission import OCRAdmission

_tesseract = OCRAdmission()


def transcription(data):
    """Keep credible words and line order; never turn every texture into text."""
    lines, scores = [], []
    previous = None
    quality = 0.0
    for index, (raw, confidence) in enumerate(zip(data["text"], data["conf"])):
        word = raw.strip()
        confidence = float(confidence)
        letters = sum(char.isalnum() for char in word)
        if not letters or confidence < settings.ocr_min_word_confidence:
            continue
        # Camera keyboards/background textures often produce isolated glyphs.
        if letters == 1 and confidence < 85:
            continue
        word = "".join(char for char in word if unicodedata.category(char) != "Cf")
        line = tuple(data[key][index] for key in ("block_num", "par_num", "line_num"))
        if line != previous:
            lines.append([])
        lines[-1].append(word)
        previous = line
        scores.append((confidence, letters))
        quality += letters * (confidence / 100) ** 2
    weight = sum(length for _, length in scores)
    mean = sum(confidence * length for confidence, length in scores) / max(weight, 1)
    text = "\n".join(" ".join(line) for line in lines)
    if weight < 2:
        return "", 0.0, 0.0
    return text, mean, quality


def ocr_image(image):
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    # Larger glyphs help screen/sign text. Cap work even for large uploads.
    scale = min(2.0, 2560 / max(gray.shape))
    if scale != 1:
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    return gray


def without_rules(gray):
    # Only remove long straight rules, on an OCR copy. Invert dark scenes first
    # so the same operation also works on light text from a dark-mode screen.
    _, ink = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY_INV | cv2.THRESH_OTSU)
    if np.mean(ink > 0) > 0.5:
        ink = cv2.bitwise_not(ink)
    height, width = gray.shape
    horizontal = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((1, max(80, width // 3)), np.uint8))
    vertical = cv2.morphologyEx(ink, cv2.MORPH_OPEN, np.ones((max(80, height // 3), 1), np.uint8))
    return cv2.bitwise_not(cv2.subtract(ink, cv2.bitwise_or(horizontal, vertical)))


def _reading_warnings(data, width, height, text):
    boxes = []
    weak_boxes = []
    for i, word in enumerate(data["text"]):
        confidence = float(data["conf"][i])
        if sum(char.isalnum() for char in word) < 2 or confidence < 35:
            continue
        if len(boxes) + len(weak_boxes) >= 64:
            break
        x, y, w, h = (int(data[k][i]) for k in ("left", "top", "width", "height"))
        if w > 0 and h > 0:
            target = boxes if confidence >= settings.ocr_min_word_confidence else weak_boxes
            target.append((x, y, x + w, y + h))
    if not text:
        # A solitary weak glyph can come from a shadow or background texture.
        evidence = boxes or (weak_boxes if len(weak_boxes) >= 2 else [])
        return ["ocr_unreadable", *text_geometry(evidence, width, height)] if evidence else ["ocr_no_text"]
    return [*(["ocr_partial"] if len(weak_boxes) >= max(2, len(boxes)) else []),
            *text_geometry(boxes, width, height)]


def recognize_tesseract(image, languages=None, *, feedback=False, timeout=None):
    started = perf_counter()
    gray = ocr_image(image)
    budget = settings.ocr_timeout_seconds if timeout is None else timeout
    best = ("", 0.0, 0.0)
    best_data = None
    timed_out = False
    try:
        # Sparse layout is suited to signs/screens; automatic page layout also
        # handles uploaded documents. Compare whole passes instead of combining
        # competing guesses. All passes share one wall-clock budget.
        for candidate, mode in ((gray, 11), (gray, 3), (None, 11)):
            remaining = budget - (perf_counter() - started)
            if remaining < 0.1:
                if feedback and not best[0]:
                    raise BackendError("OCR timed out", 503, "ocr_timeout")
                break
            if candidate is None:
                # A high-quality result needs no destructive threshold fallback.
                if best[1] >= 85 and best[2] >= 10:
                    break
                candidate = without_rules(gray)
            try:
                data = pytesseract.image_to_data(
                    candidate, lang=languages or settings.ocr_languages,
                    config=f"--oem 1 --psm {mode} -c user_defined_dpi=300",
                    output_type=pytesseract.Output.DICT, timeout=remaining,
                )
            except RuntimeError as exc:
                # An optional retry timing out must not discard a successful pass.
                timed_out = "timeout" in str(exc).lower()
                if best[0]:
                    break
                if timed_out:
                    raise BackendError("OCR timed out", 503, "ocr_timeout") from exc
                raise
            result = transcription(data)
            if result[2] > best[2] or (feedback and best_data is None):
                best = result
                if feedback:
                    best_data = data
    except (pytesseract.TesseractNotFoundError, pytesseract.TesseractError, RuntimeError) as exc:
        raise BackendError("OCR failed; check Tesseract and installed language data", 503,
                           "ocr_unavailable") from exc
    if not feedback:
        return best[0], best[1]
    warnings = _reading_warnings(best_data, gray.shape[1], gray.shape[0], best[0]) if best_data is not None else ["ocr_no_text"]
    if timed_out and "ocr_partial" not in warnings:
        warnings.append("ocr_partial")
    return OCRResult(best[0], best[1], warnings)


def recognize_text(image, languages=None, *, feedback=False, wait=True):
    if settings.ocr_engine == "tesseract":
        started = perf_counter()
        with _tesseract.slot(settings.ocr_timeout_seconds, wait=wait, explicit=feedback):
            remaining = settings.ocr_timeout_seconds - (perf_counter() - started)
            return recognize_tesseract(image, languages, feedback=feedback, timeout=remaining)
    from app.services.frames.paddle_client import paddle_ocr

    if feedback:
        try:
            return paddle_ocr.recognize(image, languages or settings.ocr_languages, feedback=True, wait=wait)
        except BackendError as paddle_error:
            if paddle_error.code not in ("ocr_busy", "ocr_timeout", "ocr_unavailable"):
                raise
            try:
                with _tesseract.slot(0, wait=False, explicit=True):
                    fallback = recognize_tesseract(image, languages, feedback=True, timeout=1.5)
            except BackendError:
                raise paddle_error from None
            if fallback[0]:
                return OCRResult(*fallback, [*fallback.warnings, "ocr_local_fallback"])
            return fallback
    if not wait:
        return paddle_ocr.recognize(image, languages or settings.ocr_languages, wait=False)
    return paddle_ocr.recognize(image, languages or settings.ocr_languages)
