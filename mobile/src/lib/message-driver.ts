// The device side of the voice message flow: speech, the reply recorder, haptics and the
// server. Device APIs are passed in, so that the timing and cleanup rules can be tested.
import { ApiError, type Inbox } from './api';
import type { FlowDriver, Recording, RecordResult } from './message-flow';
import { ReplyEndpoint } from './reply-endpoint';
import type { VoiceLanguage } from './voice-language';

export const LIMITS = {
  // Lets the speech recognizer release the microphone before recording starts.
  micRelease: 200,
  poll: 200,
  // Permission, audio mode and recorder preparation together.
  prepare: 15000,
  // The endpoint ends every recording at 55 s; this only guards a recorder that stalls.
  record: 55000 + 5000,
  stop: 3000,
  inbox: 15000,
  update: 15000,
  transcribe: 45000,
  send: 60000,
  text: 1000,
  // The sending haptic comes this long after the buzz that ends the recording.
  cue: 400,
};

export type RecorderStatus = { isRecording: boolean; metering?: number; mediaServicesDidReset?: boolean; url?: string | null };
export type Recorder = {
  uri: string | null;
  prepareToRecordAsync(): Promise<void>;
  record(): void;
  stop(): Promise<void>;
  getStatus(): RecorderStatus;
};
type Account = { user: string; base: string; token: string };
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type DriverDeps = {
  api: {
    tokens: { access_token: string; user?: { id: string } } | null;
    baseUrl: string;
    response(path: string, init: RequestInit, fetchResponse: Fetch): Promise<Response>;
  };
  fetch: Fetch;
  speech: {
    say(text: string, language: string, options: { local?: boolean; private?: boolean }): Promise<boolean>;
    stop(): Promise<void>;
    // Called whenever speech is stopped or new speech starts; returns the unsubscribe.
    interrupted(callback: () => void): () => void;
  };
  gate: { suspend(): () => void };
  recorder(): Recorder;
  requestPermission(): Promise<{ granted: boolean }>;
  setAudioMode(mode: { allowsRecording: boolean; playsInSilentMode?: boolean }): Promise<void>;
  // Adds the recording to a form as `audio`, with a file name and an allowed audio type.
  appendAudio(form: FormData, uri: string): Promise<void>;
  deleteFile(uri: string): void;
  vibrate(style?: 'light'): void;
  language(): VoiceLanguage;
  canSpeak(): boolean;
  muted(): boolean;
  // Shows a status and tells the screen reader.
  notify(text: string): void;
  // The status shown while a reply is sent; null clears it.
  status(text: string | null): void;
  random(): number;
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
};

// Missing or nonsense meter readings carry no level.
export function meterLevel(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > -160 ? value : undefined;
}

export function messageLanguage(value: unknown, fallback: VoiceLanguage): VoiceLanguage {
  const code = typeof value === 'string' ? value.toLowerCase().split(/[-_]/)[0] : '';
  return code === 'en' || code === 'fr' || code === 'ar' ? code : fallback;
}

// A UUID v4 used as the message's idempotency key; it does not need to be secret.
export function randomId(random: () => number = Math.random) {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, char => {
    const value = Math.floor(random() * 16) & 15;
    return (char === 'x' ? value : (value & 3) | 8).toString(16);
  });
}

export function createMessageDriver(deps: DriverDeps): FlowDriver {
  const { api } = deps;
  const wait = (ms: number) => new Promise<void>(resolve => { deps.setTimeout(resolve, ms); });

  function bind(): Account | null {
    const tokens = api.tokens;
    const user = tokens?.user?.id;
    return tokens && user ? { user, base: api.baseUrl, token: tokens.access_token } : null;
  }

  // One request for the account that was signed in when it started. The deadline aborts
  // the request itself before rejecting, so that a late upload never completes.
  async function call<T>(account: Account | null, path: string, init: RequestInit, timeoutMs: number, consume: (response: Response) => Promise<T>): Promise<T> {
    if (!account) throw new ApiError(401, 'Please sign in.');
    const controller = new AbortController();
    let timer: unknown;
    const deadline = new Promise<never>((_, reject) => {
      timer = deps.setTimeout(() => {
        controller.abort();
        reject(new ApiError(408, 'The server is taking too long to respond. Please try again.'));
      }, timeoutMs);
    });
    const same = () => api.tokens?.user?.id === account.user && api.baseUrl === account.base;
    const request = (async () => {
      const response = await api.response(path, init, (url, options) => {
        const authorization = (options.headers as Record<string, string> | undefined)?.Authorization;
        const current = api.tokens?.access_token;
        // Never with another account's token, also after a refresh.
        if (!same() || (authorization !== `Bearer ${account.token}` && authorization !== `Bearer ${current}`)) {
          return Promise.reject(new ApiError(401, 'Sign-in changed. Please try again.'));
        }
        if (controller.signal.aborted) return Promise.reject(new ApiError(408, 'The request was cancelled.'));
        return deps.fetch(url, { ...options, signal: controller.signal });
      });
      return consume(response);
    })();
    try {
      return await Promise.race([request, deadline]);
    } catch (error) {
      if (error instanceof TypeError) throw new ApiError(0, 'Unable to reach the server. Check your internet connection and try again.');
      throw error;
    } finally { deps.clearTimeout(timer); }
  }
  const json = (response: Response) => response.json();
  const ignore = async (response: Response) => { await response.text().catch(() => ''); };

  // A reply recording waits for the one before it to stop: there is one recorder.
  let recorderFree: Promise<unknown> = Promise.resolve();
  let recording = false;
  function record(signal: AbortSignal): Promise<RecordResult> {
    const run = recorderFree.then(() => recordOnce(signal));
    recorderFree = run.catch(() => {});
    return run;
  }

  async function recordOnce(outer: AbortSignal): Promise<RecordResult> {
    if (outer.aborted) return { kind: 'aborted' };
    const own = new AbortController();
    const signal = own.signal;
    const recorder = deps.recorder();
    // The last recording may still be sent by the flow; only a new file is ever deleted here.
    const previous = recorder.uri;
    const wakers = new Set<() => void>();
    let touched = false, started = false, keep = false, stalled = false;
    // Stopped by Sora or by the system; a recorder that stalled has failed instead.
    const halt = (): RecordResult => {
      if (stalled) throw new Error('The recorder stopped responding.');
      return { kind: 'aborted' };
    };
    let stopping: Promise<void> | null = null;
    let native: Promise<unknown> = Promise.resolve();
    // Called at once, also from the abort event, so that the microphone stops immediately.
    const stop = () => stopping ??= bounded((async () => recorder.stop())(), LIMITS.stop).then(() => {}, () => {});
    const onAbort = () => {
      // The recording stops at once; the result settles after cleanup.
      if (started) void stop();
      [...wakers].forEach(wake => wake());
    };
    const forward = () => own.abort();
    outer.addEventListener('abort', forward);
    signal.addEventListener('abort', onAbort);
    // Resolves early when the recording is aborted.
    const sleep = (ms: number) => new Promise<void>(resolve => {
      const done = () => { wakers.delete(done); deps.clearTimeout(timer); resolve(); };
      const timer = deps.setTimeout(done, ms);
      wakers.add(done);
    });
    // A native call, bounded in time and abandoned when the recording is aborted.
    const step = <T>(work: () => Promise<T>, ms: number) => new Promise<T | null>((resolve, reject) => {
      if (signal.aborted) { resolve(null); return; }
      const pending = Promise.resolve().then(work);
      native = pending.catch(() => {});
      const finish = () => { wakers.delete(cancel); deps.clearTimeout(timer); };
      const cancel = () => { finish(); resolve(null); };
      const timer = deps.setTimeout(() => { finish(); reject(new Error('The recorder did not respond.')); }, ms);
      wakers.add(cancel);
      pending.then(value => { finish(); resolve(signal.aborted ? null : value); }, error => { finish(); reject(error); });
    });
    let unlisten = () => {};
    const release = deps.gate.suspend();
    recording = true;
    // A stalled recorder still ends.
    const cap = deps.setTimeout(() => { stalled = true; own.abort(); }, LIMITS.prepare + LIMITS.record);
    try {
      await sleep(LIMITS.micRelease);
      // Checked right before stopping speech, so that a safety warning is never silenced.
      if (signal.aborted) return halt();
      await bounded(deps.speech.stop(), LIMITS.stop).catch(() => {});
      // From here on, any other speech (a camera answer, a warning) would play into the
      // reply: it ends the recording instead. Registered after the stop above, so that
      // the driver never interrupts itself.
      if (signal.aborted) return halt();
      try { unlisten = deps.speech.interrupted(() => own.abort()); } catch { /* the warning hold still applies */ }
      const deadline = deps.now() + LIMITS.prepare;
      const left = () => Math.max(0, deadline - deps.now());
      const permission = await step(() => deps.requestPermission(), left());
      if (!permission) return halt();
      if (!permission.granted) throw new Error('Microphone access is required to record a reply.');
      touched = true;
      if (await step(() => deps.setAudioMode({ allowsRecording: true, playsInSilentMode: true }).then(() => true), left()) === null) return halt();
      if (await step(() => recorder.prepareToRecordAsync().then(() => true), left()) === null) return halt();
      recorder.record();
      started = true;
      const startedAt = deps.now();
      const endpoint = new ReplyEndpoint();
      let seen = false;
      let url: string | null | undefined;
      for (;;) {
        if (signal.aborted) return halt();
        const elapsed = deps.now() - startedAt;
        const status = recorder.getStatus();
        url = status.url ?? url;
        // A phone call or another app took the microphone.
        if (status.mediaServicesDidReset) return halt();
        if (status.isRecording) seen = true;
        else if (seen) return halt();
        else if (elapsed >= 2000) throw new Error('The recorder did not start.');
        const result = endpoint.push(meterLevel(status.metering), elapsed);
        if (result === 'no-speech') return { kind: 'no-speech' };
        if (result === 'done') break;
        await sleep(LIMITS.poll);
      }
      await stop();
      if (signal.aborted) return halt();
      const uri = recorder.uri ?? url;
      if (!uri) throw new Error('No recording was captured.');
      keep = true;
      return { kind: 'recorded', recording: { uri } };
    } finally {
      try { unlisten(); } catch { /* nothing more can abort it */ }
      deps.clearTimeout(cap);
      outer.removeEventListener('abort', forward);
      signal.removeEventListener('abort', onAbort);
      if (touched) {
        // A preparation still running must finish before the recorder is released.
        await bounded(native, LIMITS.stop).catch(() => {});
        await stop();
        // Only a finished recording leaves here; the flow discards it once sent.
        if (!keep && recorder.uri !== previous) remove(recorder.uri);
        // Playback keeps working on a silenced iPhone, as speech.ts sets it, so that a safety
        // warning preparing its audio meanwhile is not switched to a mode that mutes it.
        await bounded(deps.setAudioMode({ allowsRecording: false, playsInSilentMode: true }), LIMITS.stop).catch(() => {});
      }
      recording = false;
      release();
    }
  }

  function bounded<T>(work: Promise<T>, ms: number): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = deps.setTimeout(() => reject(new Error('Timed out.')), ms);
      work.then(value => { deps.clearTimeout(timer); resolve(value); }, error => { deps.clearTimeout(timer); reject(error); });
    });
  }

  function remove(uri: string | null | undefined) {
    if (!uri) return;
    try { deps.deleteFile(uri); } catch { /* The system may already have removed it. */ }
  }

  return {
    language: () => deps.language(),
    canSpeak: () => deps.canSpeak(),
    muted: () => deps.muted(),
    now: () => deps.now(),
    notify: text => { try { deps.notify(text); } catch { /* only a notice */ } },
    progress: text => {
      try { deps.status(text); } catch { /* only a status */ }
      // One light haptic, apart from the recording's own buzz, and never into a recording.
      if (text) deps.setTimeout(() => { if (!recording) { try { deps.vibrate('light'); } catch { /* optional */ } } }, LIMITS.cue);
    },
    // Only these two options reach speech: private lines stay off cloud voices.
    say: (text, language, options = {}) => deps.speech.say(text, language, {
      ...(options.local ? { local: true } : {}),
      ...(options.private ? { private: true } : {}),
    }),
    wait,
    buzz: () => { try { deps.vibrate(); } catch { /* Haptics are optional. */ } },
    async inbox() {
      const inbox = await call(bind(), '/messages/inbox', { method: 'GET' }, LIMITS.inbox, json) as Inbox;
      if (!inbox || !Array.isArray(inbox.requests) || !Array.isArray(inbox.contacts) || !Array.isArray(inbox.messages)) {
        throw new Error('Unexpected inbox.');
      }
      return inbox;
    },
    async markHeard(id) {
      await call(bind(), `/messages/${encodeURIComponent(id)}/heard`, { method: 'POST' }, LIMITS.update, ignore);
    },
    async accept(contactId) {
      await call(bind(), `/contacts/${encodeURIComponent(contactId)}/accept`, { method: 'POST' }, LIMITS.update, ignore);
    },
    async decline(contactId) {
      await call(bind(), `/contacts/${encodeURIComponent(contactId)}`, { method: 'DELETE' }, LIMITS.update, ignore);
    },
    record,
    async transcribe(recording: Recording, language: VoiceLanguage) {
      const account = bind();
      const form = new FormData();
      await deps.appendAudio(form, recording.uri);
      form.append('language', language);
      const result = await call(account, '/speech/transcriptions', { method: 'POST', body: form }, LIMITS.transcribe, json) as { text?: unknown; language?: unknown };
      return { text: typeof result?.text === 'string' ? result.text : '', language: messageLanguage(result?.language, language) };
    },
    async send(contactId, reply) {
      // Bound before anything else, so that it can only go out as this account.
      const account = bind();
      const form = new FormData();
      form.append('client_id', reply.clientId);
      form.append('text', reply.text.trim().slice(0, LIMITS.text));
      form.append('language', messageLanguage(reply.language, deps.language()));
      await deps.appendAudio(form, reply.recording.uri);
      await call(account, `/contacts/${encodeURIComponent(contactId)}/messages`, { method: 'POST', body: form }, LIMITS.send, ignore);
    },
    discard: recording => remove(recording?.uri),
    newId: () => randomId(deps.random),
  };
}
