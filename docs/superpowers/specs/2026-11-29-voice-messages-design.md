# Voice messages: design

Date: 2026-11-29. Status: approved; voice-started chats added at the user's request on 2026-11-29.

## Intent

A blind user can exchange messages with people they trust. Contacts type on the web dashboard. Sora announces each message on the user's phone, reads it, and takes a spoken reply, without the user touching the screen.

## Decided by the user

The conversation flow:

1. P1 sends the user a message.
2. Sora says there is a message from P1 and asks whether to read it.
3. On yes, Sora reads it, then asks whether the user wants to reply.
4. On yes, Sora says OK, counts down 3, 2, 1, records, sends, and says the message was sent.
5. On no, the message stays read and unanswered.
6. The user can later ask which messages they haven't replied to, and Sora tells them.

Delegated to the recommendation ("go with everything you recommend"): separate accounts for contacts, replies delivered as transcript plus voice recording, and every other choice below.

## Goals

- The whole flow works hands-free in English, French, and Arabic (including common Lebanese yes/no words).
- Messages work with the camera off.
- No one can message a user without that user's approval.
- A message is never lost or marked heard because playback or recording was interrupted.
- Safety warnings keep priority over messages.

## Starting a chat by voice

Added by the user: the user can start a chat by saying the contact's name.

- "Send a message to Sam", "Message Sam", "Text Sam", "Chat with Sam" and the French and Arabic equivalents, with or without "Hey Sora": Sora says it is ready, counts down, records and sends, exactly like a reply.
- Saying only a contact's name: Sora first asks "Do you want to send a message to Sam?" so that a stray word never starts a recording.
- Names match the nickname, full display name, or first name, ignoring case and accents. If several contacts match, Sora asks about each with its email, one at a time. If none matches, Sora says there is no contact with that name.
- The recognizer writes names in the phone's language, so an Arabic phone will not match a name stored in Latin letters. Each side can therefore give a contact a nickname (in phone Settings or on the dashboard). Sora also uses the nickname when announcing messages.

## Not in this version

- Notifications while the app is closed or in the background (Sora only listens in the foreground).
- Dictating the contact and the message in one sentence ("message Sam that I'm late").
- Group chats, attachments, voice recording from the dashboard, editing sent messages.
- A visual chat screen on the phone. The phone gets contact management only.
- Message content going to any cloud language model.

## Approaches

**Delivery**

- *Polling (chosen):* the phone and dashboard ask for new messages every 4 seconds while visible, the same interval the dashboard already uses for sessions. Little code, no reconnect logic. Costs up to 4 seconds of delay and some idle requests.
- *Per-user WebSocket:* near-instant, but needs a new authenticated channel with reconnect and catch-up. The current event socket is tied to a camera session, so it can't be reused as is. Can replace polling later without changing the data model.
- *Push notifications:* the only way to reach a closed app, but needs push setup and a native rebuild, and is out of scope.

**Conversation logic**

- *On the phone (chosen):* a small state machine with fixed yes/no and command phrases. Predictable, fast, testable without devices.
- *On the backend through the assistant:* more flexible wording, but adds delay to every yes/no and can misread consent.

## Accounts and contacts

- Everyone has an ordinary Sora account. P1 registers on the dashboard.
- P1 sends a contact request using the user's email. The response is identical whether or not that email has an account. Requests are rate-limited.
- The recipient approves or declines by voice, in phone Settings, or on the dashboard. By voice, Sora reads the requester's name **and email** before asking.
- A contact grants messaging only. It gives no access to camera sessions, images, questions, or alerts. Existing ownership checks stay as they are, and administrators get no message access.
- Either side can remove a contact. Removal deletes the conversation and its recordings for both, after a confirmation on screen, and blocks messages until a new request is approved.

## Messages

- A message has a sender, recipient, text (up to 1,000 characters), optional voice recording, language, and created, heard, and replied times.
- States for the recipient: **unread** → **heard** → **replied**. The sender sees "Sent", "Heard", or "Replied".
- The phone marks a message heard only after playback finishes. The dashboard marks incoming messages heard when their conversation is opened and visible.
- Sending a message to a contact marks every *heard* message from that contact as replied. Unread ones stay unread.
- Sends carry a client-generated ID so a retry never creates a duplicate.
- Messages are kept 30 days (configurable), independent of the 24-hour camera retention. Recordings are removed through the existing deletion outbox on expiry, contact removal, and account deletion. Orphan cleanup must also cover the recordings' storage prefix.

## Phone behaviour

### When Sora speaks up

Only when the app is open and signed in, voice commands are on, and Sora is not muted. Sora waits until it has finished any answer or route step, the user is not mid-sentence, and no question recording is running. Otherwise the message stays unread. Announcements still happen when hands-free questions are off or the stream is paused.

### Dialogue

| Step | Sora says | User | Result |
| --- | --- | --- | --- |
| Announce | "You have a message from P1. Do you want to hear it?" | yes | Reads it |
| | | no | Stays unread |
| Read | Reads the message, then "Do you want to reply?" | yes | Countdown |
| | | no | Stays heard, not replied |
| Countdown | "OK. Speak after the countdown. Three, two, one." plus a vibration | | Records |
| Record | (silent) | speaks | Ends after a pause; vibration |
| Send | "Your message was sent to P1." | | Marked replied |

- Several messages from one contact are announced together ("You have 3 messages from P1"), read oldest first, with one reply question at the end.
- Several contacts are handled one at a time, oldest message first.
- If there is no answer within 8 seconds after Sora stops speaking, it repeats the question once, then drops it. Unanswered or declined messages are not announced again until the app is reopened; the user can ask for them at any time.
- "Repeat that" repeats the message. "Stop speaking" ends the flow; an unfinished message stays unread.
- Any other command or question ends the flow and is handled normally. A "yes" or "no" is only consumed while Sora is waiting for one.
- If the phone is muted or voice commands are off, nothing is announced and messages wait.

### Recording a reply

- The speech recognizer releases the microphone, then the app records the reply, following the existing voice-question recorder.
- Countdown numbers are evenly spaced, one second apart. Recording starts after Sora stops speaking.
- Recording ends after about 2.5 seconds of silence following speech, or at 55 seconds.
- If nothing is heard within 8 seconds, nothing is sent; Sora offers one retry.
- If the whole reply is "cancel" (or "annuler", "إلغاء"), it is discarded and Sora says so.
- If transcription fails, the recording is still sent, marked as having no transcript.
- If sending fails, Sora says it was **not** sent and asks whether to retry. The temporary recording is deleted after success, decline, or leaving the flow.
- There is no read-back before sending, to keep the requested flow.

### Interruptions

- A safety warning plays immediately. During a question, Sora asks again afterwards. During reading, the message stays unread and Sora offers it again. During recording, the recording is discarded and Sora asks whether to try again.
- Backgrounding the app or signing out ends the flow, discards any recording, and sends nothing.

### Asking about messages

In all three languages:

- "Do I have any messages?" / "Read my messages": unread messages, then the normal flow.
- "Did I not reply to any messages?" / "Which messages haven't I replied to?": names each contact with heard, unreplied messages and how many, then offers, one contact at a time, to replay and reply.
- If there are none, Sora says so.

These are handled on the phone and are not sent to the assistant as questions.

## Dashboard

A new **Messages** page: contact requests (send, approve, decline, remove), a contact list with unread counts, one conversation at a time with a text box, received voice recordings with a play button beside their transcript, and message status. It works for an account with no camera sessions, which is what P1 will usually have, so the "no retained sessions" notice must not appear there.

## Privacy

Voice replies are the first audio the backend retains. Update the README privacy section and tell the user the first time they reply, in the contact-approval text: contacts receive a recording of their voice.

## Testing

- Backend: contact approval and ownership (a stranger, a removed contact, and an admin all get nothing), non-revealing requests, state transitions, duplicate-send protection, recording cleanup.
- Phone: the dialogue state machine with fake speech, recorder, and API, covering every row and interruption above; yes/no and query phrases in three languages.
- Dashboard: Messages API calls and status display.
- Physical phone: microphone handover, silence detection with street noise, Sora's own voice not counting as an answer.

## Calls left to the builder

- Table and endpoint shapes, following existing patterns (new Alembic migration).
- Message language: Arabic script means Arabic; otherwise choose French or English, falling back to the sender's choice or `en`. Arabic written in Latin letters will be read poorly.
- Silence threshold from recorder metering, tuned on a device.
- Exact French and Arabic wording.
