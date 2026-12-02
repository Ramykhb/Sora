import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { needsHistoryRefresh, shareRefresh } from '../src/lib/dashboard.js';
import { guidedSearchView } from '../src/lib/observations.js';

test('healthy sockets use lightweight status refreshes between history syncs', () => {
  assert.equal(needsHistoryRefresh(1000, true, 13000), false);
  assert.equal(needsHistoryRefresh(1000, true, 61000), true);
  assert.equal(needsHistoryRefresh(1000, false, 16000), true);
  assert.equal(needsHistoryRefresh(0, true, 1), true);
});

test('manual and socket refreshes share one in-flight request per session', async () => {
  const pending = new Map();
  let release;
  let calls = 0;
  const load = () => { calls++; return new Promise(resolve => { release = resolve; }); };
  const first = shareRefresh(pending, 'same-session', load);
  const second = shareRefresh(pending, 'same-session', load);
  await Promise.resolve();
  assert.equal(calls, 1);
  release('snapshot');
  assert.deepEqual(await Promise.all([first, second]), ['snapshot', 'snapshot']);
  assert.equal(pending.size, 0);
});

test('Guided Search shows fresh position, hides stale cues, and excludes terminal searches', () => {
  const search = { target: 'keys', status: 'visible', mode: 'cloud', horizontal: 'right', vertical: 'middle',
    evidence_until: new Date(8000).toISOString(), expires_at: new Date(30000).toISOString(), message: 'On the right.' };
  assert.deepEqual(guidedSearchView(search, 1000), { target: 'keys', status: 'visible', mode: 'cloud',
    position: 'right', remaining: 29, message: 'On the right.' });
  assert.equal(guidedSearchView(search, 9000).position, '');
  assert.equal(guidedSearchView(search, 30000), null);
  assert.equal(guidedSearchView({ ...search, status: 'cancelled' }, 1000), null);
});

test('dashboard composer defaults to Auto and history hides rating and notes controls', () => {
  const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
  assert.match(source('components/QuestionComposer.jsx'), /useState\('auto'\)/);
  assert.match(source('components/QuestionComposer.jsx'), /datetime-local/);
  assert.doesNotMatch(source('pages/Conversations.jsx'), /Feedback notes|\/feedback|incorrect|unsure/);
  assert.match(source('pages/Conversations.jsx'), /Stop spoken answer/);
  assert.doesNotMatch(source('pages/Overview.jsx'), /Replay answer|stopSpeaking/);
  assert.doesNotMatch(source('pages/Preferences.jsx'), /SpeechTools/);
});
