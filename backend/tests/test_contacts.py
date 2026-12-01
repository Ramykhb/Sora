"""Account contacts: recipient approval, privacy between the two sides, and removal."""

import asyncio
import importlib.util
from datetime import timedelta
from pathlib import Path
from uuid import UUID, uuid4

from sqlalchemy import String, create_engine, func, inspect, select, text

from app.db import models
from app.db.base import Base
from app.db.models.frame import now
from test_auth import account, headers

BASE = "/api/v1/contacts"


def pair(api, sender="friend@example.com", receiver="user@example.com"):
    """Returns (sender_headers, receiver_headers, contact_id) for an accepted contact."""
    a, b = headers(account(api, sender)), headers(account(api, receiver))
    assert api.post(BASE, json={"email": receiver}, headers=a).status_code == 202
    cid = api.get(BASE, headers=b).json()[0]["id"]
    assert api.post(f"{BASE}/{cid}/accept", headers=b).status_code == 200
    return a, b, cid


def count(factory, model):
    async def run():
        async with factory() as db:
            return await db.scalar(select(func.count()).select_from(model))

    return asyncio.run(run())


def test_request_and_approval(client):
    api, _ = client
    friend, user = account(api, "friend@example.com"), account(api, "user@example.com")
    a, b = headers(friend), headers(user)
    # Matched the way registration stores addresses.
    assert api.post(BASE, json={"email": " User@Example.COM "}, headers=a).status_code == 202

    assert api.get(BASE, headers=a).json() == []
    [pending] = api.get(BASE, headers=b).json()
    assert pending == {
        "id": pending["id"],
        "user_id": friend["user"]["id"],
        "display_name": "Person",
        "nickname": "",
        "email": "friend@example.com",
        "status": "pending",
        "incoming": True,
        "unread": 0,
    }

    accepted = api.post(f"{BASE}/{pending['id']}/accept", headers=b)
    assert accepted.status_code == 200
    assert accepted.json() == {**pending, "status": "accepted"}
    assert api.get(BASE, headers=b).json() == [accepted.json()]
    [mine] = api.get(BASE, headers=a).json()
    assert mine == {
        **accepted.json(),
        "user_id": user["user"]["id"],
        "email": "user@example.com",
        "incoming": False,
    }


def test_request_response_never_reveals_accounts(client):
    api, factory = client
    a = headers(account(api, "friend@example.com"))
    b = headers(account(api, "user@example.com"))

    def request(email, who):
        response = api.post(BASE, json={"email": email}, headers=who)
        return response.status_code, response.content

    expected = (202, b'{"status":"sent"}')
    assert request("nobody@example.com", a) == expected
    assert request("friend@example.com", a) == expected
    assert count(factory, models.Contact) == 0
    assert request("user@example.com", a) == expected  # existing account
    assert request("user@example.com", a) == expected  # duplicate
    assert request("friend@example.com", b) == expected  # reverse direction
    assert count(factory, models.Contact) == 1
    # The reverse request neither approved nor replaced the original one.
    [row] = api.get(BASE, headers=b).json()
    assert row["status"] == "pending" and row["incoming"] is True
    assert api.get(BASE, headers=a).json() == []


def test_only_recipient_can_accept_and_outsiders_get_404(client):
    api, factory = client
    a = headers(account(api, "friend@example.com"))
    b = headers(account(api, "user@example.com"))
    outsider = headers(account(api, "other@example.com"))
    assert api.post(BASE, json={"email": "user@example.com"}, headers=a).status_code == 202
    cid = api.get(BASE, headers=b).json()[0]["id"]

    assert api.post(f"{BASE}/{cid}/accept", headers=a).status_code == 404
    for who in (outsider, None):  # None keeps the fixture's administrator credentials.
        assert api.post(f"{BASE}/{cid}/accept", headers=who).status_code == 404
        assert api.delete(f"{BASE}/{cid}", headers=who).status_code == 404
        assert api.get(BASE, headers=who).json() == []
    assert api.post(f"{BASE}/{uuid4()}/accept", headers=b).status_code == 404

    assert count(factory, models.Contact) == 1
    assert api.get(BASE, headers=b).json()[0]["status"] == "pending"


def test_nicknames_are_private_to_each_side(client):
    api, _ = client
    a, b, cid = pair(api)
    outsider = headers(account(api, "other@example.com"))
    url = f"{BASE}/{cid}"

    result = api.patch(url, json={"nickname": "  My \n  user  "}, headers=a)
    assert result.status_code == 200
    assert result.json()["nickname"] == "My user"
    assert result.json()["email"] == "user@example.com"
    assert api.patch(url, json={"nickname": "سامي"}, headers=b).status_code == 200
    assert api.get(BASE, headers=a).json()[0]["nickname"] == "My user"
    assert api.get(BASE, headers=b).json()[0]["nickname"] == "سامي"

    assert api.patch(url, json={"nickname": "Intruder"}, headers=outsider).status_code == 404
    assert api.patch(url, json={"nickname": "Intruder"}).status_code == 404  # administrator
    assert api.patch(url, json={"nickname": "x" * 81}, headers=a).status_code == 422
    assert api.patch(url, json={"nickname": " " + "x" * 80 + " "}, headers=a).status_code == 200
    cleared = api.patch(url, json={"nickname": "   "}, headers=a)
    assert cleared.status_code == 200 and cleared.json()["nickname"] == ""
    assert api.get(BASE, headers=b).json()[0]["nickname"] == "سامي"

    assert api.post(BASE, json={"email": "other@example.com"}, headers=a).status_code == 202
    pending = api.get(BASE, headers=outsider).json()[0]["id"]
    for who in (a, outsider):
        response = api.patch(f"{BASE}/{pending}", json={"nickname": "Early"}, headers=who)
        assert response.status_code == 403


def test_unread_counts_only_my_unheard_unexpired_messages(client):
    api, factory = client
    a, b, cid = pair(api)
    sender = UUID(api.get(BASE, headers=b).json()[0]["user_id"])
    receiver = UUID(api.get(BASE, headers=a).json()[0]["user_id"])

    async def seed():
        later = now() + timedelta(days=1)
        async with factory() as db:
            for extra in ({}, {}, {"heard_at": now()}, {"expires_at": now() - timedelta(days=1)}):
                db.add(models.Message(**{
                    "contact_id": UUID(cid), "sender_id": sender, "recipient_id": receiver,
                    "client_id": uuid4(), "text": "Hello", "language": "en", "expires_at": later,
                    **extra,
                }))
            await db.commit()

    asyncio.run(seed())
    assert api.get(BASE, headers=b).json()[0]["unread"] == 2
    assert api.get(BASE, headers=a).json()[0]["unread"] == 0
    renamed = api.patch(f"{BASE}/{cid}", json={"nickname": "Friend"}, headers=b)
    assert renamed.json()["unread"] == 2

    # Removing the contact removes the conversation.
    assert api.delete(f"{BASE}/{cid}", headers=a).status_code == 204
    assert count(factory, models.Message) == 0


def test_either_side_can_remove(client):
    api, factory = client
    a, b, cid = pair(api)
    for remover in (a, b):
        assert api.delete(f"{BASE}/{cid}", headers=remover).status_code == 204
        assert api.get(BASE, headers=a).json() == []
        assert api.get(BASE, headers=b).json() == []
        assert count(factory, models.Contact) == 0
        assert api.post(BASE, json={"email": "user@example.com"}, headers=a).status_code == 202
        [row] = api.get(BASE, headers=b).json()
        assert row["status"] == "pending" and row["id"] != cid
        cid = row["id"]
        assert api.post(f"{BASE}/{cid}/accept", headers=b).status_code == 200


def test_requests_are_rate_limited(client):
    api, _ = client
    a = headers(account(api, "friend@example.com"))
    for _ in range(10):
        assert api.post(BASE, json={"email": "nobody@example.com"}, headers=a).status_code == 202
    assert api.post(BASE, json={"email": "nobody@example.com"}, headers=a).status_code == 429


def test_contacts_require_sign_in(client):
    api, _ = client
    assert api.get(BASE, headers={"Authorization": ""}).status_code == 401


def test_contact_lookups_by_either_side_are_indexed():
    table = Base.metadata.tables["contacts"]
    assert {index.name for index in table.indexes} == {
        "ix_contacts_requester_id",
        "ix_contacts_recipient_id",
    }


def test_migration_matches_models_and_downgrades(tmp_path):
    from alembic.migration import MigrationContext
    from alembic.operations import Operations

    path = Path(__file__).resolve().parents[1] / "migrations/versions/0012_voice_messages.py"
    spec = importlib.util.spec_from_file_location("message_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert migration.down_revision == "0011_normalized_frame_search"
    engine = create_engine("sqlite:///" + str(tmp_path / "migration.db"))
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE users (id CHAR(32) PRIMARY KEY)"))
        migration.op = Operations(MigrationContext.configure(connection))
        migration.upgrade()
        side_spec = importlib.util.spec_from_file_location(
            "account_message_migration", path.with_name("0014_account_messages.py"),
        )
        side_migration = importlib.util.module_from_spec(side_spec)
        side_spec.loader.exec_module(side_migration)
        assert side_migration.down_revision == "0013_sora_watch"
        side_migration.op = Operations(MigrationContext.configure(connection))
        side_migration.upgrade()
        schema = inspect(connection)
        for name in ("contacts", "messages"):
            table = Base.metadata.tables[name]
            columns = {column["name"]: column for column in schema.get_columns(name)}
            assert {key: value["nullable"] for key, value in columns.items()} == {
                column.name: column.nullable for column in table.columns
            }
            lengths = {c.name: c.type.length for c in table.columns if isinstance(c.type, String)}
            assert {key: columns[key]["type"].length for key in lengths} == lengths
            assert {index["name"] for index in schema.get_indexes(name)} == {
                index.name for index in table.indexes
            }
            keys = schema.get_foreign_keys(name)
            assert len(keys) == len(table.foreign_keys)
            assert all(key["options"].get("ondelete") == "CASCADE" for key in keys)
        uniques = {
            tuple(item["column_names"])
            for name in ("contacts", "messages")
            for item in schema.get_unique_constraints(name)
        }
        assert uniques == {("pair_key",), ("sender_id", "client_id")}
        side_migration.downgrade()
        migration.downgrade()
        assert inspect(connection).get_table_names() == ["users"]
    engine.dispose()
