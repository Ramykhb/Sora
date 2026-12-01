"""Same account, two independently authenticated dashboard/mobile sessions."""
from uuid import uuid4

from app.db import models
from test_auth import PASSWORD, account, headers
from test_contacts import BASE, count
from test_messages import change, heard, inbox, listing, send, sent


def paired_clients(api):
    mobile_login = account(api, 'Same@Example.com')
    dashboard_login = api.post('/api/v1/auth/login', json={
        'email': 'same@example.com', 'password': PASSWORD,
    }).json()
    mobile = {**headers(mobile_login), 'X-Message-Client': 'mobile'}
    dashboard = {**headers(dashboard_login), 'X-Message-Client': 'dashboard'}
    return mobile, dashboard


def test_same_email_connects_automatically_and_channel_is_stable(client):
    api, factory = client
    mobile, dashboard = paired_clients(api)
    [phone_peer] = api.get(BASE, headers=mobile).json()
    [web_peer] = api.get(BASE, headers=dashboard).json()
    assert phone_peer['id'] == web_peer['id']
    assert phone_peer['display_name'] == 'Dashboard'
    assert web_peer['display_name'] == 'Mobile'
    assert phone_peer['email'] == web_peer['email'] == 'same@example.com'
    assert phone_peer['status'] == web_peer['status'] == 'accepted'
    assert inbox(api, mobile)['requests'] == []
    assert inbox(api, dashboard)['contacts'][0]['id'] == phone_peer['id']
    assert count(factory, models.Contact) == 1
    assert api.post(BASE, json={'email': 'other@example.com'}, headers=dashboard).status_code == 405
    assert api.delete(f"{BASE}/{phone_peer['id']}", headers=mobile).status_code == 405


def test_text_voice_and_delivery_states_remain_directional(client):
    api, _ = client
    mobile, dashboard = paired_clients(api)
    cid = inbox(api, mobile)['contacts'][0]['id']
    message = sent(api, cid, dashboard, 'Can you hear this?')
    assert message['outgoing'] is True
    assert inbox(api, dashboard)['messages'] == []
    box = inbox(api, mobile)
    assert box['contacts'][0]['unread'] == 1
    assert box['messages'][0]['outgoing'] is False
    assert box['messages'][0]['sender_name'] == 'Dashboard'
    assert heard(api, message['id'], dashboard).status_code == 404
    first_heard = heard(api, message['id'], mobile).json()['heard_at']
    assert first_heard
    assert heard(api, message['id'], mobile).json()['heard_at'] == first_heard
    assert inbox(api, mobile)['contacts'][0]['unread'] == 0

    reply = sent(api, cid, mobile, 'Yes', audio=('reply.m4a', b'voice recording', 'audio/mp4'))
    assert reply['outgoing'] and reply['has_audio']
    assert inbox(api, mobile)['messages'] == []
    web = inbox(api, dashboard)
    assert web['contacts'][0]['unread'] == 1
    assert web['messages'][0]['id'] == reply['id']
    assert web['messages'][0]['sender_name'] == 'Mobile'
    assert web['messages'][0]['outgoing'] is False
    assert listing(api, cid, dashboard)[0]['replied_at']
    assert [row['outgoing'] for row in listing(api, cid, dashboard)] == [True, False]
    assert [row['outgoing'] for row in listing(api, cid, mobile)] == [False, True]
    recording = api.get(f"/api/v1/messages/{reply['id']}/audio", headers=dashboard)
    assert recording.status_code == 200 and recording.content == b'voice recording'


def test_same_side_sends_do_not_answer_its_own_messages_and_retries_are_idempotent(client):
    api, _ = client
    mobile, dashboard = paired_clients(api)
    cid = inbox(api, mobile)['contacts'][0]['id']
    client_id = str(uuid4())
    first = sent(api, cid, dashboard, 'First', client_id=client_id)
    heard(api, first['id'], mobile)
    sent(api, cid, dashboard, 'Another message')
    assert listing(api, cid, dashboard)[0]['replied_at'] is None
    assert sent(api, cid, dashboard, 'First', client_id=client_id)['id'] == first['id']
    assert send(api, cid, mobile, 'Wrong direction', client_id=client_id).status_code == 409
    assert len(listing(api, cid, mobile)) == 2


def test_other_accounts_cannot_read_send_hear_or_download_even_as_admin(client):
    api, _ = client
    mobile, dashboard = paired_clients(api)
    cid = inbox(api, mobile)['contacts'][0]['id']
    message = sent(api, cid, mobile, 'Private', audio=('reply.m4a', b'private', 'audio/mp4'))
    outsider = {**headers(account(api, 'other@example.com')), 'X-Message-Client': 'dashboard'}
    for who in [outsider, {**dict(api.headers), 'X-Message-Client': 'dashboard'}]:
        assert api.get(f'{BASE}/{cid}/messages', headers=who).status_code == 404
        assert send(api, cid, who, 'Intrusion').status_code == 404
        assert heard(api, message['id'], who).status_code == 404
        assert api.get(f"/api/v1/messages/{message['id']}/audio", headers=who).status_code == 404
        assert inbox(api, who)['messages'] == []
        assert inbox(api, who)['contacts'][0]['id'] != cid


def test_expired_messages_still_disappear_from_inbox_thread_and_audio(client):
    from datetime import timedelta
    from app.db.models.frame import now
    api, factory = client
    mobile, dashboard = paired_clients(api)
    cid = inbox(api, mobile)['contacts'][0]['id']
    row = sent(api, cid, mobile, 'Expired', audio=('reply.m4a', b'private', 'audio/mp4'))
    change(factory, row['id'], expires_at=now() - timedelta(seconds=1))
    assert inbox(api, dashboard)['messages'] == []
    assert listing(api, cid, dashboard) == []
    assert heard(api, row['id'], dashboard).status_code == 404
    assert api.get(f"/api/v1/messages/{row['id']}/audio", headers=dashboard).status_code == 404


def test_legacy_history_is_retained_separately_and_new_clients_cannot_send_to_it(client):
    from test_contacts import pair
    api, factory = client
    old_dashboard, old_mobile, legacy_id = pair(api)
    original = sent(api, legacy_id, old_dashboard, 'Existing conversation')
    current = {**old_mobile, 'X-Message-Client': 'mobile'}
    box = inbox(api, current)
    assert box['requests'] == box['messages'] == []
    assert box['contacts'][0]['id'] != legacy_id
    assert api.get(f'{BASE}/{legacy_id}/messages', headers=current).status_code == 404
    assert send(api, legacy_id, current, 'Wrong conversation').status_code == 404
    assert listing(api, legacy_id, old_mobile)[0]['id'] == original['id']
    assert count(factory, models.Message) == 1


def test_dashboard_cors_preflight_allows_message_direction(client):
    api, _ = client
    result = api.options('/api/v1/contacts', headers={
        'Origin': 'http://localhost:3000',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'authorization,x-message-client',
    })
    assert result.status_code == 200
    assert 'X-Message-Client' in result.headers['access-control-allow-headers']
