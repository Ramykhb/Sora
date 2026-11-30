from app.core.config import settings
from app.services.frames.processing import PreparedImage


def rejection_reason(image: PreparedImage, previous_hash: str | None, force: bool = False):
    if force:
        return None
    if image.brightness < settings.min_brightness:
        return "too_dark"
    if image.sharpness < settings.min_sharpness:
        return "too_blurry"
    if (
        previous_hash
        and (int(previous_hash, 16) ^ int(image.perceptual_hash, 16)).bit_count()
        <= settings.duplicate_hash_distance
    ):
        return "duplicate"
    return None


def reading_quality(image: PreparedImage):
    """Current OCR quality problem, using measurements already made before enhancement."""
    quality = image.quality
    if quality is None:
        return None
    if quality.brightness < 48 and quality.shadow_fraction >= .65:
        return "too_dark"
    if quality.sharpness < max(30, settings.min_sharpness) and quality.contrast >= 16:
        return "too_blurry"
    if quality.contrast < 14 and quality.brightness >= 48 and quality.highlight_fraction < .8:
        return "ocr_low_contrast"
    return None
