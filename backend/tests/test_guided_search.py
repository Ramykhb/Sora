import asyncio
from datetime import timedelta
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest

from app.core.config import settings
from app.db.models.frame import now
from app.services.ai import gemini, object_finder
from app.services.detection_memory import request_target
from app.services.events import events
from app.services.streaming import guided_search as guide
from app.services.streaming.session import LiveState, Streams, streams
from app.services.watch import WatchChecks
from app.services.watch_intent import parse_watch
from test_auth import account, headers


@pytest.mark.parametrize("phrase,action,label", [
    ("Hey Sora, help me find my laptop.", "start", "laptop"),
    ("Guide me to the bottle.", "start", "bottle"),
    ("Keep looking for my keys", "start", None),
    ("Help me find a red backpack", "start", None),
    ("Hé Sora, aide-moi à trouver mon ordinateur portable", "start", "laptop"),
    ("Continue a chercher la bouteille", "start", "bottle"),
    ("يا سورا، ساعدني لاقي اللابتوب", "start", "laptop"),
    ("دلني على القنينة", "start", "bottle"),
    ("Stop searching", "stop", None),
    ("Arrête de chercher", "stop", None),
    ("علّق البحث", "pause", None),
    ("كمل دور", "continue", None),
    ("What are you looking for?", "status", None),
    ("Que cherches-tu ?", "status", None),
    ("شو عم تفتش عليه؟", "status", None),
    ("Choisis celui à gauche", "left", None),
    ("اختار يلي بالنص", "center", None),
])
def test_explicit_search_intent(phrase, action, label):
    actual, finding = guide.intent(phrase)
    assert actual == action
    assert (finding.detector_label if finding else None) == label


@pytest.mark.parametrize("phrase", [
    "Where is my laptop?", "Can you see my phone?", "Où est mon ordinateur ?",
    "وين اللابتوب؟", "Tell me what laptop I saw yesterday",
    "Help me find the laptop I saw yesterday", "Aide-moi à trouver le sac vu hier",
    "ساعدني لاقي اللابتوب اللي شفته امبارح", "Guide me to the nearest station",
    "Guide me to Starbucks", "Help me find the laptop at 2:30 PM",
    "Alert me when you see a laptop", "Tell me when the laptop screen turns on",
    "Send a message to Alice", "Yes", "Start route to the nearest market",
])
def test_other_intents_do_not_start_searches(phrase):
    assert guide.intent(phrase) == (None, None)


def test_snapshot_and_watches_keep_their_own_parsers():
    assert object_finder.query("Where is my laptop?").detector_label == "laptop"
    assert request_target("Alert me when you see a laptop") == "a laptop"
    assert parse_watch("Tell me when the laptop screen turns on").mode == "condition"


@pytest.fixture
def camera(monkeypatch):
    monkeypatch.setattr(settings, "yolo_confidence", .4)
    at = now()
    clock = [at]
    monkeypatch.setattr(guide, "now", lambda: clock[0])
    finding = object_finder.query("Find my laptop")
    search = guide.Search(uuid4(), finding, "en", at, at + timedelta(seconds=120))

    def view(*points, confidence=.92, age=0, width=100):
        clock[0] += timedelta(milliseconds=250)
        captured = clock[0] - timedelta(seconds=age)
        return {
            "type": "observation", "width": width, "height": 100,
            "captured_at": captured.isoformat(),
            "expires_at": (captured + timedelta(seconds=2)).isoformat(),
            "detected_objects": [{"label": "laptop", "confidence": confidence, "box": [x - 12, 38, x + 12, 62]} for x in points],
        }
    return search, view


def test_acquisition_center_hysteresis_and_loss_reacquisition(camera):
    search, view = camera
    assert search.local(view(78)) and search.status == "searching"
    for _ in range(19):
        search.local(view(78))
    assert (search.status, search.horizontal, search.revision) == ("visible", "right", 2)
    for x in [70, 66, 69, 65, 67, 64]:
        search.local(view(x))
    assert (search.horizontal, search.revision) == ("right", 2)
    search.local(view(58))
    search.local(view(53))
    assert search.status != "centered"
    search.local(view(50))
    assert (search.status, search.horizontal, search.revision) == ("centered", "center", 3)
    for x in [57, 63, 64, 65, 66, 64]:
        search.local(view(x))
    assert (search.status, search.horizontal, search.revision) == ("centered", "center", 3)
    search.local(view())
    assert search.status == "centered" and search.valid_until is None
    search.local(view(59))
    assert search.valid_until is not None and search.revision == 3
    for _ in range(10):
        search.local(view())
    assert (search.status, search.revision) == ("lost", 4)
    for _ in range(5):
        search.local(view(22))
    assert (search.status, search.horizontal, search.revision) == ("visible", "left", 5)
    assert search.wire()["reacquired"]


def test_multiple_targets_are_not_selected_until_a_side_is_chosen(camera):
    search, view = camera
    for _ in range(3):
        search.local(view(20, 80))
    assert search.status == "multiple"
    assert search.wire()["choices"] == ["left", "right"]
    for _ in range(3):
        search.local(view(20))
    assert search.status == "multiple" and search.horizontal is None
    search.local(view(20, 80))
    assert search.choose("right", guide.now())
    for _ in range(3):
        search.local(view(20, 80))
    assert (search.status, search.horizontal) == ("visible", "right")
    for _ in range(3):
        search.local(view(20))
    assert search.status == "lost" and search.horizontal is None


def test_weak_stale_and_unusable_evidence(camera):
    search, view = camera
    assert search.local(view(20, age=3)) is False
    for _ in range(3):
        search.local(view(20, confidence=.55))
    assert search.status == "possible" and search.horizontal is None
    for _ in range(3):
        search.local(view(20, width=0))
    assert search.status == "uncertain" and search.horizontal is None
    fresh = view(20)
    assert search.local(fresh) and not search.local(fresh)


def test_timeout_and_stream_pause_release_state(camera, monkeypatch):
    search, view = camera
    manager = Streams()
    sid = uuid4()
    state = manager.states[sid] = LiveState("test", latest=b"jpg", latest_at=now(), guided_search=search)
    session = SimpleNamespace(owner_id=search.owner_id)
    published = []
    monkeypatch.setattr(events, "publish", lambda _, event: published.append(event))
    guide.command(sid, session, manager, "Pause search", "en")
    assert not search.local(view(20))
    guide.command(sid, session, manager, "Continue searching", "en")
    assert search.status == "searching"
    search.deadline = guide.now() - timedelta(seconds=1)
    guide.maintain(sid, state, manager)
    assert state.guided_search is None
    assert published[-1]["guided_search"]["status"] == "expired"
    assert not guide.cloud_candidate(sid, state, manager)
    guide.command(sid, session, manager, "Help me find a laptop", "en")
    asyncio.run(manager.stop(sid))
    assert sid not in manager.states and state.guided_search is None
    assert published[-2]["guided_search"]["status"] == "camera_ended"
    assert published[-1]["type"] == "stream_stopped"


def test_cloud_checks_exact_target_and_discards_cancelled_work(monkeypatch):
    monkeypatch.setattr(gemini, "configured", lambda: True)
    owner, sid = uuid4(), uuid4()
    manager = Streams()
    state = manager.states[sid] = LiveState("test", latest=b"raw", latest_at=now())
    session = SimpleNamespace(owner_id=owner, consent=True)
    published = []
    monkeypatch.setattr(events, "publish", lambda _, event: published.append(event))
    def prepare(image, *, max_side, retain_original):
        assert image == b"raw" and max_side == settings.gemini_image_max_side and not retain_original
        return SimpleNamespace(processed=b"redacted", quality=None)

    monkeypatch.setattr("app.services.frames.processing.prepare_image", prepare)

    async def active_session(*_, **__):
        return session

    monkeypatch.setattr("app.services.sessions.get_session", active_session)

    async def exercise():
        reply = guide.command(sid, session, manager, "Help me find a red backpack", "en")
        assert reply["search"]["mode"] == "cloud"
        search = state.guided_search
        assert guide.observe(sid, state, {"detected_objects": [{"label": "backpack"}]}) == {
            "detected_objects": [{"label": "backpack"}],
        }
        waiting = asyncio.Event()
        allowed = asyncio.Event()

        async def ask(image, question, language, *, guided):
            assert image == b"redacted" and "red backpack" in question
            assert language == "en" and guided
            waiting.set()
            await allowed.wait()
            return gemini.GeminiAnswer(answer="Match", uncertain=False, object_status="visible",
                                       object_horizontal="right", object_vertical="middle")

        monkeypatch.setattr(gemini, "ask_image", ask)
        state.latest_at = now()
        candidate = guide.cloud_candidate(sid, state, manager)
        assert candidate
        inference = asyncio.create_task(guide.check_cloud(sid, state, manager, candidate))
        await asyncio.wait_for(waiting.wait(), 2)
        guide.command(sid, session, manager, "Stop searching", "en")
        allowed.set()
        await inference
        assert search.status == "cancelled" and state.guided_search is None
        assert [event["guided_search"]["status"] for event in published] == ["searching", "cancelled"]

        guide.command(sid, session, manager, "Help me find a red backpack", "en")
        search = state.guided_search
        looks_red = False

        async def match_attribute(image, question, language, *, guided):
            assert image == b"redacted" and question == "Find a red backpack"
            return gemini.GeminiAnswer(answer="Visible" if looks_red else "No red backpack", uncertain=False,
                                       object_status="visible" if looks_red else "not_visible",
                                       object_horizontal="right", object_vertical="middle")

        monkeypatch.setattr(gemini, "ask_image", match_attribute)

        async def submit_frame():
            state.latest_at = now()
            candidate = guide.cloud_candidate(sid, state, manager)
            assert candidate
            await guide.check_cloud(sid, state, manager, candidate)

        await submit_frame()
        assert search.status == "searching" and search.horizontal is None
        looks_red = True
        await submit_frame()
        assert search.status == "searching"
        await submit_frame()
        assert search.status == "visible" and search.horizontal == "right"

        monkeypatch.setattr("app.services.frames.processing.prepare_image", lambda _, **kwargs: SimpleNamespace(
            processed=b"redacted", quality=SimpleNamespace(brightness=20, shadow_fraction=.99),
        ))
        monkeypatch.setattr(gemini, "ask_image", lambda *a, **k: pytest.fail("dark evidence reached cloud inference"))
        await submit_frame()
        await submit_frame()
        assert search.status == "uncertain" and search.horizontal is None
        assert "too dark" in search.wire()["message"]
    asyncio.run(exercise())


def test_cloud_search_shares_one_watch_slot(monkeypatch):
    scheduler = WatchChecks()
    state = LiveState("test")
    sid = uuid4()
    calls = []
    monkeypatch.setattr(guide, "cloud_candidate", lambda *_: "camera-view")

    async def search(*_):
        calls.append("search")

    async def watch(*_):
        calls.append("watch")
        scheduler.next_cloud += settings.watch_check_seconds

    monkeypatch.setattr(guide, "check_cloud", search)
    monkeypatch.setattr(scheduler, "evaluate", watch)

    async def exercise():
        for _ in range(4):
            scheduler.next_cloud = state.watch_probe_at = 0
            scheduler.offer(sid, state, None)
            task = scheduler.task
            scheduler.offer(sid, state, None)
            assert scheduler.task is task
            await task
            scheduler.offer(sid, state, None)
            assert scheduler.task is task

    asyncio.run(exercise())
    assert calls == ["watch", "search", "watch", "search"]


@pytest.mark.parametrize("privacy_seconds,submitted", [(3, True), (11, False)])
def test_cloud_redaction_uses_total_evidence_budget(monkeypatch, privacy_seconds, submitted):
    start = now()
    clock = [start]
    sid, owner = uuid4(), uuid4()
    manager = Streams()
    search = guide.Search(owner, object_finder.query("Find a red backpack"), "en", start, start + timedelta(seconds=120))
    state = manager.states[sid] = LiveState("test", guided_search=search)
    submissions = []

    def prepare(_, *, max_side, retain_original):
        clock[0] += timedelta(seconds=privacy_seconds)
        return SimpleNamespace(processed=b"redacted", quality=None)

    async def ask(image, *args, **kwargs):
        submissions.append(image)
        return gemini.GeminiAnswer(answer="Match", uncertain=True, object_status="uncertain")

    async def session(*args, **kwargs):
        return SimpleNamespace(owner_id=owner, consent=True)

    monkeypatch.setattr(guide, "now", lambda: clock[0])
    monkeypatch.setattr(settings, "detection_max_age_seconds", 2)
    monkeypatch.setattr(settings, "object_finder_max_age_seconds", 6)
    monkeypatch.setattr("app.services.frames.processing.prepare_image", prepare)
    monkeypatch.setattr("app.services.sessions.get_session", session)
    monkeypatch.setattr(gemini, "ask_image", ask)
    asyncio.run(guide.check_cloud(sid, state, manager, (search, b"raw", start)))
    assert submissions == ([b"redacted"] if submitted else [])
    assert search.horizontal is None
    if not submitted:
        assert search.wire()["reason"] == "evidence_expired"


@pytest.mark.parametrize("view,expected", [("same", "visible"), ("moved", "camera_moved"),
                                           ("lost", "waiting_frame"), ("timeout", "cloud_timeout")])
def test_delayed_cloud_result_requires_a_fresh_unchanged_view(monkeypatch, view, expected):
    import cv2
    import numpy as np

    start = now()
    clock = [start]
    sid, owner = uuid4(), uuid4()
    manager = Streams()
    search = guide.Search(owner, object_finder.query("Find my keys"), "en", start, start + timedelta(seconds=120))
    search.pending, search.count = ("visible", "right", "middle"), 1
    frame = cv2.imencode(".jpg", np.full((256, 256, 3), 100, np.uint8))[1].tobytes()
    changed = cv2.imencode(".jpg", np.full((256, 256, 3), 180, np.uint8))[1].tobytes()
    state = manager.states[sid] = LiveState("test", latest=frame, latest_at=start, guided_search=search)
    monkeypatch.setattr(guide, "now", lambda: clock[0])
    monkeypatch.setattr("app.services.streaming.session.now", lambda: clock[0])
    monkeypatch.setattr(settings, "gemini_http_timeout_seconds", 4)
    monkeypatch.setattr(settings, "object_finder_max_age_seconds", 6)
    monkeypatch.setattr("app.services.frames.processing.prepare_image", lambda *a, **k: SimpleNamespace(processed=b"safe", quality=None))

    async def active(*args, **kwargs):
        return SimpleNamespace(owner_id=owner, consent=True)

    async def ask(*args, **kwargs):
        clock[0] += timedelta(seconds=7)
        if view != "lost":
            state.latest_at = clock[0]
            state.latest = changed if view == "moved" else frame
        if view == "timeout":
            raise TimeoutError
        return gemini.GeminiAnswer(answer="Match on the right", uncertain=False, object_status="visible",
                                   object_horizontal="right", object_vertical="middle")

    monkeypatch.setattr("app.services.sessions.get_session", active)
    monkeypatch.setattr(gemini, "ask_image", ask)
    asyncio.run(guide.check_cloud(sid, state, manager, (search, frame, start)))
    assert (search.reason or search.status) == expected
    if view == "same":
        assert search.horizontal == "right" and search.sample == start
        assert search.valid_until == clock[0] + timedelta(seconds=4)
    else:
        assert search.horizontal is None and search.valid_until is None


def test_cloud_reason_changes_distinguish_service_failure_and_valid_absence(monkeypatch):
    from app.core.errors import BackendError

    owner, sid = uuid4(), uuid4()
    manager = Streams()
    state = manager.states[sid] = LiveState("test", latest=b"frame", latest_at=now())
    session = SimpleNamespace(owner_id=owner, consent=True, alerts_enabled=False)
    monkeypatch.setattr(gemini, "configured", lambda: True)
    monkeypatch.setattr("app.services.frames.processing.prepare_image",
                        lambda *a, **k: SimpleNamespace(processed=b"safe", quality=None))

    async def active(*args, **kwargs):
        return session

    async def quota(*args, **kwargs):
        raise BackendError("Quota reached", 503, "gemini_quota_exhausted")

    async def negative(*args, **kwargs):
        return gemini.GeminiAnswer(answer="No keys visible", uncertain=False, object_status="not_visible")

    monkeypatch.setattr("app.services.sessions.get_session", active)

    async def exercise():
        guide.command(sid, session, manager, "Help me find my keys", "en")
        search = state.guided_search

        async def sample():
            state.latest_at = now()
            candidate = guide.cloud_candidate(sid, state, manager)
            assert candidate
            await guide.check_cloud(sid, state, manager, candidate)

        monkeypatch.setattr(gemini, "ask_image", quota)
        await sample()
        assert (search.status, search.wire()["reason"]) == ("unavailable", "cloud_quota")
        revision = search.revision
        await sample()
        assert search.revision == revision
        monkeypatch.setattr(gemini, "ask_image", negative)
        await sample()
        assert search.status == "unavailable"
        await sample()
        assert search.status == "not_visible" and search.wire()["reason"] is None
        assert search.valid_until is not None

    asyncio.run(exercise())


def test_guided_routes_and_events_are_owner_only(client):
    api, _ = client
    owner = account(api)
    auth = headers(owner)
    sid = UUID(api.post("/api/v1/sessions", headers=auth, json={"consent": True}).json()["id"])
    route = f"/api/v1/sessions/{sid}/stream/guided-search"
    body = {"command": "Help me find a laptop"}
    assert api.get(route).status_code == api.post(route, json=body).status_code == 404
    assert api.post(route, json={"command": "x" * 241}, headers=auth).status_code == 422
    assert api.post(route, json=body, headers=auth).json()["search"] is None
    state = streams.states[sid] = LiveState("test", latest=b"jpg", latest_at=now())
    path = f"/api/v1/sessions/{sid}/events"
    try:
        with api.websocket_connect(path) as admin, api.websocket_connect(path) as user:
            admin.send_json({"access_token": api.headers["Authorization"].split()[1]})
            user.send_json({"access_token": owner["access_token"]})
            assert admin.receive_json()["type"] == user.receive_json()["type"] == "ready"
            start = api.post(route, headers=auth, json=body).json()["search"]
            assert start["mode"] == "local" and start["status"] == "searching"
            assert user.receive_json()["guided_search"]["id"] == start["id"]
            assert user.receive_json()["question"]["id"] == start["id"]
            assert admin.receive_json()["question"]["id"] == start["id"]
            retry = api.post(route, headers=auth, json=body).json()["search"]
            assert retry["id"] == start["id"]
            assert api.get(route, headers=auth).json()["search"]["id"] == start["id"]
            api.portal.call(events.publish, sid, guide.event(state.guided_search, {"type": "observation"}))
            assert admin.receive_json() == {"type": "observation"}
            assert user.receive_json()["guided_search"]["id"] == start["id"]
            stop = api.post(route, headers=auth, json={"command": "Stop searching"}).json()["search"]
            assert stop["status"] == "cancelled"
            assert api.get(route, headers=auth).json() == {"search": None}
            history = api.get(f"/api/v1/sessions/{sid}/questions", headers=auth).json()
            assert [(turn["question"], turn["answer"], turn["evidence_frame_ids"]) for turn in history] == [
                ("Help me find a laptop", "Searching for a laptop.", []),
            ]
    finally:
        api.portal.call(streams.stop, sid)
