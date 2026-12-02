from datetime import timedelta
from io import BytesIO
from uuid import UUID

import numpy as np
from PIL import Image
import pytest

from app.core.errors import BackendError
from app.db.models.frame import now
from app.services.ai.models import models
from app.services.frames import ingestion, ocr
from app.services.frames.ocr_result import OCRResult, text_geometry
from app.services.frames.paddle_worker import PaddleEngine
from app.services.streaming.session import LiveState, streams
from test_api import create, image_bytes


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
    assert text_geometry([(-20, 30, 100, 49), (float("nan"), 1, 25, 30), (30, 40, 10, 50)], 500, 500) == []


def test_unreliable_regions_do_not_trigger_crop_or_movement_advice():
    data = words(["EXIT", "junk"], [96, 42], [(30, 30, 80, 22), (0, 90, 42, 12)])
    assert ocr._reading_warnings(data, 200, 200, "EXIT") == []
    single_weak = words(["junk"], [42], [(0, 90, 42, 12)])
    assert ocr._reading_warnings(single_weak, 200, 200, "") == ["ocr_no_text"]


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
    monkeypatch.setattr(ingestion, "analyze_image", lambda *a, **k: pytest.fail("Read Text used object detection"))
    monkeypatch.setattr(models, "describe", lambda *a, **k: pytest.fail("Read Text requested a scene model"))

    def read(prepared, language, *, feedback):
        assert feedback
        if kind in ("unavailable", "timeout"):
            raise BackendError("OCR could not finish", 503, code)
        return OCRResult("", 0, ["ocr_unreadable"])

    monkeypatch.setattr(ingestion, "read_text", read)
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
    monkeypatch.setattr(ingestion, "read_text", lambda *a, **k: OCRResult("OUVERT", 90))
    data = BytesIO()
    Image.new("RGB", (128, 128), (20, 20, 20)).save(data, format="PNG")
    response = api.post(f"/api/v1/sessions/{sid}/frames", data={"force": "true", "ocr_feedback": "true"},
                        files={"image": ("reading.png", data.getvalue(), "image/png")})
    frame = response.json()["frame"]
    assert frame["ocr_text"] == "OUVERT"
    assert {"ocr_unreadable", "too_dark"}.isdisjoint(frame["processing_warnings"])


def test_live_ocr_deduplicates_tips_and_announces_reliable_fresh_recovery(client, monkeypatch):
    api, _ = client
    sid = UUID(create(api))
    initial = now() - timedelta(seconds=1)
    state = streams.states[sid] = LiveState("ocr-feedback", latest_at=initial, latest=image_bytes())
    readings = iter([
        OCRResult("", 0, ["ocr_unreadable", "ocr_text_small"]),
        OCRResult("", 0, ["ocr_unreadable", "ocr_text_small"]),
        OCRResult("EX1T", 68), OCRResult("EXIT", 94),
        OCRResult("EXIT", 94), OCRResult("EXIT", 94),
    ])
    monkeypatch.setattr(ingestion, "read_text", lambda *a, **k: next(readings))
    path = f"/api/v1/sessions/{sid}/questions"

    def read(fresh=False):
        if fresh:
            state.latest_at = now()
        response = api.post(path, json={"question": "Read this label"})
        response.raise_for_status()
        return response.json()

    try:
        first = read()
        assert "Move the camera closer" in first["answer"] and "task_handles_feedback" in first["processing_warnings"]
        repeat = read()
        assert "Move the camera closer" not in repeat["answer"] and "ocr_feedback_repeat" in repeat["processing_warnings"]
        weak = read(fresh=True)
        assert weak["uncertain"] and "Some words may be inaccurate" in weak["answer"]
        same_view = read()
        assert "ocr_readability_improved" not in same_view["processing_warnings"]
        recovered = read(fresh=True)
        assert not recovered["uncertain"] and recovered["answer"] == "I can read the text in this view now.\n\nEXIT"
        assert "ocr_readability_improved" in recovered["processing_warnings"]
        assert "ocr_readability_improved" not in read(fresh=True)["processing_warnings"]
    finally:
        streams.states.pop(sid, None)


def test_only_timestamped_camera_recaptures_can_confirm_improvement(client, monkeypatch):
    api, _ = client
    sid = create(api)
    monkeypatch.setattr(models, "embed", lambda *a, **k: pytest.fail("OCR requested an embedding"))
    readings = iter([OCRResult("", 0, ["ocr_unreadable", "ocr_possible_crop"]),
                     OCRResult("ENTRÉE", 94), OCRResult("ENTRÉE", 94)])
    monkeypatch.setattr(ingestion, "read_text", lambda *a, **k: next(readings))

    def upload(camera=False):
        data = {"force": "true", "ocr_feedback": "true"}
        if camera:
            data["captured_at"] = now().isoformat()
        response = api.post(f"/api/v1/sessions/{sid}/frames", data=data,
                            files={"image": ("reading.png", image_bytes(), "image/png")})
        response.raise_for_status()
        return response.json()["frame"]

    assert "ocr_possible_crop" in upload(camera=True)["processing_warnings"]
    assert "ocr_readability_improved" not in upload()["processing_warnings"]
    assert "ocr_readability_improved" in upload(camera=True)["processing_warnings"]


def test_saved_and_live_unavailability_have_distinct_codes(client):
    api, _ = client
    sid = create(api)
    path = f"/api/v1/sessions/{sid}/questions"
    saved = api.post(path, json={"scope": "memory", "question": "What was on the sign?"}).json()
    live = api.post(path, json={"scope": "recent", "question": "Describe the current scene."}).json()
    assert "historical_evidence" in saved["processing_warnings"]
    assert "current_view_unavailable" not in saved["processing_warnings"]
    assert "current_view_unavailable" in live["processing_warnings"]
