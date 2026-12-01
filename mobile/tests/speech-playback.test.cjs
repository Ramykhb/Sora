const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { SpeechController } = require('../src/lib/speech-policy.ts');
const { VoiceAudioGate } = require('../src/lib/voice-commands.ts');
const source = ts.transpileModule(fs.readFileSync(require.resolve('../src/lib/speech.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
function setup({ configure = async () => {}, server } = {}) {
  const requests = [], modes = [];
  const gate = new VoiceAudioGate();
  let stops = 0;
  const exports = {};
  vm.runInNewContext(source, { exports, Error, require(name) {
    if (name === 'expo-audio') return { async setAudioModeAsync(mode) { modes.push(mode); await configure(); } };
    if (name === './speech-policy') return { SpeechController };
    if (name === './voice-commands') return { voiceAudioGate: gate };
    if (name === './voice-language') return require('../src/lib/voice-language.ts');
    if (name === './server-speech') return { serverSpeech: {
      stop() { stops++; },
      async speak(text, callbacks, beforePlay, language, isPrivate) {
        const request = { text, callbacks, beforePlay, language, isPrivate };
        requests.push(request);
        if (server) return server(request);
        await beforePlay();
        return true;
      },
    } };
    // Any native TTS or bundled alternate voice import fails this test harness.
    throw new Error(`Unexpected speech provider: ${name}`);
  } });
  return { speech: exports.speech, gate, requests, modes, get stops() { return stops; } };
}
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

for (const [language, base, text] of [['en-US', 'en', 'A chair.'], ['fr-FR', 'fr', 'Une chaise.'], ['ar-SA', 'ar', 'مرحبا.']]) {
  test(`answers use only server Supertonic for ${language}`, async () => {
    const app = setup();
    await app.speech.answer(text, language);
    assert.equal(app.requests[0].text, text);
    assert.equal(app.requests[0].language, base);
    assert.equal(app.gate.playing, true);
    app.requests[0].callbacks.onDone();
    assert.equal(app.gate.playing, false);
    assert.equal(app.modes[0].playsInSilentMode, true);
  });

  test(`obstacle warnings use only server Supertonic for ${language}`, async () => {
    const app = setup();
    await app.speech.alert('obstacle', text, language, new Date(Date.now() + 5000).toISOString());
    assert.equal(app.requests.length, 1);
    assert.equal(app.requests[0].text, text);
    app.requests[0].callbacks.onDone();
    assert.equal(app.gate.playing, false);
  });

  test(`an unavailable server cannot switch to another voice for ${language}`, async () => {
    for (const server of [async () => false, async () => { throw new Error('Offline'); }]) {
      const app = setup({ server });
      assert.equal(await app.speech.say(text, language), false);
      assert.equal(app.requests.length, 1);
      assert.equal(app.gate.playing, false);
    }
  });
}

test('legacy local hints and private text still use Supertonic in every language', async () => {
  for (const language of ['en', 'fr', 'ar']) {
    const app = setup();
    const pending = app.speech.say('Private message.', language, { local: true, private: true });
    await flush();
    assert.equal(app.requests[0].isPrivate, true);
    app.requests[0].callbacks.onDone();
    assert.equal(await pending, true);
  }
});

test('Arabic start prompts preserve the existing pronunciation correction', async () => {
  const app = setup();
  await app.speech.answer('ابدأ البث', 'ar');
  assert.equal(app.requests[0].text, 'اِبْدَأْ البث');
});

test('stopping during a server request prevents late playback and releases its gate', async () => {
  let resolve;
  const app = setup({ server: () => new Promise(done => { resolve = done; }) });
  const pending = app.speech.answer('Old answer.', 'en');
  await flush();
  await app.speech.stop();
  resolve(false); await pending;
  assert.equal(app.requests.length, 1);
  assert.equal(app.gate.playing, false);
  assert.ok(app.stops >= 2);
});

test('server audio errors fail say and release the gate without an alternate voice', async () => {
  const app = setup();
  const pending = app.speech.say('A message.', 'en');
  await flush();
  app.requests[0].callbacks.onError(new Error('Supertonic failed'));
  assert.equal(await pending, false);
  assert.equal(app.requests.length, 1);
  assert.equal(app.gate.playing, false);
});

test('playback waits for the recognizer route to settle and reuses the active session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const app = setup();
  app.gate.setRecognitionState('starting');
  let completed = false;
  const pending = app.speech.answer('A laptop.', 'en').then(() => { completed = true; });
  await flush();
  assert.equal(completed, false);
  app.gate.setRecognitionState('ready');
  t.mock.timers.tick(150); await pending;
  assert.equal(app.modes.length, 0);
});

test('audio setup failure releases playback without using a device voice', async () => {
  const app = setup({ configure: async () => { throw new Error('Audio unavailable'); } });
  assert.equal(await app.speech.say('Hello.', 'en'), false);
  assert.equal(app.gate.playing, false);
});

test('expired automatic alerts cannot start after server generation finishes', async () => {
  let start;
  const app = setup({ server: request => new Promise(resolve => {
    start = async () => { try { await request.beforePlay(); resolve(true); } catch { resolve(false); } };
  }) });
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    const pending = app.speech.alert('expired', 'A chair.', 'en', new Date(now + 1000).toISOString());
    await flush(); now += 2000;
    await start(); await pending;
    assert.equal(app.requests.length, 1);
    assert.equal(app.gate.playing, false);
  } finally { Date.now = realNow; }
});
