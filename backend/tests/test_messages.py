"""Messages between accepted contacts: delivery, heard and replied states, and privacy."""

import asyncio
import os
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import update

from app.core.config import settings
from app.db import models
from app.db.models.frame import now
from app.services.message_language import detect_language
from app.services.storage import object_store
from app.workers.retention import cleanup_once, reconcile_orphans
from test_api import create, upload
from test_auth import PASSWORD, account, headers
from test_contacts import BASE, count, pair

MESSAGES = "/api/v1/messages"


def send(api, cid, who, text=None, *, audio=None, language=None, client_id=None):
    data = {"client_id": client_id or str(uuid4())}
    if text is not None:
        data["text"] = text
    if language is not None:
        data["language"] = language
    files = {"audio": audio} if audio is not None else None
    return api.post(f"{BASE}/{cid}/messages", data=data, files=files, headers=who)


def sent(api, cid, who, text=None, **extra):
    response = send(api, cid, who, text, **extra)
    assert response.status_code == 201, response.text
    return response.json()


def listing(api, cid, who, query=""):
    response = api.get(f"{BASE}/{cid}/messages{query}", headers=who)
    assert response.status_code == 200, response.text
    return response.json()


def inbox(api, who):
    response = api.get(f"{MESSAGES}/inbox", headers=who)
    assert response.status_code == 200, response.text
    return response.json()


def heard(api, message_id, who):
    return api.post(f"{MESSAGES}/{message_id}/heard", headers=who)


def change(factory, message_id, **values):
    async def run():
        async with factory() as db:
            await db.execute(update(models.Message).where(
                models.Message.id == UUID(message_id)
            ).values(**values))
            await db.commit()

    asyncio.run(run())


def test_send_receive_heard_replied(client):
    api, _ = client
    a, b, cid = pair(api)
    me = api.get("/api/v1/auth/me", headers=a).json()["id"]

    original = sent(api, cid, a, "  Are you coming?  ")
    assert original == {
        "id": original["id"],
        "contact_id": cid,
        "sender_id": me,
        "sender_name": "Person",
        "text": "Are you coming?",
        "language": "en",
        "has_audio": False,
        "outgoing": True,
        "created_at": original["created_at"],
        "heard_at": None,
        "replied_at": None,
    }
    box = inbox(api, b)
    assert box["requests"] == []
    [contact] = box["contacts"]
    assert contact["id"] == cid and contact["user_id"] == me and contact["unread"] == 1
    [message] = box["messages"]
    assert message["id"] == original["id"] and message["outgoing"] is False
    assert message["sender_name"] == "Person"
    assert message["language"] == "en" and message["heard_at"] is None
    assert datetime.fromisoformat(message["created_at"]).utcoffset() == timedelta(0)
    # Only incoming messages are in the inbox.
    assert inbox(api, a)["messages"] == []

    # Each side's nickname for the other is private to that side.
    assert api.patch(f"{BASE}/{cid}", json={"nickname": "Sam"}, headers=b).status_code == 200
    assert api.patch(f"{BASE}/{cid}", json={"nickname": "Other"}, headers=a).status_code == 200
    assert inbox(api, b)["messages"][0]["sender_name"] == "Sam"
    assert listing(api, cid, b)[0]["sender_name"] == "Sam"
    assert listing(api, cid, a)[0]["sender_name"] == "Person"

    first = heard(api, original["id"], b)
    assert first.status_code == 200
    assert first.json()["heard_at"] and first.json()["replied_at"] is None
    assert heard(api, original["id"], b).json()["heard_at"] == first.json()["heard_at"]
    assert [m["id"] for m in inbox(api, b)["messages"]] == [original["id"]]
    assert inbox(api, b)["contacts"][0]["unread"] == 0

    reply = sent(api, cid, b, "Yes")
    assert reply["outgoing"] is True and reply["replied_at"] is None
    seen, answer = sorted(listing(api, cid, a), key=lambda m: m["id"] != original["id"])
    assert seen["heard_at"] == first.json()["heard_at"] and seen["replied_at"]
    assert seen["outgoing"] is True
    assert answer["id"] == reply["id"] and answer["outgoing"] is False
    assert answer["sender_name"] == "Other" and answer["replied_at"] is None
    assert inbox(api, b)["messages"] == []
    assert [m["id"] for m in inbox(api, a)["messages"]] == [reply["id"]]


def test_reply_does_not_mark_unheard_messages(client):
    api, _ = client
    a, b, cid = pair(api)
    one, two = sent(api, cid, a, "One"), sent(api, cid, a, "Two")
    assert heard(api, one["id"], b).status_code == 200

    sent(api, cid, b, "Got one")

    rows = {m["id"]: m for m in listing(api, cid, b)}
    assert rows[one["id"]]["replied_at"]
    assert rows[two["id"]]["replied_at"] is None and rows[two["id"]]["heard_at"] is None
    assert [m["id"] for m in inbox(api, b)["messages"]] == [two["id"]]


def test_reply_marks_only_that_contacts_messages_once(client):
    api, _ = client
    a, b, cid = pair(api)
    c, _, other = pair(api, "other@example.com", "third@example.com")
    assert api.post(BASE, json={"email": "user@example.com"}, headers=c).status_code == 202
    [request] = inbox(api, b)["requests"]
    assert request["email"] == "other@example.com" and request["status"] == "pending"
    assert [row["id"] for row in inbox(api, b)["contacts"]] == [cid]
    assert inbox(api, c)["requests"] == []  # the requester does not see it
    assert api.post(f"{BASE}/{request['id']}/accept", headers=b).status_code == 200

    from_a = sent(api, cid, a, "From the first")
    from_c = sent(api, request["id"], c, "From the second")
    for message in (from_a, from_c):
        assert heard(api, message["id"], b).status_code == 200
    key = str(uuid4())
    sent(api, cid, b, "Reply", client_id=key)

    assert [m["id"] for m in inbox(api, b)["messages"]] == [from_c["id"]]
    replied = listing(api, cid, a)
    stamp = next(m for m in replied if m["id"] == from_a["id"])["replied_at"]
    sent(api, cid, b, "Another reply")
    again = next(m for m in listing(api, cid, a) if m["id"] == from_a["id"])
    assert again["replied_at"] == stamp
    assert listing(api, other, c) == []


def test_pending_removed_and_strangers_are_blocked(client):
    api, factory = client
    a = headers(account(api, "friend@example.com"))
    b = headers(account(api, "user@example.com"))
    assert api.post(BASE, json={"email": "user@example.com"}, headers=a).status_code == 202
    cid = api.get(BASE, headers=b).json()[0]["id"]
    for who in (a, b):
        assert send(api, cid, who, "Too early").status_code == 403
        assert api.get(f"{BASE}/{cid}/messages", headers=who).status_code == 403
    assert count(factory, models.Message) == 0
    assert api.post(f"{BASE}/{cid}/accept", headers=b).status_code == 200

    message = sent(api, cid, a, "Private", audio=("a.m4a", b"voice", "audio/mp4"))
    audio = f"{MESSAGES}/{message['id']}/audio"
    stranger = headers(account(api, "other@example.com"))
    for who in (stranger, None):  # None keeps the fixture's administrator credentials.
        assert api.get(f"{BASE}/{cid}/messages", headers=who).status_code == 404
        assert send(api, cid, who, "Intruder").status_code == 404
        assert heard(api, message["id"], who).status_code == 404
        assert api.get(audio, headers=who).status_code == 404
        assert inbox(api, who) == {"requests": [], "contacts": [], "messages": []}
    assert heard(api, message["id"], a).status_code == 404  # the sender's own message
    assert listing(api, cid, b)[0]["heard_at"] is None
    assert heard(api, str(uuid4()), b).status_code == 404
    assert count(factory, models.Message) == 1

    assert api.delete(f"{BASE}/{cid}", headers=b).status_code == 204
    for who in (a, b):
        assert send(api, cid, who, "After removal").status_code == 404
        assert api.get(f"{BASE}/{cid}/messages", headers=who).status_code == 404
        assert api.get(audio, headers=who).status_code == 404
    assert heard(api, message["id"], b).status_code == 404


def test_messages_require_sign_in(client):
    api, _ = client
    anonymous = {"Authorization": ""}
    assert api.get(f"{MESSAGES}/inbox", headers=anonymous).status_code == 401
    assert api.get(f"{BASE}/{uuid4()}/messages", headers=anonymous).status_code == 401
    assert send(api, uuid4(), anonymous, "Hello").status_code == 401
    assert heard(api, uuid4(), anonymous).status_code == 401
    assert api.get(f"{MESSAGES}/{uuid4()}/audio", headers=anonymous).status_code == 401


def test_same_client_id_creates_one_message(client):
    api, factory = client
    a, b, cid = pair(api)
    key = str(uuid4())
    first = sent(api, cid, a, "Once", client_id=key)
    second = sent(api, cid, a, "Once", client_id=key)
    assert second["id"] == first["id"]
    assert len(listing(api, cid, a)) == 1
    # The ID is per sender: the other side may use the same one.
    assert sent(api, cid, b, "Mine", client_id=key)["id"] != first["id"]
    assert count(factory, models.Message) == 2


def test_client_id_is_not_reused_across_contacts(client):
    api, factory = client
    a, _, cid = pair(api)
    c = headers(account(api, "other@example.com"))
    assert api.post(BASE, json={"email": "friend@example.com"}, headers=c).status_code == 202
    other = inbox(api, a)["requests"][0]["id"]
    assert api.post(f"{BASE}/{other}/accept", headers=a).status_code == 200
    key = str(uuid4())
    sent(api, cid, a, "For the first", client_id=key)
    # Returning the stored message would report a delivery that never happened.
    assert send(api, other, a, "For the second", client_id=key).status_code == 409
    assert count(factory, models.Message) == 1


def test_concurrent_retry_returns_the_stored_message(client, monkeypatch):
    import app.api.routes.messages as routes

    api, factory = client
    a, _, cid = pair(api)
    key = str(uuid4())
    first = sent(api, cid, a, "Once", client_id=key)
    real = routes.sent_before
    calls = []

    async def lost_race(*args):
        # The first lookup runs before the other attempt has committed.
        calls.append(args)
        return None if len(calls) == 1 else await real(*args)

    monkeypatch.setattr(routes, "sent_before", lost_race)
    second = sent(api, cid, a, "Once", client_id=key)
    assert second["id"] == first["id"] and len(calls) == 2
    assert count(factory, models.Message) == 1


@pytest.mark.parametrize(
    ("text", "audio"),
    [
        (None, None),
        ("   ", None),
        ("x" * 1001, None),
        ("x" * 1001, ("a.m4a", b"voice", "audio/mp4")),
        (None, ("a.m4a", b"", "audio/mp4")),
        ("Hello", ("a.m4a", b"", "audio/mp4")),
        (None, ("a.txt", b"voice", "text/plain")),
        ("Hello", ("a.txt", b"voice", "text/plain")),
    ],
)
def test_blank_long_and_bad_audio_are_rejected(client, text, audio):
    api, factory = client
    a, _, cid = pair(api)
    assert send(api, cid, a, text, audio=audio).status_code == 422
    assert count(factory, models.Message) == 0
    assert not [path for path in settings.local_storage_dir.rglob("*") if path.is_file()]


def test_limits_and_form_validation(client):
    api, _ = client
    a, _, cid = pair(api)
    assert sent(api, cid, a, "  " + "x" * 1000 + "  ")["text"] == "x" * 1000
    assert send(api, cid, a, "Hello", language="de").status_code == 422
    assert send(api, cid, a, "Hello", client_id="not-a-uuid").status_code == 422
    assert sent(api, cid, a, "ok", language="fr")["language"] == "fr"
    assert sent(api, cid, a, "مرحبا", language="fr")["language"] == "ar"


def test_oversized_audio_is_rejected(client, monkeypatch):
    api, factory = client
    a, _, cid = pair(api)
    monkeypatch.setattr(settings, "max_upload_mb", 1)
    audio = ("a.wav", b"x" * (1024 * 1024 + 1), "audio/wav")
    assert send(api, cid, a, audio=audio).status_code == 413
    assert count(factory, models.Message) == 0


@pytest.mark.parametrize(
    "content_type",
    ["audio/mp4", "audio/m4a", "audio/x-m4a", "audio/webm", "audio/wav", "audio/webm;codecs=opus"],
)
def test_audio_only_reply_is_stored_and_downloadable(client, content_type):
    api, _ = client
    a, b, cid = pair(api)
    message = sent(api, cid, a, audio=("reply", b"voice", content_type), language="fr")
    assert message["has_audio"] is True
    assert message["text"] == "" and message["language"] == "fr"
    stored = settings.local_storage_dir / "messages" / message["id"]
    assert stored.read_bytes() == b"voice"
    for who in (a, b):
        download = api.get(f"{MESSAGES}/{message['id']}/audio", headers=who)
        assert download.status_code == 200
        assert download.content == b"voice"
        assert download.headers["content-type"] == content_type.split(";")[0]
        assert download.headers["cache-control"] == "no-store"
    text_only = sent(api, cid, a, "No recording")
    assert api.get(f"{MESSAGES}/{text_only['id']}/audio", headers=b).status_code == 404


def test_list_returns_newest_page_oldest_first(client):
    api, factory = client
    a, b, cid = pair(api)
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    ids = []
    for minute in (2, 0, 1):  # insertion order differs from time order
        ids.append(sent(api, cid, a, f"Minute {minute}")["id"])
        change(factory, ids[-1], created_at=start + timedelta(minutes=minute))

    def texts(rows):
        return [row["text"] for row in rows]

    assert texts(listing(api, cid, b)) == ["Minute 0", "Minute 1", "Minute 2"]
    assert texts(inbox(api, b)["messages"]) == ["Minute 0", "Minute 1", "Minute 2"]
    assert texts(listing(api, cid, b, "?limit=2")) == ["Minute 1", "Minute 2"]
    assert texts(listing(api, cid, b, "?limit=2&offset=2")) == ["Minute 0"]
    for query in ("?limit=0", "?limit=101", "?offset=-1"):
        assert api.get(f"{BASE}/{cid}/messages{query}", headers=b).status_code == 422


def test_messages_expire_after_the_retention_period(client, monkeypatch):
    api, factory = client
    a, b, cid = pair(api)
    monkeypatch.setattr(settings, "message_retention_days", 3)
    before = now()
    message = sent(api, cid, a, "Short lived", audio=("a.wav", b"voice", "audio/wav"))

    async def expiry():
        async with factory() as db:
            row = await db.get(models.Message, UUID(message["id"]))
            return row.expires_at.replace(tzinfo=timezone.utc)

    assert before + timedelta(days=3) <= asyncio.run(expiry()) <= now() + timedelta(days=3)
    change(factory, message["id"], expires_at=now() - timedelta(seconds=1))
    assert listing(api, cid, b) == []
    assert inbox(api, b)["messages"] == []
    assert heard(api, message["id"], b).status_code == 404
    assert api.get(f"{MESSAGES}/{message['id']}/audio", headers=b).status_code == 404


def test_retention_setting_bounds():
    from pydantic import ValidationError

    from app.core.config import Settings

    assert Settings.model_fields["message_retention_days"].default == 30
    for days in (0, 366):
        with pytest.raises(ValidationError):
            Settings(message_retention_days=days)


@pytest.mark.parametrize(
    ("text", "fallback", "expected"),
    [
        ("مرحبا كيفك", "en", "ar"),
        ("Tu viens ce soir ?", "en", "fr"),
        ("Are you coming?", "en", "en"),
        ("ok", "fr", "fr"),
        ("Are you coming?", "fr", "en"),
        ("Déjà arrivé", "en", "fr"),
        ("Déjà", "en", "fr"),  # decomposed accents
        ("J'arrive", "en", "fr"),
        ("I'm here", "fr", "en"),
        ("ok", "ar", "ar"),
        ("", "fr", "fr"),
        # One French-looking word or accented name does not outweigh clear English.
        ("Meet me at the café at five", "en", "en"),
        ("See you Mon at 6", "en", "en"),
        ("Are you coming with Zoé tonight?", "en", "en"),
        ("Any comment on the plan?", "en", "en"),
        ("Le Mall at 5?", "en", "en"),
        ("Comment", "en", "en"),
        # Equal evidence keeps the fallback.
        ("Le Mall at 5?", "fr", "fr"),
        ("Je suis à la maison, see you", "en", "fr"),
    ],
)
def test_detect_language(text, fallback, expected):
    assert detect_language(text, fallback=fallback) == expected


def test_detect_language_defaults_to_english():
    assert detect_language("123") == "en"


VOICE = ("a.wav", b"voice", "audio/wav")


def recordings():
    return settings.local_storage_dir / "messages"


def recording(message):
    return recordings() / message["id"]


def age(*paths, minutes=20):
    old = time.time() - minutes * 60
    for path in paths:
        os.utime(path, (old, old))


def local_storage(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "storage_backend", "local")
    monkeypatch.setattr(settings, "local_storage_dir", tmp_path / "objects")


def test_expired_messages_are_removed(client):
    api, factory = client
    a, b, cid = pair(api)
    expired = sent(api, cid, a, audio=VOICE)
    kept = sent(api, cid, b, audio=VOICE)
    expired_text = sent(api, cid, a, "Text only")
    for message in (expired, expired_text):
        change(factory, message["id"], expires_at=now() - timedelta(seconds=1))

    api.portal.call(cleanup_once)

    assert not recording(expired).exists()
    assert recording(kept).exists()
    assert count(factory, models.Message) == 1
    assert count(factory, models.ObjectDeletion) == 0


def test_removing_contact_deletes_recordings(client):
    api, factory = client
    a, b, cid = pair(api)
    c, _, other = pair(api, "other@example.com", "third@example.com")
    removed = [sent(api, cid, a, audio=VOICE), sent(api, cid, b, audio=VOICE)]
    sent(api, cid, a, "Text only")
    kept = sent(api, other, c, audio=VOICE)

    assert api.delete(f"{BASE}/{cid}", headers=b).status_code == 204

    assert not any(recording(message).exists() for message in removed)
    assert recording(kept).exists()
    assert count(factory, models.Message) == 1
    assert count(factory, models.ObjectDeletion) == 0


def test_account_deletion_deletes_sent_and_received_recordings(client):
    api, factory = client
    a, b, cid = pair(api)
    c = headers(account(api, "other@example.com"))
    assert api.post(BASE, json={"email": "friend@example.com"}, headers=c).status_code == 202
    other = inbox(api, a)["requests"][0]["id"]
    assert api.post(f"{BASE}/{other}/accept", headers=a).status_code == 200
    removed = [sent(api, cid, a, audio=VOICE), sent(api, cid, b, audio=VOICE)]
    kept = sent(api, other, c, audio=VOICE)

    response = api.request("DELETE", "/api/v1/auth/me", json={"password": PASSWORD}, headers=b)
    assert response.status_code == 204, response.text

    assert not any(recording(message).exists() for message in removed)
    assert recording(kept).exists()
    assert count(factory, models.Message) == 1
    assert count(factory, models.ObjectDeletion) == 0


def test_orphan_reconciliation_keeps_referenced_recordings(client):
    api, _ = client
    a, _, cid = pair(api)
    message = sent(api, cid, a, audio=VOICE)
    # An abandoned upload, a half-written one, and one still inside the grace period.
    orphan, partial, recent = (recordings() / name for name in ("orphan", "partial.tmp", "new"))
    for path in (orphan, partial, recent):
        path.write_bytes(b"orphan")
    age(recording(message), orphan, partial)
    age(recent, minutes=5)

    report = api.portal.call(reconcile_orphans)

    assert report == {"orphan_objects_queued": 2}
    assert sorted(recordings().iterdir()) == sorted([recording(message), recent])


def test_orphan_reconciliation_reclaims_a_losing_concurrent_send(client, monkeypatch):
    import app.api.routes.messages as routes

    api, _ = client
    a, _, cid = pair(api)
    key = str(uuid4())
    first = sent(api, cid, a, audio=VOICE, client_id=key)
    real = routes.sent_before
    calls = []

    async def lost_race(*args):
        calls.append(args)
        return None if len(calls) == 1 else await real(*args)

    monkeypatch.setattr(routes, "sent_before", lost_race)
    assert sent(api, cid, a, audio=VOICE, client_id=key)["id"] == first["id"]
    files = list(recordings().iterdir())
    assert len(files) == 2
    age(*files)

    api.portal.call(reconcile_orphans)

    assert list(recordings().iterdir()) == [recording(first)]


def test_orphan_reconciliation_keeps_old_referenced_images(client):
    api, _ = client
    sid = create(api)
    frame = upload(api, sid)
    images = list((settings.local_storage_dir / "images").rglob("*.jpg"))
    assert len(images) == 2
    age(*images)

    assert api.portal.call(reconcile_orphans) == {"orphan_objects_queued": 0}

    url = f"/api/v1/sessions/{sid}/frames/{frame['id']}/image"
    for query in ("", "?original=true"):
        assert api.get(url + query).status_code == 200


def test_local_object_keys_match_stored_keys(tmp_path, monkeypatch):
    local_storage(tmp_path, monkeypatch)
    assert object_store.list_objects() == []
    keys = {"images/session/frame/original.jpg", "messages/recording"}
    for key in keys:
        object_store.put_image(key, b"content")
    assert {key for key, _ in object_store.list_objects()} == keys


def test_s3_listing_covers_images_and_recordings(monkeypatch):
    stored = ["images/session/frame/original.jpg", "messages/recording", "elsewhere/file"]

    class Bucket:
        def get_paginator(self, _):
            return self

        def paginate(self, Bucket, Prefix):
            yield {"Contents": [
                {"Key": key, "LastModified": now()} for key in stored if key.startswith(Prefix)
            ]}
            yield {}

    monkeypatch.setattr(settings, "storage_backend", "s3")
    monkeypatch.setattr(object_store, "client", Bucket)
    assert [key for key, _ in object_store.list_objects()] == stored[:2]


def test_deleting_a_recording_cannot_break_a_concurrent_upload(tmp_path, monkeypatch):
    local_storage(tmp_path, monkeypatch)
    object_store.put_image("messages/old", b"old")
    real = Path.write_bytes

    def delete_first(path, content):
        # Runs after the upload created the directory and before it writes the file.
        object_store.delete_image("messages/old")
        return real(path, content)

    monkeypatch.setattr(Path, "write_bytes", delete_first)
    object_store.put_image("messages/new", b"new")
    assert object_store.get_image("messages/new") == b"new"


def test_deleting_frame_images_removes_the_frame_directory(tmp_path, monkeypatch):
    local_storage(tmp_path, monkeypatch)
    object_store.put_image("images/session/frame/original.jpg", b"content")
    object_store.delete_image("images/session/frame/original.jpg")
    assert not (settings.local_storage_dir / "images" / "session" / "frame").exists()
