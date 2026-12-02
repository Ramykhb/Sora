# Presentation stabilization

## Run the updated build

From the repository root, recreate the API and Ollama so they pick up the updated defaults and any changes to backend/.env. Start TURN if this setup uses the Compose WebRTC profile.

```powershell
Set-Location backend
docker compose --profile app --profile webrtc up -d --build --force-recreate api ollama
docker compose --profile webrtc up -d turn
docker compose logs -f api ollama
```

To preview the updated dashboard from the repository root, run the following in a separate terminal.

```powershell
Set-Location dashboard
npm run build
npm run preview -- --host 0.0.0.0
```

A running Expo development client can reload the updated JavaScript from Metro. An installed standalone IPA needs a build with the updated bundle to pick up the shorter mobile Guided Search cues. Backend and dashboard behavior is available to an existing mobile build after the API is recreated. The demo can use the existing IPA with the older speech wording.

## Runtime defaults

| Setting | Default | Effect |
| --- | ---: | --- |
| HISTORICAL_ANSWER_TIMEOUT_SECONDS | 8 | Bounds history analysis, including retrieval and model waiting. A timed-out request still returns a saved Q&A result. |
| ENRICHMENT_BUDGET_SECONDS | 20 | Caps background caption and embedding wait per frame. |
| ENRICHMENT_INTERVAL_SECONDS | 20 | Adds a pause between background frame jobs. Existing bounded retries and retained metadata remain available. |
| MODEL_THREADS | 2 | Compose default for Ollama inference was four threads. |
| OLLAMA_CPUS | 2.0 | Compose default Ollama CPU limit was four CPUs. |

Existing entries in backend/.env take precedence. If Docker reports one available CPU on the presentation machine, start with MODEL_THREADS=1, DETECTOR_THREADS=1, OCR_THREADS=1, and SUPERTONIC_THREADS=1. If that machine still struggles to save memory during live use, SAMPLE_INTERVAL_SECONDS=2 reduces saved-frame sampling while leaving preview, detection, and warning cadence in place. These are per-project settings. Recreate the affected API and Ollama containers after applying them.

Background frame OCR skips a busy Paddle worker and saves the rest of the frame’s metadata. Requested OCR and the independent stop-sign scanner keep their existing wait behavior. Captions and embeddings are reused when available. Use API logs to inspect history routing, retrieval time, vision queue and inference time, speech cache hits and elapsed time, and cloud-search failure categories.

## Controlled verification

Five requests for “What did you see earlier?” reused the same retained frame, the same API test fixture, and mocked embedding and vision calls with 150 ms of latency each. Median response time was **368.1 ms before** and **39.2 ms after**. The baseline made two model calls per request. The metadata path made zero. These figures describe the controlled test.

With one selected session and a healthy events socket, the polling configuration changes from roughly 69 to 20 HTTP requests per minute before manual actions and reconnects. This estimate uses the configured intervals and unpaginated response counts. The browser also skips viewer offers while the selected session has no WebRTC publisher, and starts its retry backoff at eight seconds after a 409.

The current single-CPU installation, real cloud accuracy, on-device speech timing, and live FPS require a device retest.

## Physical-device checklist

1. Start Live Assistance with the iPhone and dashboard signed into the same account. Confirm that the dashboard attaches when the publisher appears. Stop and restart the stream and check that the preview recovers.
2. Ask “What objects can you detect?” on the phone. Check the visible reply and spoken output. Verify an urgent warning still takes priority.
3. Show a bottle and a readable sign. Ask “What did you detect before?”, “When did you last see a bottle?”, and “What did the sign say earlier?” Check that the replies appear in Q&A History with the right saved frames and local time.
4. Ask a question about a saved visual attribute, such as bottle color. Check that an unavailable model returns a bounded answer instead of leaving the screen on Thinking. Try the same history question with a manual time filter on the dashboard.
5. Turn obstacle detection off and guide Sora to a locally detected object. Check acquisition, centering, and cancellation. Try keys or a blue book and distinguish waiting for a fresh view, expired evidence, provider errors, and a valid no-match response. Open Live Stream during an active search and check the countdown and stale-position behavior.
6. Confirm a working presence alert and keyboard-light Watch, then ask when the confirmed light event was observed. Check that an opposite light state does not reuse the same event.
7. In Q&A History, play an answer, stop it while preparing, then play another. Test message playback and a voice recording separately. Confirm that the rate buttons and synthesis test tools are absent from the dashboard.
