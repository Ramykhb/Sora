# Adaptive Feedback and Read Text

Read Text distinguishes readable text, partial results, unreadable text, and empty detections. An OCR timeout or an unavailable engine has its own status. Partial results keep the extracted words in reading order and support normal Read Aloud playback. A confidence value helps the engine select results. It does not establish that every word is correct or that the entire page is visible.

Use **Capture and read text** or choose an image in Read Text. A qualified framing hint can appear after capture if detected text touches the image edge or the largest detected text regions are small. The hint describes the visible text. It cannot determine the boundary of the full page. The preview does not run OCR or document geometry analysis. Framing and quality advice depend on the existing camera guidance preference.

| Interaction | English | French | Arabic |
| --- | --- | --- | --- |
| Low-light text capture | There isn’t enough light to read the text clearly. Try again in better light. | La lumière est insuffisante pour lire le texte. Réessayez avec un meilleur éclairage. | الإضاءة لا تكفي لقراءة النص بوضوح. حاول مرة أخرى بإضاءة أفضل. |
| Uncertain text at the edge | Some text is near the edge. Part of the page may be outside the image. | Le texte est près du bord. Une partie de la page est peut-être hors du cadre. | بعض النص قريب من الحافة. قد يكون جزء من الصفحة خارج الصورة. |
| Live assistance recovers | Live assistance has reconnected. | L’assistance en direct est reconnectée. | عاد اتصال المساعدة المباشرة. |

Explicit Read Text uploads and live text questions reuse pre-enhancement image quality, OCR confidence, and text regions from the selected Tesseract or PaddleOCR pass. Both use the face-redacted image. Framing advice requires credible text regions. A request that times out gets retry feedback. Explicit text reading skips scene inference. The existing processing warnings carry the results, and no new images or OCR geometry records are stored for feedback.

When the user reads again or takes a new camera capture, Sora compares the result with recent explicit reads in the same session and capture mode. Repeated issues keep their visual hint and suppress repeat spoken instructions. A newer view with reliably readable text can trigger a single recovery announcement. An old gallery image or another OCR pass on the same live frame cannot confirm recovery.

Live questions use structured stale-evidence and quality signals before considering compatibility hints in answer text. Ground visibility advice is relevant to walking assessments. Historical answers describe unavailable or insufficient saved evidence without asking the user to move the camera. Guided Search uses its existing confirmed state and can explain why a blurry cloud-assisted view is hard to verify. Sora Watch keeps its independent durable notices.

Camera or assistant connection feedback requires a previously connected stream and a connection state that persists for 1.2 seconds. A single pending guidance message shares the existing voice coordinator. A new task, a newer result, or an expired message invalidates pending advice. Message recordings, consent dialogue, user speech, active answers, and urgent alerts take precedence. The existing spoken-answer, mute, and camera guidance preferences apply. Guided Search retains its vibration setting.

The feature does not estimate camera motion from pixel data or promise that all text is captured. Post-capture guidance is the supported framing workflow.

## Performance checks

On a synthetic 560 × 280 English sign, five paired Docker runs with real Tesseract had median OCR latencies of 570.3 ms without geometry and 567.2 ms with geometry. The small difference falls within run-to-run variation. A separate 32-word benchmark with mocked recognition measured 1.278 ms without geometry and 1.544 ms with geometry, including image preprocessing. These measurements cover a single-image workflow. They do not predict the effect of lighting, motion, or perspective on phone captures.

Five-second WebRTC runs used a 720p synthetic source, a fixture detector, and mocked cloud inference. CPU time sums work across cores. Phase 2 values are from its earlier benchmark with the same scenarios.

| Search | Phase 2 preview FPS | Phase 3 preview FPS | Phase 3 mean detector latency | Phase 3 process CPU | Phase 3 peak queue |
| --- | ---: | ---: | ---: | ---: | ---: |
| None | 29.9 | 30.1 | 41.7 ms | 16.27 s | 0 |
| Local | 29.9 | 30.4 | 42.7 ms | 16.69 s | 0 |
| Cloud | 30.7 | 30.0 | 54.6 ms | 17.33 s | 1 |

Local centering took 607 ms in the Phase 3 run. The mocked cloud search used one request and face redaction took 2.80 seconds. The 1080p source relayed at 28.1 FPS in the existing 720p preview. These are synthetic results. Physical-device speech, haptics, camera interaction, and end-to-end obstacle-warning timing remain unverified.
