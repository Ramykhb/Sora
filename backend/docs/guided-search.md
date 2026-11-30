# Guided Search

Start a live camera session with **“Hey Sora, start stream.”** When the camera is ready, ask Sora to find an object. The same controls are available by voice or through the Assistant’s question field and microphone button.

| Action | English | French | Lebanese Arabic |
| --- | --- | --- | --- |
| Start | Help me find my laptop | Aide-moi à trouver mon ordinateur | ساعدني لاقي اللابتوب |
| Find a familiar object | Guide me to the bottle | Guide-moi vers la bouteille | دلني على القنينة |
| Search for a specific attribute | Help me find a red backpack | Aide-moi à trouver un sac à dos rouge | ساعدني لاقي شنطة ظهر حمرا |
| Ask for status or position | What are you looking for? | Que cherches-tu ? | شو عم تفتش عليه؟ |
| Clarify a match | Choose the one on the left | Choisis celui à gauche | اختار يلي عالشمال |
| Pause | Pause search | Mets la recherche en pause | علّق البحث |
| Resume or extend | Continue searching | Continue à chercher | كمل دور |
| Cancel | Stop searching | Arrête de chercher | وقف البحث |

“Where is my laptop?” asks about a snapshot. “Alert me when you see a laptop” creates a presence watch. “Tell me when the laptop screen turns on” creates a condition watch. Use “Help me find” for arbitrary visual descriptions and “Guide me to” for familiar objects such as bottles and laptops. Normal route commands and historical questions follow their existing paths.

One search is kept in memory per live camera connection. A new search replaces the previous target. Search normally lasts 120 seconds (GUIDED_SEARCH_SECONDS). “Continue searching” can extend it up to a total of 300 seconds from the original start (GUIDED_SEARCH_MAX_SECONDS). Pausing a search leaves its deadline running. Pausing or ending the camera, switching cameras, and backgrounding the app end the search when the producer closes. Start a new search after the camera reconnects. If only the events connection reconnects, guidance resumes with fresh evidence from the same live producer.

Known detector classes reuse the existing live observations. Acquisition or a side change usually needs two consecutive observations. Centering or loss needs three. Position thresholds have a margin to reduce changes as a box jitters. When multiple objects match, select a side that uniquely identifies one in the camera view. A selected box is followed while nearby observations reliably overlap it. After a large camera move, use “Continue searching” to refresh the match.

Keys, color-qualified requests, and other targets the local detector cannot verify use Gemini when optional cloud analysis is enabled. Search selects a fresh frame (at most two seconds old by default) and completes face redaction and inference within the object-finder evidence budget (six seconds from capture by default). It creates no search history or extra retained frames. The shared Sora Watch scheduler permits one in-flight batch and starts batches at least WATCH_CHECK_SECONDS apart (10 seconds by default). When both types have eligible work on that camera, they alternate. A cloud position can take multiple checks to confirm. The result may describe several possible matches without identifying each one.

Guidance describes the camera image. A visual match provides a candidate to inspect. Low confidence, loss of view, poor lighting, and an unavailable camera each limit what Sora can confirm. Spoken cues use the shared speech coordinator and wait for user speech, recordings, message dialogues, SOS, and safety alerts. A newer position replaces an older pending one. With vibration enabled, acquisition and centering give distinct, brief feedback.

## Synthetic WebRTC verification

The WebRTC regression test streams a synthetic 720p source for five seconds per condition in Docker. It uses the real WebRTC relay and face redaction, a fixture detector, and a mocked Gemini response.

| Search | Preview FPS | Mean detector latency | Process CPU time | Peak detection queue |
| --- | ---: | ---: | ---: | ---: |
| None | 29.9 | 51.1 ms | 13.64 s | 0 |
| Local | 29.9 | 36.9 ms | 14.97 s | 1 |
| Cloud | 30.7 | 61.9 ms | 17.31 s | 1 |

Local centering took 651 ms in this run. The cloud run made one mocked request after 2.28 seconds of redaction processing. Its five-second window was shorter than the interval needed to confirm a second sample. CPU time sums work across cores. The cloud path redacts at the configured Gemini image size (1,024 pixels on the long edge by default), while the preview, detector cadence, OCR, and retention keep their existing resolution limits. Physical-device timing, live Gemini accuracy, and end-to-end obstacle warning latency remain unmeasured here.
