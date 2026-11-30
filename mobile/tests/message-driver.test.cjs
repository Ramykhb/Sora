const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { createMessageDriver, meterLevel, messageLanguage, randomId, LIMITS } = require('../src/lib/message-driver.ts');
const { ApiClient, ApiError } = require('../src/lib/api.ts');
const { VoiceAudioGate } = require('../src/lib/voice-commands.ts');

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

function clock() {
  let now = 0;
  const timers = [];
  return {
    now: () => now,
    setTimeout(fn, ms) { const timer = { at: now + ms, fn }; timers.push(timer); return timer; },
    clearTimeout(timer) { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); },
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flush();
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (!next || next.at > end) break;
        timers.shift();
        now = next.at;
        next.fn();
      }
      now = end;
      await flush();
    },
  };
}

// Quiet, then two seconds of speech, then quiet again.
const speechThenSilence = ms => ms < 1000 ? -60 : ms < 3000 ? -20 : -60;

async function setup({ levelAt = speechThenSilence, granted = true, prepare, stop, fetch } = {}) {
  const time = clock(), log = [], deleted = [], requests = [], modes = [];
  const gate = new VoiceAudioGate();
  const api = new ApiClient('https://sora.test', async () => {});
  await api.setTokens({ access_token: 'token-a', refresh_token: 'refresh-a', expires_in: 3600, user: { id: 'user-a' } });
  let started = 0, count = 0;
  const recorder = {
    uri: null, recording: false,
    prepareToRecordAsync() { log.push('prepare'); recorder.uri = `file:///reply-${++count}.m4a`; return prepare ? prepare() : Promise.resolve(); },
    record() { log.push('record'); recorder.recording = true; started = time.now(); },
    stop() { log.push('stop'); recorder.recording = false; return stop ? stop() : Promise.resolve(); },
    getStatus() { return { isRecording: recorder.recording, metering: recorder.recording ? levelAt(time.now() - started) : undefined, url: recorder.uri }; },
  };
  const said = [], interruptors = new Set(), statuses = [], notices = [];
  const deps = {
    api,
    fetch: fetch || (async (url, init) => { requests.push({ url, init }); return new Response(JSON.stringify({ text: 'On my way', language: 'en' }), { status: 200 }); }),
    speech: {
      say: async (text, language, options) => { said.push({ text, language, options }); return true; },
      stop: async () => { log.push('speech-stop'); interruptors.forEach(fn => fn()); },
      // Like SpeechController: told about every stop and every new speech.
      interrupted: fn => { interruptors.add(fn); return () => { interruptors.delete(fn); }; },
    },
    gate,
    recorder: () => recorder,
    requestPermission: async () => { log.push('permission'); return { granted }; },
    setAudioMode: async mode => { modes.push(mode); },
    appendAudio: async (form, uri) => { form.append('audio', new Blob([uri], { type: 'audio/mp4' }), 'reply.m4a'); },
    deleteFile: uri => { deleted.push(uri); },
    vibrate: style => log.push(style ? `buzz:${style}` : 'buzz'),
    language: () => 'en',
    canSpeak: () => true,
    muted: () => false,
    notify: text => notices.push(text),
    status: text => statuses.push(text),
    random: Math.random,
    now: time.now,
    setTimeout: time.setTimeout,
    clearTimeout: time.clearTimeout,
  };
  return { driver: createMessageDriver(deps), deps, time, log, deleted, requests, modes, gate, api, recorder, said, interruptors, statuses, notices };
}
const settled = promise => { const state = { done: false }; promise.then(value => Object.assign(state, { done: true, value }), error => Object.assign(state, { done: true, error })); return state; };

test('meter readings that are missing, NaN or -160 dB or less carry no level', () => {
  for (const value of [undefined, null, NaN, -Infinity, Infinity, -160, -200, '−20']) assert.equal(meterLevel(value), undefined, String(value));
  assert.equal(meterLevel(-159.5), -159.5);
  assert.equal(meterLevel(-20), -20);
});

test('message languages are en, fr or ar', () => {
  assert.equal(messageLanguage('fr-FR', 'en'), 'fr');
  assert.equal(messageLanguage('AR_sa', 'en'), 'ar');
  assert.equal(messageLanguage('en', 'fr'), 'en');
  for (const value of ['de', '', null, 42]) assert.equal(messageLanguage(value, 'fr'), 'fr');
});

test('message IDs are random UUID v4 values', () => {
  const ids = new Set(Array.from({ length: 200 }, () => randomId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(randomId(() => 0), '00000000-0000-4000-8000-000000000000');
  assert.equal(randomId(() => 0.9999), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
});

test('a reply is recorded after the recognizer lets go of the microphone and ends after a pause', async () => {
  const app = await setup();
  const result = settled(app.driver.record(new AbortController().signal));
  await flush();
  assert.equal(app.gate.paused, true);
  assert.deepEqual(app.log, []);
  await app.time.advance(LIMITS.micRelease);
  assert.deepEqual(app.log, ['speech-stop', 'permission', 'prepare', 'record']);
  assert.deepEqual(app.modes, [{ allowsRecording: true, playsInSilentMode: true }]);
  await app.time.advance(5000);
  assert.equal(result.done, false);
  await app.time.advance(1000);
  assert.equal(result.done, true);
  assert.deepEqual(result.value, { kind: 'recorded', recording: { uri: 'file:///reply-1.m4a' } });
  assert.deepEqual(app.log.slice(4), ['stop']);
  assert.deepEqual(app.modes.at(-1), { allowsRecording: false, playsInSilentMode: true });
  assert.equal(app.gate.paused, false);
  assert.deepEqual(app.deleted, []);
});

test('a meter without real levels records until the cap instead of finding no speech', async () => {
  for (const level of [-160, NaN, undefined]) {
    const app = await setup({ levelAt: () => level });
    const result = settled(app.driver.record(new AbortController().signal));
    await app.time.advance(LIMITS.micRelease + 54000);
    assert.equal(result.done, false, String(level));
    await app.time.advance(1400);
    assert.equal(result.value.kind, 'recorded', String(level));
  }
});

test('silence in a quiet room is no speech, and the partial recording is deleted', async () => {
  const app = await setup({ levelAt: () => -60 });
  const result = settled(app.driver.record(new AbortController().signal));
  await app.time.advance(LIMITS.micRelease + 8200);
  assert.deepEqual(result.value, { kind: 'no-speech' });
  assert.deepEqual(app.deleted, ['file:///reply-1.m4a']);
  assert.ok(app.log.includes('stop'));
  assert.equal(app.gate.paused, false);
});

test('aborting stops the recording at once, deletes it and hands the microphone back', async () => {
  const app = await setup();
  const abort = new AbortController();
  const result = settled(app.driver.record(abort.signal));
  await app.time.advance(LIMITS.micRelease + 1000);
  assert.equal(app.recorder.recording, true);
  abort.abort();
  assert.equal(app.recorder.recording, false, 'stopped in the abort itself');
  await flush();
  assert.deepEqual(result.value, { kind: 'aborted' });
  assert.deepEqual(app.deleted, ['file:///reply-1.m4a']);
  assert.deepEqual(app.modes.at(-1), { allowsRecording: false, playsInSilentMode: true });
  assert.equal(app.gate.paused, false);
});

test('an abort before recording starts never stops other speech, such as a safety warning', async () => {
  const app = await setup();
  const abort = new AbortController();
  const result = settled(app.driver.record(abort.signal));
  await app.time.advance(100);
  abort.abort();
  await app.time.advance(1000);
  assert.deepEqual(result.value, { kind: 'aborted' });
  assert.deepEqual(app.log, []);
  assert.equal(app.gate.paused, false);
});

test('a recording the system takes away is interrupted, not sent', async () => {
  const app = await setup();
  const result = settled(app.driver.record(new AbortController().signal));
  await app.time.advance(LIMITS.micRelease + 1000);
  app.recorder.recording = false;
  await app.time.advance(LIMITS.poll);
  assert.deepEqual(result.value, { kind: 'aborted' });
  assert.deepEqual(app.deleted, ['file:///reply-1.m4a']);
});

test('without microphone permission the recording fails and nothing is left behind', async () => {
  const app = await setup({ granted: false });
  const result = settled(app.driver.record(new AbortController().signal));
  await app.time.advance(LIMITS.micRelease);
  assert.match(result.error.message, /Microphone access/);
  assert.equal(app.log.includes('prepare'), false);
  assert.equal(app.gate.paused, false);
});

test('a recorder that never gets ready fails in bounded time', async () => {
  const app = await setup({ prepare: () => new Promise(() => {}) });
  const result = settled(app.driver.record(new AbortController().signal));
  await app.time.advance(LIMITS.micRelease + LIMITS.prepare + LIMITS.stop * 3);
  assert.ok(result.error instanceof Error);
  assert.equal(app.gate.paused, false);
  assert.deepEqual(app.modes.at(-1), { allowsRecording: false, playsInSilentMode: true });
});

test('a new recording waits for the aborted one to stop: there is one recorder', async () => {
  let finishStop;
  const app = await setup({ stop: () => new Promise(resolve => { finishStop = resolve; }) });
  const first = new AbortController();
  const one = settled(app.driver.record(first.signal));
  await app.time.advance(LIMITS.micRelease + 1000);
  first.abort();
  const two = settled(app.driver.record(new AbortController().signal));
  await app.time.advance(LIMITS.micRelease + 500);
  assert.equal(one.done, false);
  assert.equal(app.log.filter(entry => entry === 'prepare').length, 1);
  finishStop();
  await app.time.advance(LIMITS.micRelease);
  assert.deepEqual(one.value, { kind: 'aborted' });
  assert.equal(app.log.filter(entry => entry === 'prepare').length, 2);
  assert.equal(two.done, false);
});

test('a reply is sent once, as multipart with its ID, transcript, language and recording', async () => {
  const app = await setup();
  const long = ` ${'word '.repeat(300)} `;
  await app.driver.send('contact-1', { clientId: 'client-1', recording: { uri: 'file:///reply-1.m4a' }, text: long, language: 'fr-FR' });
  assert.equal(app.requests.length, 1);
  const { url, init } = app.requests[0];
  assert.equal(url, 'https://sora.test/api/v1/contacts/contact-1/messages');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer token-a');
  assert.equal(init.body.get('client_id'), 'client-1');
  assert.equal(init.body.get('text'), long.trim().slice(0, 1000));
  assert.equal(init.body.get('language'), 'fr');
  assert.equal(init.body.get('audio').name, 'reply.m4a');
  assert.equal(init.body.get('audio').type, 'audio/mp4');
  await app.driver.send('contact-1', { clientId: 'client-2', recording: { uri: 'file:///reply-2.m4a' }, text: '', language: 'de' });
  assert.equal(app.requests[1].init.body.get('language'), 'en');
});

test('a refused send rejects with the HTTP status', async () => {
  const app = await setup({ fetch: async () => new Response(JSON.stringify({ detail: 'Contact not found' }), { status: 404 }) });
  await assert.rejects(app.driver.send('contact-1', { clientId: 'c', recording: { uri: 'file:///r.m4a' }, text: 'Hi', language: 'en' }), error => error instanceof ApiError && error.status === 404);
});

test('a send that takes too long is aborted before it is reported as failed', async () => {
  let signal;
  const app = await setup({ fetch: (url, init) => { signal = init.signal; return new Promise(() => {}); } });
  const sending = app.driver.send('contact-1', { clientId: 'c', recording: { uri: 'file:///r.m4a' }, text: 'Hi', language: 'en' });
  const observed = sending.catch(error => ({ error, aborted: signal.aborted }));
  await app.time.advance(LIMITS.send - 1);
  assert.equal(signal.aborted, false);
  await app.time.advance(1);
  const { error, aborted } = await observed;
  assert.equal(error.status, 408);
  assert.equal(aborted, true);
});

test('a send never goes out under an account that signed in after it started', async () => {
  const app = await setup();
  let release;
  const appendAudio = app.deps.appendAudio;
  app.deps.appendAudio = async form => { await new Promise(resolve => { release = resolve; }); form.append('audio', new Blob(['x'], { type: 'audio/mp4' }), 'reply.m4a'); };
  const driver = createMessageDriver(app.deps);
  const sending = driver.send('contact-1', { clientId: 'c', recording: { uri: 'file:///r.m4a' }, text: 'Hi', language: 'en' });
  await flush();
  await app.api.setTokens({ access_token: 'token-b', refresh_token: 'refresh-b', expires_in: 3600, user: { id: 'user-b' } });
  release();
  await assert.rejects(sending, error => error.status === 401);
  assert.equal(app.requests.length, 0);
  // Signed out before it started.
  app.deps.appendAudio = appendAudio;
  await app.api.setTokens(null);
  await assert.rejects(driver.send('contact-1', { clientId: 'c', recording: { uri: 'file:///r.m4a' }, text: 'Hi', language: 'en' }), error => error.status === 401);
  assert.equal(app.requests.length, 0);
});

test('a transcription uses the speech endpoint and the phone language', async () => {
  const app = await setup();
  assert.deepEqual(await app.driver.transcribe({ uri: 'file:///reply-1.m4a' }, 'ar'), { text: 'On my way', language: 'en' });
  const { url, init } = app.requests[0];
  assert.equal(url, 'https://sora.test/api/v1/speech/transcriptions');
  assert.equal(init.body.get('language'), 'ar');
  assert.equal(init.body.get('audio').name, 'reply.m4a');
});

test('inbox, heard, accept and decline use their endpoints and give up in bounded time', async () => {
  const app = await setup({ fetch: async (url, init) => { app.requests.push({ url, init }); return new Response(JSON.stringify({ requests: [], contacts: [], messages: [] }), { status: 200 }); } });
  assert.deepEqual(await app.driver.inbox(), { requests: [], contacts: [], messages: [] });
  await app.driver.markHeard('message-1');
  await app.driver.accept('contact-1');
  await app.driver.decline('contact-1');
  assert.deepEqual(app.requests.map(({ url, init }) => `${init.method} ${url.replace('https://sora.test/api/v1', '')}`), [
    'GET /messages/inbox', 'POST /messages/message-1/heard', 'POST /contacts/contact-1/accept', 'DELETE /contacts/contact-1',
  ]);
  for (const [call, limit] of [[driver => driver.inbox(), LIMITS.inbox], [driver => driver.markHeard('m'), LIMITS.update], [driver => driver.accept('c'), LIMITS.update], [driver => driver.decline('c'), LIMITS.update]]) {
    const slow = await setup({ fetch: () => new Promise(() => {}) });
    const pending = settled(call(slow.driver));
    await slow.time.advance(limit);
    assert.equal(pending.error?.status, 408);
  }
});

test('speech gets only the local and private options, and buzzing or discarding never throws', async () => {
  const app = await setup();
  await app.driver.say('Hello', 'en-US', { local: true, private: true, urgent: true });
  await app.driver.say('Hi', 'en-US');
  assert.deepEqual(app.said.map(value => value.options), [{ local: true, private: true }, {}]);
  app.deps.vibrate = () => { throw new Error('no haptics'); };
  app.deps.deleteFile = () => { throw new Error('gone'); };
  const driver = createMessageDriver(app.deps);
  driver.buzz();
  driver.discard({ uri: 'file:///gone.m4a' });
});

test('an aborted recording never deletes the previous recording, which may still be sending', async () => {
  let finishMode;
  const app = await setup();
  const first = settled(app.driver.record(new AbortController().signal));
  await app.time.advance(LIMITS.micRelease + 6000);
  assert.deepEqual(first.value, { kind: 'recorded', recording: { uri: 'file:///reply-1.m4a' } });
  app.deps.setAudioMode = mode => mode.allowsRecording ? new Promise(resolve => { finishMode = resolve; }) : Promise.resolve();
  const abort = new AbortController();
  const second = settled(app.driver.record(abort.signal));
  await app.time.advance(LIMITS.micRelease);
  abort.abort();
  finishMode();
  await app.time.advance(LIMITS.stop);
  assert.deepEqual(second.value, { kind: 'aborted' });
  assert.deepEqual(app.deleted, []);
});

test('every audio mode the reply recorder sets keeps speech audible on a silenced iPhone', async () => {
  for (const ending of ['done', 'abort', 'no-speech']) {
    const app = await setup({ levelAt: ending === 'no-speech' ? () => -60 : speechThenSilence });
    const abort = new AbortController();
    const result = settled(app.driver.record(abort.signal));
    await app.time.advance(LIMITS.micRelease + 1000);
    if (ending === 'abort') abort.abort();
    await app.time.advance(9000);
    assert.equal(result.done, true, ending);
    assert.equal(app.modes.length, 2, ending);
    for (const mode of app.modes) assert.equal(mode.playsInSilentMode, true, ending);
  }
});

test('speech that starts while a reply is recorded aborts it, while the driver’s own stop never does', async () => {
  const app = await setup();
  const result = settled(app.driver.record(new AbortController().signal));
  await app.time.advance(LIMITS.micRelease);
  assert.deepEqual(app.log, ['speech-stop', 'permission', 'prepare', 'record'], 'its own stop did not abort it');
  assert.equal(app.interruptors.size, 1);
  await app.time.advance(1000);
  assert.equal(result.done, false);
  // A camera answer starts playing: it must not be recorded into the reply.
  app.interruptors.forEach(fn => fn());
  assert.equal(app.recorder.recording, false, 'the microphone stops at once');
  await flush();
  assert.deepEqual(result.value, { kind: 'aborted' });
  assert.deepEqual(app.deleted, ['file:///reply-1.m4a']);
  assert.equal(app.interruptors.size, 0, 'no longer listening once the recording ended');
  assert.equal(app.gate.paused, false);

  // After a finished recording, later speech changes nothing.
  const done = await setup();
  const finished = settled(done.driver.record(new AbortController().signal));
  await done.time.advance(LIMITS.micRelease + 6000);
  assert.equal(finished.value.kind, 'recorded');
  assert.equal(done.interruptors.size, 0);
});

test('mute, notices and the sending status reach the app; sending gives one light haptic a moment later', async () => {
  const app = await setup();
  app.deps.muted = () => true;
  assert.equal(app.driver.muted(), true);
  app.driver.notify('Sora is muted.');
  assert.deepEqual(app.notices, ['Sora is muted.']);
  app.driver.progress('Sending your message to Sam…');
  assert.deepEqual(app.statuses, ['Sending your message to Sam…']);
  assert.deepEqual(app.log, [], 'not together with the buzz that ends the recording');
  await app.time.advance(LIMITS.cue);
  assert.deepEqual(app.log, ['buzz:light']);
  app.driver.progress(null);
  await app.time.advance(LIMITS.cue);
  assert.deepEqual(app.statuses, ['Sending your message to Sam…', null]);
  assert.deepEqual(app.log, ['buzz:light']);
  // Never during a recording, and never throwing.
  const busy = await setup();
  const recording = settled(busy.driver.record(new AbortController().signal));
  busy.driver.progress('Sending…');
  await busy.time.advance(LIMITS.micRelease + 1000);
  assert.equal(busy.log.includes('buzz:light'), false);
  busy.deps.status = () => { throw new Error('gone'); };
  busy.deps.notify = () => { throw new Error('gone'); };
  assert.doesNotThrow(() => { busy.driver.progress('x'); busy.driver.notify('x'); });
  await busy.time.advance(6000);
  assert.equal(recording.done, true);
});
