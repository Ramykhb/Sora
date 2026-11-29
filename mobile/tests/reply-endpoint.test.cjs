const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { ReplyEndpoint } = require('../src/lib/reply-endpoint.ts');

// Feeds a level every 100 ms and returns the first result other than `continue`, with its time.
function run(level, until = 60000) {
  const endpoint = new ReplyEndpoint();
  for (let ms = 0; ms <= until; ms += 100) {
    const result = endpoint.push(level(ms), ms);
    if (result !== 'continue') return { result, ms };
  }
  return { result: 'continue', ms: until };
}

test('speech followed by quiet ends 2.5 seconds after the last speech', () => {
  assert.deepEqual(run(ms => ms >= 1000 && ms <= 4000 ? -20 : -60), { result: 'done', ms: 6500 });
});

test('quiet only is no speech at 8 seconds', () => {
  assert.deepEqual(run(() => -60), { result: 'no-speech', ms: 8000 });
});

test('without levels it records until the 55 second cap', () => {
  const endpoint = new ReplyEndpoint();
  assert.equal(endpoint.push(undefined, 0), 'continue');
  assert.equal(endpoint.push(undefined, 8000), 'continue');
  assert.equal(endpoint.push(undefined, 54900), 'continue');
  assert.equal(endpoint.push(undefined, 55000), 'done');
  assert.deepEqual(run(() => undefined), { result: 'done', ms: 55000 });
});

test('loud noise that never stops ends at the cap', () => {
  assert.deepEqual(run(ms => (ms / 100) % 2 ? -10 : -70), { result: 'done', ms: 55000 });
});

test('a 2 second pause mid-sentence does not end the recording', () => {
  const level = ms => (ms >= 1000 && ms <= 3000) || (ms >= 5000 && ms <= 7000) ? -25 : -60;
  const endpoint = new ReplyEndpoint();
  for (let ms = 0; ms <= 6000; ms += 100) assert.equal(endpoint.push(level(ms), ms), 'continue', `at ${ms}`);
  assert.deepEqual(run(level), { result: 'done', ms: 9500 });
});

test('speech from the first moment counts once the quiet level is known', () => {
  assert.deepEqual(run(ms => ms <= 3000 ? -20 : -60), { result: 'done', ms: 5500 });
});

test('a meter that reports silence or nonsense counts as no level', () => {
  assert.deepEqual(run(() => -160), { result: 'done', ms: 55000 });
  assert.deepEqual(run(() => -200), { result: 'done', ms: 55000 });
  assert.deepEqual(run(ms => ms % 200 ? NaN : -Infinity), { result: 'done', ms: 55000 });
  assert.deepEqual(run(() => Infinity), { result: 'done', ms: 55000 });
});

test('in a noisy room silence cannot be told apart, so it records until the cap', () => {
  assert.deepEqual(run(() => -30), { result: 'done', ms: 55000 });
  // Speech that is louder than the noise but within 12 dB of it.
  assert.deepEqual(run(ms => ms >= 1000 && ms <= 4000 ? -22 : -30), { result: 'done', ms: 55000 });
  assert.deepEqual(run(() => -45), { result: 'done', ms: 55000 });
});

test('no speech is timed from the first real level', () => {
  assert.deepEqual(run(ms => ms < 9000 ? undefined : -60), { result: 'no-speech', ms: 17000 });
  assert.deepEqual(run(ms => ms < 3000 ? -160 : -60), { result: 'no-speech', ms: 11000 });
});

test('speech is measured against the quietest level heard, but never below -45 dB', () => {
  // A noisy room: -30 is only 10 dB above the floor of -40, so it is not speech.
  assert.deepEqual(run(ms => ms >= 1000 && ms <= 3000 ? -30 : -40), { result: 'done', ms: 55000 });
  // A very quiet room: -50 is 30 dB above the floor but below -45, so it is not speech.
  assert.deepEqual(run(ms => ms >= 1000 && ms <= 3000 ? -50 : -80), { result: 'no-speech', ms: 8000 });
  assert.deepEqual(run(ms => ms >= 1000 && ms <= 3000 ? -45 : -80), { result: 'done', ms: 5500 });
});
