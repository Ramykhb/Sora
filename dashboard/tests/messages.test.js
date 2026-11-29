import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { messageLength, pollWhileVisible, sendAttempt, sendMessage, statusLabel, unheardIncoming } from '../src/lib/messages.js';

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
