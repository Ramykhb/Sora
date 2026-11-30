const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { MessageFlow } = require('../src/lib/message-flow.ts');

const flush = () => new Promise(resolve => setImmediate(resolve));
const person = (id, name, extra = {}) => ({ id, user_id: `u-${id}`, display_name: name, nickname: '', email: `${id}@example.com`, status: 'accepted', incoming: false, unread: 0, ...extra });
const message = (id, contact, text, minute, extra = {}) => ({
  id, contact_id: contact, sender_id: `u-${contact}`, sender_name: contact, text, language: 'en', has_audio: false, outgoing: false,
  created_at: `2026-11-29T10:${String(minute).padStart(2, '0')}:00Z`, heard_at: null, replied_at: null, ...extra,
});
const inboxOf = (contacts, messages = [], requests = []) => ({ contacts, messages, requests });
const sam = person('sam', 'Sam Haddad');
const zoe = person('zoe', 'Zoé Dupont', { nickname: 'Zoé' });
const martin = person('martin', 'Sam Martin');

const deferred = extra => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject, ...extra };
};

function setup({ inbox = inboxOf([sam, zoe]), canSpeak = true, real = false } = {}) {
  const h = {
    spoken: [], says: [], waits: [], marked: [], accepted: [], declined: [], replies: [], composed: [], inboxCalls: 0, inbox, inboxFails: false, canSpeak,
    language: 'en', log: [], records: [], transcribes: [], sends: [], discarded: [], ids: 0, muted: false, notices: [], progress: [], time: 1000,
  };
  const driver = {
    language: () => h.language,
    canSpeak: () => h.canSpeak,
    muted: () => h.muted,
    now: () => h.time,
    notify(text) { h.notices.push(text); },
    progress(text) { h.progress.push(text); },
    say(text, language, options = {}) {
      // Like SpeechController, a new line ends the one before it.
      for (const pending of h.says.splice(0)) pending.resolve(false);
      h.spoken.push({ text, language, options });
      h.log.push(`say:${text}`);
      return new Promise(resolve => h.says.push({ text, resolve }));
    },
    wait(ms) { return new Promise(resolve => h.waits.push({ ms, resolve })); },
    buzz() { h.log.push('buzz'); },
    inbox() { h.inboxCalls++; return h.inboxFails ? Promise.reject(new Error('offline')) : Promise.resolve(h.inbox); },
    markHeard(id) { h.marked.push(id); return Promise.resolve(); },
    accept(id) { h.accepted.push(id); return Promise.resolve(); },
    decline(id) { h.declined.push(id); return Promise.resolve(); },
    record(signal) { h.log.push('record'); const call = deferred({ signal }); h.records.push(call); return call.promise; },
    transcribe(recording, language) { h.log.push('transcribe'); const call = deferred({ recording, language }); h.transcribes.push(call); return call.promise; },
    send(contactId, reply) { h.log.push('send'); const call = deferred({ contactId, reply }); h.sends.push(call); return call.promise; },
    discard(recording) { h.log.push(`discard:${recording.uri}`); h.discarded.push(recording.uri); },
    newId: () => `client-${++h.ids}`,
  };
  const flow = new MessageFlow(driver);
  if (!real) {
    // Record what would start a reply or a new message.
    flow.reply = contact => h.replies.push(contact.id);
    flow.compose = contact => h.composed.push(contact.id);
  }
  Object.assign(h, {
    driver,
    flow,
    lines: () => h.spoken.map(line => line.text),
    last: () => h.spoken.at(-1)?.text,
    // Sora finishes (or is cut off in) the line it is saying.
    async done(completed = true) {
      await flush();
      const pending = h.says.shift();
      assert.ok(pending, 'Sora is not saying anything');
      pending.resolve(completed);
      await flush();
    },
    // Every running answer timer runs out.
    async silence() {
      await flush();
      const timers = h.waits.splice(0);
      assert.ok(timers.length, 'no timer is running');
      for (const timer of timers) { assert.equal(timer.ms, 8000); timer.resolve(); }
      await flush();
    },
    async hear(text, expected = true) {
      assert.equal(flow.hear(text), expected, text);
      await flush();
    },
    // The one-second gap between countdown numbers passes.
    async tick() {
      await flush();
      const timers = h.waits.splice(0);
      assert.ok(timers.some(timer => timer.ms === 1000), 'no countdown gap is running');
      for (const timer of timers) timer.resolve();
      await flush();
    },
    // Sora says the intro and counts down; the recorder starts only after "one".
    async countdown(intro = 'OK. Speak after the countdown.') {
      await flush();
      assert.equal(h.last(), intro);
      const records = h.records.length;
      await h.done();
      for (const number of ['Three', 'two']) {
        assert.equal(h.last(), number);
        await h.done();
        assert.equal(h.last(), number, 'the next number waits a full second');
        await h.tick();
      }
      assert.equal(h.last(), 'one');
      await flush();
      assert.equal(h.records.length, records, 'recording starts after the countdown');
      await h.done();
      assert.equal(h.records.length, records + 1);
    },
    async recorded(uri = 'file:1') { h.records.at(-1).resolve({ kind: 'recorded', recording: { uri } }); await flush(); },
    async transcribed(text, language = 'en') { h.transcribes.at(-1).resolve({ text, language }); await flush(); },
  });
  return h;
}
const announceOne = name => `You have a message from ${name}. Do you want to hear it?`;

test('a message is announced, read, marked heard only after playback, then a reply is offered', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'See you at six.', 1)]));
  assert.equal(h.flow.active, true);
  assert.deepEqual(h.spoken[0], { text: announceOne('Sam Haddad'), language: 'en-US', options: { private: true } });
  await h.done();
  await h.hear('yes');
  assert.deepEqual(h.spoken[1], { text: 'See you at six.', language: 'en-US', options: { private: true } });
  assert.deepEqual(h.marked, []);
  await h.done();
  assert.deepEqual(h.marked, ['m1']);
  assert.deepEqual(h.spoken[2], { text: 'Do you want to reply?', language: 'en-US', options: {} });
  await h.done();
  await h.hear('No.');
  assert.equal(h.flow.active, false);
  assert.deepEqual(h.replies, []);
  assert.equal(h.spoken.length, 3);
});

test('message text is read in its own language and Sora speaks in the phone language', async () => {
  const h = setup();
  h.flow.offer(inboxOf([zoe], [message('m1', 'zoe', 'On se voit à six heures.', 1, { language: 'fr' })]));
  assert.equal(h.last(), announceOne('Zoé'));
  await h.hear('yes');
  assert.equal(h.spoken[1].language, 'fr-FR');
  await h.done();
  assert.equal(h.spoken[2].language, 'en-US');
});

test('an empty message says it has no text and is marked heard once that was said', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', '  ', 1, { has_audio: true })]));
  await h.hear('yes');
  assert.equal(h.last(), 'This message has no text.');
  await h.done();
  assert.deepEqual(h.marked, ['m1']);
  assert.equal(h.last(), 'Do you want to reply?');
});

test('yes to the reply question hands the contact to the reply step', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]));
  await h.hear('yes');
  await h.done();
  await h.hear('oui');
  assert.deepEqual(h.replies, ['sam']);
});

test('a declined announcement marks nothing and is not repeated until that contact writes again', async () => {
  const h = setup();
  const first = inboxOf([sam], [message('m1', 'sam', 'One', 1)]);
  h.flow.offer(first);
  await h.hear('لا');
  assert.equal(h.flow.active, false);
  assert.deepEqual(h.marked, []);
  h.flow.offer(first);
  assert.equal(h.spoken.length, 1);
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'One', 1), message('m2', 'sam', 'Two', 2)]));
  assert.equal(h.last(), 'You have 2 messages from Sam Haddad. Do you want to hear them?');
});

test('several messages from one contact are read oldest first with one reply question; contacts take turns', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam, zoe], [
    message('z1', 'zoe', 'Zoé here', 5), message('s3', 'sam', 'Third', 4), message('s1', 'sam', 'First', 1), message('s2', 'sam', 'Second', 2),
  ]));
  assert.equal(h.last(), 'You have 3 messages from Sam Haddad. Do you want to hear them?');
  await h.hear('yes');
  for (const text of ['First', 'Second', 'Third']) { assert.equal(h.last(), text); await h.done(); }
  assert.deepEqual(h.marked, ['s1', 's2', 's3']);
  assert.equal(h.last(), 'Do you want to reply?');
  await h.hear('no');
  assert.equal(h.last(), announceOne('Zoé'));
  await h.hear('yes');
  assert.equal(h.last(), 'Zoé here');
  await h.done();
  await h.hear('no');
  assert.equal(h.flow.active, false);
  assert.equal(h.lines().filter(line => line === 'Do you want to reply?').length, 2);
});

test('an unanswered question is repeated once after 8 seconds, then dropped; extend restarts the timer', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]));
  await h.done();
  assert.equal(h.waits.length, 1);
  h.flow.extend();
  assert.equal(h.waits.length, 2);
  h.waits.shift().resolve();
  await flush();
  assert.equal(h.spoken.length, 1, 'the restarted timer is the one that counts');
  await h.silence();
  assert.deepEqual(h.lines(), [announceOne('Sam Haddad'), announceOne('Sam Haddad')]);
  await h.done();
  await h.silence();
  assert.equal(h.flow.active, false);
  assert.equal(h.spoken.length, 2);
  assert.deepEqual(h.marked, []);
});

test('no timer runs while the question is still being spoken, and extend then does nothing', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]));
  await flush();
  h.flow.extend();
  assert.equal(h.waits.length, 0);
  // The user talking over Sora cuts it off; the answer can still come.
  await h.done(false);
  assert.equal(h.waits.length, 1);
  await h.hear('yes');
  assert.equal(h.last(), 'Hi');
});

test('offers while active or after finishing never announce the same messages twice', async () => {
  const h = setup();
  const inbox = inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]);
  h.flow.offer(inbox);
  h.flow.offer(inbox);
  assert.equal(h.spoken.length, 1);
  await h.hear('yes');
  h.flow.offer(inbox);
  await h.done();
  h.flow.offer(inbox);
  await h.hear('no');
  h.flow.offer(inbox);
  // The server may still report it unheard on the next poll.
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1), message('m2', 'sam', 'Later', 2)]));
  assert.equal(h.last(), announceOne('Sam Haddad'), 'only the new message is announced');
  assert.equal(h.lines().filter(line => line.startsWith('You have')).length, 2);
});

test('nothing is announced while Sora cannot speak; the messages wait for a later offer', async () => {
  const h = setup({ canSpeak: false });
  const inbox = inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]);
  h.flow.offer(inbox);
  assert.equal(h.flow.active, false);
  assert.equal(h.spoken.length, 0);
  h.canSpeak = true;
  h.flow.offer(inbox);
  assert.equal(h.last(), announceOne('Sam Haddad'));
});

test('an interrupted reading is not marked heard; repeat re-reads it', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Meet me at the station', 1)]));
  await h.hear('yes');
  await h.done(false);
  assert.deepEqual(h.marked, []);
  assert.equal(h.flow.active, true);
  await h.hear('Repeat that');
  assert.equal(h.last(), 'Meet me at the station');
  await h.done();
  assert.deepEqual(h.marked, ['m1']);
});

test('stop speaking or another question ends the flow and is left to the app', async () => {
  for (const [text, interrupted] of [['stop speaking', true], ['stop speaking', false], ['what is in front of me', true], ['what is in front of me', false]]) {
    const h = setup();
    h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Meet me at the station', 1)]));
    await h.hear('yes');
    if (interrupted) await h.done(false);
    await h.hear(text, false);
    assert.equal(h.flow.active, false, text);
    // A reading that finishes after the flow ended is not counted.
    if (!interrupted) await h.done(true);
    assert.deepEqual(h.marked, [], text);
    assert.equal(h.spoken.length, 2, text);
  }
});

test('an echo of the message being read is consumed and never reaches the assistant', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Can you pick up bread on the way home?', 1)]));
  await h.hear('yes');
  await h.hear('pick up bread on the way');
  assert.equal(h.flow.active, true);
  // The echo cut the reading off; it is consumed again, then offered after a pause.
  await h.done(false);
  await h.hear('bread on the way home');
  assert.deepEqual(h.marked, []);
  await h.silence();
  assert.equal(h.last(), announceOne('Sam Haddad'));
  // A late echo right after the reading is not taken as a question either.
  await h.hear('yes');
  await h.done();
  await h.hear('pick up bread');
  assert.equal(h.last(), 'Do you want to reply?');
  assert.equal(h.flow.active, true);
});

test('an echo of a short message while the reply question is spoken is not an answer or a command', async () => {
  for (const text of ['OK!', 'yes', 'oui', 'تمام']) {
    const h = setup();
    h.flow.offer(inboxOf([sam], [message('m1', 'sam', text, 1)]));
    await h.hear('yes');
    await h.done();
    assert.equal(h.last(), 'Do you want to reply?');
    await h.hear(text);
    assert.deepEqual(h.replies, [], text);
    assert.equal(h.flow.active, true, text);
    // Once the question has been heard to the end, the same words are an answer.
    await h.done();
    await h.hear(text);
    assert.deepEqual(h.replies, ['sam'], text);
  }
  const h = setup();
  h.flow.offer(inboxOf([sam, zoe], [message('m1', 'sam', 'Message Zoé', 1)]));
  await h.hear('yes');
  await h.done();
  await h.hear('Message Zoé');
  assert.deepEqual(h.composed, []);
  assert.equal(h.flow.active, true);
  // A question cut off by the echo is not finished either; it is asked again.
  await h.done(false);
  await h.hear('Message Zoé');
  assert.deepEqual(h.composed, []);
  assert.deepEqual(h.replies, []);
});

test('a genuine answer while the reply question is still spoken is taken', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'See you soon', 1)]));
  await h.hear('yes');
  await h.done();
  await h.hear('yes');
  assert.deepEqual(h.replies, ['sam']);
});

test('a continuation that throws ends the flow', async () => {
  const broken = setup({ inbox: null });
  await broken.hear('Send a message to Sam');
  assert.equal(broken.flow.active, false);

  const h = setup();
  h.flow.offer(inboxOf([sam]));
  h.flow.compose = () => { throw new Error('recorder missing'); };
  await h.hear('Send a message to Sam');
  assert.equal(h.flow.active, false);
});

test('a timer that cannot start is not restarted by extend', async () => {
  let waits = 0;
  const flow = new MessageFlow({
    language: () => 'en', canSpeak: () => true, say: () => Promise.resolve(true),
    wait: () => { waits++; throw new Error('no timers'); },
  });
  flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]));
  await flush();
  assert.equal(waits, 1);
  flow.extend();
  assert.equal(waits, 1);
});

test('a warning during a question waits for it to end, then asks again', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]));
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  await h.done(false);
  assert.equal(h.waits.length, 0);
  assert.equal(h.spoken.length, 1);
  end();
  await flush();
  assert.deepEqual(h.lines(), [announceOne('Sam Haddad'), announceOne('Sam Haddad')]);
  await h.hear('yes');
  assert.equal(h.last(), 'Hi');
});

test('an answer given during a warning is consumed, and the question is asked again once it ends', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]));
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  await h.done(false);
  await h.hear('yes');
  assert.equal(h.spoken.length, 1, 'nothing is said over the warning');
  end();
  await flush();
  assert.deepEqual(h.lines(), [announceOne('Sam Haddad'), announceOne('Sam Haddad')]);
  await h.hear('yes');
  assert.equal(h.last(), 'Hi');
});

test('consent given during a warning is not taken: the request is asked again', async () => {
  const request = person('req', 'Rami Khoury', { status: 'pending', incoming: true });
  const h = setup();
  h.flow.offer(inboxOf([sam], [], [request]));
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  await h.hear('yes');
  await h.hear('no');
  end();
  await flush();
  assert.deepEqual(h.accepted, []);
  assert.deepEqual(h.declined, []);
  assert.equal(h.spoken.length, 2);
  assert.match(h.last(), /^Rami Khoury, req@example.com, wants to message you/);
});

test('a warning that starts while idle holds announcements until it ends', async () => {
  const h = setup();
  const inbox = inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]);
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  h.flow.offer(inbox);
  assert.equal(h.flow.active, false);
  assert.equal(h.spoken.length, 0);
  end();
  await flush();
  h.flow.offer(inbox);
  assert.equal(h.last(), announceOne('Sam Haddad'), 'the message was not used up during the warning');
});

test('a question that ends the flow during a warning does not let a new announcement through', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]));
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  await h.hear('what is in front of me', false);
  assert.equal(h.flow.active, false);
  const later = inboxOf([sam, zoe], [message('m1', 'sam', 'Hi', 1), message('z1', 'zoe', 'Salut', 2)]);
  h.flow.offer(later);
  assert.equal(h.spoken.length, 1);
  end();
  await flush();
  h.flow.offer(later);
  assert.equal(h.last(), announceOne('Zoé'));
});

test('asking for messages during a warning is answered once it ends', async () => {
  const h = setup({ inbox: inboxOf([sam]) });
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  await h.hear('Read my messages');
  assert.equal(h.spoken.length, 0);
  end();
  await flush();
  assert.equal(h.last(), 'You have no new messages.');
});

test('a warning during reading leaves the message unread and announces it again', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'First', 1), message('m2', 'sam', 'Second', 2)]));
  await h.hear('yes');
  await h.done();
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  await h.done(false);
  assert.deepEqual(h.marked, ['m1']);
  // A second warning before the first ends.
  let endSecond;
  h.flow.interrupt(new Promise(resolve => { endSecond = resolve; }));
  end();
  await flush();
  assert.equal(h.spoken.length, 3, 'nothing is said until the last warning ends');
  endSecond();
  await flush();
  assert.equal(h.last(), announceOne('Sam Haddad'));
  await h.hear('yes');
  assert.equal(h.last(), 'Second');
  await h.done();
  assert.deepEqual(h.marked, ['m1', 'm2']);
});

test('repeat during the reply question reads the messages again and asks again', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'First', 1), message('m2', 'sam', 'Second', 2)]));
  await h.hear('yes');
  await h.done();
  await h.done();
  assert.equal(h.last(), 'Do you want to reply?');
  await h.hear('Hey Sora, repeat that');
  assert.equal(h.last(), 'First');
  await h.done();
  assert.equal(h.last(), 'Second');
  await h.done();
  assert.equal(h.last(), 'Do you want to reply?');
  assert.deepEqual(h.marked, ['m1', 'm2'], 'heard messages are not marked twice');
});

test('yes, no and repeat while idle are left to the app', async () => {
  const h = setup();
  for (const text of ['yes', 'no', 'repeat that', 'what is in front of me', '']) assert.equal(h.flow.hear(text), false, text);
  assert.equal(h.spoken.length, 0);
});

test('a send-message phrase refreshes the contacts and starts composing to the one match', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam, zoe]));
  await h.hear('Hey Sora, send a message to Sam');
  assert.equal(h.inboxCalls, 1);
  assert.deepEqual(h.composed, ['sam']);
});

test('a send-message phrase with no matching contact says so', async () => {
  const h = setup();
  await h.hear('Send a message to Nadia');
  assert.equal(h.last(), 'You have no contact named Nadia.');
  assert.equal(h.spoken.at(-1).options.private, true);
  await h.done();
  assert.equal(h.flow.active, false);
  assert.deepEqual(h.composed, []);
});

test('a contact added since the last poll is found after the refresh', async () => {
  const h = setup({ inbox: inboxOf([sam, person('nadia', 'Nadia Saleh')]) });
  h.flow.offer(inboxOf([sam]));
  await h.hear('Send a message to Nadia');
  assert.deepEqual(h.composed, ['nadia']);
});

test('several matching contacts are confirmed one at a time with their email', async () => {
  const h = setup({ inbox: inboxOf([sam, martin, zoe]) });
  h.flow.offer(h.inbox);
  await h.hear('Message Sam');
  assert.equal(h.last(), 'Do you mean Sam Haddad, sam@example.com?');
  assert.equal(h.spoken.at(-1).options.private, true);
  await h.hear('no');
  assert.equal(h.last(), 'Do you mean Sam Martin, martin@example.com?');
  await h.done();
  await h.hear('yes');
  assert.deepEqual(h.composed, ['martin']);

  const declined = setup({ inbox: inboxOf([sam, martin]) });
  declined.flow.offer(declined.inbox);
  await declined.hear('Text Sam');
  await declined.hear('no');
  await declined.hear('no');
  assert.equal(declined.last(), 'Nothing was sent.');
  await declined.done();
  assert.equal(declined.flow.active, false);
  assert.deepEqual(declined.composed, []);
});

test('a loose send-message phrase for no known contact is left to the assistant', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam]));
  for (const text of ['Message board', 'Text: STOP', 'Chat with Nadia']) await h.hear(text, false);
  assert.equal(h.inboxCalls, 0);
  assert.equal(h.spoken.length, 0);
});

test('names that look like places or pronouns count only when a contact has them', async () => {
  const toya = person('toya', 'La Toya Jones');
  const h = setup({ inbox: inboxOf([sam, toya, person('le', 'Le Minh')]) });
  h.flow.offer(h.inbox);
  await h.hear('Message La Toya Jones');
  await h.hear('Send a message to Le');
  assert.deepEqual(h.composed, ['toya', 'le']);
  for (const text of ['Send a message to the bus driver', 'Chat with me', 'Text written on the door']) await h.hear(text, false);
  assert.equal(h.spoken.length, 0);
});

test('a contact name alone asks first; yes composes, no or silence does nothing', async () => {
  const h = setup();
  h.flow.offer(inboxOf([sam, zoe]));
  await h.hear('Zoé');
  assert.equal(h.last(), 'Do you want to send a message to Zoé?');
  assert.equal(h.spoken.at(-1).options.private, true);
  await h.hear('yes');
  assert.deepEqual(h.composed, ['zoe']);

  for (const answer of ['no', null]) {
    const other = setup();
    other.flow.offer(inboxOf([sam]));
    await other.hear('Sam Haddad');
    await other.done();
    if (answer) await other.hear(answer);
    else { await other.silence(); await other.done(); await other.silence(); }
    assert.equal(other.flow.active, false);
    assert.deepEqual(other.composed, []);
    assert.equal(other.lines().every(line => line === 'Do you want to send a message to Sam Haddad?'), true);
  }
  await setup().hear('Nadia', false);
  const known = setup();
  known.flow.offer(inboxOf([sam]));
  await known.hear('Nadia', false);
});

test('a send-message phrase during a question or reading ends that conversation and composes', async () => {
  for (const reading of [false, true]) {
    const h = setup();
    h.flow.offer(inboxOf([sam, zoe], [message('m1', 'sam', 'Hi', 1)]));
    if (reading) await h.hear('yes');
    await h.hear('Hey Sora, send a message to Zoé');
    assert.deepEqual(h.composed, ['zoe']);
    await h.done().catch(() => {});
    assert.deepEqual(h.marked, []);
    assert.deepEqual(h.replies, []);
  }
});

test('asking for unreplied messages lists them, then offers each contact again', async () => {
  const heard = { heard_at: '2026-11-29T11:00:00Z' };
  const h = setup({ inbox: inboxOf([sam, zoe], [
    message('s1', 'sam', 'First', 1, heard), message('z1', 'zoe', 'Salut', 2, heard), message('s2', 'sam', 'Second', 3, heard),
    message('s3', 'sam', 'Unread', 4),
  ]) });
  await h.hear('Which messages haven\'t I replied to?');
  assert.equal(h.last(), 'You haven\'t replied to: 2 from Sam Haddad, 1 from Zoé.');
  assert.equal(h.spoken.at(-1).options.private, true);
  await h.done();
  assert.equal(h.last(), 'Do you want to hear the messages from Sam Haddad again?');
  await h.hear('yes');
  assert.equal(h.last(), 'First');
  await h.done();
  assert.equal(h.last(), 'Second');
  await h.done();
  assert.equal(h.last(), 'Do you want to reply?');
  assert.deepEqual(h.marked, []);
  await h.hear('no');
  assert.equal(h.last(), 'Do you want to hear the messages from Zoé again?');
  await h.hear('no');
  assert.equal(h.flow.active, false);

  const none = setup({ inbox: inboxOf([sam], [message('s1', 'sam', 'Unread', 1)]) });
  await none.hear('Did I not reply to any messages?');
  assert.equal(none.last(), 'You have replied to every message.');
});

test('asking for messages announces unread ones, even declined ones', async () => {
  const inbox = inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]);
  const h = setup({ inbox });
  h.flow.offer(inbox);
  await h.hear('no');
  await h.hear('Do I have any messages?');
  assert.equal(h.last(), announceOne('Sam Haddad'));
  await h.hear('yes');
  assert.equal(h.last(), 'Hi');

  const none = setup({ inbox: inboxOf([sam]) });
  await none.hear('Read my messages');
  assert.equal(none.last(), 'You have no new messages.');

  const offline = setup();
  offline.inboxFails = true;
  await offline.hear('عندي رسائل؟');
  assert.equal(offline.last(), 'I couldn\'t reach your messages. Please try again.');
  await offline.done();
  assert.equal(offline.flow.active, false);
});

test('a contact request gives the name and email; yes accepts, no declines, silence does neither', async () => {
  const request = person('req', 'Rami Khoury', { status: 'pending', incoming: true });
  const line = 'Rami Khoury, req@example.com, wants to message you. If you accept, they will receive recordings of your voice replies. Do you accept?';
  for (const [answer, accepted, declined, reply] of [['yes', ['req'], [], 'Contact added.'], ['no', [], ['req'], 'Request declined.'], [null, [], [], null]]) {
    const h = setup();
    h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)], [request]));
    await h.hear('no');
    assert.equal(h.last(), line);
    assert.equal(h.spoken.at(-1).options.private, true);
    if (answer === 'yes') await h.done();
    if (answer) await h.hear(answer);
    else { await h.done(); await h.silence(); await h.done(); await h.silence(); }
    assert.deepEqual(h.accepted, accepted);
    assert.deepEqual(h.declined, declined);
    if (reply) { assert.equal(h.last(), reply); await h.done(); }
    assert.equal(h.flow.active, false);
    h.flow.offer(inboxOf([sam], [], [request]));
    assert.equal(h.flow.active, false, 'a request is asked about once');
  }
});

test('stop and reset end the flow; late speech results change nothing; reset forgets what was announced', async () => {
  const inbox = inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]);
  const h = setup();
  h.flow.offer(inbox);
  await h.hear('yes');
  const reading = h.says.shift();
  h.flow.stop();
  assert.equal(h.flow.active, false);
  reading.resolve(true);
  await flush();
  assert.deepEqual(h.marked, []);
  assert.equal(h.spoken.length, 2);
  h.flow.offer(inbox);
  assert.equal(h.spoken.length, 2, 'stopping does not forget the announcement');
  h.flow.reset();
  h.flow.offer(inbox);
  assert.equal(h.last(), announceOne('Sam Haddad'));
  // A warning that never ends is dropped by reset as well.
  h.flow.interrupt(new Promise(() => {}));
  h.flow.reset();
  assert.equal(h.flow.active, false);
});

// Recording and sending replies and new messages.
const said = (h, text) => h.spoken.find(line => line.text === text);
const sent = name => `Your message was sent to ${name}.`;
const notSent = 'Your message was not sent. Do you want to try again?';
const interrupted = 'Your recording was interrupted. Do you want to try again?';
async function startReply(h, inbox = inboxOf([sam], [message('m1', 'sam', 'Are you coming?', 1)])) {
  h.flow.offer(inbox);
  await h.hear('yes');
  await h.done();
  assert.equal(h.last(), 'Do you want to reply?');
  await h.done();
  await h.hear('yes');
}
async function recordReply(h, uri = 'file:1') {
  await startReply(h);
  await h.countdown();
  await h.recorded(uri);
}

test('a reply is counted down, recorded, transcribed, sent, discarded, and confirmed', async () => {
  const h = setup({ real: true });
  await startReply(h);
  const start = h.log.indexOf('say:OK. Speak after the countdown.');
  await h.countdown();
  await h.recorded();
  assert.deepEqual(h.transcribes[0].recording, { uri: 'file:1' });
  assert.equal(h.transcribes[0].language, 'en');
  await h.transcribed('On my way', 'en');
  assert.equal(h.sends.length, 1);
  assert.equal(h.sends[0].contactId, 'sam');
  assert.deepEqual(h.sends[0].reply, { clientId: 'client-1', recording: { uri: 'file:1' }, text: 'On my way', language: 'en' });
  h.sends[0].resolve();
  await flush();
  assert.deepEqual(h.log.slice(start), [
    'say:OK. Speak after the countdown.', 'say:Three', 'say:two', 'say:one', 'buzz', 'record', 'buzz', 'transcribe', 'send', 'discard:file:1', `say:${sent('Sam Haddad')}`,
  ]);
  for (const text of ['OK. Speak after the countdown.', 'Three', 'two', 'one']) assert.deepEqual(said(h, text).options, { local: true }, text);
  assert.deepEqual(said(h, sent('Sam Haddad')).options, { private: true });
  await h.done();
  assert.equal(h.flow.active, false);
  assert.deepEqual(h.discarded, ['file:1']);
});

test('the countdown numbers are one second apart and recording waits for the last one', async () => {
  const h = setup({ real: true });
  await startReply(h);
  await h.done();
  assert.equal(h.last(), 'Three');
  const gaps = () => h.waits.filter(timer => timer.ms === 1000);
  assert.equal(gaps().length, 1, 'the gap starts with the number');
  // The second passes before Sora finishes the number: the next waits for the number too.
  gaps().forEach(timer => timer.resolve());
  h.waits = h.waits.filter(timer => timer.ms !== 1000);
  await flush();
  assert.equal(h.last(), 'Three');
  await h.done();
  assert.equal(h.last(), 'two');
  await h.done();
  await h.tick();
  assert.equal(h.last(), 'one');
  await flush();
  assert.equal(h.records.length, 0);
  await h.done();
  assert.equal(h.records.length, 1);
});

test('a countdown line that was not said to the end never starts the recording', async () => {
  for (const cut of ['intro', 'Three', 'two', 'one']) {
    const h = setup({ real: true });
    await startReply(h);
    for (const line of ['intro', 'Three', 'two']) {
      if (line === cut) break;
      await h.done();
      if (line !== 'intro') await h.tick();
    }
    // Other speech took over, or the line could not be voiced.
    await h.done(false);
    h.waits.filter(timer => timer.ms === 1000).forEach(timer => timer.resolve());
    await flush();
    assert.equal(h.records.length, 0, cut);
    assert.equal(h.last(), interrupted, cut);
    await h.done();
    await h.hear('yes');
    await h.countdown();
    assert.equal(h.records.length, 1, cut);
  }
  // Muted, the flow ends without a word.
  const muted = setup({ real: true });
  await startReply(muted);
  await muted.done();
  muted.muted = true;
  await muted.done(false);
  muted.waits.splice(0).forEach(timer => timer.resolve());
  await flush();
  assert.equal(muted.flow.active, false);
  assert.equal(muted.records.length, 0);
  assert.equal(muted.last(), 'Three');
});

test('a new message to a contact uses the compose intro and is sent to that contact', async () => {
  const h = setup({ real: true });
  h.flow.offer(inboxOf([sam, zoe]));
  await h.hear('Message Sam');
  const intro = 'OK. Speak your message for Sam Haddad after the countdown.';
  assert.deepEqual(said(h, intro).options, { local: true, private: true });
  await h.countdown(intro);
  await h.recorded();
  await h.transcribed('See you later');
  assert.equal(h.sends[0].contactId, 'sam');
  assert.equal(h.sends[0].reply.text, 'See you later');
  h.sends[0].resolve();
  await flush();
  assert.equal(h.last(), sent('Sam Haddad'));
  assert.deepEqual(h.discarded, ['file:1']);
});

test('a new message whose send fails can be sent again, like a reply', async () => {
  const h = setup({ real: true });
  h.flow.offer(inboxOf([sam, zoe]));
  await h.hear('Message Zoé');
  await h.countdown('OK. Speak your message for Zoé after the countdown.');
  await h.recorded();
  await h.transcribed('Salut');
  h.sends[0].reject(new Error('offline'));
  await flush();
  assert.equal(h.last(), notSent);
  await h.hear('yes');
  assert.equal(h.sends[1].contactId, 'zoe');
  assert.equal(h.sends[1].reply, h.sends[0].reply);
  h.sends[1].resolve();
  await flush();
  assert.equal(h.last(), sent('Zoé'));
});

test('after a reply is sent, the next contact is announced', async () => {
  const h = setup({ real: true });
  await startReply(h, inboxOf([sam, zoe], [message('m1', 'sam', 'Are you coming?', 1), message('z1', 'zoe', 'Salut', 2)]));
  await h.countdown();
  await h.recorded();
  await h.transcribed('Yes');
  h.sends[0].resolve();
  await flush();
  await h.done();
  assert.equal(h.last(), announceOne('Zoé'));
});

test('when nothing is heard Sora offers one retry, then says nothing was sent', async () => {
  const h = setup({ real: true });
  await startReply(h);
  await h.countdown();
  h.records[0].resolve({ kind: 'no-speech' });
  await flush();
  assert.equal(h.last(), 'I didn\'t hear anything. Do you want to try again?');
  assert.deepEqual(h.spoken.at(-1).options, {});
  await h.done();
  await h.hear('yes');
  await h.countdown();
  h.records[1].resolve({ kind: 'no-speech' });
  await flush();
  assert.equal(h.last(), 'Nothing was sent.');
  await h.done();
  assert.equal(h.flow.active, false);
  assert.equal(h.sends.length, 0);
  assert.equal(h.lines().filter(line => line.startsWith('I didn\'t hear')).length, 1);

  for (const answer of ['no', null]) {
    const other = setup({ real: true });
    await startReply(other);
    await other.countdown();
    other.records[0].resolve({ kind: 'no-speech' });
    await other.done();
    if (answer) await other.hear(answer);
    else { await other.silence(); await other.done(); await other.silence(); }
    assert.equal(other.flow.active, false);
    assert.equal(other.records.length, 1);
    assert.equal(other.sends.length, 0);
  }
});

test('a reply that is only "cancel" is discarded and nothing is sent', async () => {
  for (const [language, word, intro, line] of [
    ['en', 'Cancel.', 'OK. Speak after the countdown.', 'Cancelled. Nothing was sent.'],
    ['ar', 'إلغاء', 'حسناً. تحدث بعد العد التنازلي.', 'تم الإلغاء. لم يتم إرسال أي شيء.'],
    ['fr', 'Annuler', 'D’accord. Parlez après le compte à rebours.', 'Annulé. Rien n’a été envoyé.'],
  ]) {
    const h = setup({ real: true });
    h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Are you coming?', 1)]));
    await h.hear('yes');
    await h.done();
    await h.done();
    h.language = language;
    await h.hear('yes');
    assert.equal(h.last(), intro, language);
    assert.equal(h.spoken.at(-1).language, { en: 'en-US', fr: 'fr-FR', ar: 'ar-SA' }[language]);
    await h.done();
    for (let number = 0; number < 2; number++) { await h.done(); await h.tick(); }
    await h.done();
    await h.recorded();
    await h.transcribed(word, language);
    assert.equal(h.sends.length, 0, language);
    assert.deepEqual(h.discarded, ['file:1'], language);
    assert.equal(h.last(), line, language);
    await h.done();
    assert.equal(h.flow.active, false);
  }
});

test('a reply whose transcription fails is sent without text, in the phone language', async () => {
  const h = setup({ real: true });
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Are you coming?', 1)]));
  await h.hear('yes');
  await h.done();
  await h.done();
  h.language = 'fr';
  await h.hear('oui');
  await h.done();
  for (let number = 0; number < 2; number++) { await h.done(); await h.tick(); }
  await h.done();
  await h.recorded();
  assert.equal(h.transcribes[0].language, 'fr');
  h.transcribes[0].reject(new Error('no network'));
  await flush();
  assert.deepEqual(h.sends[0].reply, { clientId: 'client-1', recording: { uri: 'file:1' }, text: '', language: 'fr' });
});

test('a failed send is not sent and can be retried with the same recording and ID', async () => {
  const h = setup({ real: true });
  await recordReply(h);
  await h.transcribed('On my way');
  h.sends[0].reject(new Error('offline'));
  await flush();
  assert.equal(h.last(), notSent);
  assert.deepEqual(h.discarded, [], 'the recording is kept for the retry');
  await h.done();
  await h.hear('yes');
  assert.equal(h.records.length, 1, 'not recorded again');
  assert.equal(h.transcribes.length, 1, 'not transcribed again');
  assert.equal(h.sends.length, 2);
  assert.deepEqual(h.sends[1].reply, { clientId: 'client-1', recording: { uri: 'file:1' }, text: 'On my way', language: 'en' });
  h.sends[1].reject(new Error('offline'));
  await flush();
  assert.equal(h.last(), notSent);
  await h.hear('no');
  assert.deepEqual(h.discarded, ['file:1']);
  assert.equal(h.flow.active, false);
  assert.equal(h.sends.length, 2);

  const quiet = setup({ real: true });
  await recordReply(quiet);
  await quiet.transcribed('On my way');
  quiet.sends[0].reject(new Error('offline'));
  await quiet.done();
  await quiet.silence();
  assert.equal(quiet.last(), notSent, 'asked once more');
  assert.equal(quiet.lines().filter(line => line === notSent).length, 2);
  await quiet.done();
  await quiet.silence();
  assert.equal(quiet.flow.active, false);
  assert.deepEqual(quiet.discarded, ['file:1']);
  assert.equal(quiet.sends.length, 1);
});

test('a send refused because the contact is gone says so, discards, and asks nothing', async () => {
  for (const status of [403, 404]) {
    const h = setup({ real: true });
    await recordReply(h);
    await h.transcribed('On my way');
    h.sends[0].reject(Object.assign(new Error('gone'), { status }));
    await flush();
    assert.equal(h.last(), 'Your message was not sent. Sam Haddad is no longer your contact.');
    assert.deepEqual(h.spoken.at(-1).options, { private: true });
    assert.deepEqual(h.discarded, ['file:1']);
    await h.done();
    assert.equal(h.flow.active, false, String(status));
    assert.equal(h.sends.length, 1);
    assert.equal(h.lines().includes(notSent), false);
  }
});

test('only a send that can succeed later is offered again', async () => {
  for (const status of [undefined, 0, 408, 429, 500, 503]) {
    const h = setup({ real: true });
    await recordReply(h);
    await h.transcribed('On my way');
    h.sends[0].reject(Object.assign(new Error('busy'), status === undefined ? {} : { status }));
    await flush();
    assert.equal(h.last(), notSent, String(status));
    assert.deepEqual(h.discarded, [], String(status));
  }
  for (const status of [400, 409, 413, 422]) {
    const h = setup({ real: true });
    await recordReply(h);
    await h.transcribed('On my way');
    h.sends[0].reject(Object.assign(new Error('refused'), { status }));
    await flush();
    assert.equal(h.last(), 'Nothing was sent.', String(status));
    assert.deepEqual(h.discarded, ['file:1'], String(status));
    await h.done();
    assert.equal(h.flow.active, false, String(status));
    assert.equal(h.sends.length, 1);
    assert.equal(h.lines().includes(notSent), false);
  }
});

test('stop speaking during the countdown ends the flow with nothing recorded', async () => {
  for (const text of ['stop speaking', 'Hey Sora, stop talking', 'تَوقف عن الكلام']) {
    const h = setup({ real: true });
    await startReply(h);
    await h.done();
    assert.equal(h.last(), 'Three');
    await h.hear(text, false);
    assert.equal(h.flow.active, false, text);
    await h.done().catch(() => {});
    h.waits.splice(0).forEach(timer => timer.resolve());
    await flush();
    assert.equal(h.records.length, 0, text);
    assert.equal(h.sends.length, 0, text);
    assert.equal(h.lines().includes('two'), false, text);
  }
  // Once recording has started, it is swallowed like everything else.
  const h = setup({ real: true });
  await startReply(h);
  await h.countdown();
  await h.hear('stop speaking');
  assert.equal(h.flow.active, true);
});

test('a contact removed before the reply starts is not recorded for', async () => {
  const h = setup({ real: true });
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Are you coming?', 1)]));
  await h.hear('yes');
  await h.done();
  await h.done();
  // A poll while the question is asked: Sam removed the contact.
  h.flow.offer(inboxOf([zoe]));
  await h.hear('yes');
  assert.equal(h.last(), 'Your message was not sent. Sam Haddad is no longer your contact.');
  assert.deepEqual(h.spoken.at(-1).options, { private: true });
  await h.done();
  assert.equal(h.flow.active, false);
  assert.equal(h.records.length, 0);

  const composing = setup({ real: true, inbox: inboxOf([zoe]) });
  composing.flow.offer(inboxOf([sam, zoe]));
  await composing.hear('Message Sam');
  assert.equal(composing.inboxCalls, 1);
  assert.equal(composing.last(), 'Your message was not sent. Sam Haddad is no longer your contact.');
  await composing.done();
  assert.equal(composing.flow.active, false);
  assert.equal(composing.records.length, 0);
});

test('a warning during the countdown stops it and asks to try again once it ends', async () => {
  const h = setup({ real: true });
  await startReply(h);
  await h.done();
  assert.equal(h.last(), 'Three');
  const count = h.spoken.length;
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  await h.done(false);
  await h.tick();
  assert.equal(h.spoken.length, count, 'nothing more is said during the warning');
  assert.equal(h.records.length, 0);
  end();
  await flush();
  assert.equal(h.last(), interrupted);
  assert.deepEqual(h.spoken.at(-1).options, {});
  await h.done();
  await h.hear('yes');
  await h.countdown();
  await h.recorded();
  await h.transcribed('On my way');
  h.sends[0].resolve();
  await flush();
  assert.equal(h.last(), sent('Sam Haddad'));
});

test('a warning during recording aborts and discards it, then asks to try again', async () => {
  for (const settles of ['recorded', 'aborted', 'rejected']) {
    const h = setup({ real: true });
    await startReply(h);
    await h.countdown();
    let end;
    h.flow.interrupt(new Promise(resolve => { end = resolve; }));
    assert.equal(h.records[0].signal.aborted, true);
    if (settles === 'recorded') await h.recorded();
    else if (settles === 'aborted') h.records[0].resolve({ kind: 'aborted' });
    else h.records[0].reject(new Error('aborted'));
    await flush();
    assert.deepEqual(h.discarded, settles === 'recorded' ? ['file:1'] : [], settles);
    assert.equal(h.transcribes.length, 0);
    const count = h.spoken.length;
    // An answer during the warning is not taken.
    await h.hear('yes');
    assert.equal(h.spoken.length, count);
    end();
    await flush();
    assert.equal(h.last(), interrupted, settles);
    await h.hear('no');
    assert.equal(h.flow.active, false);
    assert.equal(h.records.length, 1);
    assert.equal(h.sends.length, 0);
  }
});

test('a recording that settles only after the warning ended is still discarded', async () => {
  const h = setup({ real: true });
  await startReply(h);
  await h.countdown();
  h.flow.interrupt(Promise.resolve());
  await flush();
  assert.equal(h.last(), interrupted);
  await h.hear('yes');
  await h.recorded('file:old');
  assert.deepEqual(h.discarded, ['file:old']);
  assert.equal(h.transcribes.length, 0);
  await h.countdown();
  h.records.at(-1).resolve({ kind: 'recorded', recording: { uri: 'file:new' } });
  await flush();
  await h.transcribed('On my way');
  assert.deepEqual(h.sends[0].reply.recording, { uri: 'file:new' });
});

test('a recorder that stops by itself asks to try again', async () => {
  const h = setup({ real: true });
  await startReply(h);
  await h.countdown();
  h.records[0].resolve({ kind: 'aborted' });
  await flush();
  assert.equal(h.last(), interrupted);
  await h.hear('yes');
  await h.countdown();
  assert.equal(h.records.length, 2);
});

test('a warning while sending does not resend; the result is told once it ends', async () => {
  for (const outcome of ['sent', 'failed']) {
    const h = setup({ real: true });
    await recordReply(h);
    let end;
    h.flow.interrupt(new Promise(resolve => { end = resolve; }));
    await h.transcribed('On my way');
    assert.equal(h.sends.length, 1);
    if (outcome === 'sent') h.sends[0].resolve(); else h.sends[0].reject(new Error('offline'));
    await flush();
    const count = h.spoken.length;
    end();
    await flush();
    assert.equal(h.spoken.length, count + 1);
    assert.equal(h.last(), outcome === 'sent' ? sent('Sam Haddad') : notSent);
    assert.equal(h.sends.length, 1);
    assert.equal(h.transcribes.length, 1);
  }
});

test('stop while recording or asking to resend, or leaving while transcribing, sends nothing and discards the recording', async () => {
  const recording = setup({ real: true });
  await startReply(recording);
  await recording.countdown();
  recording.flow.stop();
  assert.equal(recording.flow.active, false);
  assert.equal(recording.records[0].signal.aborted, true);
  await recording.recorded();
  assert.deepEqual(recording.discarded, ['file:1']);
  assert.equal(recording.transcribes.length, 0);

  const transcribing = setup({ real: true });
  await recordReply(transcribing);
  transcribing.flow.leave();
  assert.deepEqual(transcribing.discarded, [], 'not deleted while it is being read');
  await transcribing.transcribed('On my way');
  assert.equal(transcribing.sends.length, 0);
  assert.deepEqual(transcribing.discarded, ['file:1']);
  assert.equal(transcribing.spoken.at(-1).text, 'one');

  const asking = setup({ real: true });
  const inbox = inboxOf([sam], [message('m1', 'sam', 'Are you coming?', 1)]);
  await recordReply(asking);
  await asking.transcribed('On my way');
  asking.sends[0].reject(new Error('offline'));
  await flush();
  assert.equal(asking.last(), notSent);
  asking.flow.reset();
  assert.deepEqual(asking.discarded, ['file:1']);
  await asking.hear('yes', false);
  assert.equal(asking.sends.length, 1);
  // Reset forgets what was announced.
  asking.flow.offer(inbox);
  assert.equal(asking.last(), announceOne('Sam Haddad'));
});

test('a send already started finishes silently after leaving, and its recording is discarded then', async () => {
  const h = setup({ real: true });
  await recordReply(h);
  await h.transcribed('On my way');
  h.flow.leave();
  assert.deepEqual(h.discarded, [], 'not deleted while it is being uploaded');
  const count = h.spoken.length;
  h.sends[0].resolve();
  await flush();
  assert.deepEqual(h.discarded, ['file:1']);
  assert.equal(h.spoken.length, count);
  assert.equal(h.flow.active, false);

  const failed = setup({ real: true });
  await recordReply(failed);
  await failed.transcribed('On my way');
  failed.flow.reset();
  failed.sends[0].reject(new Error('offline'));
  await flush();
  assert.deepEqual(failed.discarded, ['file:1']);
  assert.equal(failed.flow.active, false);
  assert.notEqual(failed.last(), notSent);
});

test('while recording, everything heard is consumed and changes nothing', async () => {
  const h = setup({ real: true });
  await startReply(h);
  await h.countdown();
  const count = h.spoken.length;
  for (const text of ['what is in front of me', 'Message Zoé', 'Read my messages', 'stop speaking', 'no', 'cancel']) await h.hear(text);
  assert.equal(h.flow.active, true);
  assert.equal(h.records[0].signal.aborted, false);
  assert.equal(h.spoken.length, count);
  assert.equal(h.inboxCalls, 0);
  await h.recorded();
  h.flow.offer(inboxOf([sam, zoe], [message('z1', 'zoe', 'Salut', 2)]));
  assert.equal(h.spoken.length, count, 'nothing is announced while sending');
  await h.transcribed('On my way');
  h.sends[0].resolve();
  await flush();
  assert.equal(h.last(), sent('Sam Haddad'));
  assert.equal(h.sends.length, 1);
});

test('while a reply is transcribed and sent, what the user says is handled by the app; it is sent once and its result told after', async () => {
  for (const text of ['what is in front of me', 'stop speaking', 'send my location to my sos contact', 'Hey Sora mute', 'yes', 'repeat that']) {
    const h = setup({ real: true });
    await recordReply(h);
    assert.equal(h.flow.replying, 'send');
    h.time += 6000;
    await h.hear(text, false);
    assert.equal(h.flow.active, false, text);
    assert.equal(h.flow.replying, null, text);
    // The app stops the flow for some commands and answers others meanwhile.
    h.flow.stop();
    h.canSpeak = false;
    await h.transcribed('On my way');
    assert.equal(h.sends.length, 1, text);
    h.sends[0].resolve();
    await flush();
    assert.equal(h.lines().includes(sent('Sam Haddad')), false, `${text}: never over other speech`);
    assert.deepEqual(h.discarded, ['file:1'], text);
    h.canSpeak = true;
    h.flow.offer(inboxOf([sam]));
    assert.equal(h.last(), sent('Sam Haddad'), text);
    assert.deepEqual(h.spoken.at(-1).options, { private: true });
    await h.done();
    assert.equal(h.flow.active, false, text);
    assert.equal(h.sends.length, 1, text);
    assert.equal(h.transcribes.length, 1, text);
  }
  // Settled while Sora can speak: told at once.
  const now = setup({ real: true });
  await recordReply(now);
  await now.transcribed('On my way');
  now.time += 6000;
  await now.hear('what is in front of me', false);
  now.sends[0].resolve();
  await flush();
  assert.equal(now.last(), sent('Sam Haddad'));
  // Muted meanwhile: the result waits until Sora can speak again.
  const muted = setup({ real: true });
  await recordReply(muted);
  await muted.hear('Hey Sora mute', false);
  muted.muted = true;
  muted.flow.stop();
  await muted.transcribed('On my way');
  muted.sends[0].resolve();
  await flush();
  muted.flow.offer(inboxOf([sam]));
  assert.equal(muted.lines().includes(sent('Sam Haddad')), false);
  muted.muted = false;
  muted.flow.offer(inboxOf([sam]));
  assert.equal(muted.last(), sent('Sam Haddad'));
});

test('a message request while sending starts at once; a failed send is offered again once it is over', async () => {
  const h = setup({ real: true });
  await recordReply(h);
  await h.transcribed('On my way');
  await h.hear('Read my messages');
  assert.equal(h.last(), 'You have no new messages.');
  h.sends[0].reject(new Error('offline'));
  await flush();
  assert.equal(h.last(), 'You have no new messages.', 'the conversation in progress is not cut off');
  assert.deepEqual(h.discarded, [], 'kept for the retry');
  await h.done();
  assert.equal(h.flow.active, false);
  h.flow.offer(inboxOf([sam]));
  assert.equal(h.last(), notSent);
  await h.done();
  await h.hear('yes');
  assert.equal(h.sends.length, 2);
  assert.equal(h.sends[1].reply, h.sends[0].reply, 'the same recording and ID');
  h.sends[1].resolve();
  await flush();
  assert.equal(h.last(), sent('Sam Haddad'));
  assert.deepEqual(h.discarded, ['file:1']);
});

test('leaving the app or resetting sends nothing more, also for a reply the user moved on from', async () => {
  const h = setup({ real: true });
  await recordReply(h);
  h.time += 6000;
  await h.hear('what is in front of me', false);
  h.flow.leave();
  await h.transcribed('On my way');
  assert.equal(h.sends.length, 0);
  assert.deepEqual(h.discarded, ['file:1']);

  const told = setup({ real: true });
  await recordReply(told);
  told.time += 6000;
  await told.hear('what is in front of me', false);
  told.canSpeak = false;
  await told.transcribed('On my way');
  told.sends[0].reject(new Error('offline'));
  await flush();
  told.flow.reset();
  assert.deepEqual(told.discarded, ['file:1']);
  told.canSpeak = true;
  told.flow.offer(inboxOf([sam]));
  assert.equal(told.lines().includes(notSent), false);

  // Stopping (muting in Settings, for example) still sends a reply being transcribed, and tells it later.
  const stopped = setup({ real: true });
  await recordReply(stopped);
  stopped.flow.stop();
  assert.equal(stopped.flow.active, false);
  await stopped.transcribed('On my way');
  assert.equal(stopped.sends.length, 1);
  stopped.sends[0].resolve();
  await flush();
  assert.equal(stopped.last(), sent('Sam Haddad'));

  // Leaving also ends a send the user is waiting on.
  const attached = setup({ real: true });
  await recordReply(attached);
  attached.flow.leave();
  await attached.transcribed('On my way');
  assert.equal(attached.sends.length, 0);
  assert.equal(attached.flow.active, false);
});

test('while a reply is transcribed and sent, a status is shown and cleared once it settles', async () => {
  const h = setup({ real: true });
  await recordReply(h);
  assert.deepEqual(h.progress, ['Sending your message to Sam Haddad…']);
  assert.equal(h.spoken.at(-1).text, 'one', 'nothing is said');
  await h.transcribed('On my way');
  assert.equal(h.progress.length, 1);
  h.sends[0].resolve();
  await flush();
  assert.deepEqual(h.progress, ['Sending your message to Sam Haddad…', null]);

  const fr = setup({ real: true });
  fr.flow.offer(inboxOf([sam, zoe]));
  fr.language = 'fr';
  await fr.hear('Envoie un message à Zoé');
  await fr.done();
  for (let number = 0; number < 2; number++) { await fr.done(); await fr.tick(); }
  await fr.done();
  await fr.recorded();
  assert.deepEqual(fr.progress, ['Envoi de votre message à Zoé…']);
});

test('during the countdown, cancel stops it and its own numbers are ignored', async () => {
  const h = setup({ real: true });
  await startReply(h);
  await h.done();
  await h.hear('three');
  await h.hear('what is in front of me');
  assert.equal(h.flow.active, true);
  await h.hear('Cancel');
  assert.equal(h.last(), 'Cancelled. Nothing was sent.');
  await h.done();
  h.waits.splice(0).forEach(timer => timer.resolve());
  await flush();
  assert.equal(h.flow.active, false);
  assert.equal(h.records.length, 0);
  assert.equal(h.lines().includes('two'), false);
});

test('a recorder that fails or throws never leaves the flow stuck', async () => {
  for (const fault of ['reject', 'throw', 'weird']) {
    const h = setup({ real: true });
    if (fault === 'throw') h.driver.record = () => { throw new Error('no microphone'); };
    await startReply(h);
    await h.done();
    for (let number = 0; number < 2; number++) { await h.done(); await h.tick(); }
    await h.done();
    if (fault === 'reject') h.records[0].reject(new Error('no microphone'));
    if (fault === 'weird') h.records[0].resolve(undefined);
    await flush();
    assert.equal(h.last(), 'Nothing was sent.', fault);
    await h.done();
    assert.equal(h.flow.active, false, fault);
  }
});

test('a transcriber, sender or discard that throws never leaves the flow stuck', async () => {
  const h = setup({ real: true });
  h.driver.send = () => { throw new Error('bad'); };
  h.driver.transcribe = () => { throw new Error('bad'); };
  h.driver.discard = () => { throw new Error('bad'); };
  await recordReply(h);
  await flush();
  assert.equal(h.last(), notSent);
  await h.hear('no');
  assert.equal(h.flow.active, false);
});

test('starting a reply never throws, even when speech does', async () => {
  const h = setup({ real: true });
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)]));
  await h.hear('yes');
  await h.done();
  await h.done();
  h.driver.say = () => { throw new Error('speech gone'); };
  assert.doesNotThrow(() => h.flow.hear('yes'));
  // Lines that cannot be said are not a countdown: nothing is recorded.
  await flush();
  assert.equal(h.records.length, 0);
  assert.equal(h.flow.active, true);
  assert.equal(h.waits.at(-1).ms, 8000, 'waiting for an answer to try again');
  assert.equal(h.waits.some(timer => timer.ms === 1000), false, 'no countdown ran');
});

test('the app can tell an echo of the message being read from the user speaking', async () => {
  const h = setup();
  assert.equal(h.flow.isEcho('See you at six'), false, 'nothing is being read');
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', 'See you at six near the station.', 1)]));
  assert.equal(h.flow.isEcho('see you at six'), false, 'the announcement is not the message');
  await h.done();
  await h.hear('yes');
  assert.equal(h.flow.isEcho('see you at six near'), true);
  assert.equal(h.flow.isEcho('what time is it'), false);
  assert.equal(h.flow.isEcho('stop speaking'), false, 'a command is never an echo');
  assert.equal(h.flow.isEcho('  '), false);
  // Until the reply question is said, the message's words are still its echo.
  await h.done();
  assert.equal(h.flow.isEcho('near the station'), true);
  await h.done();
  assert.equal(h.flow.isEcho('near the station'), false, 'after the question, it is an answer');
});

// Muted: nothing is announced and messages wait.
const mutedLine = 'Sora is muted. Say Hey Sora, unmute to use messages.';
test('while muted, message phrases start nothing and say how to unmute; other speech is left to the app', async () => {
  const h = setup({ real: true });
  h.flow.offer(inboxOf([sam, zoe]));
  h.muted = true;
  const requests = ['Send a message to Sam', 'Hey Sora, send a message to Nadia', 'Message Sam', 'Do I have any messages?', 'Which messages haven\'t I replied to?'];
  for (const text of requests) await h.hear(text);
  assert.deepEqual(h.notices, requests.map(() => mutedLine));
  for (const text of ['Sam', 'Zoé', 'yes', 'Hey Sora, unmute', 'Message board', 'what is in front of me']) await h.hear(text, false);
  assert.equal(h.notices.length, requests.length);
  h.waits.splice(0).forEach(timer => timer.resolve());
  await flush();
  assert.equal(h.flow.active, false);
  assert.equal(h.inboxCalls, 0);
  assert.equal(h.spoken.length, 0);
  assert.equal(h.records.length, 0);
  assert.equal(h.sends.length, 0);
  h.language = 'fr';
  await h.hear('Envoie un message à Sam');
  assert.equal(h.notices.at(-1), 'Sora est en sourdine. Dites « Hé Sora, rétablis le son » pour utiliser les messages.');
  h.language = 'ar';
  await h.hear('اقرأ رسائلي');
  assert.equal(h.notices.at(-1), 'صوت سورا مكتوم. قل «يا سورا، ألغِ كتم الصوت» لاستخدام الرسائل.');
  // Unmuted, the same request works.
  h.muted = false;
  h.language = 'en';
  await h.hear('Send a message to Sam');
  assert.equal(h.last(), 'OK. Speak your message for Sam Haddad after the countdown.');
});

test('the unmute phrases in the muted notice are understood as unmute', () => {
  const { voiceCommand } = require('../src/lib/voice-commands.ts');
  for (const phrase of ['Hey Sora, unmute', 'Hé Sora, rétablis le son', 'يا سورا، ألغِ كتم الصوت']) assert.equal(voiceCommand(phrase), 'unmute', phrase);
});

test('nothing is announced while muted, and a question or reading cut off by muting ends the flow', async () => {
  const request = person('req', 'Rami Khoury', { status: 'pending', incoming: true });
  const quiet = setup();
  quiet.muted = true;
  quiet.flow.offer(inboxOf([sam], [message('m1', 'sam', 'Hi', 1)], [request]));
  assert.equal(quiet.flow.active, false);
  assert.equal(quiet.spoken.length, 0);

  const h = setup();
  h.flow.offer(inboxOf([sam], [], [request]));
  h.muted = true;
  await h.done(false);
  assert.equal(h.flow.active, false);
  assert.equal(h.waits.length, 0, 'no answer is waited for');
  await h.hear('yes', false);
  h.muted = false;
  await h.hear('yes', false);
  assert.deepEqual(h.accepted, []);

  // Muted after the question was said: a yes is not taken either.
  const late = setup();
  late.flow.offer(inboxOf([sam], [], [request]));
  await late.done();
  late.muted = true;
  await late.hear('yes', false);
  assert.equal(late.flow.active, false);
  assert.deepEqual(late.accepted, []);

  const reading = setup();
  reading.flow.offer(inboxOf([sam], [message('m1', 'sam', 'See you at six', 1)]));
  await reading.hear('yes');
  reading.muted = true;
  await reading.done(false);
  assert.equal(reading.flow.active, false);
  assert.equal(reading.waits.length, 0);
  assert.deepEqual(reading.marked, []);
});

test('a yes to a contact request or to which contact is meant counts only once the question was said to the end', async () => {
  const request = person('req', 'Rami Khoury', { status: 'pending', incoming: true });
  const line = /^Rami Khoury, req@example.com, wants to message you/;
  const h = setup();
  h.flow.offer(inboxOf([sam], [], [request]));
  await h.hear('yes');
  assert.deepEqual(h.accepted, []);
  assert.equal(h.spoken.length, 2, 'asked again from the start');
  assert.match(h.last(), line);
  // Cut off by the user: still not consent.
  await h.done(false);
  await h.hear('Hey Sora, yes');
  assert.deepEqual(h.accepted, []);
  assert.equal(h.spoken.length, 3);
  await h.done();
  await h.hear('yes yes');
  assert.deepEqual(h.accepted, ['req']);

  // No needs no name.
  const early = setup();
  early.flow.offer(inboxOf([sam], [], [request]));
  await early.hear('no');
  assert.deepEqual(early.declined, ['req']);

  const which = setup({ inbox: inboxOf([sam, martin]) });
  which.flow.offer(which.inbox);
  await which.hear('Message Sam');
  assert.equal(which.last(), 'Do you mean Sam Haddad, sam@example.com?');
  await which.hear('yes');
  assert.deepEqual(which.composed, []);
  assert.equal(which.last(), 'Do you mean Sam Haddad, sam@example.com?');
  await which.done();
  await which.hear('yes');
  assert.deepEqual(which.composed, ['sam']);
});

test('after a warning cuts off a reading, an echo of the message is still not taken as speech', async () => {
  const text = 'I will be home at seven tonight';
  const h = setup();
  h.flow.offer(inboxOf([sam], [message('m1', 'sam', text, 1)]));
  await h.hear('yes');
  let end;
  h.flow.interrupt(new Promise(resolve => { end = resolve; }));
  await h.done(false);
  // The echo must not stop the warning, end the flow, or reach the assistant.
  assert.equal(h.flow.isEcho('be home at seven tonight'), true);
  await h.hear('be home at seven tonight');
  assert.equal(h.flow.active, true);
  end();
  await flush();
  assert.equal(h.last(), announceOne('Sam Haddad'));
  assert.equal(h.flow.isEcho('home at seven'), true);
  await h.hear('home at seven');
  await h.done();
  // A late echo once the question was said.
  await h.hear('at seven tonight');
  assert.equal(h.flow.active, true);
  assert.equal(h.flow.isEcho('what time is it'), false);
  assert.equal(h.flow.isEcho('stop speaking'), false);
  await h.hear('yes');
  assert.equal(h.last(), text);

  // The same after the user cut the reading off and the message is offered again.
  const paused = setup();
  paused.flow.offer(inboxOf([sam], [message('m1', 'sam', text, 1)]));
  await paused.hear('yes');
  await paused.done(false);
  await paused.silence();
  assert.equal(paused.last(), announceOne('Sam Haddad'));
  assert.equal(paused.flow.isEcho('seven tonight'), true);
  await paused.hear('seven tonight');
  assert.equal(paused.flow.active, true);
  await paused.hear('what is in front of me', false);
  assert.equal(paused.flow.active, false);
});

test('a recording cut off by other speech asks to try again, but only once that speech is over', async () => {
  const h = setup({ real: true });
  await startReply(h);
  await h.countdown();
  const count = h.spoken.length;
  // A camera answer started: the driver aborted the recording.
  h.canSpeak = false;
  h.records[0].resolve({ kind: 'aborted' });
  await flush();
  assert.equal(h.spoken.length, count, 'the answer is not cut off');
  assert.equal(h.flow.active, false);
  h.flow.offer(inboxOf([sam]));
  assert.equal(h.spoken.length, count);
  h.canSpeak = true;
  h.flow.offer(inboxOf([sam]));
  assert.equal(h.last(), interrupted);
  await h.done();
  await h.hear('yes');
  await h.countdown();
  assert.equal(h.records.length, 2);
});

test('speech that runs on after a reply is recorded never reaches the app', async () => {
  const h = setup({ real: true });
  await recordReply(h);
  for (const text of ['and also bring some milk please', 'what time is it', 'text me when you land']) await h.hear(text);
  assert.equal(h.flow.replying, 'send', 'the send is not disturbed');
  // Still talking: the words keep being kept back while they follow one another.
  h.time += 5000; h.flow.extend();
  h.time += 2500; h.flow.extend();
  h.time += 2500; await h.hear('because we ran out yesterday');
  // After a pause the app hears the user again.
  h.time += 6000;
  await h.hear('what is in front of me', false);
});

test('commands, wake phrases and message requests work right after a reply is recorded', async () => {
  for (const text of ['stop speaking', 'send my location to my sos contact', 'Hey Sora mute', 'Hey Sora what is in front of me']) {
    const h = setup({ real: true });
    await recordReply(h);
    await h.hear(text, false);
  }
  const query = setup({ real: true });
  await recordReply(query);
  await query.hear('Read my messages');
  assert.equal(query.last(), 'You have no new messages.');
});

test('running-on speech is kept back after the send finished, when muted, and after an interrupted recording', async () => {
  const sentAlready = setup({ real: true });
  await recordReply(sentAlready);
  await sentAlready.transcribed('On my way');
  sentAlready.sends[0].resolve();
  await flush();
  await sentAlready.hear('and also bring some milk please');
  assert.equal(sentAlready.last(), sent('Sam Haddad'));
  assert.equal(sentAlready.flow.active, true);
  const muted = setup({ real: true });
  await recordReply(muted);
  muted.muted = true;
  await muted.hear('and also bring some milk please');
  const cut = setup({ real: true });
  await startReply(cut);
  await cut.countdown();
  cut.flow.interrupt(new Promise(() => {}));
  cut.records[0].resolve({ kind: 'aborted' });
  await flush();
  await cut.hear('and also bring some milk please');
});

test('background talk cannot keep the app deaf after a reply for more than a minute', async () => {
  const h = setup({ real: true });
  await recordReply(h);
  for (let passed = 0; passed < 70000; passed += 2000) { h.time += 2000; h.flow.extend(); }
  await h.hear('what is in front of me', false);
});
