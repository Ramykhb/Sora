# Voice Messages Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Contacts type messages on the dashboard; Sora reads them on the user's phone and sends the user's spoken reply back. The user can also start a chat by saying a contact's name.

**Architecture:** New account-to-account contacts and messages tables behind authenticated REST endpoints. The dashboard and phone poll every 4 seconds. The phone runs a pure, device-free dialogue state machine (`MessageFlow`) fed by the existing voice provider.

**Tech Stack:** FastAPI, SQLAlchemy async, Alembic, pytest; React 19 + Vite, `node --test`; Expo SDK 58, `expo-audio`, `expo-haptics`, `expo-speech-recognition`.

**Spec:** `docs/superpowers/specs/2026-11-29-voice-messages-design.md`

## Global Constraints

- Languages: English, French, Arabic (including Lebanese yes/no words).
- Message text: at most 1,000 characters. Retention: 30 days, configurable (`message_retention_days`).
- Poll interval 4 s. Answer timeout 8 s, one repeat. Silence end 2.5 s, no-speech 8 s, recording cap 55 s. Countdown one second apart.
- A contact grants messaging only; no camera, image, question or alert access. Administrators get no message access.
- A message is never marked heard unless playback finished. Safety warnings keep priority.
- Message content never goes to a cloud language model.
- No new dependencies and no native rebuild.
- Before touching Expo or React Native APIs, follow `mobile/AGENTS.md` (read the SDK 58 versioned docs).
- Files under `mobile/src/lib/` that tests load use relative imports (the test loader has no `@/` alias).
- Work on branch `feature/voice-messages`, created from `feature/supertonic-tts`. Commit after each task, including the spec and this plan in the first commit. Do not push.
- Backend setup (once, Task 1): `cd backend && python -m venv .venv && .venv/Scripts/python -m pip install -r requirements-dev.txt`, then run `.venv/Scripts/python -m pytest -q` and note any failures that exist before changes.

## Review Focus

1. The next poll returns a message that is already being handled or was declined: no second announcement (Task 6).
2. The contact is removed mid-conversation (404 on heard or send): Sora says the reply was not sent, ends, and offers no retry loop (Task 7).
3. The recorder gives no volume level, or street noise never drops: recording still ends at 55 s and sends (Task 7).
4. Sign-out or account switch while a recording or send is pending: nothing is sent afterwards, and the new account starts fresh (Task 7).
5. A retried or concurrent send with the same `client_id`, or a blank message: one row only; blank is rejected (Task 2).

---

### Task 1: Contacts (backend)

**Files:**
- Create: `backend/app/db/models/message.py`, `backend/migrations/versions/0012_voice_messages.py`, `backend/app/message_schemas.py`, `backend/app/api/routes/contacts.py`, `backend/tests/test_contacts.py`
- Modify: `backend/app/db/models/__init__.py`, `backend/app/api/routes/__init__.py`

**Interfaces:**
- Produces `Contact(id, requester_id, recipient_id, pair_key: str(73) unique, status: "pending"|"accepted", requester_nickname: str(80)="", recipient_nickname: str(80)="", created_at)`; table `contacts`. `requester_nickname` is the name the requester gave the recipient, and the reverse.
- Produces `Message(id, contact_id, sender_id, recipient_id, client_id: UUID, text: str(1000), language: str(2), audio_key: str|None, audio_type: str|None, created_at, heard_at, replied_at, expires_at)`; table `messages`; unique `(sender_id, client_id)`. All user and contact foreign keys `ondelete="CASCADE"`; index `contact_id`, `recipient_id`, `expires_at`. `down_revision = "0011_normalized_frame_search"`.
- Produces `ContactOut(id, user_id, display_name, nickname, email, status, incoming: bool, unread: int)`; `nickname` is the one *I* gave them; `user_id`/name/email describe the *other* person, `incoming` means they sent the request.
- Produces routes under `/api/v1/contacts`: `GET ""` (accepted, plus pending where I am recipient; never my outgoing pending), `POST "" {email}` → 202 `{"status": "sent"}`, `POST "/{id}/accept"` → `ContactOut`, `PATCH "/{id}" {nickname}` → `ContactOut` (either member, accepted only; whitespace collapsed, empty clears, over 80 → 422), `DELETE "/{id}"` → 204.
- Produces `async def member_contact(db, contact_id, user_id) -> Contact` in `contacts.py`, raising 404 for non-members.

- [ ] **Step 1: Create the branch and the test environment** (Global Constraints).

- [ ] **Step 2: Write the failing tests** in `test_contacts.py`, reusing `account`, `headers` from `test_auth`:

```python
BASE = "/api/v1/contacts"

def pair(api, sender="friend@example.com", receiver="user@example.com"):
    """Returns (sender_headers, receiver_headers, contact_id) for an accepted contact."""
    a, b = headers(account(api, sender)), headers(account(api, receiver))
    assert api.post(BASE, json={"email": receiver}, headers=a).status_code == 202
    cid = api.get(BASE, headers=b).json()[0]["id"]
    assert api.post(f"{BASE}/{cid}/accept", headers=b).status_code == 200
    return a, b, cid
```

  - `test_request_and_approval`: before approval the recipient lists one `status == "pending", incoming is True` entry with the sender's email; the sender lists `[]`; after accept both list `status == "accepted"`.
  - `test_request_response_never_reveals_accounts`: existing email, unknown email, own email, duplicate and reverse-direction requests all return 202 with the identical body; unknown and self create no row.
  - `test_only_recipient_can_accept_and_outsiders_get_404`: the requester's accept → 404; a third account and the `client` fixture's admin get 404 on accept and delete.
  - `test_nicknames_are_private_to_each_side`: each member sets a nickname and sees only their own; an outsider and a pending contact get 404 / 403; 81 characters → 422.
  - `test_either_side_can_remove`: delete by either member → 204, both lists empty, a new request works.
  - `test_requests_are_rate_limited`: the 11th `POST` in a window → 429.

- [ ] **Step 3:** Run `pytest tests/test_contacts.py -q`. Expected: FAIL (404 on `/api/v1/contacts`).

- [ ] **Step 4: Implement** the models, migration, schemas and router (prefix `/contacts`). Email is matched lower-cased as registration stores it; `pair_key` is the two user IDs sorted and joined with `:`; swallow the unique `IntegrityError` and still return 202. Call `throttle(request, "contact", str(user.id), limit=10)`.

- [ ] **Step 5:** Run the new tests and `ruff check app tests migrations`. Expected: PASS. Check `alembic heads` shows only `0012_voice_messages`.

- [ ] **Step 6: Commit** `feat: add account contacts with recipient approval`

---

### Task 2: Messages (backend)

**Files:**
- Create: `backend/app/api/routes/messages.py`, `backend/app/services/message_language.py`, `backend/tests/test_messages.py`
- Modify: `backend/app/message_schemas.py`, `backend/app/api/routes/__init__.py`, `backend/app/core/config.py`

**Interfaces:**
- Consumes `Contact`, `Message`, `member_contact`, `pair` (test helper).
- Produces `detect_language(text: str, fallback: str = "en") -> str`: Arabic script → `ar`; French diacritics or common French words → `fr`; common English words → `en`; otherwise `fallback`.
- Produces `MessageOut(id, contact_id, sender_id, sender_name, text, language, has_audio, outgoing, created_at, heard_at, replied_at)` and `InboxOut(requests: list[ContactOut], contacts: list[ContactOut], messages: list[MessageOut])` (`contacts` = accepted). `sender_name` is the viewer's nickname for the sender when set, otherwise the display name.
- Routes:
  - `GET /contacts/{id}/messages?limit=100&offset=0`: the newest page, returned oldest first.
  - `POST /contacts/{id}/messages` (multipart `client_id`, optional `text`, `language`, `audio`) → 201 `MessageOut`.
  - `GET /messages/inbox`: pending incoming requests, accepted contacts, plus incoming messages with `replied_at` null, oldest first.
  - `POST /messages/{id}/heard` → `MessageOut` (recipient only, keeps the first time).
  - `GET /messages/{id}/audio` (either member).
- Audio is stored with `put_image(f"messages/{message_id}", content, content_type)`; allowed types `audio/mp4`, `audio/m4a`, `audio/x-m4a`, `audio/webm`, `audio/wav`. The server does not transcribe; the sender supplies `text` (the phone uses `/speech/transcriptions` first).

- [ ] **Step 1: Write the failing tests:**
  - `test_send_receive_heard_replied`: A sends "Are you coming?"; B's inbox lists A in `contacts` and has the message with `sender_name` (B's nickname for A once set), `language == "en"`, `heard_at is None`. B marks heard. B sends "Yes"; A sees the original with `heard_at` and `replied_at` set and it leaves B's inbox.
  - `test_reply_does_not_mark_unheard_messages`: two from A, B hears only the first, replies: first replied, second still in B's inbox unreplied.
  - `test_pending_removed_and_strangers_are_blocked`: pending contact → 403 on send; third account and admin → 404 on list, send, heard and audio; sender calling `heard` on their own message → 404.
  - `test_same_client_id_creates_one_message`: posting twice returns the same `id`, list length 1.
  - `test_blank_long_and_bad_audio_are_rejected`: `text="   "` with no audio, 1001 characters, empty audio file, `text/plain` upload → 422.
  - `test_audio_only_reply_is_stored_and_downloadable`: send audio `b"voice"` as `audio/mp4` with no text → `has_audio`, `text == ""`; download returns the same bytes and type.
  - `test_detect_language` parametrized: `("مرحبا كيفك", "ar")`, `("Tu viens ce soir ?", "fr")`, `("Are you coming?", "en")`, `("ok", "fr")` with `fallback="fr"`.

- [ ] **Step 2:** Run `pytest tests/test_messages.py -q`. Expected: FAIL.

- [ ] **Step 3: Implement.** Read audio with `read_upload`. Check for an existing `(sender, client_id)` before storing; on a commit `IntegrityError`, return the existing row. Set `expires_at = now() + timedelta(days=settings.message_retention_days)` (`Field(default=30, ge=1, le=365)`). Reads exclude expired rows. In the same transaction as a send, set `replied_at` on rows where recipient is the sender, sender is the other member, `heard_at` is set and `replied_at` is null.

- [ ] **Step 4:** Run the tests and Ruff. Expected: PASS.

- [ ] **Step 5: Commit** `feat: add messages with heard and replied states`

---

### Task 3: Cleanup of recordings (backend)

**Files:**
- Modify: `backend/app/workers/retention.py`, `backend/app/services/storage/object_store.py`, `backend/app/api/routes/contacts.py`, `backend/app/api/routes/auth.py`, `backend/docs/api.md`, `backend/.env.example`
- Test: `backend/tests/test_messages.py`

**Interfaces:**
- Produces `async def enqueue_message_objects(db, messages)` in `retention.py`, same outbox behaviour as `enqueue_frame_objects`.
- `list_objects()` returns keys under both `images/` and `messages/` (local and S3).

- [ ] **Step 1: Write the failing tests**, each asserting the file under `settings.local_storage_dir / "messages"` is gone: `test_expired_messages_are_removed` (set `expires_at` in the past, `api.portal.call(cleanup_once)`), `test_removing_contact_deletes_recordings`, `test_account_deletion_deletes_sent_and_received_recordings`. Add `test_orphan_reconciliation_keeps_referenced_recordings`: age both a referenced and an unreferenced file by 20 minutes with `os.utime`; after `reconcile_orphans` only the referenced one remains.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3: Implement.** Enqueue before deleting rows in all three paths, then `drain_deletions()` after commit. Include `Message.audio_key` in the referenced set.
- [ ] **Step 4:** Document the endpoints in `api.md` and `MESSAGE_RETENTION_DAYS=30` in `.env.example`. Run the full backend suite and Ruff. Expected: only the failures noted at setup, if any.
- [ ] **Step 5: Commit** `feat: expire and delete message recordings`

---

### Task 4: Dashboard Messages page

**Files:**
- Create: `dashboard/src/lib/messages.js`, `dashboard/src/pages/Messages.jsx`, `dashboard/tests/messages.test.js`
- Modify: `dashboard/src/hooks/usePage.js` (`messages: 'Messages'`), `dashboard/src/App.jsx`, `dashboard/src/components/Layout.jsx` (nav entry with the `bell` icon), `dashboard/src/styles.css`, `dashboard/README.md`

**Interfaces:**
- Consumes the Task 1 and 2 routes and `api.request`, `api.upload`, `api.response`.
- Produces in `messages.js`: `statusLabel(message) -> 'Sent'|'Heard'|'Replied'`; `sendMessage(api, contactId, text, clientId)` (FormData `client_id`, `text`); `unheardIncoming(messages) -> ids`; `pollWhileVisible(work, interval = 4000, doc = document) -> stop()` (runs at once, never overlaps, skips while `doc.hidden`).

- [ ] **Step 1: Write the failing tests:** each `statusLabel` result (`replied_at` wins over `heard_at`); `sendMessage` posts to `/contacts/c1/messages` with those two fields; `unheardIncoming` excludes outgoing and heard; `pollWhileVisible` does not call `work` while hidden, does not start a second call while one is pending, and stops after `stop()`.
- [ ] **Step 2:** `npm test`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement the library**, then the page: request form (after submit show "If that email has a Sora account, they'll see your request."), incoming requests with Approve / Decline and the line "Contacts receive recordings of your voice replies.", contact list with unread counts showing the nickname when set, a nickname field (`PATCH /contacts/{id}`, `maxLength={80}`), one conversation, text box (`maxLength={1000}`), status on outgoing messages, a play button beside transcripts that fetches audio as a blob URL (revoke on cleanup), "No transcript" for empty text, and Remove behind `window.confirm` warning that the conversation is deleted for both. Reuse the same `clientId` when retrying a failed send and keep the draft. Mark unheard incoming messages heard only while the conversation is open and the tab visible. Clear the conversation when the contact changes or disappears.
- [ ] **Step 4:** In `Layout.jsx`, hide the "No retained sessions" notice and the session picker when `page === 'messages'`.
- [ ] **Step 5:** `npm test` and `npm run build`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: add dashboard messages page`

---

### Task 5: Phone phrases and speech hooks

**Files:**
- Create: `mobile/src/lib/message-intent.ts`, `mobile/src/lib/message-text.ts`, `mobile/tests/message-intent.test.cjs`
- Modify: `mobile/src/lib/voice-commands.ts` (export `normalize`), `mobile/src/lib/speech-policy.ts`, `mobile/src/lib/speech.ts`
- Test: `mobile/tests/speech.test.cjs`

**Interfaces:**
- Produces `yesNo(transcript): 'yes'|'no'|null`, `messageQuery(transcript): 'unread'|'unreplied'|null`, `isCancel(text): boolean`. All match the whole normalized utterance.
- Produces `composeTarget(transcript): string | null` (the spoken name from a send-message phrase, wake word optional) and `matchContacts(spoken: string, contacts: { nickname: string; display_name: string }[])` returning every contact whose nickname, display name or first name equals the spoken name after normalization (an optional Arabic `ل` prefix is stripped when needed to match).
- Produces `messageText(key: MessageKey, language: VoiceLanguage, values?: { name?: string; count?: number; email?: string; list?: string }): string`. English, verbatim from the spec where given:
  - `announceOne` "You have a message from {name}. Do you want to hear it?"
  - `announceMany` "You have {count} messages from {name}. Do you want to hear them?"
  - `askReply` "Do you want to reply?"
  - `countdownIntro` "OK. Speak after the countdown." · `countdown` "Three", "two", "one" as `countdown3/2/1`
  - `sent` "Your message was sent to {name}."
  - `notSent` "Your message was not sent. Do you want to try again?" · `contactGone` "Your message was not sent. {name} is no longer your contact."
  - `composeIntro` "OK. Speak your message for {name} after the countdown." · `confirmCompose` "Do you want to send a message to {name}?" · `confirmWhich` "Do you mean {name}, {email}?" · `noContact` "You have no contact named {name}."
  - `noSpeech` "I didn't hear anything. Do you want to try again?" · `nothingSent` "Nothing was sent." · `cancelled` "Cancelled. Nothing was sent."
  - `interruptedReply` "Your recording was interrupted. Do you want to try again?"
  - `noText` "This message has no text."
  - `noUnread` "You have no new messages." · `allReplied` "You have replied to every message."
  - `unrepliedSummary` "You haven't replied to: {list}." · `unrepliedItem` "{count} from {name}" · `hearAgain` "Do you want to hear the messages from {name} again?"
  - `contactRequest` "{name}, {email}, wants to message you. If you accept, they will receive recordings of your voice replies. Do you accept?"
  - `accepted` "Contact added." · `declined` "Request declined." · `failed` "I couldn't reach your messages. Please try again."
- Produces on `SpeechController`: `say(text, language, options?: { local?: boolean }): Promise<boolean>` (true only on natural completion; false when muted, blocked by a warning, stopped, replaced or failed) and `subscribeAlert(listener: (finished: Promise<void>) => void): () => void` (`finished` resolves when that warning ends or is stopped).
- Driver `speak` gains `local?: boolean`: skip server speech, except Arabic with no device Arabic voice.

- [ ] **Step 1: Write failing intent tests** as tables. Yes: `yes`, `Yeah.`, `sure`, `okay`, `yes please`, `oui`, `d'accord`, `نعم`, `ايه`, `أكيد`. No: `no`, `no thanks`, `not now`, `non merci`, `لا`, `لأ`, `لا شكراً`. Null: `no there is a car`, `yesterday`, `what is in front of me`. Unread: "Do I have any messages?", "Read my messages", "Est-ce que j'ai des messages ?", "Lis mes messages", "عندي رسائل؟", "اقرأ رسائلي". Unreplied: "Did I not reply to any messages?", "Which messages haven't I replied to?", "À quels messages je n'ai pas répondu ?", "على أي رسائل لم أرد؟", "في رسائل ما رديت عليها؟". Cancel: `Cancel.`, `Annuler`, `إلغاء`; not `cancel the meeting`. Compose: "Send a message to Sam", "Message Sam", "Text Sam please", "Chat with Sam", "Hey Sora, send a message to Sam", "Envoie un message à Sam", "Écris à Sam", "ابعت رسالة لسامي", "أرسل رسالة إلى سامي", "راسل سامي", "احكي مع سامي" give the name; "read my messages", "what does the message say" and "send my location to my SOS contact" give null. `matchContacts`: nickname, full name, first name, accents ignored; two Sams both returned; `Sa` matches nothing. Every `MessageKey` returns non-empty text in all three languages with no leftover `{`.
- [ ] **Step 2: Write failing speech tests:** `say` resolves true after the driver calls `onDone`; false after `stop()` even when the driver never calls back; false while muted and during an alert; `subscribeAlert` fires on `alert()` and `finished` resolves after the alert's `onDone`, and after `stop()`.
- [ ] **Step 3:** `npm test`. Expected: FAIL.
- [ ] **Step 4: Implement.** `say` registers its interruptor after `answer`-style preemption so it does not cancel itself. It does not touch `rememberAnswer` or route parsing. Write French and Arabic copy matching the existing tone in `voice-language.ts`.
- [ ] **Step 5:** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: add message voice phrases and awaitable speech`

---

### Task 6: Dialogue: announce, read, ask about replying

**Files:**
- Create: `mobile/src/lib/message-flow.ts`, `mobile/tests/message-flow.test.cjs`
- Modify: `mobile/src/lib/api.ts` (types)

**Interfaces:**
- Consumes `yesNo`, `messageQuery`, `messageText`, `voiceInput`.
- Consumes `composeTarget`, `matchContacts`. Adds types `ContactInfo`, `InboxMessage`, `Inbox`, mirroring `ContactOut`, `MessageOut`, `InboxOut`.
- Produces:

```ts
export type Recording = { uri: string };
export type RecordResult = { kind: 'recorded'; recording: Recording } | { kind: 'no-speech' } | { kind: 'aborted' };
export type FlowDriver = {
  language(): VoiceLanguage;
  canSpeak(): boolean;
  say(text: string, language: string, options?: { local?: boolean }): Promise<boolean>;
  wait(ms: number): Promise<void>;
  buzz(): void;
  inbox(): Promise<Inbox>;
  markHeard(id: string): Promise<void>;
  accept(contactId: string): Promise<void>;
  decline(contactId: string): Promise<void>;
  record(signal: AbortSignal): Promise<RecordResult>;
  transcribe(recording: Recording, language: VoiceLanguage): Promise<{ text: string; language: string }>;
  send(contactId: string, reply: { clientId: string; recording: Recording; text: string; language: string }): Promise<void>;
  discard(recording: Recording): void;
  newId(): string;
};
export class MessageFlow {
  constructor(driver: FlowDriver);
  get active(): boolean;
  offer(inbox: Inbox): void;            // called after every poll; starts only when idle and canSpeak()
  hear(transcript: string): boolean;    // true = consumed
  extend(): void;                       // user is mid-utterance: restart the answer timeout
  interrupt(finished: Promise<void>): void; // safety warning
  stop(): void;                         // stop speaking, background
  reset(): void;                        // sign-out / account change: stop and forget announced IDs
}
```

- Behaviour: incoming unheard messages are grouped by contact, oldest first; contact requests come after messages. Message text is spoken in the message's `language`; Sora's own lines in `driver.language()`. Every question accepts yes/no from the moment it starts speaking. In this task, "yes" to `askReply` calls a private `reply(contact)` that Task 7 implements.

- [ ] **Step 1: Write failing tests** with a fake driver that records spoken lines and lets the test resolve `say` and `wait`:
  - announce → yes → reads text → `markHeard(id)` only after the read resolves true → `askReply` → no → idle; nothing sent.
  - no to announcement → nothing marked; `offer` with the same inbox says nothing; a new message from that contact announces both.
  - three from one contact: `announceMany` with count 3, read oldest first, one `askReply`; two contacts handled in turn.
  - silence: after 8000 ms the question repeats once, after 8000 ms more the flow is idle; `extend()` restarts the timer.
  - an `offer` while active, and one after finishing with the same IDs, produces no second announcement (Review Focus 1).
  - `canSpeak() === false`: nothing happens and the IDs are announced on a later `offer`.
  - reading interrupted (`say` false) → not marked heard; "repeat that" re-reads; "stop speaking" ends; another question ends the flow and `hear` returns false.
  - warning during a question → waits for `finished`, asks again; during reading → not marked, announces again.
  - "repeat that" while `askReply` is pending re-reads the message(s) and asks again.
  - "yes" while idle returns false.
  - compose phrase: refreshes the inbox, one match → private `compose(contact)` (implemented in Task 7); no match → `noContact`; two matches → `confirmWhich` for each until yes; all no → `nothingSent`.
  - bare contact name while idle (matched against the last inbox) → `confirmCompose`; yes → `compose`; no or silence → nothing. A name that matches no contact returns false.
  - a compose phrase during a question or reading ends that conversation and starts composing; with the wake word it is still consumed.
  - `unreplied` query: summary per contact with counts, then `hearAgain` per contact; yes reads and asks reply; none → `allReplied`. `unread` query announces even previously declined messages; none → `noUnread`; inbox failure → `failed`.
  - contact request: line includes name and email; yes → `accept`, no → `decline`, silence → neither.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `MessageFlow`. Use one generation counter, bumped by `stop`, `reset`, `interrupt` and any new conversation; every continuation after an `await` returns if its generation is stale.
- [ ] **Step 4:** `npm test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: announce and read messages by voice`

---

### Task 7: Dialogue: countdown, record, send

**Files:**
- Create: `mobile/src/lib/reply-endpoint.ts`
- Modify: `mobile/src/lib/message-flow.ts`
- Test: `mobile/tests/message-flow.test.cjs`, `mobile/tests/reply-endpoint.test.cjs`

**Interfaces:**
- Produces `new ReplyEndpoint().push(levelDb: number | undefined, elapsedMs: number): 'continue' | 'done' | 'no-speech'`. Speech is a level at or above `max(-45, floor + 12)`, where `floor` is the lowest level seen. `done` after speech then 2500 ms below it, or at 55000 ms. `no-speech` at 8000 ms with levels but no speech. If no level was ever provided: `continue` until `done` at 55000 ms.

- [ ] **Step 1: Write failing endpoint tests:** speech from 1 s to 4 s then quiet → `done` at 6500; quiet only → `no-speech` at 8000; undefined levels → `continue` at 8000, `done` at 55000; alternating loud noise → `done` at 55000; a 2 s pause mid-sentence → still `continue`.
- [ ] **Step 2: Write failing flow tests** (`reply` and `compose` share one path; they differ only in the intro line, `countdownIntro` or `composeIntro`):
  - compose: "message Sam" → `composeIntro`, countdown, record, send to Sam's contact ID, `sent`; compose retries and failures behave like replies.
  - happy path: lines are `countdownIntro`, `countdown3`, `countdown2`, `countdown1` (all `local: true`, 1000 ms apart), `buzz`, record, `buzz`, transcribe, send with transcript, `discard`, `sent`.
  - `record` is not called before the last countdown line resolves.
  - `no-speech` → `noSpeech`; yes restarts the countdown once; a second failure → `nothingSent`.
  - transcript `cancel` → `cancelled`, no send, discarded.
  - transcription throws → sends `text: ''` with the driver language.
  - send fails → `notSent`; yes resends with the same `clientId` and recording, without re-recording; no → discard.
  - send rejects with status 403 or 404 → `contactGone`, discard, idle, no retry question (Review Focus 2).
  - warning during countdown or recording → signal aborted, recording discarded, `interruptedReply` after `finished`.
  - `stop()` during record, transcribe, and the failed-send question: no send afterwards, recording discarded, `reset()` clears announced IDs (Review Focus 4).
  - `hear()` returns true and does nothing while recording or sending.
- [ ] **Step 3:** `npm test`. Expected: FAIL.
- [ ] **Step 4: Implement** both. Once `send` has started it cannot be recalled; if the generation went stale, stay silent and discard.
- [ ] **Step 5:** `npm test && npm run typecheck && npm run lint`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: record and send spoken replies`

---

### Task 8: Wire into the phone app

**Files:**
- Create: `mobile/src/hooks/use-message-flow.ts`, `mobile/src/components/contacts-settings.tsx`
- Modify: `mobile/src/providers/voice-commands.tsx`, `mobile/src/app/(tabs)/settings.tsx` (render after `SavedDestinationsSettings`)

**Interfaces:**
- Consumes `MessageFlow`, `ReplyEndpoint`, `speech.say`, `speech.subscribeAlert`.
- Produces `useMessageFlow({ enabled, canSpeak }): MessageFlow`, one instance for the provider's lifetime (it must survive the recognizer effect restarting).

- [ ] **Step 1: Implement the driver in the hook.** `record`: `voiceAudioGate.suspend()`, wait 200 ms, `speech.stop()`, check permission, `setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })`, record with `{ ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true }`, poll `recorder.getStatus()` every 200 ms into `ReplyEndpoint`; in `finally` stop, restore audio mode and release the gate. `transcribe`: `/speech/transcriptions`, as in `voice-question.tsx`. `send`: multipart to `/contacts/{id}/messages` with `audio` as `reply.m4a`, `audio/mp4`. `discard`: delete the file. `buzz`: `expo-haptics`. `newId`: a random UUID v4 built with `Math.random` (an idempotency key, not a secret).
- [ ] **Step 2: Poll** `/messages/inbox` every 4 s while signed in and foregrounded; no overlapping requests; ignore errors and responses from a previous account.
- [ ] **Step 3: Connect the provider.** `canSpeak`: onboarded, voice commands on, recognizer ready, foreground, not muted, gate not paused or playing, no question in flight, no utterance in progress. In the result listener: partial → `flow.extend()`; final → `if (flow.hear(transcript)) return;` before command and question dispatch; call `flow.stop()` for `stop-speaking`. Call `flow.stop()` on background, mute and voice commands off; `flow.reset()` where `speech.clearHistory()` runs for a user or server change; `speech.subscribeAlert(f => flow.interrupt(f))`. Add the query phrases and the compose phrases to `COMMAND_PHRASES`, and pass contact nicknames and names to the recognizer's `contextualStrings`. A compose phrase must reach `flow.hear` before wake-command dispatch. Compose requests work while the camera is off. The announcement must not be blocked by `handsFreeQuestions` or a paused stream.
- [ ] **Step 4: Contacts settings.** Follow `saved-destinations-settings.tsx`: keyed by account, incoming requests with Accept / Decline and the recording notice, accepted contacts with a labeled nickname field and Save button, and Remove behind `Alert.alert` (web: `window.confirm`) warning the conversation is deleted for both. Labeled controls and `accessibilityLiveRegion` messages.
- [ ] **Step 5:** `npm test && npm run typecheck && npm run lint`. Expected: PASS. Fix any existing test harness that now needs the new imports stubbed, without weakening its assertions.
- [ ] **Step 6: Commit** `feat: connect voice messages to the phone app`

---

### Task 9: Documentation and end-to-end check

**Files:**
- Modify: `README.md`, `mobile/README.md`, `docs/demo.md`

- [ ] **Step 1:** README: feature row, voice phrases, and privacy: voice replies are retained for 30 days and shared with that contact; this replaces the claim that no microphone recordings are retained (questions still are not). State that nothing is announced while the app is closed, and that Arabic in Latin letters reads poorly.
- [ ] **Step 2:** `docs/demo.md`: physical-phone checklist: microphone handover, silence detection indoors and in street noise, Sora's voice not counted as an answer, a warning during recording, camera streaming during a reply, backgrounding mid-recording, all three languages.
- [ ] **Step 3:** Run all three suites, Ruff and the dashboard build. With Docker Desktop running, start the backend and dashboard and exchange a message between two accounts. Record what passed and what still needs a physical phone.
- [ ] **Step 4: Commit** `docs: describe voice messages`
