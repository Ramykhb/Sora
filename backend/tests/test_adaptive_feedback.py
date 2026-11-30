from io import BytesIO

import numpy as np
from PIL import Image
import pytest

from app.core.errors import BackendError
from app.services.frames import ingestion, ocr, processing
from app.services.frames.ocr_result import OCRResult, text_geometry
from app.services.frames.paddle_worker import PaddleEngine
from test_api import create


def words(values, scores, boxes):
    return {
        "text": values, "conf": scores,
        "block_num": [1] * len(values), "par_num": [1] * len(values), "line_num": [1] * len(values),
        **dict(zip(("left", "top", "width", "height"), zip(*boxes))),
    }


def test_geometry_qualifies_edges_and_checks_largest_text():
    assert text_geometry([(1, 30, 100, 49)], 500, 500) == ["ocr_possible_crop"]
    assert text_geometry([(40, 30, 100, 36)], 500, 500) == ["ocr_text_small"]
    assert text_geometry([(40, 30, 100, 36), (40, 70, 130, 100)], 500, 500) == []


def test_paddle_uses_existing_regions_to_report_unreadable_text():
    image = np.zeros((200, 200, 3), np.uint8)
    edge = np.array([(0, 20), (110, 20), (110, 45), (0, 45)])
    assert PaddleEngine.result("", 0, False, [None], [edge], image, False) == ("", 0, False)
    assert PaddleEngine.result("", 0, False, [None], [edge], image, True) == (
        "", 0, False, ["ocr_unreadable", "ocr_possible_crop"],
    )


def test_ocr_returns_readable_portion_and_qualified_framing(monkeypatch):
    data = words(["EXIT", "unread", "words"], [96, 46, 47], [(1, 30, 55, 22), (90, 30, 55, 22), (154, 30, 70, 22)])
    monkeypatch.setattr(ocr.pytesseract, "image_to_data", lambda *args, **kwargs: data)
    result = ocr.recognize_text(np.zeros((200, 200, 3), np.uint8), "eng", feedback=True)
    assert result[0] == "EXIT"
    assert result.warnings == ("ocr_partial", "ocr_possible_crop")


def test_recognition_timeout_is_distinct_and_preserves_completed_pass(monkeypatch):
    passes = []

    def recognize(*args, **kwargs):
        if passes:
            raise RuntimeError("Tesseract process timeout")
        passes.append(True)
        return words(["EXIT"], [94], [(26, 40, 80, 25)])

    monkeypatch.setattr(ocr.pytesseract, "image_to_data", recognize)
    image = np.zeros((200, 200, 3), np.uint8)
    result = ocr.recognize_text(image, "eng", feedback=True)
    assert result[0] == "EXIT" and "ocr_partial" in result.warnings
    with pytest.raises(BackendError) as failure:
        ocr.recognize_text(image, "eng", feedback=True)
    assert failure.value.code == "ocr_timeout"


@pytest.mark.parametrize("kind,code", [("dark", "too_dark"), ("blur", "too_blurry"),
                                       ("unavailable", "ocr_unavailable"), ("timeout", "ocr_timeout")])
def test_read_text_upload_wires_quality_and_failure_codes(client, monkeypatch, kind, code):
    api, _ = client
    sid = create(api)
    monkeypatch.setattr(ingestion, "analyze_image", processing.analyze_image)
    monkeypatch.setattr(processing, "detect_objects", lambda image: [])

    def read(prepared, language, *, feedback):
        assert feedback
        if kind in ("unavailable", "timeout"):
            raise BackendError("OCR could not finish", 503, code)
        return OCRResult("", 0, ["ocr_unreadable"])

    monkeypatch.setattr(processing, "read_text", read)
    image = np.full((128, 128, 3), 18, np.uint8)
    if kind == "blur":
        image[:] = np.linspace(80, 180, 128, dtype=np.uint8)[None, :, None]
    data = BytesIO()
    Image.fromarray(image).save(data, format="PNG")
    response = api.post(f"/api/v1/sessions/{sid}/frames", data={"force": "true", "ocr_feedback": "true"},
                        files={"image": ("reading.png", data.getvalue(), "image/png")})
    assert response.status_code == 200, response.text
    frame = response.json()["frame"]
    assert frame["ocr_text"] == ""
    assert code in frame["processing_warnings"]
    if kind in ("unavailable", "timeout"):
        assert "ocr_no_text" not in frame["processing_warnings"]


def test_successful_reading_on_dim_photo_keeps_text_without_extra_ocr_warning(client, monkeypatch):
    api, _ = client
    sid = create(api)
    monkeypatch.setattr(ingestion, "analyze_image",
                        lambda image, lang, *, feedback: processing.Analysis("OUVERT", 90, []))
    data = BytesIO()
    Image.new("RGB", (128, 128), (20, 20, 20)).save(data, format="PNG")
    response = api.post(f"/api/v1/sessions/{sid}/frames", data={"force": "true", "ocr_feedback": "true"},
                        files={"image": ("reading.png", data.getvalue(), "image/png")})
    frame = response.json()["frame"]
    assert frame["ocr_text"] == "OUVERT"
    assert "ocr_unreadable" not in frame["processing_warnings"]


def test_saved_and_live_unavailability_have_distinct_codes(client):
    api, _ = client
    sid = create(api)
    path = f"/api/v1/sessions/{sid}/questions"
    saved = api.post(path, json={"scope": "memory", "question": "What was on the sign?"}).json()
    live = api.post(path, json={"scope": "recent", "question": "Describe the current scene."}).json()
    assert "historical_evidence" in saved["processing_warnings"]
    assert "current_view_unavailable" not in saved["processing_warnings"]
    assert "current_view_unavailable" in live["processing_warnings"]
