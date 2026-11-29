const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { InboxPoller, HostedFlow, contactNames, POLL_MS } = require('../src/lib/message-host.ts');

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const empty = () => ({ requests: [], contacts: [], messages: [] });

function setup() {
  const timers = [], delivered = [], loads = [];
  let account = 'server:user-a';
  const poller = new InboxPoller({
    load: () => new Promise((resolve, reject) => loads.push({ resolve, reject, account })),
    account: () => account,
    deliver: inbox => delivered.push(inbox),
    setTimeout: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimeout: timer => { const index = timers.indexOf(timer); if (index >= 0) timers.splice(index, 1); },
  });
  return {
    poller, timers, delivered, loads,
    setAccount: value => { account = value; },
    async fire() { const pending = timers.splice(0); pending.forEach(timer => timer.fn()); await flush(); },
  };
}

test('the inbox is polled every 4 seconds, one request at a time', async () => {
  const app = setup();
  app.poller.start(); app.poller.start();
  await flush();
  assert.equal(app.loads.length, 1);
  assert.equal(app.timers.length, 0, 'the next poll waits for this one');
  const inbox = empty();
  app.loads[0].resolve(inbox); await flush();
  assert.deepEqual(app.delivered, [inbox]);
  assert.deepEqual(app.timers.map(timer => timer.ms), [POLL_MS]);
  assert.equal(POLL_MS, 4000);
  await app.fire();
  assert.equal(app.loads.length, 2);
});

test('failed polls are ignored and polling goes on', async () => {
  const app = setup();
  app.poller.start(); await flush();
  app.loads[0].reject(new Error('offline')); await flush();
  assert.deepEqual(app.delivered, []);
  await app.fire();
  assert.equal(app.loads.length, 2);
});

test('a response for a previous account is dropped', async () => {
  const app = setup();
  app.poller.start(); await flush();
  app.setAccount('server:user-b');
  app.loads[0].resolve(empty()); await flush();
  assert.deepEqual(app.delivered, []);
  app.setAccount(null);
  await app.fire();
  assert.equal(app.loads.length, 1, 'no poll while signed out');
  assert.equal(app.timers.length, 1);
});

test('a poll that started before a restart is dropped, and the next waits for it', async () => {
  const app = setup();
  app.poller.start(); await flush();
  app.poller.restart(); await flush();
  assert.equal(app.loads.length, 1, 'never two requests at once');
  app.loads[0].resolve(empty()); await flush();
  assert.deepEqual(app.delivered, []);
  assert.equal(app.loads.length, 2);
  const fresh = empty();
  app.loads[1].resolve(fresh); await flush();
  assert.deepEqual(app.delivered, [fresh]);
});

test('stopping ends polling and drops a response in flight', async () => {
  const app = setup();
  app.poller.start(); await flush();
  app.poller.stop();
  app.loads[0].resolve(empty()); await flush();
  assert.deepEqual(app.delivered, []);
  assert.equal(app.timers.length, 0);
  // A restart while stopped does not start polling.
  app.poller.restart(); await flush();
  assert.equal(app.loads.length, 1);
});

test('contact names come from accepted contacts: nickname, full name and first name', () => {
  const contact = (id, display_name, nickname, status = 'accepted') => ({ id, user_id: id, display_name, nickname, email: `${id}@example.com`, status, incoming: false, unread: 0 });
  assert.deepEqual(contactNames({ requests: [], messages: [], contacts: [
    contact('a', 'Sam Haddad', 'Sammy'), contact('b', 'Zoé', ''), contact('c', 'Pending Person', '', 'pending'), contact('d', 'Sam Haddad', ''),
  ] }), ['Sammy', 'Sam Haddad', 'Sam', 'Zoé']);
  const many = Array.from({ length: 30 }, (_, index) => contact(String(index), `Name${index}`, ''));
  assert.equal(contactNames({ requests: [], messages: [], contacts: many }).length, 20);
});

test('resetting the hosted flow also drops what the poll has in flight', () => {
  const calls = [];
  const driver = { language: () => 'en', canSpeak: () => false };
  const flow = new HostedFlow(driver, () => calls.push('poll'));
  flow.names = ['Sam'];
  flow.reset();
  assert.deepEqual(calls, ['poll']);
  assert.deepEqual(flow.names, []);
  assert.equal(flow.active, false);
});
