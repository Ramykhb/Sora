// The voice message dialogue: announce messages, read them, offer a reply, and start chats
// by name. Device-free: speech, timers, the inbox and recording all come from a FlowDriver.
import type { ContactInfo, Inbox, InboxMessage } from './api';
import { composeTarget, isCancel, matchContacts, messageQuery, yesNo } from './message-intent';
import { messageText, type MessageKey } from './message-text';
import { guidedSearchAction, isWatchQuestion, normalize, parse, voiceInput } from './voice-commands';
import { speechLanguage, type VoiceLanguage } from './voice-language';

export type Recording = { uri: string };
export type RecordResult = { kind: 'recorded'; recording: Recording } | { kind: 'no-speech' } | { kind: 'aborted' };
export type FlowDriver = {
  language(): VoiceLanguage;
  canSpeak(): boolean;
  // Sora's voice is muted, or answers are not read aloud.
  muted(): boolean;
  // Milliseconds, only ever compared with each other.
  now(): number;
  // `private` keeps names, emails and message text away from filtering and cloud speech.
  say(text: string, language: string, options?: { local?: boolean; private?: boolean }): Promise<boolean>;
  // Shown on screen and told to the screen reader; Sora does not say it.
  notify(text: string): void;
  // Shown while a reply is transcribed and sent, with a light haptic; null clears it.
  progress(text: string | null): void;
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

const ANSWER_MS = 8000;
const COUNTDOWN_MS = 1000;
// Speech this soon after a recording is probably the reply running on: it is kept from the
// app. Talking on extends the time, up to a limit so that background talk cannot hold it.
const TAIL_MS = 6000;
const TAIL_MORE_MS = 3000;
const TAIL_LIMIT_MS = 60000;
type Values = { name?: string; count?: number; email?: string; list?: string };
type Group = { contact: ContactInfo; messages: InboxMessage[] };
type Reply = { clientId: string; recording: Recording; text: string; language: string };
// One reply or new message, from its countdown until it is sent or dropped. It owns the
// recording, which is discarded once the session closes and no driver call still reads it.
type Session = {
  contact: ContactInfo;
  intro: 'countdownIntro' | 'composeIntro';
  // The one retry after nothing was heard has been used.
  retried: boolean;
  closed: boolean;
  recording: Recording | null;
  // What was sent, so that a retry sends the same message with the same ID.
  reply: Reply | null;
  // Driver calls still using the recording.
  using: number;
  abort: AbortController | null;
};
// `failed` may succeed if sent again; `refused` will not. `interrupted`: other speech or
// the system cut the recording off.
type Outcome = 'sent' | 'cancelled' | 'gone' | 'failed' | 'refused' | 'closed' | 'interrupted';
type Question =
  // `cut`: offered again after its reading was cut off; its words may still echo.
  | { kind: 'announce' | 'hearAgain'; group: Group; cut?: Group }
  | { kind: 'askReply'; group: Group }
  | { kind: 'request' | 'confirmCompose'; contact: ContactInfo }
  | { kind: 'confirmWhich'; contacts: ContactInfo[]; index: number }
  | { kind: 'noSpeech' | 'interruptedReply' | 'notSent'; session: Session };
type Item = { kind: 'announce' | 'hearAgain'; group: Group } | { kind: 'request'; contact: ContactInfo };
type Step =
  // Waiting for yes or no, from the moment the question starts.
  | { kind: 'ask'; question: Question; repeated: boolean }
  | { kind: 'read'; group: Group; index: number }
  // Reading was cut off (the user spoke, or other speech took over).
  | { kind: 'paused'; group: Group; index: number }
  | { kind: 'tell'; key: MessageKey; values: Values; then: () => void }
  // A request whose result is kept, so that a warning never makes it run twice.
  | { kind: 'work'; task: () => Promise<() => void>; result?: Promise<() => void> }
  // Starts recording a reply or a new message.
  | { kind: 'reply' | 'compose'; contact: ContactInfo }
  // The countdown, then the recording.
  | { kind: 'record'; session: Session }
  // Transcribing and sending; the result is kept, so that a warning never sends twice.
  | { kind: 'send'; session: Session; result?: Promise<Outcome> };

const ask = (question: Question): Step => ({ kind: 'ask', question, repeated: false });
const nameOf = (contact: ContactInfo) => contact.nickname || contact.display_name;
const speechTag = (language: string) => speechLanguage(language === 'fr' || language === 'ar' ? language : 'en');
const words = (text: string) => normalize(text).split(' ').filter(Boolean);
const time = (message: InboxMessage) => Date.parse(message.created_at) || 0;
const accepted = (contacts: ContactInfo[]) => contacts.filter(contact => contact.status === 'accepted');
const sessionOf = (step: Step | null) =>
  step?.kind === 'record' || step?.kind === 'send' ? step.session
    : step?.kind === 'ask' && 'session' in step.question ? step.question.session : null;
const statusOf = (error: unknown) => (error as { status?: unknown } | null)?.status;
// What a failed send means: the server refuses messages to someone who is no longer a
// contact; no status (or 0) is the network; timeouts, rate limits and server errors pass.
const sendFailure = (error: unknown): Outcome => {
  const status = statusOf(error);
  if (status === 403 || status === 404) return 'gone';
  if (typeof status !== 'number' || status === 0 || status === 408 || status === 429 || status >= 500) return 'failed';
  return 'refused';
};

export class MessageFlow {
  private step: Step | null = null;
  private queue: Item[] = [];
  // Every continuation after an await checks this; stop, reset, interrupt and each new step bump it.
  private generation = 0;
  private timerToken = 0;
  private timer: (() => void) | null = null;
  // A safety warning is playing: steps are kept, and run once it ends. Ending the flow
  // does not end the warning, so nothing new is said over it.
  private warning: object | null = null;
  // The reply being recorded or sent; closed as soon as the flow moves to anything else.
  private session: Session | null = null;
  // The question whose line Sora finished saying.
  private spoken: Step | null = null;
  private inbox: Inbox | null = null;
  private announced = new Set<string>();
  private heard = new Set<string>();
  // Replies still being sent after the user moved on: each goes out once, unless the app is left.
  private outbox = new Set<Session>();
  // What became of them, told once nothing else is said. Only a failed send keeps its session open.
  private results: { session: Session; outcome: Outcome }[] = [];
  // Deliveries in progress, for the status shown meanwhile.
  private delivering = 0;
  // Until when speech counts as the end of the last recording.
  private tail: { until: number; limit: number } | null = null;

  constructor(private driver: FlowDriver) {}

  get active() { return this.step !== null; }
  // Unprefixed yes/no is meaningful only after the complete prompt was heard.
  get awaitingAnswer() { return this.step?.kind === 'ask' && this.spoken === this.step && !this.warning; }
  // A reply being counted down and recorded, or transcribed and sent.
  get replying(): 'record' | 'send' | null {
    const kind = this.step?.kind;
    return kind === 'record' || kind === 'send' ? kind : null;
  }

  offer(inbox: Inbox) {
    this.inbox = inbox;
    if (this.step || this.warning || this.muted() || !this.driver.canSpeak()) return;
    // A reply's result comes first; announcements follow with a later offer.
    if (this.report()) return;
    this.queue = [
      ...this.groups(inbox, message => !this.isHeard(message))
        .filter(group => group.messages.some(message => !this.announced.has(message.id)))
        .map(group => ({ kind: 'announce' as const, group })),
      ...requests(inbox).filter(contact => !this.announced.has(`request:${contact.id}`))
        .map(contact => ({ kind: 'request' as const, contact })),
    ];
    if (this.queue.length) this.next();
  }

  // True when the app must not act on what was heard.
  hear(transcript: string): boolean {
    const text = transcript.trim();
    if (!text) return false;
    if ((isWatchQuestion(text) || guidedSearchAction(text)) && (this.step || this.runningOn())) return true;
    // What runs on after a recording was meant for the contact, so it must not reach the
    // assistant. Commands, and anything said to Sora by name, are still the app's.
    const input = voiceInput(text);
    const addressed = parse(text).wake || (input?.kind === 'command' && !!input.action);
    return this.respond(text, this.runningOn() && !addressed);
  }

  private respond(text: string, withhold: boolean): boolean {
    if (this.muted()) return this.hearMuted(text) || withhold;
    const step = this.step;
    const input = voiceInput(text);
    const command = input?.kind === 'command' ? input.action : null;
    // Sora's own countdown is not a command. Before recording starts, "cancel" drops the
    // reply, and "stop speaking" ends the flow and is left to the app.
    if (step?.kind === 'record') {
      const counting = !step.session.abort;
      if (counting && command === 'stop-speaking') { this.end(); return false; }
      if (counting && isCancel(text)) this.tell('cancelled', {}, () => this.next());
      return true;
    }
    // The reply is still sent, once, and its result told later; what was said is handled as usual.
    if (step?.kind === 'send') {
      // Words running on leave the reply to be confirmed as usual.
      if (withhold && !messageQuery(text) && !composeTarget(text)?.explicit) return true;
      this.detach(step);
      return this.respond(text, withhold);
    }
    if (step?.kind === 'read' || step?.kind === 'paused') {
      if (command === 'repeat-answer') { this.run({ kind: 'read', group: step.group, index: step.index }); return true; }
      // The speaker heard through the microphone must not reach the assistant.
      if (!command && echoes(text, step.group)) return true;
    }
    // While the question after a reading is still being said, words of the message are its
    // echo, even when they sound like an answer or a command.
    const echoed = step?.kind === 'ask' ? echoSource(step.question) : null;
    if (step?.kind === 'ask' && echoed && this.spoken !== step && !command && echoes(text, echoed)) return true;
    if (this.query(text) || this.composeRequest(text)) return true;
    if (!step) return this.contactName(text) || withhold;
    if (step.kind === 'ask') {
      const answer = yesNo(text);
      if (answer) {
        // During a warning the question may not have been heard; it is asked again afterwards.
        if (this.warning) return true;
        // Consent needs the name and email heard to the end: an early yes asks again.
        const consent = step.question.kind === 'request' || step.question.kind === 'confirmWhich';
        if (consent && answer === 'yes' && this.spoken !== step) this.run({ kind: 'ask', question: step.question, repeated: step.repeated });
        else this.answer(step.question, answer === 'yes');
        return true;
      }
      if (command === 'repeat-answer') { this.repeat(step.question); return true; }
      // A late echo of the message just read.
      if (echoed && !command && echoes(text, echoed)) return true;
    }
    if (withhold) return true;
    // "Stop speaking" and any other command or question end the flow and are handled normally.
    this.end();
    return false;
  }

  extend() {
    const tail = this.tail;
    if (tail && this.runningOn()) tail.until = Math.min(tail.limit, Math.max(tail.until, this.driver.now() + TAIL_MORE_MS));
    if (this.timer && !this.warning) this.startTimer(this.timer);
  }

  // Most likely the message being read, heard through the speaker; not a command. The app
  // uses it to keep reading instead of stopping for what may be its own voice.
  isEcho(transcript: string): boolean {
    const text = transcript.trim();
    const step = this.step;
    if (!text || !step || voiceInput(text)?.kind === 'command') return false;
    if (step.kind === 'read' || step.kind === 'paused') return echoes(text, step.group);
    const echoed = step.kind === 'ask' ? echoSource(step.question) : null;
    return !!echoed && this.spoken !== step && echoes(text, echoed);
  }

  interrupt(finished: Promise<void>) {
    const warning = {};
    this.warning = warning;
    this.generation++;
    this.timer = null;
    if (this.step) this.step = this.resumable(this.step);
    const resume = () => {
      // A later warning replaced this one.
      if (this.warning !== warning) return;
      this.warning = null;
      try { this.execute(); } catch { this.end(); }
    };
    void Promise.resolve(finished).then(resume, resume);
  }

  // Ends the conversation. A reply already recorded is still sent, once, and told later.
  stop() {
    const step = this.step;
    if (step?.kind === 'send') this.detach(step); else this.end();
  }

  // Leaving the app or turning messages off: nothing more is sent, and no result is told.
  // A send already on its way finishes silently.
  leave() {
    this.end();
    for (const session of this.outbox) this.close(session);
    this.outbox.clear();
    for (const { session } of this.results.splice(0)) this.close(session);
  }

  reset() {
    this.leave();
    this.tail = null;
    this.warning = null;
    this.announced.clear();
    this.heard.clear();
    this.inbox = null;
  }

  private reply(contact: ContactInfo) { this.begin(contact, 'countdownIntro'); }
  private compose(contact: ContactInfo) { this.begin(contact, 'composeIntro'); }

  private begin(contact: ContactInfo, intro: Session['intro']) {
    try {
      // The latest inbox says whether they are still a contact.
      const current = this.inbox ? accepted(this.inbox.contacts).find(candidate => candidate.id === contact.id) : contact;
      if (!current) { this.tell('contactGone', { name: nameOf(contact) }, () => this.end()); return; }
      this.run({
        kind: 'record',
        session: { contact: current, intro, retried: false, closed: false, recording: null, reply: null, using: 0, abort: null },
      });
    } catch { this.end(); }
  }

  // Says the intro and counts down, then records. Each continuation checks it is still current.
  private async take(session: Session, generation: number) {
    const live = () => generation === this.generation && !session.closed;
    const values = session.intro === 'composeIntro' ? { name: nameOf(session.contact) } : {};
    // A line not said to the end (muted, or other speech took over) is no countdown:
    // recording would then start unannounced.
    if (!(await this.line(session.intro, values))) { if (live()) this.unvoiced(session); return; }
    if (!live()) return;
    // The numbers start one second apart, and each waits for the one before to be said.
    for (const key of ['countdown3', 'countdown2'] as const) {
      const [said] = await Promise.all([this.line(key), this.pause(COUNTDOWN_MS)]);
      if (!live()) return;
      if (!said) { this.unvoiced(session); return; }
    }
    const said = await this.line('countdown1');
    if (!live()) return;
    if (!said) { this.unvoiced(session); return; }
    this.buzz();
    const abort = new AbortController();
    session.abort = abort;
    let result: RecordResult | null;
    try { result = await this.driver.record(abort.signal); } catch { result = null; }
    // However it ended, the user may still be talking.
    const now = this.driver.now();
    this.tail = { until: now + TAIL_MS, limit: now + TAIL_LIMIT_MS };
    const recording = result?.kind === 'recorded' && result.recording ? result.recording : null;
    // A recording made for a reply that was stopped, reset or interrupted is never sent.
    if (!live() || abort.signal.aborted) { if (recording) this.discard(recording); return; }
    session.abort = null;
    if (recording) {
      this.buzz();
      if (session.recording) this.discard(session.recording);
      session.recording = recording;
      this.run({ kind: 'send', session });
    } else if (result?.kind === 'no-speech') {
      this.buzz();
      if (session.retried) this.tell('nothingSent', {}, () => this.next());
      else this.run(ask({ kind: 'noSpeech', session }));
    } else if (result?.kind === 'aborted') {
      this.interrupted(session);
    } else {
      this.tell('nothingSent', {}, () => this.next());
    }
  }

  // The countdown was not heard: muted, the flow ends without a word; otherwise Sora asks
  // whether to try again.
  private unvoiced(session: Session) {
    if (this.muted()) this.end(); else this.interrupted(session);
  }

  // Sora asks whether to record again, but never over the speech that cut the reply off:
  // until it can speak, the question waits with the replies' results.
  private interrupted(session: Session) {
    if (this.canSpeak()) { this.run(ask({ kind: 'interruptedReply', session })); return; }
    this.results.push({ session, outcome: 'interrupted' });
    // The session stays open for the retry, so ending the dialogue must not close it.
    this.session = null;
    this.end();
  }

  // Transcribes once, then sends. Never rejects. A status shows meanwhile.
  private async deliver(session: Session): Promise<Outcome> {
    this.delivering++;
    this.progress(session);
    try { return await this.transmit(session); } finally {
      if (--this.delivering === 0) this.progress(null);
    }
  }

  private async transmit(session: Session): Promise<Outcome> {
    try {
      if (!session.reply) {
        const recording = session.recording;
        if (!recording) return 'failed';
        const language = this.driver.language();
        let heard: { text?: unknown; language?: unknown } | null = null;
        try { heard = await this.using(session, () => this.driver.transcribe(recording, language)); } catch { heard = null; }
        if (session.closed) return 'closed';
        // Without a transcript the recording is still sent.
        const text = typeof heard?.text === 'string' ? heard.text : '';
        if (isCancel(text)) return 'cancelled';
        const spoken = typeof heard?.language === 'string' && heard.language && text ? heard.language : language;
        session.reply = { clientId: this.driver.newId(), recording, text, language: spoken };
      }
      const reply = session.reply;
      if (session.closed) return 'closed';
      await this.using(session, () => this.driver.send(session.contact.id, reply));
      return 'sent';
    } catch (error) {
      if (session.closed) return 'closed';
      return sendFailure(error);
    }
  }

  private delivered(session: Session, outcome: Outcome) {
    const name = nameOf(session.contact);
    switch (outcome) {
      case 'sent': this.tell('sent', { name }, () => this.next()); return;
      case 'cancelled': this.tell('cancelled', {}, () => this.next()); return;
      case 'gone': this.tell('contactGone', { name }, () => this.end()); return;
      case 'failed': this.run(ask({ kind: 'notSent', session })); return;
      case 'refused': this.tell('nothingSent', {}, () => this.end()); return;
      case 'interrupted': this.run(ask({ kind: 'interruptedReply', session })); return;
      case 'closed': return;
    }
  }

  // The user spoke while the reply was being sent: the send goes on outside the dialogue.
  private detach(step: Extract<Step, { kind: 'send' }>) {
    const { session } = step;
    const result = step.result ??= this.deliver(session);
    this.outbox.add(session);
    // The outbox owns the session now, so ending the dialogue does not close it.
    this.session = null;
    this.end();
    void result.then(outcome => this.settled(session, outcome));
  }

  private settled(session: Session, outcome: Outcome) {
    // Left or reset meanwhile: nothing is told.
    if (!this.outbox.delete(session)) return;
    // Only a failed send keeps its recording, to be sent again with the same ID.
    if (outcome !== 'failed') this.close(session);
    if (outcome === 'closed') return;
    this.results.push({ session, outcome });
    try { this.report(); } catch { this.end(); }
  }

  // Tells the oldest result once Sora is free to speak.
  private report() {
    if (this.step || this.warning || !this.results.length || this.muted() || !this.canSpeak()) return false;
    const { session, outcome } = this.results.shift()!;
    this.delivered(session, outcome);
    return true;
  }

  // A driver call that reads the recording; it is not deleted until the call settles.
  private async using<T>(session: Session, call: () => Promise<T>): Promise<T> {
    session.using++;
    try { return await call(); } finally {
      session.using--;
      if (session.closed) this.release(session);
    }
  }

  // Leaving the session's steps closes it: the recording is discarded and nothing more is sent.
  private enter(step: Step | null) {
    const session = sessionOf(step);
    const previous = this.session;
    this.session = session;
    if (previous && previous !== session) this.close(previous);
  }

  private close(session: Session) {
    if (session.closed) return;
    session.closed = true;
    try { session.abort?.abort(); } catch { /* the recorder still stops at its cap */ }
    session.abort = null;
    this.release(session);
  }

  private release(session: Session) {
    if (session.using > 0 || !session.recording) return;
    const recording = session.recording;
    session.recording = null;
    this.discard(recording);
  }

  private discard(recording: Recording) {
    try { this.driver.discard(recording); } catch { /* nothing else can be done with it */ }
  }

  private buzz() {
    try { this.driver.buzz(); } catch { /* the countdown was spoken */ }
  }

  private pause(ms: number): Promise<void> {
    try { return Promise.resolve(this.driver.wait(ms)).then(() => {}, () => {}); } catch { return Promise.resolve(); }
  }

  private next() {
    const item = this.queue.shift();
    if (!item) { this.end(); return; }
    if (item.kind === 'request') this.announced.add(`request:${item.contact.id}`);
    else item.group.messages.forEach(message => this.announced.add(message.id));
    this.run(ask(item.kind === 'request' ? { kind: 'request', contact: item.contact } : item));
  }

  private end() {
    this.generation++;
    this.enter(null);
    this.step = null;
    this.queue = [];
    this.timer = null;
  }

  private run(step: Step) {
    this.enter(step);
    this.step = step;
    this.timer = null;
    if (!this.warning) this.execute();
  }

  private execute() {
    const step = this.step;
    if (!step) return;
    const generation = ++this.generation;
    // A continuation that throws ends the flow rather than leaving it active.
    const proceed = (next: () => void) => {
      if (generation !== this.generation) return;
      try { next(); } catch { this.end(); }
    };
    switch (step.kind) {
      case 'ask': {
        const [key, values] = this.questionLine(step.question);
        // The timer starts when Sora stops speaking, also when the user cut it off.
        void this.line(key, values).then(completed => proceed(() => {
          if (completed) this.spoken = step;
          // Muted, the question was never heard: no answer is waited for.
          else if (this.muted()) { this.end(); return; }
          this.startTimer(() => this.unanswered(step));
        }));
        return;
      }
      case 'read': {
        const { group, index } = step;
        const message = group.messages[index];
        const spoken = message.text.trim()
          ? this.speak(message.text, speechTag(message.language), true)
          : this.line('noText');
        void spoken.then(completed => proceed(() => {
          if (!completed) {
            // Muted: the message stays unread and waits.
            if (this.muted()) { this.end(); return; }
            this.step = { kind: 'paused', group, index };
            this.startTimer(() => this.run(ask(this.reoffer(group, index))));
            return;
          }
          this.markHeard(message);
          this.run(index + 1 < group.messages.length ? { kind: 'read', group, index: index + 1 } : ask({ kind: 'askReply', group }));
        }));
        return;
      }
      case 'tell':
        void this.line(step.key, step.values).then(() => proceed(step.then));
        return;
      case 'work':
        step.result ??= step.task();
        void step.result.then(proceed);
        return;
      case 'reply': this.reply(step.contact); return;
      case 'compose': this.compose(step.contact); return;
      case 'record':
        void this.take(step.session, generation).catch(() => {
          if (generation === this.generation || this.session === step.session) this.end();
        });
        return;
      case 'send':
        step.result ??= this.deliver(step.session);
        void step.result.then(outcome => proceed(() => this.delivered(step.session, outcome)));
        return;
      case 'paused': return;
    }
  }

  private startTimer(fire: () => void) {
    const generation = this.generation, token = ++this.timerToken;
    this.timer = fire;
    let waiting: Promise<void>;
    try { waiting = this.driver.wait(ANSWER_MS); } catch { this.timer = null; return; }
    void waiting.then(() => {
      if (generation !== this.generation || token !== this.timerToken) return;
      this.timer = null;
      try { fire(); } catch { this.end(); }
    }, () => {});
  }

  private questionLine(question: Question): [MessageKey, Values] {
    switch (question.kind) {
      case 'announce': {
        const { contact, messages } = question.group;
        return messages.length === 1 ? ['announceOne', { name: nameOf(contact) }] : ['announceMany', { name: nameOf(contact), count: messages.length }];
      }
      case 'hearAgain': return ['hearAgain', { name: nameOf(question.group.contact) }];
      case 'askReply': return ['askReply', {}];
      case 'request': return ['contactRequest', { name: nameOf(question.contact), email: question.contact.email }];
      case 'confirmCompose': return ['confirmCompose', { name: nameOf(question.contact) }];
      case 'confirmWhich': {
        const contact = question.contacts[question.index];
        return ['confirmWhich', { name: nameOf(contact), email: contact.email }];
      }
      case 'noSpeech': case 'interruptedReply': case 'notSent': return [question.kind, {}];
    }
  }

  private answer(question: Question, yes: boolean) {
    switch (question.kind) {
      case 'announce': case 'hearAgain':
        if (yes) this.run({ kind: 'read', group: question.group, index: 0 }); else this.next();
        return;
      case 'askReply':
        if (yes) this.run({ kind: 'reply', contact: question.group.contact }); else this.next();
        return;
      case 'request': {
        const { id } = question.contact;
        this.run(this.work(
          () => yes ? this.driver.accept(id) : this.driver.decline(id),
          () => this.tell(yes ? 'accepted' : 'declined', {}, () => this.next()),
          () => this.tell('failed', {}, () => this.next()),
        ));
        return;
      }
      case 'confirmCompose':
        if (yes) this.run({ kind: 'compose', contact: question.contact }); else this.next();
        return;
      case 'confirmWhich': {
        const { contacts, index } = question;
        if (yes) this.run({ kind: 'compose', contact: contacts[index] });
        else if (index + 1 < contacts.length) this.run(ask({ kind: 'confirmWhich', contacts, index: index + 1 }));
        else this.tell('nothingSent', {}, () => this.next());
        return;
      }
      case 'noSpeech': case 'interruptedReply': {
        const { session } = question;
        if (!yes) { this.next(); return; }
        if (question.kind === 'noSpeech') session.retried = true;
        this.run({ kind: 'record', session });
        return;
      }
      case 'notSent':
        // The same recording and ID, so the server never keeps it twice.
        if (yes) this.run({ kind: 'send', session: question.session }); else this.next();
    }
  }

  private repeat(question: Question) {
    // "Repeat that" repeats the message, not the question about replying to it.
    if (question.kind === 'askReply') this.run({ kind: 'read', group: question.group, index: 0 });
    else this.run(ask(question));
  }

  // Asked once more, then dropped: nothing is accepted, declined or sent.
  private unanswered(step: Extract<Step, { kind: 'ask' }>) {
    if (!step.repeated) this.run({ ...step, repeated: true });
    else this.next();
  }

  // What a safety warning returns to once it ends.
  private resumable(step: Step): Step {
    if (step.kind === 'read' || step.kind === 'paused') return ask(this.reoffer(step.group, step.index));
    if (step.kind === 'ask') return { ...step, repeated: false };
    // The recording is dropped; the user is asked whether to record again.
    if (step.kind === 'record') {
      const { session } = step;
      try { session.abort?.abort(); } catch { /* checked again when the recorder settles */ }
      session.abort = null;
      return ask({ kind: 'interruptedReply', session });
    }
    return step;
  }

  // Offers what is left of a cut-off reading again.
  private reoffer(group: Group, index: number): Question {
    const rest = { contact: group.contact, messages: group.messages.slice(index) };
    return { kind: rest.messages.some(message => !this.isHeard(message)) ? 'announce' : 'hearAgain', group: rest, cut: group };
  }

  private query(text: string) {
    const kind = messageQuery(text);
    if (!kind) return false;
    this.queue = [];
    this.run(this.work(() => this.driver.inbox(), inbox => {
      this.inbox = inbox;
      if (kind === 'unread') this.unread(inbox); else this.unreplied(inbox);
    }));
    return true;
  }

  private unread(inbox: Inbox) {
    // Asked for, so declined ones count too.
    this.queue = [
      ...this.groups(inbox, message => !this.isHeard(message)).map(group => ({ kind: 'announce' as const, group })),
      ...requests(inbox).map(contact => ({ kind: 'request' as const, contact })),
    ];
    if (this.queue.length) this.next(); else this.tell('noUnread', {}, () => this.end());
  }

  private unreplied(inbox: Inbox) {
    const groups = this.groups(inbox, message => this.isHeard(message) && !message.replied_at);
    if (!groups.length) { this.tell('allReplied', {}, () => this.end()); return; }
    const language = this.driver.language();
    const list = groups.map(({ contact, messages }) => messageText('unrepliedItem', language, { count: messages.length, name: nameOf(contact) }))
      .join(language === 'ar' ? '، ' : ', ');
    this.queue = groups.map(group => ({ kind: 'hearAgain' as const, group }));
    this.tell('unrepliedSummary', { list }, () => this.next());
  }

  // A request to write to someone, with the contacts it matched in the last inbox.
  private composeWanted(text: string) {
    const target = composeTarget(text);
    if (!target) return null;
    const before = matchContacts(target.name, this.inbox?.contacts ?? []);
    // Loose wording and unlikely names are only messages when a contact has that name.
    return before.length || (target.explicit && !target.unlikely) ? { target, before } : null;
  }

  private composeRequest(text: string) {
    const wanted = this.composeWanted(text);
    if (!wanted) return false;
    const { target, before } = wanted;
    this.queue = [];
    // The same-account Dashboard channel is stable and cannot be removed like a
    // personal contact. An already loaded recipient can start its local countdown
    // immediately; cold starts still fetch the inbox below.
    const paired = matchContacts(target.name, accepted(this.inbox?.contacts ?? []));
    if (paired.length === 1 && paired[0].display_name === 'Dashboard') {
      this.run({ kind: 'compose', contact: paired[0] });
      return true;
    }
    this.run(this.work(() => this.driver.inbox(), inbox => {
      this.inbox = inbox;
      const matches = matchContacts(target.name, accepted(inbox.contacts));
      // Someone who removed the contact since the last poll.
      if (!matches.length && before.length === 1) this.tell('contactGone', { name: nameOf(before[0]) }, () => this.end());
      else if (!matches.length) this.tell('noContact', { name: target.name }, () => this.end());
      else if (matches.length === 1) this.run({ kind: 'compose', contact: matches[0] });
      else this.run(ask({ kind: 'confirmWhich', contacts: matches, index: 0 }));
    }));
    return true;
  }

  // Only a contact's name, so Sora asks before recording.
  private contactName(text: string) {
    const input = voiceInput(text);
    if (!this.inbox || yesNo(text) || (input?.kind === 'command' && input.action)) return false;
    const matches = matchContacts(parse(text).words, this.inbox.contacts);
    if (!matches.length) return false;
    this.run(ask(matches.length === 1 ? { kind: 'confirmCompose', contact: matches[0] } : { kind: 'confirmWhich', contacts: matches, index: 0 }));
    return true;
  }

  private work<T>(task: () => Promise<T>, then: (value: T) => void, failed = () => this.tell('failed', {}, () => this.end())): Step {
    return {
      kind: 'work',
      task: () => {
        let pending: Promise<T>;
        try { pending = task(); } catch (error) { pending = Promise.reject(error); }
        return pending.then(value => () => then(value), () => failed);
      },
    };
  }

  private tell(key: MessageKey, values: Values, then: () => void) {
    this.run({ kind: 'tell', key, values, then });
  }

  // Prompts and countdowns use the same server voice as messages and answers.
  private line(key: MessageKey, values: Values = {}) {
    try {
      const language = this.driver.language();
      return this.speak(messageText(key, language, values), speechLanguage(language), Boolean(values.name || values.email || values.list));
    } catch { return Promise.resolve(false); }
  }

  private speak(text: string, language: string, isPrivate: boolean): Promise<boolean> {
    const options = isPrivate ? { private: true } : {};
    try {
      return this.driver.say(text, language, options).then(completed => completed === true, () => false);
    } catch { return Promise.resolve(false); }
  }

  // Muted, nothing can be heard: no question stays open and nothing new starts. A message
  // request gets a notice on screen and from the screen reader; anything else is the app's.
  private hearMuted(text: string) {
    const step = this.step;
    if (step?.kind === 'send') this.detach(step); else if (step) this.end();
    if (!messageQuery(text) && !this.composeWanted(text)) return false;
    try { this.driver.notify(messageText('muted', this.driver.language())); } catch { /* the request is still dropped */ }
    return true;
  }

  private runningOn() { return this.tail !== null && this.driver.now() < this.tail.until; }

  private muted() {
    try { return this.driver.muted() === true; } catch { return false; }
  }

  private canSpeak() {
    try { return this.driver.canSpeak() === true; } catch { return false; }
  }

  private progress(session: Session | null) {
    try {
      this.driver.progress(session ? messageText('sending', this.driver.language(), { name: nameOf(session.contact) }) : null);
    } catch { /* only a status */ }
  }

  private isHeard(message: InboxMessage) { return message.heard_at !== null || this.heard.has(message.id); }

  private markHeard(message: InboxMessage) {
    if (this.isHeard(message)) return;
    this.heard.add(message.id);
    const forget = () => { this.heard.delete(message.id); };
    try { void this.driver.markHeard(message.id).catch(forget); } catch { forget(); }
  }

  // Incoming messages by contact, contacts and messages oldest first.
  private groups(inbox: Inbox, include: (message: InboxMessage) => boolean): Group[] {
    const groups = new Map<string, Group>();
    const messages = inbox.messages.filter(message => !message.outgoing && include(message)).sort((a, b) => time(a) - time(b));
    for (const message of messages) {
      const contact = inbox.contacts.find(candidate => candidate.id === message.contact_id);
      if (!contact) continue;
      const group = groups.get(contact.id) ?? { contact, messages: [] };
      groups.set(contact.id, group);
      group.messages.push(message);
    }
    return [...groups.values()];
  }
}

function requests(inbox: Inbox) {
  return inbox.requests.filter(contact => contact.incoming && contact.status === 'pending');
}

// The messages whose echo may follow this question: those just read, or cut off.
function echoSource(question: Question): Group | null {
  if (question.kind === 'askReply') return question.group;
  return question.kind === 'announce' || question.kind === 'hearAgain' ? question.cut ?? null : null;
}

// Most of what was heard is in the messages being read.
function echoes(text: string, group: Group) {
  const spoken = new Set(group.messages.flatMap(message => words(message.text)));
  const heard = words(text);
  return heard.length > 0 && heard.filter(word => spoken.has(word)).length * 3 >= heard.length * 2;
}
