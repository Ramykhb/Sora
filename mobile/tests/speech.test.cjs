const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { SpeechController } = require('../src/lib/speech-policy.ts');

function setup() {
  const spoken = [];
  const driver = { async stop() {}, speak(text, options) { spoken.push({ text, options }); } };
  return { speech: new SpeechController(driver), spoken, driver };
}

test('a fresh obstacle alert interrupts playback and cannot be replaced by an automatic answer', async () => {
  const { speech, spoken } = setup();
  let interruptions = 0;
  speech.registerInterruptor(() => interruptions++);
  await speech.answer('An earlier answer', 'en');
  await speech.alert('alert-1', 'Object in the camera center', 'en', new Date(Date.now() + 2000).toISOString());
  await speech.answer('A delayed answer', 'en');
  assert.deepEqual(spoken.map(item => item.text), ['An earlier answer', 'Object in the camera center']);
  assert.equal(interruptions, 2);
  spoken[1].options.onDone();
  await speech.answer('Next answer', 'en');
  assert.equal(spoken.at(-1).text, 'Next answer');
});

test('expired, invalid and duplicate alerts never enter the speech queue', async () => {
  const { speech, spoken } = setup();
  await speech.alert('old', 'Old', 'en', new Date(Date.now() - 1).toISOString());
  await speech.alert('invalid', 'Invalid', 'en', 'invalid');
  const deadline = new Date(Date.now() + 2000).toISOString();
  await speech.alert('one', 'Once', 'fr', deadline);
  await speech.alert('one', 'Once', 'fr', deadline);
  assert.deepEqual(spoken.map(item => item.text), ['Once']);
});

test('pausing during speech interruption cancels the pending alert', async () => {
  const { speech, spoken, driver } = setup();
  let release;
  driver.stop = () => new Promise(resolve => { release = resolve; });
  const pending = speech.alert('one', 'Object', 'en', new Date(Date.now() + 2000).toISOString());
  const finishFirst = release;
  const stopping = speech.stop();
  finishFirst(); release();
  await Promise.all([pending, stopping]);
  assert.equal(spoken.length, 0);
});

test('result playback receives completion, stop and error callbacks without changing ordinary answers', async () => {
  const { speech, spoken } = setup();
  let completed = 0;
  await speech.answer('Read this text', 'en', () => completed++);
  spoken[0].options.onDone();
  spoken[0].options.onStopped();
  spoken[0].options.onError(new Error('Audio unavailable'));
  assert.equal(completed, 3);
  await speech.answer('An ordinary answer', 'fr');
  assert.equal(spoken[1].options.language, 'fr');
  assert.equal(spoken[1].options.onDone, undefined);
});


test('global mute stops playback and suppresses answers and alerts until unmuted', async () => {
  const { speech, spoken } = setup();
  let interrupted = 0, completed = 0;
  speech.registerInterruptor(() => interrupted++);
  await speech.answer('Speaking', 'en');
  await speech.setMuted(true);
  assert.equal(speech.isMuted, true);
  assert.equal(interrupted, 2);
  await speech.answer('Silent answer', 'en', () => completed++);
  await speech.alert('muted-alert', 'Silent alert', 'en', new Date(Date.now() + 2000).toISOString());
  assert.equal(spoken.length, 1);
  assert.equal(completed, 1);
  await speech.setMuted(false);
  await speech.answer('Voice unmuted', 'en');
  assert.equal(spoken.at(-1).text, 'Voice unmuted');
});

test('repeat preserves the answer and language across feedback, alerts, and stopping', async () => {
  const { speech, spoken } = setup();
  speech.rememberAnswer('Une chaise est devant la porte.', 'fr');
  await speech.answer('Stream paused.', 'en');
  await speech.alert('new-alert', 'Object in the center.', 'en', new Date(Date.now() + 2000).toISOString());
  await speech.stop();
  assert.equal(await speech.repeatLastAnswer(), true);
  assert.equal(spoken.at(-1).text, 'Une chaise est devant la porte.');
  assert.equal(spoken.at(-1).options.language, 'fr');
});

for (const [language, route] of [
  ['en', 'Cafe is approximately 500 m away on foot. Walking directions from Google Maps:\n1. Head north (100 m).'],
  ['fr', 'Cafe est à environ 500 m à pied. Itinéraire piéton de Google Maps :\n1. Tournez à droite (100 m).'],
  ['ar', 'يقع Cafe على بُعد نحو 500 m سيراً على الأقدام. اتجاهات المشي من Google Maps:\n1. انعطف يميناً (100 m).'],
]) {
  test(`repeat directions retains the complete ${language} route after another answer`, async () => {
    const { speech, spoken } = setup();
    speech.rememberAnswer(route, language);
    speech.rememberAnswer('A door is visible.', 'en');
    assert.equal(await speech.repeatLastAnswer(), true);
    assert.equal(spoken.at(-1).text, 'A door is visible.');
    assert.equal(await speech.repeatLastAnswer(true), true);
    assert.equal(spoken.at(-1).text, route);
    assert.equal(spoken.at(-1).options.language, language);
  });
}

test('missing and cleared replay history never falls back to unrelated speech', async () => {
  const { speech, spoken } = setup();
  await speech.answer('There is no answer to repeat yet.', 'en');
  assert.equal(await speech.repeatLastAnswer(), false);
  speech.rememberAnswer('A chair.', 'en');
  assert.equal(await speech.repeatLastAnswer(true), false);
  speech.clearHistory();
  assert.equal(await speech.repeatLastAnswer(), false);
  assert.equal(spoken.length, 1);
});

test('mute suppresses replay without deleting the remembered response', async () => {
  const { speech, spoken } = setup();
  speech.rememberAnswer('A chair.', 'en');
  await speech.setMuted(true);
  await speech.repeatLastAnswer();
  assert.equal(spoken.length, 0);
  await speech.setMuted(false);
  await speech.repeatLastAnswer();
  assert.equal(spoken[0].text, 'A chair.');
});

const route = 'Cafe is approximately 500 m away on foot. Walking directions from Google Maps:\n1. Head north (100 m).\n2. Turn right (400 m).\nWalking routes may be missing sidewalks. This overview does not track progress.';

test('a route starts with its summary, first step and warnings, then moves one step at a time', async () => {
  const { speech, spoken } = setup();
  await speech.answer(route, 'en');
  assert.match(spoken[0].text, /Cafe.*500 m/);
  assert.match(spoken[0].text, /1\. Head north/);
  assert.match(spoken[0].text, /missing sidewalks/);
  assert.doesNotMatch(spoken[0].text, /2\. Turn right/);
  speech.rememberAnswer(route, 'en');
  await speech.moveRouteStep(1);
  assert.equal(spoken.at(-1).text, '2. Turn right (400 m).');
  speech.rememberAnswer(route, 'en'); // Duplicate live delivery must preserve progress.
  assert.equal(speech.getRoutePlayback().index, 1);
  await speech.moveRouteStep(1);
  assert.equal(speech.getRoutePlayback().index, 1);
  assert.match(spoken.at(-1).text, /last step/);
  await speech.moveRouteStep(-1);
  assert.equal(spoken.at(-1).text, '1. Head north (100 m).');
  await speech.moveRouteStep(-1);
  assert.equal(speech.getRoutePlayback().index, 0);
  assert.match(spoken.at(-1).text, /first step/);
});

test('full route expands every step and preserves the cursor through unrelated answers and alerts', async () => {
  const { speech, spoken } = setup();
  speech.rememberAnswer(route, 'fr');
  await speech.moveRouteStep(1);
  speech.rememberAnswer('A chair is ahead.', 'en');
  await speech.alert('route-alert', 'Obstacle.', 'en', new Date(Date.now() + 2000).toISOString());
  await speech.stop();
  await speech.showFullRoute();
  assert.equal(spoken.at(-1).text, route);
  assert.equal(spoken.at(-1).options.language, 'fr');
  assert.equal(speech.getRoutePlayback().full, true);
  assert.equal(speech.getRoutePlayback().index, 1);
  await speech.moveRouteStep(-1);
  assert.equal(speech.getRoutePlayback().full, false);
  assert.equal(spoken.at(-1).text, '1. Head north (100 m).');
});

test('new routes reset progress and clearing history removes route controls', async () => {
  const { speech } = setup();
  assert.equal(await speech.moveRouteStep(1), false);
  assert.equal(await speech.showFullRoute(), false);
  let notifications = 0;
  const unsubscribe = speech.subscribeRoute(() => notifications++);
  speech.rememberAnswer(route, 'en');
  await speech.moveRouteStep(1);
  speech.rememberAnswer(route.replace('Cafe', 'Library'), 'en');
  assert.equal(speech.getRoutePlayback().index, 0);
  assert.equal(speech.getRoutePlayback().full, false);
  speech.clearHistory();
  assert.equal(speech.getRoutePlayback(), null);
  assert.equal(await speech.moveRouteStep(-1), false);
  assert.equal(notifications, 4);
  unsubscribe();
});

test('route display and cursor controls still work when voice is muted', async () => {
  const { speech, spoken } = setup();
  speech.rememberAnswer(route, 'en');
  await speech.setMuted(true);
  await speech.moveRouteStep(1);
  await speech.showFullRoute();
  assert.equal(speech.getRoutePlayback().index, 1);
  assert.equal(speech.getRoutePlayback().full, true);
  assert.equal(spoken.length, 0);
});

const soon = () => new Date(Date.now() + 2000).toISOString();
const flush = () => new Promise(resolve => setImmediate(resolve));
// Reports a promise's value without waiting for it.
function watch(promise) {
  const state = { settled: false, value: undefined };
  promise.then(value => { state.settled = true; state.value = value; });
  return state;
}

test('say resolves true only after the driver finishes naturally, and passes its options', async () => {
  const { speech, spoken } = setup();
  const result = watch(speech.say('A message.', 'en', { local: true, private: true }));
  await flush();
  assert.equal(result.settled, false);
  assert.equal(spoken[0].options.language, 'en');
  assert.equal(spoken[0].options.local, true);
  assert.equal(spoken[0].options.private, true);
  spoken[0].options.onDone();
  await flush();
  assert.equal(result.value, true);
});

for (const [name, end] of [
  ['stopped', options => options.onStopped()],
  ['failed', options => options.onError(new Error('Audio unavailable'))],
]) {
  test(`say resolves false when playback is ${name}`, async () => {
    const { speech, spoken } = setup();
    const result = speech.say('A message.', 'en');
    await flush();
    end(spoken[0].options);
    assert.equal(await result, false);
  });
}

test('say resolves false when the driver throws or cannot stop', async () => {
  const { speech, driver } = setup();
  driver.speak = async () => { throw new Error('Audio unavailable'); };
  assert.equal(await speech.say('A message.', 'en'), false);
  driver.stop = async () => { throw new Error('Audio unavailable'); };
  assert.equal(await speech.say('A message.', 'en'), false);
});

test('stop resolves say as false even when the driver never calls back or returns', async () => {
  const { speech, spoken, driver } = setup();
  const record = driver.speak;
  driver.speak = (text, options) => { record(text, options); return new Promise(() => {}); };
  const result = watch(speech.say('A message.', 'en'));
  await flush();
  await speech.stop();
  await flush();
  assert.equal(result.value, false);
  spoken[0].options.onDone();
  await flush();
  assert.equal(result.value, false);
});

for (const [name, replace] of [
  ['another say', speech => { void speech.say('Next.', 'en'); }],
  ['an answer', speech => speech.answer('An answer.', 'en')],
  ['a warning', speech => speech.alert('replace', 'Obstacle.', 'en', soon())],
  ['muting', speech => speech.setMuted(true)],
]) {
  test(`say resolves false when replaced by ${name}`, async () => {
    const { speech, spoken } = setup();
    const result = watch(speech.say('A message.', 'en'));
    await flush();
    await replace(speech);
    await flush();
    assert.equal(result.value, false);
    spoken[0].options.onDone();
    await flush();
    assert.equal(result.value, false);
  });
}

test('say preempts like an answer without touching repeat history or route progress', async () => {
  const { speech, spoken } = setup();
  let interruptions = 0;
  speech.registerInterruptor(() => interruptions++);
  await speech.answer('An answer.', 'en');
  speech.rememberAnswer('An answer.', 'en');
  const message = 'Meet me. Walking directions from Google Maps:\n1. Left.\n2. Right.';
  const result = speech.say(message, 'en');
  await flush();
  assert.equal(interruptions, 2);
  assert.equal(spoken.at(-1).text, message);
  assert.equal(speech.getRoutePlayback(), null);
  spoken.at(-1).options.onDone();
  assert.equal(await result, true);
  await speech.repeatLastAnswer();
  assert.equal(spoken.at(-1).text, 'An answer.');
});

test('say replaced while the driver is still stopping never speaks', async () => {
  const { speech, spoken, driver } = setup();
  const releases = [];
  driver.stop = () => new Promise(resolve => releases.push(resolve));
  const result = speech.say('A message.', 'en');
  const stopping = speech.stop();
  releases.forEach(release => release());
  assert.equal(await result, false);
  await stopping;
  assert.equal(spoken.length, 0);
});

test('say is silent and false while muted and during a warning', async () => {
  const { speech, spoken } = setup();
  await speech.setMuted(true);
  assert.equal(await speech.say('A message.', 'en'), false);
  await speech.setMuted(false);
  await speech.alert('warning', 'Obstacle.', 'en', soon());
  let interruptions = 0;
  speech.registerInterruptor(() => interruptions++);
  assert.equal(await speech.say('A message.', 'en'), false);
  assert.equal(interruptions, 0);
  assert.deepEqual(spoken.map(item => item.text), ['Obstacle.']);
});

for (const [name, end] of [
  ['finishes', (speech, options) => options.onDone()],
  ['fails', (speech, options) => options.onError(new Error('Audio unavailable'))],
  ['is stopped', speech => speech.stop()],
  ['is replaced by a newer warning', speech => speech.alert('newer', 'Door.', 'en', soon())],
]) {
  test(`alert subscribers learn when a warning ${name}`, async () => {
    const { speech, spoken } = setup();
    const warnings = [];
    speech.subscribeAlert(finished => warnings.push(watch(finished.then(() => true))));
    await speech.alert('warning', 'Obstacle.', 'en', soon());
    await flush();
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].settled, false);
    await end(speech, spoken[0].options);
    await flush();
    assert.equal(warnings[0].settled, true);
  });
}

test('speech can resume as soon as a warning has finished', async () => {
  const { speech, spoken } = setup();
  let resumed;
  speech.subscribeAlert(finished => { resumed = finished.then(() => speech.say('Again.', 'en')); });
  await speech.alert('warning', 'Obstacle.', 'en', soon());
  spoken[0].options.onDone();
  await flush();
  assert.equal(spoken.at(-1).text, 'Again.');
  spoken.at(-1).options.onDone();
  assert.equal(await resumed, true);
});

test('alert subscribers hear about warnings as they start, never about suppressed ones', async () => {
  const { speech, driver } = setup();
  let heard = 0;
  const unsubscribe = speech.subscribeAlert(() => heard++);
  await speech.alert('old', 'Old.', 'en', new Date(Date.now() - 1).toISOString());
  await speech.setMuted(true);
  await speech.alert('muted', 'Muted.', 'en', soon());
  await speech.setMuted(false);
  assert.equal(heard, 0);
  let release;
  driver.stop = () => new Promise(resolve => { release = resolve; });
  const pending = speech.alert('one', 'Once.', 'en', soon());
  assert.equal(heard, 1);
  release(); await pending;
  await speech.alert('one', 'Once.', 'en', soon());
  assert.equal(heard, 1);
  unsubscribe();
  driver.stop = async () => {};
  await speech.alert('two', 'Twice.', 'en', soon());
  assert.equal(heard, 1);
});

test('a warning that never plays still finishes for its subscribers', async t => {
  const { speech, driver } = setup();
  const warnings = [];
  speech.subscribeAlert(finished => warnings.push(watch(finished.then(() => true))));
  driver.speak = async () => { throw new Error('Audio unavailable'); };
  await assert.rejects(speech.alert('broken', 'Obstacle.', 'en', soon()), /Audio unavailable/);
  t.mock.timers.enable({ apis: ['Date'], now: 10000 });
  driver.stop = async () => { t.mock.timers.tick(5000); };
  await speech.alert('late', 'Obstacle.', 'en', new Date(12000).toISOString());
  await flush();
  assert.deepEqual(warnings.map(warning => warning.settled), [true, true]);
});

test('a failing alert subscriber never silences a warning or leaves it stuck', async () => {
  const { speech, spoken } = setup();
  let finished;
  speech.subscribeAlert(() => { throw new Error('Subscriber failed'); });
  speech.subscribeAlert(value => { finished = watch(value.then(() => true)); });
  await speech.alert('warning', 'Obstacle.', 'en', soon());
  assert.deepEqual(spoken.map(item => item.text), ['Obstacle.']);
  spoken[0].options.onDone();
  await flush();
  assert.equal(finished.settled, true);
  await speech.answer('Next answer.', 'en');
  assert.equal(spoken.at(-1).text, 'Next answer.');
});

test('speech is pending from the request until the driver ends it, and never stays pending', async () => {
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
  const gated = () => {
    const calls = [];
    const driver = {
      stop: () => new Promise(resolve => calls.push({ kind: 'stop', resolve })),
      speak: (text, options) => new Promise((resolve, reject) => calls.push({ kind: 'speak', text, options, resolve, reject })),
    };
    return { speech: new SpeechController(driver), calls, next: kind => calls.filter(call => call.kind === kind).at(-1) };
  };
  // An answer is pending while the driver is still stopping the audio before it, and
  // while it prepares its own; it ends when speak settles.
  {
    const { speech, next } = gated();
    assert.equal(speech.pending, false);
    const answering = speech.answer('Turn left.', 'en');
    assert.equal(speech.pending, true);
    next('stop').resolve(); await flush();
    assert.equal(speech.pending, true, 'preparing the voice');
    next('speak').resolve(); await answering;
    assert.equal(speech.pending, false);
  }
  // A line ends with its callback, a failure, or a driver that settles without callbacks.
  for (const end of [call => call.options.onDone(), call => call.options.onStopped(), call => call.options.onError(new Error('x')), call => call.resolve(), call => call.reject(new Error('x'))]) {
    const { speech, next } = gated();
    void speech.say('Hello', 'en');
    next('stop').resolve(); await flush();
    assert.equal(speech.pending, true);
    end(next('speak')); await flush();
    assert.equal(speech.pending, false);
  }
  // Stopping, muting and an alert's end clear it; a replacement keeps it for itself.
  {
    const { speech, next } = gated();
    void speech.answer('One', 'en');
    void speech.stop();
    assert.equal(speech.pending, false);
    void speech.answer('Two', 'en');
    void speech.setMuted(true);
    assert.equal(speech.pending, false);
    await speech.setMuted(false).catch(() => {});
    void speech.answer('Three', 'en');
    const first = next('stop');
    void speech.say('Four', 'en');
    first.resolve(); await flush();
    assert.equal(speech.pending, true, 'the replacement is pending');
    void speech.alert('a', 'Car ahead.', 'en', new Date(Date.now() + 5000).toISOString());
    assert.equal(speech.pending, true);
    next('stop').resolve(); next('stop').resolve(); await flush();
    next('speak').options.onDone(); await flush();
    assert.equal(speech.pending, false);
  }
});
