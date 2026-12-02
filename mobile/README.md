# Sora mobile

Expo SDK 58 client for the World Out Loud FastAPI backend. Auth, camera capture, speech questions, conversations, visual memory, feedback, alerts and account settings use the backend API.

Use the live session’s **Sora Watch** switch to enable visual monitoring separately from obstacle alerts. **Preferences → Manage Sora Watch** shows pending checks and timestamped results. For command examples, scheduling behavior and camera limits, see [Sora Watch](../backend/docs/sora-watch.md).

With live assistance running, say **“Help me find my laptop”**, **“What are you looking for?”**, or **“Stop searching.”** The camera and assistant show the active target, its confirmed position in the camera view, and the search deadline. The Assistant also accepts typed commands and commands recorded with its microphone button. See [Guided Search](../backend/docs/guided-search.md) for French and Lebanese Arabic commands and camera limits.

In **Read Text**, capture or upload an image, then use **Read Aloud** to hear the text Sora extracted. Partial text stays available. With camera guidance enabled, Sora can suggest a more readable capture and announce a stable live-camera disconnect or recovery. See [Adaptive Feedback](../backend/docs/adaptive-feedback.md) for supported feedback and capture limits.

## Installable apps

The native app publishes continuous camera video using WebRTC on Android and iOS. Install a build containing the native WebRTC module; Expo Go cannot publish this stream.

For a physical iPhone from Windows, see [Build and sideload Sora on iPhone](docs/ios-sideload.md). GitHub Actions builds the unsigned IPA and Sideloadly signs it on Windows with a free Apple Account.

iOS builds Expo modules from source to avoid an ABI mismatch between the bundled ExpoCamera and ExpoModulesCore frameworks. `npm install` also applies a small Swift compiler workaround in `scripts/patch-expo-swift.cjs`, removing an unnecessary cast in Expo's consuming result switch ([Swift issue #93625](https://github.com/swiftlang/swift/issues/93625)). Postinstall also applies the speech-recognition ducking adjustment described below. If dependencies are installed with scripts disabled, run `npm run postinstall` before building iOS.

For cloud builds without local Xcode or Android Studio, sign in to Expo and configure this project once:

```sh
cd mobile
npx eas-cli@latest login
npx eas-cli@latest build:configure
npx eas-cli@latest build --platform android --profile preview
# For iPhone (Apple Developer Program membership and device registration required):
npx eas-cli@latest device:create
npx eas-cli@latest build --platform ios --profile preview
```

The `preview` profile embeds the JavaScript bundle and runs without Metro. After JavaScript changes, rebuild and reinstall preview/local Release builds; reopening the app cannot update an embedded bundle. Development builds connected to Metro can reload JavaScript. Download and install the resulting Android APK or the signed iOS build. Before signing in, use **Change server** to enter your backend origin, for example `http://192.168.0.100:8000`. The address is saved on the device. Changing it clears saved login credentials so one server's credentials never go to another. Sign out before changing servers.

To build an Android APK locally with Java and the Android SDK installed:

```sh
cd mobile
npx expo prebuild --platform android --no-install
cd android
./gradlew assembleRelease
```

The APK is at `mobile/android/app/build/outputs/apk/release/app-release.apk`. The generated local release build uses a debug signing key and is suitable for local testing, not store distribution.

To install on a connected iPhone locally, enable Developer Mode on the phone, add your Apple ID in Xcode Settings → Accounts, and run `npm run ios -- --device --configuration Release --no-bundler` from `mobile`. This embeds the bundle and installs the app without needing Metro. Xcode must have a valid signing certificate and provisioning profile.

For a same-Wi-Fi backend in Docker, set `TURN_PUBLIC_HOST` in `backend/.env` to the computer's current LAN IP, start the `webrtc` Compose profile, and recreate the API and TURN containers when that address changes. Allow camera, microphone, and local network access on the phone. Start a session and verify that **Received** keeps increasing; the dashboard should show continuous video while backend sampling remains independent.

From `mobile`:

```sh
npm install
cp .env.example .env.local
# Edit EXPO_PUBLIC_API_URL to your backend origin, then:
npm start
```

Run the backend using [its setup instructions](../backend/README.md), listening on `0.0.0.0:8000`. Use the computer's LAN IP for a physical phone on the same network; `localhost` on a phone points to the phone. The URL excludes `/api/v1`. If unset, the client uses Expo's development host on port 8000 (Android emulator fallback: `10.0.2.2`). Restart Metro after changing environment variables. Public Expo variables must never contain secrets.

Use an SDK 58 development build with camera, audio and SecureStore modules. Existing binaries need rebuilding after plugin changes (`npx expo run:android` / `npx expo run:ios`, or your EAS build). Permissions are configured through `app.json`. For deployment, use HTTPS/WSS. For local HTTP development, native transport policy is configured to permit cleartext in this project. Web camera/microphone require localhost or HTTPS. Add the exact web origin to backend `CORS_ORIGINS` for HTTP and socket access.

Register and sign in, consent to camera processing, then start a session. The phone publishes its back camera as a video-only WebRTC track (target 720p/60 fps). Signaling uses authenticated HTTP SDP offers with gathered ICE candidates. Once a TURN relay candidate is ready, the phone proceeds without waiting for unreachable cellular interfaces to finish gathering. The backend relays continuous video to dashboard WebRTC viewers and samples one frame per second for OCR/detection and deferred AI enrichment. It does not take still photographs or send JPEGs from the phone. Connection refreshes keep media authorization current; pausing, backgrounding, leaving the screen or signing out stops the camera and closes only that producer connection. Voice recording remains separate from the video stream.

On iPhone, rebuild and install the native app after adding WebRTC: connect/unlock the device, enable Developer Mode, then run `npm run ios -- --device` (Xcode and CocoaPods required). Expo Go and old development binaries cannot load the WebRTC module; the app displays a rebuild message instead. A prebuild-generated `ios/` directory is ignored by Git and must be regenerated with Expo after native configuration changes. The backend's TURN relay must be reachable from the phone; see [WebRTC networking](../backend/docs/environment.md#webrtc-networking).

Use Current view for fresh evidence, Memory for retained frames, or Auto for backend scope selection. Record a voice question and tap again to send it; recordings automatically stop at 55 seconds (backend default maximum: 60). Backend Whisper handles recognition. All answers, prompts, countdowns and alerts use server Supertonic, with authenticated WAV playback available per answer. No alternate voice is selected when it fails. English, French and Arabic preferences are saved per capture session. Models and speech binaries must be prepared on the backend; their errors and uncertainty are displayed.

Moments shows retained sessions, enhanced/original images, OCR, object detections, semantic search, optional time bounds, conversations and feedback. Images and sessions can be deleted. Settings supports profile changes, password changes, device revocation, sign-out and account deletion. Password resets and verification accept the token from the backend email link; delivery requires backend SMTP configuration. This mobile client exposes user workflows; administrator operations remain in the dashboard/API.

Refresh tokens use SecureStore on native platforms and tab-scoped sessionStorage on web. Access tokens stay in memory. Requests refresh once on 401, concurrent refreshes share one rotation, and sockets reconnect as tokens expire. Backend logout must succeed before local credentials are cleared so failures remain visible. A session's memory survives closing capture until expiry; expired sessions require a new consented session.

```sh
npm run typecheck
npm run lint
npm test
```

Automated tests validate the API client and live protocol with fake transports. Physical camera/microphone, real model inference, native permissions, and device networking require a device smoke test: register → start capture → verify a stored scene → ask by text and voice → play a server answer → search Moments → delete data → sign out and restore/revoke sign-in.

Implementation follows the [Expo SDK 58 reference](https://docs.expo.dev/versions/v58.0.0/), including its [camera](https://docs.expo.dev/versions/v58.0.0/sdk/camera/), [audio](https://docs.expo.dev/versions/v58.0.0/sdk/audio/) and [SecureStore](https://docs.expo.dev/versions/v58.0.0/sdk/securestore/) APIs.


## Hands-free voice

After signing in and finishing onboarding, SORA listens while the app is open.
Allow microphone and speech recognition permissions when prompted. Say
**“Hey Sora, start stream”** to open live assistance and start the camera stream.
This command consents to the same camera processing and session storage described
on the camera screen. The phone may show its camera permission dialog the first time.

With a stream running, say **“describe the scene”** or ask another question without
pressing a button. SORA waits for a completed utterance, sends it to the current
session, and speaks the answer. Live camera questions use the current view;
questions on an image result refer to that image; the workspace uses its selected
session and question scope. One hands-free question is processed at a time. If no
session is open, SORA explains how to start a stream by voice.

Every utterance beginning with **“Hey Sora”**, **“Hé Sora”**, or **“يا سورا”** is
reserved for app commands. Every command below also works in Arabic and French,
for example **“يا سورا، ابدأ البث”**, **“يا سورا، أوقف البث مؤقتاً”**,
**“Hé Sora, démarre le flux”**, and **“Hé Sora, mets le flux en pause”**.
Settings offers English, Arabic and French (defaulting to the phone's locale).
The selected language controls what the recognizer listens for, the language SORA
uses for answers and spoken feedback, and the language attached to new sessions.
You can ask questions in any of the three languages; SORA replies in the selected
language. Unsupported commands receive spoken feedback and are never submitted as
questions.
Supported stream commands:

- **“Hey Sora, start stream”** starts live assistance.
- **“Hey Sora, pause stream”** releases the camera while keeping the session open.
- **“Hey Sora, resume stream”** reconnects the same session and returns to its camera view.
- **“Hey Sora, stop stream”** ends capture on the server and keeps saved moments.

Each command receives spoken confirmation. Voice listening remains available while
the stream is paused, so resume and stop work without touching the screen. Open
sessions remain controllable when you visit Preferences or another screen.

### Repeat and stop spoken answers

- **“Repeat that”**, **“say that again”**, or **“Hey Sora, repeat the last answer”** replays the most recent answer in its original language.
- **“Repeat the directions”** or **“Hey Sora, repeat my route”** replays the last walking route, including its steps and distances, even after an unrelated camera answer.
- **“Stop speaking”**, **“stop talking”**, or **“Hey Sora, stop audio”** stops playback and suppresses a pending hands-free spoken reply. It does not mute future answers, pause the camera, or disable listening.

These are exact command phrases, optionally followed by “please.” They do not send a question or fetch another route. They also work while ordinary questions or the stream are paused, provided foreground voice commands are enabled. Muted playback stays muted; unmute with “Hey Sora, unmute” before replaying. If there is no answer or route to repeat, Sora explains what to ask first. App confirmations, errors, and obstacle alerts do not replace the remembered answer. Answers from the voice assistant, typed questions, scene/text results, and manually selected answer playback can be remembered.

Replay history is held only in the current app process, clears on sign-out/account/server changes and provider teardown, and is not restored from backend history after an app restart. This is separate from the backend's persistent destination memory. A repeated answer describes the original evidence; replay does not analyze a new frame or recalculate a route. Reload the app's JavaScript to receive these controls; no native rebuild is required.

Preferences includes a **Hands-free voice** switch, listening status and a retry
button. The switch controls automatic questions and commands. Listening pauses in
the background and while recording a voice question, then resumes. During SORA
answer playback it remains active for deliberately addressed commands and questions. The phone’s speech service may use the network. The listener
does not save audio recordings; recognized questions are submitted as text to the
session question endpoint and retained with the session conversation.
[Voice messages](#voice-messages) are recorded separately, and those recordings
are retained and shared with the contact.

The `expo-speech-recognition` native module requires a **new development build**;
a Metro reload or OTA update cannot add it to an older binary. Generate native
configuration from `app.json` and rebuild using the existing Expo development-build
workflow. Expo Go and older builds show an explanation instead of loading the
missing module. Real recognition, camera permissions and microphone sharing need
verification on Android and iPhone before release. Background and lock-screen
listening are not implemented.


Answers and descriptions read aloud automatically by default, including on an
iPhone in silent mode. The first launch after this update enables automatic
reading for existing installs. You can mute future automatic descriptions using
**Read answers aloud** in Preferences or the camera's speaker button; that choice
is saved. Direct hands-free questions continue to receive spoken replies.


### Chatting without automatic questions

**Require Hey Sora** is on by default, including when upgrading older saved preferences. Start a new question, search, message request, or playback request with the wake phrase, for example **“Hey Sora, what is in front of me?”**. Unaddressed conversation is ignored during playback and while idle. A partial recognition result never interrupts TTS in this mode; a complete addressed utterance can. Saying only “Hey Sora” does not arm the next utterance. **“Stop speaking”** and SOS remain direct controls. Yes/no answers are accepted only while a message prompt is waiting, after it has finished; late results from speech begun over the prompt are ignored. To restore open listening in a quiet room, turn off **Settings → Hands-free voice controls → Require Hey Sora**.

Say **“Hey Sora, stop listening”** to ignore ordinary speech while keeping app
commands available. Say **“Hey Sora, start listening”** (or **“resume listening”**)
to accept hands-free questions again. The preference is saved across launches and
can also be changed using **Hands-free questions** in Preferences.

Paused streams automatically ignore all speech without the Hey Sora prefix,
without submitting questions or reading an error aloud. Resume the stream to
restore questions, unless you explicitly turned question listening off. Starting
or resuming a stream does not override that choice. Responses to questions already
in progress stay silent after pausing or saying stop listening.

The microphone remains active for Hey Sora recognition while the app is open.
Stop listening disables automatic question handling; use the master Hands-free
voice switch to disable microphone listening completely.


## Accessible home screen

After onboarding and sign-in, the main home area is one large **Start live stream**
button. Tap anywhere in that area to begin live assistance directly, including
camera permissions when needed. VoiceOver/TalkBack users can focus the button and
double-tap to activate it. Voice guidance announces the shortcut when a screen
reader is not running. The button describes camera processing and storage in its
accessibility hint and visible text.

Navigation remains outside the start surface at the bottom. **More tools** opens
the previous dashboard, including Read Text, Describe Scene and recent activity.
The Hey Sora stream command continues to use the same startup flow.


## Interrupting spoken answers

With Hands-free voice and the default **Require Hey Sora** enabled, start a new request with “Hey Sora” while Sora reads an answer. Playback stops only when the addressed utterance is finalized, and the complete request is handled once. Unaddressed speech and partial recognition leave playback running. Say the exact phrase “stop speaking” to stop directly. Disabling Require Hey Sora restores the earlier behavior of interrupting on any recognized partial speech.

Recognition uses the shared play-and-record audio session and iOS voice processing
for speaker echo cancellation. Known words from SORA's playback are filtered out,
including a short tail of delayed recognition results, to reduce false interruptions and
Hey Sora commands picked up from the speaker. With **Require Hey Sora** disabled, normal conversation can stop playback in commands-only
mode, but it still cannot submit questions while question listening is off or the
stream is paused. Turning off Hands-free voice disables voice interruption too.

Verify interruption speed, speaker feedback, and headphone/Bluetooth routing on
a physical phone; these depend on the device's speech recognition service.


### Consistent volume at the beginning of answers

Speech waits for an active recognition audio session and its brief route-settling
period, then reuses that session instead of changing its category at the first word.
If recognition cannot become ready within two seconds, playback falls back to the
configured audio session so an unavailable listener cannot block an answer forever.
The server-voice player uses the same readiness check.

On iOS 17 and newer, `scripts/patch-speech-recognition.cjs` configures the native
voice-processing engine with fixed, minimum ducking. This reduces attenuation of
AVSpeechSynthesizer/AVPlayer while preserving microphone echo cancellation and voice
interruption. Apple documents this behavior in [Other audio ducking](https://developer.apple.com/videos/play/wwdc2023/10235/).
The patch is applied by `npm run postinstall`, checks its upstream anchor, and is
safe to reapply. It edits the installed dependency rather than generated iOS files.
It requires a new native build to take effect on a phone; app builds and installs
should only run when explicitly requested.

## Muting Sora by voice

Say **Hey Sora, mute** to stop current speech and mute subsequent answers, guidance and alerts. Speech recognition and questions stay active. While muted, voice messages wait: nothing is announced, and a message request starts no countdown or recording but shows, and has the screen reader say, “Sora is muted. Say Hey Sora, unmute to use messages.” Say **Hey Sora, unmute** to restore voice and hear a brief confirmation. These commands update the same saved voice preference as the screen's speaker button. The mute setting also stops server-voice playback and prevents it from starting while muted.

## Shared dashboard appearance

Mobile uses the dashboard’s charcoal surfaces, purple actions, green live status and pink voice accents. New installs start in dark mode; saved Light and System choices, high contrast, larger text, voice settings and haptics still apply. The main home area remains a single accessible Start live stream button and scrolls on smaller screens.

Editable logo, hero, app icon and Android themed-icon sources live in `../brand`. The mobile and dashboard share the same Buddy robot logo. Launch artwork is configured in `app.json`; regenerate native resources and rebuild when ready to show the new home-screen icon and splash. Existing installed apps continue to use their bundled launch artwork until rebuilt.

## Native iOS navigation

iOS uses Expo Router native tabs for Home, Assist, History and Settings. UIKit supplies Liquid Glass on iOS 26+ and the standard system bar on earlier iOS versions. Tabs stay expanded for predictable accessibility and hide during onboarding, sign-in and full-screen camera capture. Web and Android retain the existing accessible bottom navigation. Public URLs (`/camera`, `/tools`, `/assistant`, `/explore`, `/settings`) and voice-command routes are unchanged.

Walking trip questions such as `start a trip to the nearest McDonald's`, `route to Starbucks`, and `give me directions to the hospital` attach current GPS with high accuracy requested. Nearby lookups keep their existing location behavior and straight-line distances. The backend uses Google Routes walking directions to return the walking distance and ordered turns with meters; existing answer playback reads these instructions. Initial directions use compass/street wording because the phone's facing direction is not collected. Trip answers are route overviews, with no continuous tracking or live rerouting. Reload the app's JavaScript to receive the new trip phrase handling; no native rebuild is required for this change.

Sign-in uses one Buddy hero and a compact form that fits common phone sizes without scrolling. Scrolling remains available when the keyboard, larger accessibility text or expanded account/connection options need more space.

Destination follow-ups work within the same session: ask `What is the nearest restaurant?`, then `route to there` or `take me there`. Each follow-up requests fresh GPS and the backend reuses the exact previously returned place. A new session has separate destination memory; missing context asks you to identify a place. Reload mobile JavaScript for short follow-up phrases.

## Saved destinations

While signed in, open **Settings → Saved destinations**. Add multiple places using your own nicknames, such as `home`, `university`, or `favorite restaurant`. Enter decimal latitude/longitude manually, or tap **Use my current location** while at that place to fill them in, then tap **Save destination**. Each entry has edit and delete controls. Coordinates support negative values and zero; latitude must be between −90 and 90 and longitude between −180 and 180. Nicknames are 1–80 characters, unique per account after normalization; follow-up words such as “there” are reserved.

Say `route home`, `navigate university`, or `route to favorite restaurant`. The phone supplies fresh, high-accuracy origin GPS; the backend resolves the nickname to the saved destination and requests Google walking directions directly, without a Places search. Nickname lookup ignores case, repeated spacing, and punctuation; `route to my home` can address an entry named `home`. Use `route to saved NICKNAME` to explicitly require a saved entry. Missing shorthand nicknames ask you to add them in Settings. Named/proximity searches with an explicit `to`, such as `route to the nearest McDonald's`, still use Places when no saved nickname matches.

Saved destinations belong to your signed-in account and persist across app/backend restarts and capture sessions. They remain until you delete them or the account; previous route answers retain their usual conversation lifetime. The Settings form is keyed by account/server and guards against account changes while GPS or requests are pending. Location permission is needed only when using current GPS or requesting a route, not for entering destination coordinates manually. Apply backend migration `0007_saved_destinations` and reload mobile JavaScript; no native rebuild is required.

## Voice messages

The dashboard signed in with the same email types on its **Messages** page. The account conversation connects automatically, without adding or approving contacts. Say “Hey Sora, send a message to Dashboard” to start a new message. The phone announces and reads their messages and sends spoken replies, with the camera on or off. Phrases in all three languages and the full dialogue are in the [project README](../README.md#voice-messages). In English: “read my messages”, “which messages haven't I replied to”, “send a message to Sam”, or just “Sam”; answer “yes” or “no” (also after “Hey Sora”, or said twice), and say “cancel” during the countdown, or as the whole recorded reply, to drop it.

**Settings → Dashboard messaging** shows the account email used to pair the dashboard and phone automatically. No contact request or approval is needed.

Voice replies and voice-started messages are recorded to a temporary file, transcribed by the backend, and sent as audio plus transcript. The contact receives the recording; the server keeps it for 30 days by default. The app deletes its temporary file after sending succeeds or when the dialogue is left. If transcription fails, the recording is sent without a transcript. Message text read aloud is never sent to a cloud voice.

Messages need **Hands-free voice**, a build with speech recognition (the web client only manages contacts), and Sora unmuted with **Read answers aloud** on. While muted, nothing is announced, message requests only get the on-screen and screen-reader notice to unmute, and no answer is taken; a reply already being sent still goes out and its result is told after unmuting. While a reply is sent the screen shows “Sending your message to …” with one light vibration, and commands work normally. Ordinary speech in the few seconds after a recording ends is ignored (longer while you keep talking, at most a minute), so words that run on past the reply never become an assistant question. The app checks the inbox about every four seconds only while it is open, so nothing is announced while it is closed or in the background. Arabic written in Latin letters reads poorly. Apply backend migrations through `0014_account_messages` and reload mobile JavaScript; a standalone Release installation needs a new build.

The dialogue is in `src/lib/message-flow.ts`, phrases in `message-intent.ts`, spoken lines in `message-text.ts`, the recorder and server calls in `message-driver.ts`, and end-of-reply detection in `reply-endpoint.ts`. Microphone handover, silence detection, echo, and interruptions still need the [physical-phone checklist](../docs/demo.md#voice-messages-on-a-physical-phone).

## Find an object

While live assistance is running, ask **“Help me find my backpack,” “Where is my phone?”**, or **“Can you see my keys?”** after “Hey Sora” with the default protected listening setting. The current frame is analyzed for the requested object, and Sora speaks/displays its position relative to the camera image: left/center/right and top/middle/bottom. Use **“repeat that”** to replay the answer. Each question analyzes a fresh snapshot; it does not start continuous object tracking.

Gemini, when enabled on the backend, checks visual matches and requested attributes. The local detector provides a fallback for supported object classes; unsupported classes or attributes, poor visibility, weak matches, and multiple possible matches remain uncertain. A matching object is not proof that it belongs to the user. Not finding a target in one image does not establish that it is absent from the surroundings. Answers may add a coarse distance band such as “about 5 meters in front of you”; it is a monocular estimate, not a measurement. No walking/reaching instructions are inferred. Missing/stale camera evidence requests a new view. Ask explicitly historical questions, such as “Where was my backpack earlier?”, to search retained memory. This feature uses existing question and speech interfaces and requires the updated backend rather than a native app rebuild.

### Automatic detection switch

Live Assistance has a **Detect obstacles · On/Off** switch, also available under the assistant’s assistance preferences. It updates the current backend session’s `alerts_enabled` setting. On attempts automatic Gemini checks every two seconds, selecting a configured server key for each request. Off sends no automatic Gemini requests, pauses saved detection requests without deleting them, and suppresses late obstacle results. OCR stop-sign alerts remain enabled in either position: a confident whole-word STOP match produces a short alert in the selected language using Supertonic, with a cooldown to limit repeats. Manual questions and one-second frame storage continue normally. The switch shows the saved state and reports an error if the update fails. Release/preview builds must be rebuilt and reinstalled to show this control.

Route playback echo matching treats spoken English numbers and metric units as their numeric equivalents (for example, “eight point eight kilometers” and “8.8 km”). This prevents distance summaries and numbered instructions from being mistaken for new questions that interrupt speech. Original transcript offsets are retained so a real command after a speaker prefix, such as “next step,” remains usable.


### Fixed Supertonic audio

Countdowns, home/camera guidance, app confirmations, and fixed messaging prompts in English, Arabic, and French play from bundled `.m4a` files. The built-in Dashboard recipient also has fixed composition prompts. Playback uses the same audio routing, echo protection, interruption, and completion handling as live Supertonic. These prompts need no network request, including the first time they play. Personal message bodies, other recipients' names, and changing answers continue through server synthesis.

The recordings are generated from `voice-language.ts` and `message-text.ts`, using the running API's Supertonic voice and synthesis steps. The generated `fixed-speech-assets.ts` records that voice profile and each exact spoken translation. Fixed prompts keep that bundled voice until regenerated; changing backend voice settings affects live speech immediately and requires regeneration and a new mobile build to update fixed speech.

To regenerate after changing prompt wording or the voice, start the API container with prepared Supertonic weights, install `ffmpeg` locally, and run `npm run generate:speech` from `mobile`. The generator caches intermediate WAV files in the container, compresses them to AAC, and writes the asset manifest. Run `npm test`, lint, and type checking before rebuilding. Tests reject missing recordings or translations whose wording no longer matches the bundled recording.


Voice recognition accepts close wake spellings such as “Hey Soura” and “Hey Sura.” More ambiguous results such as “hey so” or “hey saw that” require a complete supported command, message request, or explicit watch/search request; they do not unlock arbitrary questions from background conversation. “Message the dash board” and similar Dashboard spellings use the same built-in account recipient. Complete addressed commands request final recognition after 450 ms of quiet, while ordinary questions retain the longer 1.2-second pause. If iOS omits a final result, a stable complete command can finish once after the quiet period; new speech cancels that pending command. Dashboard composition can start its local countdown immediately when its account recipient is already loaded, without another inbox refresh.
