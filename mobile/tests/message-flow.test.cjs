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

function setup({ inbox = inboxOf([sam, zoe]), canSpeak = true } = {}) {
  const h = { spoken: [], says: [], waits: [], marked: [], accepted: [], declined: [], replies: [], composed: [], inboxCalls: 0, inbox, inboxFails: false, canSpeak };
  const driver = {
    language: () => 'en',
    canSpeak: () => h.canSpeak,
    say(text, language, options = {}) {
      // Like SpeechController, a new line ends the one before it.
      for (const pending of h.says.splice(0)) pending.resolve(false);
      h.spoken.push({ text, language, options });
      return new Promise(resolve => h.says.push({ text, resolve }));
    },
    wait(ms) { return new Promise(resolve => h.waits.push({ ms, resolve })); },
    buzz() {},
    inbox() { h.inboxCalls++; return h.inboxFails ? Promise.reject(new Error('offline')) : Promise.resolve(h.inbox); },
    markHeard(id) { h.marked.push(id); return Promise.resolve(); },
    accept(id) { h.accepted.push(id); return Promise.resolve(); },
    decline(id) { h.declined.push(id); return Promise.resolve(); },
    record: () => new Promise(() => {}),
    transcribe: () => new Promise(() => {}),
    send: () => new Promise(() => {}),
    discard() {},
    newId: () => 'client-id',
  };
  const flow = new MessageFlow(driver);
  // Recording a reply or a new message is Task 7; record what would start it.
  flow.reply = contact => h.replies.push(contact.id);
  flow.compose = contact => h.composed.push(contact.id);
  Object.assign(h, {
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
