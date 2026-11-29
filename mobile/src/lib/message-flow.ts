// The voice message dialogue: announce messages, read them, offer a reply, and start chats
// by name. Device-free: speech, timers, the inbox and recording all come from a FlowDriver.
import type { ContactInfo, Inbox, InboxMessage } from './api';
import { composeTarget, matchContacts, messageQuery, yesNo } from './message-intent';
import { messageText, type MessageKey } from './message-text';
import { normalize, parse, voiceInput } from './voice-commands';
import { speechLanguage, type VoiceLanguage } from './voice-language';

export type Recording = { uri: string };
export type RecordResult = { kind: 'recorded'; recording: Recording } | { kind: 'no-speech' } | { kind: 'aborted' };
export type FlowDriver = {
  language(): VoiceLanguage;
  canSpeak(): boolean;
  // `private` keeps names, emails and message text away from filtering and cloud speech.
  say(text: string, language: string, options?: { local?: boolean; private?: boolean }): Promise<boolean>;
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
type Values = { name?: string; count?: number; email?: string; list?: string };
type Group = { contact: ContactInfo; messages: InboxMessage[] };
type Question =
  | { kind: 'announce' | 'hearAgain' | 'askReply'; group: Group }
  | { kind: 'request' | 'confirmCompose'; contact: ContactInfo }
  | { kind: 'confirmWhich'; contacts: ContactInfo[]; index: number };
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
  // Recording and sending (Task 7).
  | { kind: 'reply' | 'compose'; contact: ContactInfo };

const ask = (question: Question): Step => ({ kind: 'ask', question, repeated: false });
const nameOf = (contact: ContactInfo) => contact.nickname || contact.display_name;
const speechTag = (language: string) => speechLanguage(language === 'fr' || language === 'ar' ? language : 'en');
const words = (text: string) => normalize(text).split(' ').filter(Boolean);
const time = (message: InboxMessage) => Date.parse(message.created_at) || 0;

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
  // The question whose line Sora finished saying.
  private spoken: Step | null = null;
  private inbox: Inbox | null = null;
  private announced = new Set<string>();
  private heard = new Set<string>();

  constructor(private driver: FlowDriver) {}

  get active() { return this.step !== null; }

  offer(inbox: Inbox) {
    this.inbox = inbox;
    if (this.step || this.warning || !this.driver.canSpeak()) return;
    this.queue = [
      ...this.groups(inbox, message => !this.isHeard(message))
        .filter(group => group.messages.some(message => !this.announced.has(message.id)))
        .map(group => ({ kind: 'announce' as const, group })),
      ...requests(inbox).filter(contact => !this.announced.has(`request:${contact.id}`))
        .map(contact => ({ kind: 'request' as const, contact })),
    ];
    if (this.queue.length) this.next();
  }

  hear(transcript: string): boolean {
    const text = transcript.trim();
    if (!text) return false;
    const step = this.step;
    const input = voiceInput(text);
    const command = input?.kind === 'command' ? input.action : null;
    if (step?.kind === 'read' || step?.kind === 'paused') {
      if (command === 'repeat-answer') { this.run({ kind: 'read', group: step.group, index: step.index }); return true; }
      // The speaker heard through the microphone must not reach the assistant.
      if (!command && echoes(text, step.group)) return true;
    }
    // While the reply question is still being said, words of the message are its echo,
    // even when they sound like an answer or a command.
    if (step?.kind === 'ask' && step.question.kind === 'askReply' && this.spoken !== step && !command && echoes(text, step.question.group)) return true;
    if (this.query(text) || this.composeRequest(text)) return true;
    if (!step) return this.contactName(text);
    if (step.kind === 'ask') {
      const answer = yesNo(text);
      // During a warning the question may not have been heard; it is asked again afterwards.
      if (answer) { if (!this.warning) this.answer(step.question, answer === 'yes'); return true; }
      if (command === 'repeat-answer') { this.repeat(step.question); return true; }
      // A late echo of the message just read.
      if (step.question.kind === 'askReply' && !command && echoes(text, step.question.group)) return true;
    }
    // "Stop speaking" and any other command or question end the flow and are handled normally.
    this.end();
    return false;
  }

  extend() {
    if (this.timer && !this.warning) this.startTimer(this.timer);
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

  stop() { this.end(); }

  reset() {
    this.end();
    this.warning = null;
    this.announced.clear();
    this.heard.clear();
    this.inbox = null;
  }

  // Task 7 records and sends here, then calls next().
  private reply(contact: ContactInfo) { void contact; this.next(); }
  private compose(contact: ContactInfo) { void contact; this.next(); }

  private next() {
    const item = this.queue.shift();
    if (!item) { this.end(); return; }
    if (item.kind === 'request') this.announced.add(`request:${item.contact.id}`);
    else item.group.messages.forEach(message => this.announced.add(message.id));
    this.run(ask(item.kind === 'request' ? { kind: 'request', contact: item.contact } : item));
  }

  private end() {
    this.generation++;
    this.step = null;
    this.queue = [];
    this.timer = null;
  }

  private run(step: Step) {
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
      }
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
    return step;
  }

  // Offers what is left of a cut-off reading again.
  private reoffer(group: Group, index: number): Question {
    const rest = { contact: group.contact, messages: group.messages.slice(index) };
    return { kind: rest.messages.some(message => !this.isHeard(message)) ? 'announce' : 'hearAgain', group: rest };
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

  private composeRequest(text: string) {
    const target = composeTarget(text);
    if (!target) return false;
    // Loose wording and unlikely names are only messages when a contact has that name.
    const known = matchContacts(target.name, this.inbox?.contacts ?? []).length > 0;
    if (!known && (!target.explicit || target.unlikely)) return false;
    this.queue = [];
    this.run(this.work(() => this.driver.inbox(), inbox => {
      this.inbox = inbox;
      const matches = matchContacts(target.name, inbox.contacts);
      if (!matches.length) this.tell('noContact', { name: target.name }, () => this.end());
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

  // Sora's own lines, in the phone's language.
  private line(key: MessageKey, values: Values = {}) {
    const language = this.driver.language();
    return this.speak(messageText(key, language, values), speechLanguage(language), Boolean(values.name || values.email || values.list));
  }

  private speak(text: string, language: string, isPrivate: boolean): Promise<boolean> {
    try {
      return this.driver.say(text, language, isPrivate ? { private: true } : {}).then(completed => completed === true, () => false);
    } catch { return Promise.resolve(false); }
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

// Most of what was heard is in the messages being read.
function echoes(text: string, group: Group) {
  const spoken = new Set(group.messages.flatMap(message => words(message.text)));
  const heard = words(text);
  return heard.length > 0 && heard.filter(word => spoken.has(word)).length * 3 >= heard.length * 2;
}
