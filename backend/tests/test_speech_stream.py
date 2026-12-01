"""Only Supertonic can produce streamed speech, including failures and privacy paths."""
import asyncio
import json

import pytest

from app.core.config import settings
from app.core.errors import BackendError
from app.services.ai import speech_stream
from test_supertonic_speech import engine as engine


def test_authenticated_stream_filters_assistant_text_without_network_fallback(client, engine):
    api, _ = client
    response = api.post('/api/v1/speech/stream', json={'text': 'الطريق آمن', 'language': 'ar'})
    assert response.status_code == 200
    assert response.headers['content-type'] == 'application/x-ndjson'
    assert engine.calls[0][0] == 'لا تتوفر صور واضحة كافية للإجابة.'
    assert json.loads(response.content.splitlines()[-1]) == {'type': 'done'}
    assert api.post('/api/v1/speech/stream', json={'text': 'Hello', 'language': 'en'},
                    headers={'Authorization': ''}).status_code == 401


@pytest.mark.parametrize('path', ['/api/v1/speech/stream', '/api/v1/speech/synthesis'])
def test_disabled_supertonic_reports_unavailable_without_starting_generation(client, engine, monkeypatch, path):
    api, _ = client
    monkeypatch.setattr(settings, 'supertonic_enabled', False)
    response = api.post(path, json={'text': 'Hello', 'language': 'en'})
    assert response.status_code == 503
    assert engine.calls == []


def test_a_midstream_failure_does_not_replay_audio_from_another_voice(engine, monkeypatch):
    original = speech_stream.supertonic_speech.synthesize

    def synthesize(text, language, owner):
        if text.startswith('Second'):
            raise BackendError('Supertonic failed', 503, 'tts_unavailable')
        return original(text, language, owner)

    monkeypatch.setattr(speech_stream.supertonic_speech, 'synthesize', synthesize)

    async def exercise():
        chunks = []
        with pytest.raises(BackendError):
            async for chunk in speech_stream.local_frames('First sentence. Second sentence.', 'en'):
                chunks.append(json.loads(chunk))
        assert chunks and all(chunk['type'] == 'audio' for chunk in chunks)

    asyncio.run(exercise())
    assert len(engine.calls) == 1
