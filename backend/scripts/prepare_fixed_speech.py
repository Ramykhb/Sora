"""Generate mobile's fixed Supertonic prompts; JSON stdin, WAV tar archive stdout."""
import contextlib
import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import wave

from app.core.config import settings
from app.services.ai import supertonic_speech


def main():
    prompts = json.load(sys.stdin)
    profile = f"supertonic-3-{settings.supertonic_voice}-{settings.supertonic_steps}-v1"
    cache = Path('/tmp/sora-fixed-speech')
    cache.mkdir(exist_ok=True)
    entries = []
    for index, prompt in enumerate(prompts):
        key = hashlib.sha256(f"{profile}\0{prompt['language']}\0{prompt['text']}".encode()).hexdigest()[:24]
        path = cache / f'{key}.wav'
        if not path.exists():
            # Some model libraries print progress on stdout; reserve it for the archive.
            with contextlib.redirect_stdout(sys.stderr):
                data = supertonic_speech.synthesize(prompt['text'], prompt['language'])
            path.write_bytes(data)
        with wave.open(str(path)) as audio:
            if audio.getnframes() == 0:
                raise ValueError('Empty generated audio')
        entries.append({**prompt, 'file': path.name})
        print(f"Generated {index + 1}/{len(prompts)}: {prompt['id']}", file=sys.stderr, flush=True)
    manifest = json.dumps({'profile': profile, 'entries': entries}, ensure_ascii=False).encode()
    with tarfile.open(fileobj=sys.stdout.buffer, mode='w|') as archive:
        info = tarfile.TarInfo('manifest.json')
        info.size = len(manifest)
        archive.addfile(info, io.BytesIO(manifest))
        for entry in entries:
            archive.add(cache / entry['file'], arcname=entry['file'])


if __name__ == '__main__':
    main()
