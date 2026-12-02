from math import isfinite


class OCRResult(tuple):
    """Keep the existing (text, confidence) interface with explicit result warnings."""
    def __new__(cls, text, confidence, warnings=()):
        result = super().__new__(cls, (text, confidence))
        result.warnings = tuple(warnings)
        return result


def text_geometry(boxes, width, height):
    """Assess already detected text regions. Coordinates are in image pixels."""
    if min(width, height) <= 0:
        return []
    boxes = [(x1, y1, x2, y2) for x1, y1, x2, y2 in boxes
             if all(isfinite(value) for value in (x1, y1, x2, y2))
             and 0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height]
    if not boxes:
        return []
    edge = min(width, height) * .012
    if any(x1 <= edge or y1 <= edge or x2 >= width - edge or y2 >= height - edge
           for x1, y1, x2, y2 in boxes):
        return ["ocr_possible_crop"]
    if max(min(x2 - x1, y2 - y1) for x1, y1, x2, y2 in boxes) < max(10, min(width, height) * .018):
        return ["ocr_text_small"]
    return []
