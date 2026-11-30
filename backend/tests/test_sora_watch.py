import asyncio
from datetime import timedelta
from uuid import UUID

import cv2
import numpy as np
import pytest
from sqlalchemy import select, update

from app.db.models import DetectionWatch, WatchNotice
from app.db.models.frame import now
from app.services import watch
from app.services.ai import cloud_view, gemini
from app.services.streaming.session import LiveState, Streams
from app.services.watch_intent import parse_watch
from app.services.watch_motion import motion_frame, motion_observation
from test_api import image_bytes
from test_auth import account, headers
from test_detection_memory import ask, memory as memory  # noqa: F401


@pytest.mark.parametrize("phrase,mode,repeat,count", [
    ("Tell me when the washing machine shows END", "condition", False, 1),
    ("Watch the washing machine and tell me when it finishes or displays an error", "condition", False, 2),
    ("Tell me whenever the door opens", "condition", True, 1),
    ("Préviens-moi quand le voyant devient vert", "condition", False, 1),
    ("يا سورا خبرني لما الباب بيفتح", "condition", False, 1),
    ("Read the display every five minutes for the next hour", "report", True, 0),
    ("Lis l’écran toutes les cinq minutes", "report", True, 0),
    ("افحص الشاشة بعد خمس دقايق", "report", False, 0),
    ("Check the display every five minutes and tell me if it changes", "change", True, 0),
    ("Tell me if something moves in this area", "motion", False, 0),
])
def test_visual_intent_is_bounded_and_multilingual(phrase, mode, repeat, count):
    intent = parse_watch(phrase)
    assert (intent.action, intent.mode, intent.repeat, len(intent.conditions)) == ("create", mode, repeat, count)


@pytest.mark.parametrize("phrase", [
    'What does "tell me when the door opens" mean?',
    "Did she say stop all watches?",
    "Do not stop watching the door",
    "Is the display green?",
    "Tell me if the road is blocked",
    "Send a message to Marie",
    "Yes",
])
def test_narration_messages_and_confirmations_do_not_create_watches(phrase):
    assert parse_watch(phrase) is None


def test_safety_and_ambiguous_logic_request_clarification():
    assert parse_watch("Tell me when the baby is medically safe").action == "clarify"
    assert parse_watch("Tell me when the display shows END or ERROR and when it turns green").action == "clarify"
    assert parse_watch("Remind me to leave in five minutes") is None


def register(api, text):
    response = api.post("/api/v1/detection-watches/commands", json={"command": text})
    assert response.status_code == 200, response.text
    assert not response.json()["uncertain"], response.text
    return api.get("/api/v1/detection-watches").json()[0]


def test_management_and_pending_limits_are_account_scoped(memory):
    api, _, sid, _ = memory
    result = ask(api, sid, "Tell me when the door opens")
    assert "Watch saved" in result["answer"]
    path = "/api/v1/detection-watches"
    row = api.get(path).json()[0]
    assert row["status"] == "paused"
    other = headers(account(api, "watch-outsider@example.com"))
    assert api.get(path, headers=other).json() == []
    assert api.post(f"{path}/{row['id']}/recheck", headers=other).status_code == 404
    assert api.delete(f"{path}/{row['id']}", headers=other).status_code == 404
    assert "door" in ask(api, sid, "What are you watching?")["answer"]
    assert "extended" in ask(api, sid, "Keep watching the door for another twenty minutes")["answer"]
    assert api.get(path).json()[0]["expires_at"] > row["expires_at"]
    assert "cancelled" in ask(api, sid, "Stop watching the door")["answer"]
    assert api.get(path).json()[0]["status"] == "cancelled"


@pytest.fixture
def evaluator(memory, monkeypatch):
    api, factory, sid, owner = memory
    session = api.patch(f"/api/v1/sessions/{sid}", json={"alerts_enabled": False, "watches_enabled": True}).json()
    assert session["watches_enabled"] and not session["alerts_enabled"]
    state = LiveState("test")
    manager = Streams()
    manager.states[sid] = state
    sequence = []
    uploads = []
    monkeypatch.setattr(cloud_view, "cloud_image", lambda image, checked: b"redacted" if not checked else b"incorrect")

    async def observe(image, rows):
        assert image == b"redacted"
        uploads.append(rows)
        return {item["id"]: gemini.WatchObservation(
            id=item["id"], visibility=sequence[0], conditions=sequence[1], reading=sequence[2],
        ) for item in rows}

    monkeypatch.setattr(gemini, "ask_watch", observe)

    async def evaluate(visibility, conditions, reading="", clear_due=True):
        sequence[:] = [visibility, conditions, reading]
        if clear_due:
            async with factory() as db:
                await db.execute(update(DetectionWatch).where(
                    DetectionWatch.owner_id == owner, DetectionWatch.next_at.is_not(None),
                ).values(next_at=now() - timedelta(seconds=1)))
                await db.commit()
        state.latest, state.latest_at = image_bytes(), now()
        await watch.WatchChecks().evaluate(sid, state, manager)

    return api, factory, sid, owner, manager, state, evaluate, uploads


def test_opening_requires_baseline_and_rearms_only_after_reliable_reset(evaluator):
    api, _, _, _, _, _, evaluate, _ = evaluator
    register(api, "Tell me whenever the door opens")
    path = "/api/v1/detection-watches/notices"
    for value in ["yes", "no"]:
        api.portal.call(evaluate, "visible", [value])
    assert api.get(path).json() == []
    for _ in range(10):
        api.portal.call(evaluate, "visible", ["yes"])
    assert [item["code"] for item in api.get(path).json()] == ["condition"]
    api.portal.call(evaluate, "uncertain", ["unknown"])
    api.portal.call(evaluate, "visible", ["yes"])
    assert [item["code"] for item in api.get(path).json()].count("condition") == 1
    api.portal.call(evaluate, "visible", ["no"])
    api.portal.call(evaluate, "visible", ["yes"])
    events = api.get(path).json()
    assert [event["code"] for event in events].count("condition") == 2
    result = next(event for event in events if event["code"] == "condition")
    assert result["observed_at"]
    assert api.post(f"{path}/{result['id']}/heard").status_code == 204
    assert result["id"] not in [item["id"] for item in api.get(path).json()]


def test_loss_and_ambiguous_target_require_explicit_recheck(evaluator):
    api, _, _, _, _, state, evaluate, _ = evaluator
    row = register(api, "Tell me when the washing machine displays END")
    path = "/api/v1/detection-watches/notices"
    api.portal.call(evaluate, "visible", ["no"])
    api.portal.call(evaluate, "not_visible", ["unknown"])
    state.connection_id = "different-camera"
    api.portal.call(evaluate, "visible", ["yes"], "display reads END")
    assert [item["code"] for item in api.get(path).json()] == ["missing", "confirm_target"]
    assert api.get("/api/v1/detection-watches").json()[0]["status"] == "unavailable"
    assert api.post(f"/api/v1/detection-watches/{row['id']}/recheck").status_code == 204
    api.portal.call(evaluate, "visible", ["yes"], "display reads END")
    assert api.get(path).json()[-1]["code"] == "condition"
    assert api.get("/api/v1/detection-watches").json()[0]["status"] == "completed"


def test_alternatives_complete_once_and_no_inference_without_eligible_watches(evaluator):
    api, _, _, _, _, _, evaluate, uploads = evaluator
    api.portal.call(evaluate, "visible", ["no"])
    assert not uploads
    register(api, "Watch the washing machine and tell me when it finishes or displays an error")
    api.portal.call(evaluate, "visible", ["no", "yes"], "error E12")
    assert len(uploads) == 1 and len(uploads[0][0]["conditions"]) == 2
    api.portal.call(evaluate, "visible", ["yes", "yes"])
    assert len(uploads) == 1
    assert api.get("/api/v1/detection-watches/notices").json()[0]["message"].endswith("error E12.")


def test_revisit_request_waits_for_explicit_confirmation(evaluator):
    api, _, _, _, _, _, evaluate, uploads = evaluator
    row = register(api, "Tell me if the door is open when I return")
    assert row["status_code"] == "confirm_target"
    api.portal.call(evaluate, "visible", ["yes"])
    assert not uploads
    assert api.post(f"/api/v1/detection-watches/{row['id']}/recheck").status_code == 204
    api.portal.call(evaluate, "visible", ["yes"])
    assert [item["code"] for item in api.get("/api/v1/detection-watches/notices").json()] == ["condition"]


def test_two_similar_targets_remain_ambiguous_after_recheck(evaluator):
    api, _, _, _, _, _, evaluate, _ = evaluator
    row = register(api, "Tell me when the washing machine displays END")
    for _ in range(2):
        api.portal.call(evaluate, "ambiguous", ["yes"], "END")
        assert api.get("/api/v1/detection-watches").json()[0]["status_code"] == "confirm_target"
        assert [item["code"] for item in api.get("/api/v1/detection-watches/notices").json()] == ["confirm_target"]
        assert api.post(f"/api/v1/detection-watches/{row['id']}/recheck").status_code == 204
    assert api.get("/api/v1/detection-watches/notices").json() == []


def test_multiple_pending_watches_share_one_fresh_redacted_request(evaluator):
    api, _, _, _, _, _, evaluate, uploads = evaluator
    register(api, "Tell me when the kitchen indicator is green")
    register(api, "Tell me when the hall display shows END")
    api.portal.call(evaluate, "visible", ["yes"])
    assert len(uploads) == 1
    assert {row["target"] for row in uploads[0]} == {"the kitchen indicator", "the hall display"}
    assert len(api.get("/api/v1/detection-watches/notices").json()) == 2


def test_obstacle_only_and_presence_watch_only_are_independent(evaluator, monkeypatch):
    from app.services.events import events

    api, _, sid, _, manager, state, _, _ = evaluator
    ask(api, sid, "Tell me when you see a laptop")
    calls = []

    async def assess(_image, _language, *, watches=()):
        calls.append(watches)
        return gemini.GeminiAnswer(
            answer="An obstruction is visible.", visible_path="blocked", uncertain=False,
            matched_alert_ids=[row["id"] for row in watches],
        )

    monkeypatch.setattr(gemini, "ask_obstacles", assess)

    async def tick():
        async with events.subscribe(sid) as inbox:
            state.latest, state.latest_at = image_bytes(), now()
            await manager.check_obstacles(sid, state)
            return inbox.get_nowait()

    first = api.portal.call(tick)
    assert first["label"] == "remembered_detection" and first["obstacle_message"] is None
    assert api.get("/api/v1/detection-watches/notices").json()[0]["code"] == "found"
    ask(api, sid, "Tell me when you see a laptop")
    api.patch(f"/api/v1/sessions/{sid}", json={"alerts_enabled": True, "watches_enabled": False}).raise_for_status()
    second = api.portal.call(tick)
    assert second["label"] == "gemini_obstacle" and calls[-1] == ()
    assert api.get("/api/v1/detection-watches").json()[0]["mode"] == "presence"


def test_scheduler_uses_current_evidence_and_does_not_catch_up(evaluator):
    api, factory, _, _, _, _, evaluate, uploads = evaluator
    row = register(api, "Read the display every five minutes for the next hour")
    assert row["status"] == "scheduled" and row["next_at"]
    api.portal.call(evaluate, "visible", [], "12", False)
    assert not uploads

    async def overdue():
        async with factory() as db:
            await db.execute(update(DetectionWatch).values(next_at=now() - timedelta(minutes=17)))
            await db.commit()
        await watch.sweep()
        await watch.sweep()

    api.portal.call(overdue)
    notices = api.get("/api/v1/detection-watches/notices").json()
    assert [item["code"] for item in notices] == ["camera_unavailable"]
    assert notices[0]["observed_at"] is None
    assert api.get("/api/v1/detection-watches").json()[0]["next_at"] > now().isoformat()
    for _ in range(2):
        api.portal.call(evaluate, "visible", [], "12")
    assert [item["code"] for item in api.get("/api/v1/detection-watches/notices").json()].count("report") == 2


def test_cancellation_and_overlapping_results_use_one_atomic_commit(evaluator):
    api, factory, _, owner, _, _, _, _ = evaluator
    path = "/api/v1/detection-watches"
    row = register(api, "Tell me when the indicator is green")

    async def load():
        async with factory() as db:
            return await db.get(DetectionWatch, UUID(row["id"]))

    detached = api.portal.call(load)
    at = now()
    label = gemini.WatchObservation(id=row["id"], visibility="visible", conditions=["yes"])
    changes, events = watch.observation_result(detached, label, at, "first", at)
    assert api.delete(f"{path}/{row['id']}").status_code == 204
    api.portal.call(watch.apply, detached, changes, events)
    assert api.get(path + "/notices").json() == []

    row = register(api, "Tell me when the indicator is green")
    detached = api.portal.call(load)

    async def concurrent():
        async def commit():
            changes, events = watch.observation_result(detached, label, at, "first", at)
            await watch.apply(detached, changes, events)

        await asyncio.gather(commit(), commit())
        async with factory() as db:
            return list(await db.scalars(select(WatchNotice.id).where(WatchNotice.owner_id == owner)))

    assert len(api.portal.call(concurrent)) == 1


def test_stationary_motion_is_distinct_from_camera_pan():
    rng = np.random.default_rng(13)
    background = rng.integers(30, 200, (256, 320), dtype=np.uint8)
    moving = background.copy()
    cv2.rectangle(moving, (100, 90), (145, 145), 240, -1)
    panned = np.roll(background, 24, axis=1)

    def png(image):
        return motion_frame(cv2.imencode(".png", image)[1].tobytes())

    assert motion_observation(png(background), png(background)) == (True, False)
    assert motion_observation(png(background), png(moving)) == (True, True)
    assert motion_observation(png(background), png(panned)) == (False, False)


def test_migration_preserves_watches_and_message_tables(tmp_path):
    import importlib.util
    from pathlib import Path

    from alembic.migration import MigrationContext
    from alembic.operations import Operations
    from sqlalchemy import create_engine, inspect, text

    path = Path(__file__).resolve().parents[1] / "migrations/versions/0013_sora_watch.py"
    spec = importlib.util.spec_from_file_location("watch_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert migration.down_revision == "0012_voice_messages"
    engine = create_engine("sqlite:///" + str(tmp_path / "watch.db"))
    with engine.begin() as db:
        for name in ("users", "capture_sessions", "contacts", "messages"):
            db.execute(text(f"CREATE TABLE {name} (id CHAR(32) PRIMARY KEY)"))
        db.execute(text("CREATE TABLE detection_watches (id CHAR(32) PRIMARY KEY, target VARCHAR(200))"))
        db.execute(text("INSERT INTO detection_watches (id, target) VALUES ('legacy', 'a laptop')"))
        db.execute(text("INSERT INTO messages (id) VALUES ('voice-message')"))
        migration.op = Operations(MigrationContext.configure(db))
        migration.upgrade()
        assert db.execute(text("SELECT target, mode, status, expires_at FROM detection_watches")).one() == (
            "a laptop", "presence", "waiting", None,
        )
        assert {column["name"] for column in inspect(db).get_columns("watch_notices")} == {
            column.name for column in WatchNotice.__table__.columns
        }
        migration.downgrade()
        assert db.execute(text("SELECT target FROM detection_watches")).scalar_one() == "a laptop"
        assert db.execute(text("SELECT id FROM messages")).scalar_one() == "voice-message"
        assert "contacts" in inspect(db).get_table_names()
    engine.dispose()
