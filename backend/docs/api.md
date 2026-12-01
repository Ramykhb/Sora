# Client contract

All HTTP data endpoints start with `/api/v1` and require `Authorization: Bearer <access_token>` from `POST /auth/login`. Register first at `POST /auth/register`. See [authentication.md](authentication.md) for the complete account, token refresh, logout, recovery and administrator API. Regular users only access their own capture sessions; administrators can inspect all. Cross-user resource requests return 404. HTTP response headers include request ID and duration. `/health` is public liveness; `/ready` requires an administrator. OpenAPI: `/docs` and `/openapi.json`.

## Sessions and images

- `POST /sessions`: JSON `{"consent":true,"language":"en","alerts_enabled":false}`. Returns persisted `id` and expiry.
- `GET /sessions`: paginated sessions; `GET/PATCH/DELETE /sessions/{id}` for details, language/alert preference changes and full deletion.
- `POST /sessions/{id}/close`: stop capture but keep retained memory until expiry.
- `POST /sessions/{id}/frames`: multipart `image`, optional `force` and timezone-aware `captured_at`. Returns `status=stored` plus frame, or `status=rejected` with `too_dark`, `too_blurry`, `duplicate`, or `uninformative`.
- `GET /sessions/{id}/frames`: newest-first timeline, optional `since`, `until`, `limit` (1–200), `offset`.
- `GET /sessions/{id}/frames/search?q=...`: semantic plus lexical memory search; optional time range and limit.
- `GET /sessions/{id}/frames/{frame_id}`: metadata. `/image` returns processed JPEG; `?original=true` returns sanitized pre-enhancement JPEG. Both variants have detected faces blurred before storage and require authentication.
- `DELETE /sessions/{id}/frames/{frame_id}`: metadata deletion and object deletion with retry on storage outage.

Mobile Read Text uploads use `force=true` with the optional multipart field `ocr_feedback=true`. The frame’s existing `processing_warnings` list can describe a partial reading, plausible small text or cropping, weak image quality, or an OCR failure. Readable text remains in `ocr_text`. Live streaming uses its existing frame selection. See [Adaptive Feedback and Read Text](adaptive-feedback.md).

Do not form public S3 URLs. Images are served through the authenticated API. Input EXIF metadata is removed and originals are resized to the configured limit. Expired records are immediately excluded from reads, even before cleanup runs.

## Questions and speech

- `POST /sessions/{id}/questions`: JSON `question`, optional `language` (en/fr/ar), `scope` (auto/recent/memory), timezone-aware `since`/`until`, and IANA `timezone` for natural clock-time questions. Returns persisted question/answer, uncertainty, evidence IDs, warnings and latency.
- Auto selects recent evidence for current questions and memory for recognized historical or time-based questions. “Five minutes ago” searches a ±1-minute window; “around 2:30 PM” uses ±5 minutes in the device timezone. “Last fifteen minutes” and “between 3 PM and 4 PM” use their stated bounds. Explicit `since`/`until` override interpreted time. Ambiguous clock times ask for clarification. Recent evidence is at most `RECENT_EVIDENCE_SECONDS` old; memory must never be used as a current view.
- “Yesterday” (also `hier`, `أمس`, and `البارحة`) searches the previous calendar day in the supplied timezone, excluding today's midnight. Missing/invalid timezones and unsupported day-plus-clock phrases ask for clarification. Only retained images can be returned; expired or missing images never fall back to the current view. Mobile and dashboard question clients automatically supply their device/browser timezone unless explicitly provided.
- `POST /sessions/{id}/questions/audio`: multipart `audio`, optional `language`, `scope`, and `timezone`. Returns the same answer schema and saves the recognized transcript. The uploaded audio is not retained.
- `GET /sessions/{id}/questions`: paginated history. `GET /sessions/{id}/questions/{question_id}`: one record.
- `GET /sessions/{id}/questions/{question_id}/audio`: WAV of that answer.
- `POST /sessions/{id}/questions/{question_id}/feedback`: JSON `rating` (correct/incorrect/unsure), optional notes.
- `POST /speech/transcriptions`: multipart audio and optional language; transcript and detected language.
- `POST /speech/synthesis`: JSON `text`, `language`, optional `provider` (`default`, or `local` to read private text as written); Supertonic WAV response. Removed providers are rejected. A Supertonic failure returns 503 without another voice.
- `POST /speech/stream`: JSON `text`, `language`; newline-delimited WAV frames (`{"type":"audio","data":...}`) followed by `{"type":"done"}`.

Current-view questions select the newest retained frame without a semantic embedding request. While streaming, a question can save a fresh received snapshot even when ordinary sampling rejects stationary duplicates. The original timestamps of old frames are never changed. Evidence must still be fresh after inference. Explicit text-reading questions use retained OCR as model context; visual appearance/location questions use actual camera images. Multiple views are combined into one bounded, numbered contact sheet, with panel-to-frame mapping and full-resolution OCR in the context.

Simple current-view object overviews (“What is in front of me?”, including French/Arabic equivalents) use detector labels directly. A matched source image is retained with `enrichment_status=skipped`, objects and no OCR/caption/embedding, independently of the regular memory-processing lock. Answers are explicitly uncertain about detector coverage and cite that image. Detected objects may include a coarse monocular distance band (“about 5 meters in front of you”), never a precise measurement. `CURRENT_ANSWER_TIMEOUT_SECONDS` defaults to 8 and bounds current-view processing, including preprocessing and model-queue waits. Timeout returns an uncertain answer with `current_view_timeout`; evidence freshness checks remain enabled. Memory-scope questions still use generative inference.

Walking/route questions, including “Is it safe to walk?”, “Can I walk forward?” and “Is the path clear?”, also bypass generative inference. They return supported object names and camera-relative left/center/right locations with explicit route uncertainty. These questions force current scope and require evidence within `DETECTION_MAX_AGE_SECONDS` (default two seconds), both before answering and at final evidence validation. Selecting Memory cannot turn an old frame into a current route observation. No response establishes walking/crossing permission. Detected objects may carry a coarse monocular distance band rather than a measurement.

## Sora Watch

Set the session field “watches_enabled” through session creation or PATCH. This controls visual watches independently of “alerts_enabled”. Existing sessions and older clients that leave “watches_enabled” unset inherit the obstacle setting. An explicit true or false separates the controls.

- **GET /detection-watches** lists the caller’s watches with their status, expiration, next scheduled check, conditions, last reliable observation and latest result. An active camera feed is required to report active monitoring.
- **POST /detection-watches/commands** accepts JSON with “command” (up to 500 characters) and “language” (en/fr/ar). Returns “answer”, “uncertain”, and “warnings”. It accepts visual-condition and schedule commands plus management. Legacy presence creation remains available through session questions.
- **PUT /detection-watches/{id}** edits a legacy presence target. **POST /detection-watches/{id}/recheck** confirms the intended target for an eligible watch. **DELETE /detection-watches/{id}** cancels one. **DELETE /detection-watches** cancels the caller’s pending watches.
- **GET /detection-watches/notices** returns up to 30 unheard results, oldest first, with a persistent ID, “observed_at” for actual camera evidence, and “created_at” for the update itself. **POST /detection-watches/notices/{id}/heard** acknowledges a result and returns 204. Results belong to the account and do not grant access to a live stream.

The same command parser is used for text and camera voice questions. See [Sora Watch behavior and limits](sora-watch.md).

## Guided Search

- **POST /sessions/{session_id}/stream/guided-search** accepts “command” (up to 240 characters) and “language” (en/fr/ar). The session owner can start, pause, continue, cancel, choose a match, or ask for status. The response includes “search” (an update or null), “message”, and “language”. Starting requires a fresh camera view and replaces any existing search on that camera connection.
- **GET /sessions/{session_id}/stream/guided-search** returns the owner’s current “search”, or null if there is no active search. Use it after reconnecting the events socket.
- Owners receive search updates through the existing session events socket. A “guided_search” payload can appear on an observation or on a standalone event. “revision” changes with confirmed guidance. “observed_at” records evidence capture time and “evidence_until” bounds its use. “expires_at” is the search deadline.

The session questions endpoint continues to handle snapshot descriptions, object questions, older evidence, and Watch requests. See [Guided Search commands and limitations](guided-search.md).

## Account messages

All messaging endpoints require a bearer token. Current clients send `X-Message-Client: dashboard` or `X-Message-Client: mobile`; CORS allows this header. It chooses conversation direction only, never account identity or authorization. Both clients sign in to the same account (normalized email). Administrators have no extra messaging access.

`GET /contacts` automatically returns one accepted account conversation, with the existing `{id, user_id, display_name, nickname, email, status, incoming, unread}` shape. The ID is stable across sessions and shared by both clients. The peer is called **Mobile** from the dashboard and **Dashboard** from the phone; `email` is the signed-in account's email. No contact creation, approval, or removal is needed. Unread counts include only incoming messages for this client side. `POST /contacts` with a client-side header and `DELETE /contacts/{id}` for an account conversation return 405.

The legacy email-contact endpoints remain available to older clients without this header. Legacy records and recordings are preserved separately; they are not mixed into the automatic account inbox. A current client cannot read or send to a legacy contact through messaging endpoints.

A message is `{id, contact_id, sender_id, sender_name, text, language, has_audio, outgoing, created_at, heard_at, replied_at}`. `sender_name` identifies Dashboard or Mobile for an account conversation, `language` is en/fr/ar, and times are UTC.

- `GET /contacts/{id}/messages`: a page of the newest messages, ordered oldest first; `limit` (1-100, default 100) and `offset` count back from the newest.
- `POST /contacts/{id}/messages`: multipart UUID `client_id`, optional `text` (up to 1,000 characters), optional `language` (en/fr/ar, used when the text does not identify one) and optional `audio` (`audio/mp4`, `audio/m4a`, `audio/x-m4a`, `audio/webm` or `audio/wav`, within the upload limit). Text or a recording is required. Returns 201. Repeating a `client_id` returns the stored message; reusing it for another conversation or client side returns 409. Sending marks every heard message from that contact as replied.
- `GET /messages/inbox`: `{requests, contacts, messages}`, where `messages` are incoming messages not yet replied to, oldest first.
- `POST /messages/{id}/heard`: incoming client side only; records the first time heard and returns the message.
- `GET /messages/{id}/audio`: the recording, for either client of the same account, with `Cache-Control: no-store`.

Listing or sending to a pending contact returns 403. Missing, foreign, removed and expired resources return 404.

Messages are kept `MESSAGE_RETENTION_DAYS` (default 30, 1-365), independently of camera retention; the expiry is fixed when each message is sent. Recordings are deleted through the retrying object deletion outbox on expiry, contact removal and account deletion (sent and received).

## Live camera and events

`GET /sessions/{id}/stream/config` returns ICE servers (including temporary TURN credentials), transport policy and the sampling interval. Native mobile and web publishers attach a sending video track, wait for ICE candidates (the mobile app can proceed once a TURN relay candidate is available), then POST their `{"type":"offer","sdp":"..."}` to `/stream/offer` with bearer authorization. The answer includes `sdp`, `type` and `connection_id`. There is one producer per capture session.

Dashboard clients create a `recvonly` video transceiver, gather ICE and POST their offer to `/stream/viewer/offer`. The backend subscribes them to the producer's video through `MediaRelay` with unbuffered live tracks. They receive continuous RTP video, independently of sampled/saved frames. At most `MAX_STREAM_VIEWERS` viewers (default 8) may join each producer.

Clients POST `/stream/connections/{connection_id}/refresh` every 20 seconds to renew media authorization using the current access token, and DELETE that URL to release their own peer. These endpoints enforce session ownership. Connections are revalidated every second; expiry/revocation, session closure and producer termination close affected media peers. Cleanup uses connection IDs so an old screen cannot close its replacement producer. `DELETE /stream` closes the producer and all viewers.

The backend decodes received video and extracts a JPEG at `DETECTION_INTERVAL_SECONDS` (default **0.25 seconds**). An independent newest-only queue runs bounded-resolution object detection, without OCR, deduplication, storage or generative AI. `observation` events carry `id`, `captured_at`, `expires_at`, `width`, `height`, `detected_objects` and `latency_ms`. These are short-lived observations, not retained frames. Expired results are discarded on the server and client. Detection timings start at server receipt; they exclude capture, upstream transport and speech onset.

Memory is sampled from detected frames at `SAMPLE_INTERVAL_SECONDS` (default **1 second**), reusing the same image's boxes before running OCR/storage independently. `frames_received` counts video frames; `frames_sampled` counts memory samples, and saved/rejected/dropped counters describe the memory queue. `detection_frames_dropped` describes the live queue. Video and live detection continue while memory processing runs. `/stream/status` includes a fresh `observation` or null, `detection_error` and both queue counters.

Legacy integrations may still send binary JPEGs to `/stream/frames` or consume `/stream/preview.jpg` / `/stream/live.mjpeg`. The mobile publisher and dashboard playback use WebRTC rather than these compatibility endpoints. Configure a reachable TURN relay for Docker or NAT; exposing the HTTP API alone does not expose WebRTC media.

By default, live frames are saved after OCR and detection, without waiting for captioning or embeddings. `frame_stored` includes `enrichment_status=pending`; `frame_updated` carries the same frame after background AI work completes or fails. States are `pending`, `processing`, `complete`, `failed`, and `skipped`. Only `MAX_PENDING_ENRICHMENTS` pending descriptions per session are admitted; superseded frames keep their OCR/objects/images with status `skipped` and are backfilled when live admission is idle. Deliberate object-only evidence snapshots remain skipped. Failures retry with exponential backoff (`ENRICHMENT_RETRY_SECONDS`, default 30), up to `ENRICHMENT_MAX_ATTEMPTS` total attempts (default 3). Metadata includes `enrichment_attempts` and `enrichment_retry_at`; retry schedules survive restarts. In-progress inference is allowed to finish. `processing_ms` measures initial processing/storage work; `enrichment_ms` records later AI time, excluding the pending database wait. Clients merge updates by frame ID and retain capture-time ordering. Deleted or expired frames are never recreated. Uploads retain their synchronous behavior. The detector warms up at startup when its prepared weights exist.

Live images without OCR or detections are provisional (`information_check_pending`). A confident uninformative scene assessment removes such frames and their stored objects through the deletion outbox, publishing `frame_deleted`. Explicit captures, uncertain assessments, and frames containing OCR/objects are preserved. Historical subject searches require cosine similarity of at least `RETRIEVAL_MIN_SIMILARITY` (default 0.45) or at least 50% meaningful lexical-term coverage. Stop words do not establish relevance. If no candidate qualifies, search returns no frames and `no_relevant_evidence`; question answering abstains before calling the vision model. Generic observation requests still use chronology, and explicit time bounds continue to restrict all candidates.

Connect another WebSocket to `/api/v1/sessions/{id}/events` and authenticate with the same first message. Events include ready, heartbeat, stream_started, stream_stopped, observation, detection_error, frame_stored, frame_updated, frame_rejected, processing_error, question_answered, alert, alert_history_error, session_updated. Live `alert` events include `id`, `label`, `message`, `language`, `captured_at`, `expires_at`, `latency_ms` and `frame_id=null`; they do not require a stored frame. History persistence runs in a separate bounded queue. Clients must reject expired alerts and interrupt lower-priority speech before speaking a fresh one. Historical alerts must not be replayed as current warnings. `session_updated` carries changed session controls. WebSocket Origin must match the API's own HTTP(S) origin or be in `CORS_ORIGINS`. Tokens never go in URLs. Authentication is rechecked during streaming; refresh and reconnect when tokens expire or rotate.

## Dashboard and operations

- `GET /dashboard`: owner-scoped session counts and live status (all for administrators).
- Timeline: frames endpoint above. History: questions endpoint above. Preview: MJPEG endpoint above.
- `GET /sessions/{id}/alerts`: stored warnings; speak a received warning using native TTS or `/speech/synthesis`.
- `GET /dashboard/statistics` (also available as `/metrics`): owner-scoped retained frame/question totals, average timings, feedback counts, pending deletions and live connections.
- `POST /maintenance/cleanup`: administrator-only force expiry cleanup; also runs automatically every minute.
- `POST /maintenance/reconcile`: administrator-only removal of unreferenced images and message recordings older than 10 minutes, left by failed or duplicate uploads; also runs hourly.

Most dependency failures use `{"error":{"code":"...","message":"..."}}` with 503. Invalid input is 422, byte/pixel/duration limits are 413, authentication is 401, missing/expired resources are 404, closed/conflicting sessions are 409 and capacity exhaustion is 429. Validation errors use a `detail` list with location, message and type; input values are omitted to avoid exposing secrets. Caption or embedding failures produce a stored frame with explicit warnings and OCR/object/lexical fallback; failed OCR or YOLO inference returns an error instead of an empty invented result. When the answer model is unavailable, the backend stores an uncertain response with a warning.

The dashboard requests `own_only=true` on `/sessions`, `/dashboard` and `/dashboard/statistics` so even administrator accounts see only their own mobile sessions in this workspace. Omitting it preserves administrator-wide visibility. Maintenance and user-management controls remain explicitly administrator-only.

### Nearby place questions

The question JSON accepts optional `location: {"latitude": 33.89, "longitude": 35.50}` and `source: "text" | "audio"` (default `text`). For example:

```json
{"question":"What is the closest McDonald's?","language":"en","location":{"latitude":33.89,"longitude":35.50}}
```

The ordinary answer/history/event contract is reused. Place answers have no camera evidence IDs. Missing location, provider failures and empty results return an uncertain answer with a corresponding processing warning. The multipart `/questions/audio` route also accepts paired `latitude` and `longitude` form fields. Clients can transcribe through `/speech/transcriptions` first, obtain GPS for proximity questions, and submit the text with `source: "audio"`.

### Emergency SOS

All endpoints require a bearer token and act on the signed-in account:

- `GET /emergency/contact` returns `{ "email": "" }` or the saved contact.
- `PUT /emergency/contact` accepts `{ "email": "friend@example.com" }`; an empty email removes the contact.
- `POST /emergency/location` accepts `latitude`, `longitude`, `captured_at` (timezone-aware ISO timestamp, no older than two minutes), optional `accuracy_meters`, and optional UUID `request_id`. The recipient comes from the saved contact, never from this request. Success returns `{ "status": "submitted", "message": "Your location email was submitted to your SOS contact." }`. `request_id` is passed to Brevo as an idempotency key scoped to the account. The client does not automatically retry email submission. A timeout reports unconfirmed delivery.

### Saved destinations

All endpoints require a bearer token and access only the signed-in account's entries, including for administrator accounts. Entries persist independently of capture-session retention and cascade on account deletion.

- `GET /destinations`: list saved entries, ordered by normalized nickname.
- `POST /destinations`: create with JSON `{"nickname":"home","latitude":33.89,"longitude":35.5}`. Returns 201.
- `PUT /destinations/{id}`: replace the nickname and both coordinates with the same JSON shape. Returns the updated entry.
- `DELETE /destinations/{id}`: delete an owned entry; returns 204. Missing/foreign IDs return 404.

Responses contain `id`, `nickname`, `latitude`, `longitude`, `created_at`, and `updated_at`, with no owner or matching-key field. Nicknames must contain letters/numbers, be 1–80 characters after normalization, and be unique per account ignoring case, whitespace, and punctuation. Reserved follow-up terms such as `there` are rejected. Duplicate nicknames return 409; invalid/non-finite/out-of-range coordinates or unexpected fields return 422. Latitude is bounded to ±90 and longitude to ±180.

Submit `{"question":"route home","location":{"latitude":33.8,"longitude":35.4}}` to the ordinary session question endpoint. Exact saved-nickname routes go directly to Google Routes with the current origin and saved destination coordinates, with no Places/Groq lookup or camera evidence. The ordinary question/history/event response is reused and destination context supports `route to there` afterward. Missing shorthand/explicit-saved nicknames return an uncertain answer with `saved_destination_not_found`; missing current origin returns `location_required`. `route to the nearest McDonald's` retains ordinary Places search when no saved nickname matches. Each saved route request resolves the latest stored entry, so editing coordinates affects the next request. A saved entry from one account cannot be addressed through another owner's session.

### Object-finding questions

Send `{"question":"Help me find my backpack","scope":"recent","language":"en"}` to `POST /sessions/{id}/questions`, or use the existing audio endpoint. No GPS is needed. Common find/locate/where-is requests in English, French, and Arabic select the dedicated current-object path, while explicit historical and nearby-place questions keep their existing behavior.

The response retains the ordinary `AnswerOut` shape: localized `answer`, `uncertain`, server-owned `evidence_frame_ids`, warnings, latency, and history/events. Gemini's visibility/position fields are internal provider protocol fields, not new public response fields. Identifiable targets produce image-relative positions; missing/ambiguous/weak matches stay uncertain, with no assertion that the object is absent from the surroundings. Current-object requests do not reuse stale memory as a current location: input age is at most `DETECTION_MAX_AGE_SECONDS`, and successful cloud results are revalidated against `OBJECT_FINDER_MAX_AGE_SECONDS` (default six seconds) before saving. Local fallback keeps the stricter detection freshness limit. Privacy redaction, ownership checks, identity restrictions, and answer safeguards remain in effect.
