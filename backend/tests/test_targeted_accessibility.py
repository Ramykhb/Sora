import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from time import monotonic, sleep
from uuid import UUID

import pytest

from app.core.config import settings
from app.core.errors import BackendError
from app.db.models import QuestionAnswer
from app.db.models.frame import now
from app.services.ai import gemini
from app.services.ai.models import models
from app.services.events import events
from app.services.frames import ingestion, ocr, paddle_client
from app.services.frames.ocr_admission import OCRAdmission
from app.services.frames.ocr_result import OCRResult
from app.services.frames.privacy import PRIVACY_VERSION
from app.services.streaming.session import LiveState, streams
from test_api import create, image_bytes
from test_detection_memory import account, headers


@pytest.mark.parametrize("question,language", [
    ("Read this text", "en"), ("Read this label", "en"), ("What is written on the label?", "en"),
    ("What does the screen say?", "en"), ("What does the screen says?", "en"),
    ("Qu’est-ce qui est écrit sur l’étiquette ?", "fr"), ("شو مكتوب ع الشاشة؟", "ar"),
])
def test_explicit_ocr_reads_fresh_redacted_text_before_models(client, monkeypatch, question, language):
    api, _ = client
    sid = UUID(create(api))
    captured = now()
    streams.states[sid] = LiveState("ocr-test", latest_at=captured, latest=image_bytes())

    def blocked(*args, **kwargs):
        pytest.fail("Explicit OCR attempted visual inference")

    def read(prepared, _, *, feedback):
        assert feedback and PRIVACY_VERSION in prepared.enhancements
        return OCRResult("EXIT\n123", 96, ["ocr_partial", "ocr_possible_crop"])

    monkeypatch.setattr(ingestion, "read_text", read)
    monkeypatch.setattr(ingestion, "analyze_image", blocked)
    monkeypatch.setattr(gemini, "configured", lambda: True)
    monkeypatch.setattr(gemini, "ask_image", blocked)
    monkeypatch.setattr(models, "chat", blocked)
    monkeypatch.setattr(models, "describe", blocked)
    try:
        path = f"/api/v1/sessions/{sid}"
        answer = api.post(path + "/questions", json={"question": question, "language": language})
        answer.raise_for_status()
        reply = answer.json()
        assert "EXIT\n123" in reply["answer"] and reply["uncertain"]
        assert {"explicit_ocr", "ocr_partial", "ocr_possible_crop"} <= set(reply["processing_warnings"])
        evidence = api.get(path + "/frames").json()[0]
        assert reply["evidence_frame_ids"] == [evidence["id"]]
        assert PRIVACY_VERSION in evidence["enhancements"] and evidence["enrichment_status"] == "skipped"
        assert api.get(path + "/questions").json()[0]["id"] == reply["id"]
    finally:
        streams.states.pop(sid, None)


def test_explicit_ocr_bypasses_background_ingestion_and_distinguishes_failure(client, monkeypatch):
    api, _ = client
    sid = UUID(create(api))
    streams.states[sid] = LiveState("ocr-test", latest_at=now(), latest=image_bytes())
    path = f"/api/v1/sessions/{sid}/questions"
    lock = ingestion.session_lock(sid)
    api.portal.call(lock.acquire)
    try:
        def fail(*args, **kwargs):
            raise BackendError("Worker offline", 503, "ocr_unavailable")

        monkeypatch.setattr(ingestion, "read_text", fail)
        answer = api.post(path, json={"question": "Read this text"}).json()
        assert "temporarily unavailable" in answer["answer"] and "ocr_unavailable" in answer["processing_warnings"]
        monkeypatch.setattr(ingestion, "read_text", lambda *a, **k: OCRResult("", 0, ["ocr_unreadable", "ocr_text_small"]))
        answer = api.post(path, json={"question": "Read this text"}).json()
        assert answer["answer"].startswith("I can see text, but I can’t read it clearly.") and "Move the camera closer" in answer["answer"]
        streams.states[sid].latest_at = now() - timedelta(minutes=1)
        answer = api.post(path, json={"question": "Read this text"}).json()
        assert not answer["evidence_frame_ids"] and "current_view_unavailable" in answer["processing_warnings"]
    finally:
        api.portal.call(lock.release)
        streams.states.pop(sid, None)


def test_routine_ocr_cannot_overtake_a_queued_reader():
    admission = OCRAdmission()

    def explicit():
        with admission.slot(1, explicit=True):
            return True

    with ThreadPoolExecutor(1) as worker:
        with admission.lock:
            pending = worker.submit(explicit)
            deadline = monotonic() + .5
            while not admission._readers and monotonic() < deadline:
                sleep(.005)
            assert admission._readers
            started = monotonic()
            with pytest.raises(BackendError, match="OCR is busy"):
                with admission.slot(1):
                    pytest.fail("Routine worker overtook the explicit reader")
            assert monotonic() - started < .5
        assert pending.result(1)


def test_explicit_ocr_fallback_is_local_bounded_and_keeps_partial_text(monkeypatch):
    monkeypatch.setattr(settings, "ocr_engine", "paddleocr")

    def busy(*args, **kwargs):
        raise BackendError("Workers busy", 503, "ocr_busy")

    def fallback(frame, language, *, feedback, timeout):
        assert frame == "sanitized image" and language == "eng+fra+ara" and feedback and timeout == 1.5
        return OCRResult("PART", 90, ["ocr_partial"])

    monkeypatch.setattr(paddle_client.paddle_ocr, "recognize", busy)
    monkeypatch.setattr(ocr, "recognize_tesseract", fallback)
    result = ocr.recognize_text("sanitized image", "eng+fra+ara", feedback=True)
    assert result == ("PART", 90) and result.warnings == ("ocr_partial", "ocr_local_fallback")


def test_conversation_recall_uses_previous_retained_turns_with_bounds_and_ownership(client, monkeypatch):
    api, factory = client
    sid, other_sid = UUID(create(api)), UUID(create(api))
    at = now()

    async def seed():
        async with factory() as db:
            for session, seconds, question, answer, valid in [
                (sid, 120, "Where is the bottle?", "A blue bottle was in view.", True),
                (sid, 160, "Is the bottle tall?", "I could not tell its height.", True),
                (sid, 10, "What is on the label?", "The label said LEMON.", True),
                (sid, 5, "Expired question", "Expired reply", False),
                (other_sid, 1, "Other question", "Other reply", True),
            ]:
                db.add(QuestionAnswer(session_id=session, question=question, answer=answer, language="en",
                                      created_at=at - timedelta(seconds=seconds),
                                      expires_at=at + timedelta(hours=1 if valid else -1)))
            await db.commit()

    asyncio.run(seed())
    monkeypatch.setattr(gemini, "ask_image", lambda *a, **k: pytest.fail("Recall invoked cloud inference"))
    monkeypatch.setattr(models, "embed", lambda *a, **k: pytest.fail("Recall invoked embeddings"))
    monkeypatch.setattr(models, "chat", lambda *a, **k: pytest.fail("Recall invoked visual inference"))
    path = f"/api/v1/sessions/{sid}/questions"

    def ask(question, **options):
        reply = api.post(path, json={"question": question, **options})
        reply.raise_for_status()
        answer = reply.json()
        assert answer["source"] == "recall" and answer["evidence_frame_ids"] == []
        return answer["answer"]

    assert ask("What did you say earlier?") == "I answered: The label said LEMON."
    assert ask("What was my last question?") == "You asked: What is on the label?"
    assert "A blue bottle was in view" in ask("What did you say two minutes ago?", timezone="Asia/Beirut")
    assert ask("What did you tell me about the bottle earlier?").endswith("A blue bottle was in view.")
    assert ask("What did you tell me about the bottle two minutes ago?").endswith("A blue bottle was in view.")
    assert ask("Repeat your last answer", scope="recent") == "I answered: The label said LEMON."
    assert ask("Qu’est-ce que je t’ai demandé avant ?", language="fr").startswith("Vous avez demandé")
    assert ask("شو قلت قبل شوي؟", language="ar").startswith("كان جوابي")
    assert "couldn’t find" in ask("What did you say two hours ago?")
    outsider = headers(account(api, "recall-outsider@example.com"))
    assert api.post(path, json={"question": "What did you say earlier?"}, headers=outsider).status_code == 404


def test_presence_watch_uses_local_camera_with_obstacles_off(client, monkeypatch):
    api, _ = client
    sid = UUID(api.post("/api/v1/sessions", json={
        "consent": True, "alerts_enabled": False, "watches_enabled": True,
    }).json()["id"])
    at = now()
    state = streams.states[sid] = LiveState("local-watch", latest_at=at, latest=image_bytes())
    state.observation_content = state.latest
    state.observation = {"captured_at": at.isoformat(), "expires_at": (at + timedelta(seconds=10)).isoformat(),
                         "detected_objects": [{"label": "bottle", "confidence": .95}]}
    monkeypatch.setattr(gemini, "ask_obstacles", lambda *a, **k: pytest.fail("Local Watch used the cloud"))

    async def check():
        async with events.subscribe(sid) as queue:
            await streams.check_obstacles(sid, state)
            assert queue.get_nowait()["label"] == "remembered_detection"
            await streams.check_obstacles(sid, state)
            assert queue.empty()

    try:
        answer = api.post(f"/api/v1/sessions/{sid}/questions", json={"question": "Alert me when you detect a bottle"}).json()
        assert "alert you" in answer["answer"]
        api.portal.call(check)
        notices = api.get("/api/v1/detection-watches/notices").json()
        assert len(notices) == 1 and notices[0]["code"] == "found"
    finally:
        streams.states.pop(sid, None)
