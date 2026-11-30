import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { clientId, draftFor, dropDraft, editDraft, failSend, finishSend, keepDrafts, messageLength, pollWhileVisible, sendAttempt, sendMessage, startSend, statusLabel, unheardIncoming } from '../src/lib/messages.js';

const first = { text: 'Hello', clientId: 'id-1' };

test('each contact has its own draft and send state', () => {
  const drafts = editDraft({}, 'c1', 'Hello');
  assert.deepEqual(draftFor(drafts, 'c1'), { draft: 'Hello', attempt: null, sending: false, error: '' });
  assert.deepEqual(draftFor(drafts, 'c2'), { draft: '', attempt: null, sending: false, error: '' });
  const both = editDraft(startSend(drafts, 'c1', first), 'c2', 'Other');
  assert.equal(draftFor(both, 'c2').sending, false);
  assert.equal(draftFor(failSend(both, 'c1', first, 'offline'), 'c2').error, '');
});

test('a pending send is remembered, and a failed one keeps its text, client ID and error', () => {
  const pending = startSend(editDraft({}, 'c1', 'Hello'), 'c1', first);
  assert.deepEqual(draftFor(pending, 'c1'), { draft: 'Hello', attempt: first, sending: true, error: '' });
  const failed = failSend(pending, 'c1', first, 'offline');
  assert.deepEqual(draftFor(failed, 'c1'), { draft: 'Hello', attempt: first, sending: false, error: 'offline' });
  assert.equal(sendAttempt(draftFor(failed, 'c1').attempt, 'Hello').clientId, 'id-1');
  assert.equal(draftFor(startSend(failed, 'c1', first), 'c1').error, '');
});

test('a successful send removes only that contact\'s entry', () => {
  const drafts = startSend(editDraft(editDraft({}, 'c1', 'Hello'), 'c2', 'Other'), 'c1', first);
  assert.deepEqual(Object.keys(finishSend(drafts, 'c1', first)), ['c2']);
});

test('a late result does not bring back a removed contact or touch a newer attempt', () => {
  const pending = startSend(editDraft({}, 'c1', 'Hello'), 'c1', first);
  const removed = dropDraft(pending, 'c1');
  assert.deepEqual(removed, {});
  assert.equal(failSend(removed, 'c1', first, 'offline'), removed);
  assert.equal(finishSend(removed, 'c1', first), removed);
  const newer = startSend(pending, 'c1', { text: 'Newer', clientId: 'id-2' });
  assert.equal(failSend(newer, 'c1', first, 'offline'), newer);
  assert.equal(finishSend(newer, 'c1', first), newer);
});

test('entries for contacts that are gone are dropped, otherwise nothing changes', () => {
  const drafts = editDraft(editDraft({}, 'c1', 'Hello'), 'c2', 'Other');
  assert.deepEqual(Object.keys(keepDrafts(drafts, ['c2', 'c3'])), ['c2']);
  assert.equal(keepDrafts(drafts, ['c1', 'c2']), drafts);
});

test('a message is sent until heard, and a reply outranks being heard', () => {
  assert.equal(statusLabel({ heard_at: null, replied_at: null }), 'Sent');
  assert.equal(statusLabel({ heard_at: '2026-11-30T10:00:00Z', replied_at: null }), 'Heard');
  assert.equal(statusLabel({ heard_at: '2026-11-30T10:00:00Z', replied_at: '2026-11-30T10:01:00Z' }), 'Replied');
});

test('sending posts the client ID and text to the contact', async () => {
  const calls = [];
  const api = { upload: async (path, data) => { calls.push([path, [...data.entries()]]); return { id: 'm1' }; } };
  assert.deepEqual(await sendMessage(api, 'c1', 'Hello', 'client-1'), { id: 'm1' });
  assert.deepEqual(calls, [['/contacts/c1/messages', [['client_id', 'client-1'], ['text', 'Hello']]]]);
});

test('only incoming messages that have not been heard need marking', () => {
  assert.deepEqual(unheardIncoming([
    { id: 'new', outgoing: false, heard_at: null },
    { id: 'mine', outgoing: true, heard_at: null },
    { id: 'old', outgoing: false, heard_at: '2026-11-30T10:00:00Z' },
  ]), ['new']);
});

test('a retry of the same text keeps its client ID, and changed text gets a new one', () => {
  let count = 0;
  const makeId = () => `id-${++count}`;
  const first = sendAttempt(null, 'Hello', makeId);
  assert.deepEqual(first, { text: 'Hello', clientId: 'id-1' });
  assert.equal(sendAttempt(first, 'Hello', makeId).clientId, 'id-1');
  // The server answers a repeated ID with the stored message, which would silently drop an edit.
  assert.deepEqual(sendAttempt(first, 'Hello again', makeId), { text: 'Hello again', clientId: 'id-2' });
});

test('a message ID is a v4 UUID, also where the browser has no randomUUID (plain-HTTP LAN addresses)', () => {
  const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const fill = bytes => { bytes.fill(0xff); return bytes; };
  assert.equal(clientId({ getRandomValues: fill }), 'ffffffff-ffff-4fff-bfff-ffffffffffff');
  assert.match(clientId({ getRandomValues: bytes => globalThis.crypto.getRandomValues(bytes) }), v4);
  assert.equal(clientId({ randomUUID: () => 'from-browser', getRandomValues: fill }), 'from-browser');
  const ids = new Set(Array.from({ length: 50 }, () => clientId({ getRandomValues: bytes => globalThis.crypto.getRandomValues(bytes) })));
  assert.equal(ids.size, 50);
  // The default uses the page's crypto, whichever way it can.
  const original = Object.getOwnPropertyDescriptor(globalThis.crypto, 'randomUUID') ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(globalThis.crypto), 'randomUUID');
  Object.defineProperty(globalThis.crypto, 'randomUUID', { value: undefined, configurable: true });
  try {
    assert.match(sendAttempt(null, 'Hello').clientId, v4);
  } finally {
    delete globalThis.crypto.randomUUID;
    if (!globalThis.crypto.randomUUID) Object.defineProperty(globalThis.crypto, 'randomUUID', original);
  }
});

test('length counts a line break as the two characters the form upload sends', () => {
  assert.equal(messageLength('abc'), 3);
  assert.equal(messageLength('a\n\nb'), 6);
  assert.equal(messageLength('  a\nb  \n'), 4);
});

test('polling runs at once, then repeats until stopped', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const stop = pollWhileVisible(async () => { calls++; }, 4000, { hidden: false });
  assert.equal(calls, 1);
  await settle();
  t.mock.timers.tick(3999);
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  assert.equal(calls, 2);
  await settle();
  stop();
  t.mock.timers.tick(20000);
  assert.equal(calls, 2);
});

test('polling does no work while the tab is hidden and resumes when visible', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const doc = { hidden: true };
  let calls = 0;
  const stop = pollWhileVisible(async () => { calls++; }, 4000, doc);
  await settle();
  t.mock.timers.tick(4000);
  await settle();
  assert.equal(calls, 0);
  doc.hidden = false;
  t.mock.timers.tick(4000);
  assert.equal(calls, 1);
  stop();
});

test('polling never starts a second call while one is pending', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let finish;
  const stop = pollWhileVisible(() => { calls++; return new Promise(resolve => { finish = resolve; }); }, 4000, { hidden: false });
  t.mock.timers.tick(20000);
  assert.equal(calls, 1);
  finish();
  await settle();
  t.mock.timers.tick(4000);
  assert.equal(calls, 2);
  stop();
});

test('stopping during a pending call schedules nothing further', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  let finish;
  const stop = pollWhileVisible(() => { calls++; return new Promise(resolve => { finish = resolve; }); }, 4000, { hidden: false });
  stop();
  finish();
  await settle();
  t.mock.timers.tick(20000);
  assert.equal(calls, 1);
});

test('a failed call does not end polling', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0;
  const stop = pollWhileVisible(async () => { calls++; throw new Error('offline'); }, 4000, { hidden: false });
  await settle();
  t.mock.timers.tick(4000);
  assert.equal(calls, 2);
  stop();
});
