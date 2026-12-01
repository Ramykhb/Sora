# End-to-end demo and evaluation

## Demonstration

1. Confirm phone/server address and same Wi-Fi; open `/health` in phone Safari. Sign into phone and dashboard with the same account.
2. Turn on native speech, consent to selected-frame retention and start capture. Confirm continuous dashboard video and increasing received-frame counts.
3. Show a well-lit EXIT sign. Check fast objects separately from saved OCR/AI descriptions. Keep full caption latency visible rather than presenting it as live detection latency.
4. Enable obstacle alerts and place a supported object, such as a chair, centrally in the camera view. Check alert speech onset while an earlier answer is playing. Repeat after moving the object out of view and back in. No detected object must never be announced as a clear route.
5. Ask an English voice question about a sign; listen to the answer and inspect its cited evidence. Move to another sign, then ask about the earlier one using Memory. Repeat a question in French.
6. Search retained images by meaning and time; inspect original/enhanced views, OCR, objects and history. Submit honest correct/incorrect/unsure feedback.
7. Pause capture, background the phone and leave its screen. Confirm camera/media peers stop and expired observations are not spoken. Resume; expire/logout/revoke a login and confirm data/media access ends.
8. Delete an image or session; verify it disappears from both clients. The automated retention suite checks database and object deletion, including retries.

## Measurements to collect on the physical phone

For each supported obstacle class and lighting condition, record at least the class, scene, detector confidence, false positives, missed objects and camera-to-first-audible-word time. Separate p50/p95 alert latency, OCR time, storage time, caption time, question time, STT time and speech onset. Server observation timing excludes upstream capture/network and phone playback delay.

Use consented testers and representative scenes in at least two languages. Human reviewers should assess factual grounding, correct sign reading, useful uncertainty, missing evidence and speech intelligibility. Record sample size and hardware/CPU settings. Do not turn term overlap into a claimed human accuracy rate.

VoiceOver checks: locate/start/pause capture, change language, enable/disable alerts, record/send a question, hear/stop speech, navigate history and delete data without relying on visual feedback. Confirm font scaling, touch targets, error announcements and focus behavior on the actual device. Native camera, microphone, permissions and audible latency cannot be certified by a JavaScript export alone.

## Voice messages on a physical phone

Setup: apply migrations through `0014_account_messages`, install a build with speech recognition, prepare the speech models, and sign in to the dashboard and phone with the same email. The account conversation connects automatically. Turn on **Hands-free voice**, **Read answers aloud**, and **Require Hey Sora**, and unmute. Prefix new voice requests below with Hey Sora; answer yes/no only after the prompt finishes. Run on both Android and iPhone, with the loudspeaker and with headphones.

Status on November 30, 2026: the automated suites and a scripted two-account HTTP exchange on temporary SQLite storage passed (see [testing](../README.md#testing-and-validation)). The PostgreSQL migration, the Docker stack, the dashboard in a browser against a live backend, and **every item below** are unverified.

### Basic flow

- [ ] Pairing: the matching dashboard/mobile account opens one conversation without a request. Another account cannot read it, send into it, or play its recordings.
- [ ] One message, then three: announced, read oldest first, one reply question. The contact's dashboard moves from Sent to Heard to Replied, and the reply plays there with its transcript.
- [ ] “Hey Sora, send a message to Dashboard”, “Hey Sora, Dashboard” (asks first), an unknown recipient, and the French/Arabic names for Dashboard.
- [ ] “Do I have any messages?” and “Which messages haven't I replied to?”, including when there are none.
- [ ] Repeat the flow with the camera off.

### Microphone and sound

- [ ] Microphone handover: the countdown is complete, the vibration follows “one”, the first spoken word is recorded, listening resumes afterwards, and the next spoken answer is not softened or silent.
- [ ] The recording is loud and clear on the dashboard, and the upload is accepted from both Android and iPhone.
- [ ] Silence detection indoors: recording ends about 2.5 seconds after speech; saying nothing offers one retry and sends nothing.
- [ ] Silence detection in street noise: a reply is not cut off mid-sentence; note when it ends only at 55 seconds, and what is sent after saying nothing.
- [ ] Sora's own voice is not counted as an answer: use messages containing “yes”, “no”, “cancel”, and “stop speaking”, at high volume. Reading is not cut off, nothing is recorded or sent without the user, and no message text reaches the assistant as a question.
- [ ] The countdown is not stopped by its own echo.
- [ ] An announcement never talks over an answer, a route step, or the user.

### Interruptions

- [ ] A safety warning during a question, during reading, and during recording: the warning plays in full (also with the iPhone silent switch on); Sora asks again, offers the message again, or asks to record again, and the cut-off recording is not sent.
- [ ] Camera streaming during a reply: video keeps running, the reply records and sends, and obstacle alerts still speak.
- [ ] Background the app mid-countdown and mid-recording: nothing is sent, and listening resumes on return.
- [ ] A phone call or voice assistant mid-recording.
- [ ] SOS and “Hey Sora, mute” during a countdown and during a send. During a send, a question asked after a short pause is answered too, the message arrives once, and “sent” is said afterwards without cutting the answer off; the screen shows the sending status and the light vibration is felt (iOS may suppress haptics while dictation listens).
- [ ] A camera answer arriving mid-recording: the recording stops, nothing is sent, and Sora asks to record again once the answer ends.
- [ ] Muted: “send a message to Sam” and “read my messages” start nothing and VoiceOver/TalkBack says the unmute notice without that speech unmuting Sora; “Hey Sora, unmute” then works.
- [ ] Keep talking after a reply stops recording: none of it is asked as a question. “Hey Sora” commands work right away, and an ordinary question works again after a short pause.
- [ ] Airplane mode while sending: Sora says the message was not sent; retrying delivers exactly one copy.
- [ ] Sign out mid-dialogue; the next account hears nothing from the previous one.

### Languages and accessibility

- [ ] English: the basic flow with “yes”, “no”, and “cancel”.
- [ ] French: “Lis mes messages”, “Envoie un message à Sam”, “oui”, “non”, “annuler”.
- [ ] Arabic: “اقرأ رسائلي”, “أرسل رسالة إلى سامي” (with that nickname), Lebanese “ايه” and “مش هلق”, “إلغاء”; repeat on a phone without an Arabic device voice.
- [ ] Messages in each language are read with a matching voice; a native speaker reviews the French and Arabic wording.
- [ ] VoiceOver/TalkBack: approve, decline, name, and remove a contact in Settings; screen-reader speech is not taken as an answer.
- [ ] Note the delay before announcements (especially across Android recognizer restarts) and the battery and data cost of the four-second check.

## Presentation outline

1. User problem, scoped observations and consent.
2. Phone → WebRTC relay → independent object alerts and multimedia memory.
3. Frame quality selection and image enhancement; OCR/detection examples.
4. PostgreSQL schema, image-object keys, time/vector/lexical search and retention.
5. Speech → retrieval → grounded vision answer → spoken response, with two-language examples.
6. Measured results, CPU budget, representative failures and unsupported classes.
7. Live phone/dashboard demonstration and lessons learned.

Team attribution is intentionally omitted at the user's request.

### Listening around other people

- [ ] With Require Hey Sora enabled (the default), play an answer and speak unrelated nearby conversation. Playback must continue, with no question submitted, including after the answer ends.
- [ ] Say “Hey Sora, what is in front of me?” over TTS. Partial recognition must not cut playback off; the completed addressed question should be handled once.
- [ ] Say only “Hey Sora”, then have someone else ask an unrelated question. It must not be submitted.
- [ ] “Stop speaking” still stops playback directly; “Hey Sora, repeat that” replays it.
- [ ] During a message prompt, say yes before it finishes. Its late final recognition must not start reading or recording. Once Sora is waiting, a fresh yes/no should work.
- [ ] Repeat on speaker, headphones and Bluetooth while walking near conversation. Verify wake recognition and that real replies are audible; these checks require physical audio, not mocked recognition events.
