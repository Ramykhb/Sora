from datetime import timedelta
from uuid import UUID

import asyncio
import pytest

from app.core.config import settings
from app.core.errors import BackendError
from app.db.models import CaptureSession, Frame
from app.db.models.detection_watch import DetectionWatch, WatchNotice
from app.db.models.frame import now
from app.services.ai import history
from app.services.ai.live_answer import is_overview
from app.services.ai.models import models
from app.services.ai.retrieval import resolve_scope
from app.services.watch_intent import parse_watch
from app.services.frames.paddle_client import PaddleOCRClient
from test_api import create, upload


@pytest.mark.parametrize("question", [
    "What objects can you detect?", "What object the camera detect?", "What objects do you see?",
    "Quels objets la caméra détecte ?", "ما الأجسام التي تكتشفها الكاميرا؟",
])
def test_natural_current_object_overview(question):
    assert is_overview(question) and resolve_scope(question, "auto") == "recent"


@pytest.mark.parametrize("question", [
    "What did you see earlier?", "What objects did you detect earlier?", "What did you detect before?",
    "When did you last see a bottle?", "Where was my bottle earlier?",
    "At which time did you see the keyboard light on?", "Quand as-tu vu la bouteille ?", "امتى شفت القنينة؟",
])
def test_natural_past_questions_use_memory(question):
    assert resolve_scope(question, "auto") == "memory"
    assert not is_overview(question)


def test_historical_answers_use_only_grounded_metadata(client, monkeypatch):
    api, factory = client
    session = create(api)
    old = upload(api, session)
    stamp = now().replace(microsecond=0) - timedelta(minutes=2)
    unrelated = create(api)
    other = upload(api, unrelated)

    async def seed():
        async with factory() as db:
            frame, outside = await db.get(Frame, UUID(old["id"])), await db.get(Frame, UUID(other["id"]))
            frame.captured_at = stamp
            frame.detected_objects = [{"label": "bottle", "confidence": .94}]
            frame.search_text = "bottle EXIT"
            outside.detected_objects = [{"label": "laptop", "confidence": .91}]
            outside.search_text = "laptop"
            await db.commit()

    asyncio.run(seed())

    async def unexpected(*args, **kwargs):
        pytest.fail("This historical question should use retained metadata")

    monkeypatch.setattr(models, "embed", unexpected)
    monkeypatch.setattr(models, "chat", unexpected)
    path = f"/api/v1/sessions/{session}/questions"
    for prompt, detail in [
        ("What did you see earlier?", "bottle"),
        ("What objects did you detect earlier?", "bottle"),
        ("What did you detect before?", "bottle"),
        ("Did I see a bottle earlier?", "bottle"),
        ("What did I see two minutes ago?", "bottle"),
        ("What did the sign say earlier?", "EXIT"),
        ("Where was my bottle earlier?", "bottle"),
        ("When did you last see a bottle?", history.stamp(stamp, "Asia/Beirut")),
    ]:
        reply = api.post(path, json={"question": prompt, "timezone": "Asia/Beirut"}).json()
        assert detail in reply["answer"], reply
        assert reply["evidence_frame_ids"] == [old["id"]]
        assert "metadata_history" in reply["processing_warnings"]
    missing = api.post(path, json={"question": "When did you last see a laptop?"}).json()
    assert missing["uncertain"] and missing["evidence_frame_ids"] == []
    assert "no_relevant_evidence" in missing["processing_warnings"]
    recent = api.post(path, json={"question": "What did you see earlier?", "scope": "recent"}).json()
    assert recent["evidence_frame_ids"] == []
    assert "historical_evidence" in recent["processing_warnings"]


def test_historical_retrieval_timeout_returns_a_persisted_answer(client, monkeypatch):
    api, _ = client
    sid = create(api)
    monkeypatch.setattr(settings, "historical_answer_timeout_seconds", .1)

    async def slow(*args, **kwargs):
        await asyncio.sleep(10)

    monkeypatch.setattr(history, "retrieve_frames", slow)
    path = f"/api/v1/sessions/{sid}/questions"
    body = api.post(path, json={"question": "What objects did you detect earlier?"}).json()
    assert body["uncertain"] and "historical_answer_timeout" in body["processing_warnings"]
    assert body["latency_ms"] < 2000
    assert api.get(path).json()[0]["id"] == body["id"]


def test_past_watch_uses_confirmed_observation_time(client):
    api, factory = client
    sid = create(api)
    matched = parse_watch("Tell me when the keyboard lights turn on")
    observed = now().replace(microsecond=0) - timedelta(minutes=3)

    async def seed():
        async with factory() as db:
            session = await db.get(CaptureSession, UUID(sid))
            watch = DetectionWatch(owner_id=session.owner_id, target=matched.target, mode="condition",
                                   target_key="presentation", details={"conditions": list(matched.conditions)})
            db.add(watch)
            await db.flush()
            db.add(WatchNotice(owner_id=session.owner_id, watch_id=watch.id, target=watch.target,
                               code="condition", language="en", message="Confirmed", observed_at=observed))
            await db.commit()

    asyncio.run(seed())
    path = f"/api/v1/sessions/{sid}/questions"
    result = api.post(path, json={"question": "When did you see the keyboard lights turn on?", "timezone": "Asia/Beirut"}).json()
    assert history.stamp(observed, "Asia/Beirut") in result["answer"], result
    assert result["processing_warnings"] == ["watch_history"]
    singular = api.post(path, json={"question": "At which time did you see the keyboard light on?", "timezone": "Asia/Beirut"}).json()
    assert history.stamp(observed, "Asia/Beirut") in singular["answer"], singular
    different = api.post(path, json={"question": "When did you see the keyboard lights turn off?"}).json()
    assert different["uncertain"] and "no_relevant_evidence" in different["processing_warnings"]


def test_background_ocr_skips_a_busy_worker():
    paddle = PaddleOCRClient()
    with paddle.lock, pytest.raises(BackendError) as error:
        paddle.recognize(None, "eng", wait=False)
    assert error.value.code == "ocr_busy"


def test_detailed_history_timeout_returns_available_metadata(client, monkeypatch):
    api, _ = client
    sid = create(api)
    saved = upload(api, sid)
    monkeypatch.setattr(settings, "historical_answer_timeout_seconds", 1)

    async def slow(*args, **kwargs):
        await asyncio.sleep(30)

    monkeypatch.setattr(models, "chat", slow)
    result = api.post(f"/api/v1/sessions/{sid}/questions", json={"question": "What color was the chair earlier?"}).json()
    assert result["uncertain"] and "historical_model_timeout" in result["processing_warnings"]
    assert result["evidence_frame_ids"] == [saved["id"]]
    assert "chair" in result["answer"] and "Detailed analysis" in result["answer"]
