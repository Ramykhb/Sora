"""Progressive WAV frames generated exclusively by Supertonic."""
import asyncio
import base64
from io import BytesIO
import json
import wave

from app.services.ai import supertonic_speech


def _frame(content: bytes, rate: int) -> bytes:
    output = BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(content)
    data = base64.b64encode(output.getvalue()).decode()
    return (json.dumps({"type": "audio", "data": data}) + "\n").encode()


async def local_frames(text: str, language: str, owner: str = ""):
    """Generate one sentence at a time so the first can play while the next is made."""
    parts = supertonic_speech.segments(text) or [text]
    for index, part in enumerate(parts):
        audio = await asyncio.to_thread(supertonic_speech.synthesize, part, language, owner)
        with wave.open(BytesIO(audio), "rb") as wav:
            rate = wav.getframerate()
            pcm = wav.readframes(wav.getnframes())
        if index < len(parts) - 1:
            pcm += bytes(2 * (rate // 5))  # A short breath between sentences.
        size = 2 * (rate // 4)
        for start in range(0, len(pcm), size):
            yield _frame(pcm[start:start + size], rate)
    yield b'{"type":"done"}\n'
