const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

const source = ts.transpileModule(fs.readFileSync(require.resolve('../src/components/contacts-settings.tsx'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const flush = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };
const person = (id, display_name, extra = {}) => ({ id, user_id: `u-${id}`, display_name, nickname: '', email: `${id}@example.com`, status: 'accepted', incoming: false, unread: 0, ...extra });

function mount({ initial = [], platform = 'ios', confirm = true, onRequest } = {}) {
  const hooks = [], effects = [], cleanups = [], calls = [], alerts = [], confirms = [];
  let cursor = 0, first = true, tree, values = initial.map(value => ({ ...value }));
  const api = { baseUrl: 'https://example.test', tokens: { user: { id: 'owner' } }, async request(path, method = 'GET', body) {
    calls.push({ path, method, body });
    onRequest?.(api, path, method);
    if (method === 'GET') return values.map(value => ({ ...value }));
    const id = path.split('/')[2];
    if (method === 'DELETE') { values = values.filter(item => item.id !== id); return; }
    const value = values.find(item => item.id === id);
    if (path.endsWith('/accept')) value.status = 'accepted';
    if (method === 'PATCH') value.nickname = body.nickname;
    return { ...value };
  } };
  const exports = {};
  const jsx = (type, props) => ({ type, props });
  const window = { confirm(text) { confirms.push(text); return confirm; } };
  vm.runInNewContext(source + '\nexports.formForTest = ContactsForm;', { exports, Error, window, require(name) {
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (name === 'react') return {
      useState(initial) { const index = cursor++; if (first) hooks[index] = initial; return [hooks[index], value => { hooks[index] = typeof value === 'function' ? value(hooks[index]) : value; }]; },
      useRef(value) { const index = cursor++; if (first) hooks[index] = { current: value }; return hooks[index]; },
      useEffect(fn) { if (first) effects.push(fn); }, useCallback: fn => fn,
    };
    if (name === 'react-native') return { View: 'View', Platform: { OS: platform }, Alert: { alert(...args) { alerts.push(args); } } };
    if (name === 'expo-router') return { useFocusEffect(fn) { if (first) effects.push(fn); } };
    if (name === '@/providers/auth') return { useAuth: () => ({ api, tokens: { user: { id: 'owner' } }, serverUrl: 'https://example.test' }) };
    if (name === '@/providers/preferences') return { usePreferences: () => ({ colors: {} }) };
    if (name === './controls') return { Action: 'Action', Field: 'Field' };
    if (name === './sora-ui') return { Card: 'Card', Label: 'Label' };
    throw new Error(name);
  } });
  function render() { cursor = 0; tree = exports.formForTest(); first = false; return tree; }
  render(); effects.forEach(fn => { const cleanup = fn(); if (cleanup) cleanups.push(cleanup); });
  function nodes(node = tree) {
    if (!node || typeof node !== 'object') return [];
    return [node, ...[node.props?.children].flat(Infinity).flatMap(child => child === undefined ? [] : nodes(child))];
  }
  const field = label => nodes().find(node => node.type === 'Field' && node.props.accessibilityLabel === label);
  const action = title => nodes().find(node => node.type === 'Action' && node.props.title === title);
  return {
    api, calls, alerts, confirms, render, field, action,
    async ready() { await flush(); render(); },
    input(label, value) { field(label).props.onChangeText(value); render(); },
    async press(title) { const node = action(title); assert.ok(node, title); assert.equal(node.props.disabled, false, title); node.props.onPress(); await flush(); render(); },
    texts() { return nodes().filter(node => node.type === 'Label').map(node => [node.props.children].flat(Infinity).join('')).join(' '); },
    live() { return nodes().filter(node => node.type === 'Label' && node.props.accessibilityLiveRegion).map(node => [node.props.children].flat(Infinity).join('')).join(' '); },
    cleanup() { cleanups.forEach(fn => fn()); },
  };
}

test('an incoming request shows the recording notice and can be accepted or declined', async () => {
  const app = mount({ initial: [person('sam', 'Sam Haddad', { status: 'pending', incoming: true }), person('lea', 'Léa Martin', { status: 'pending', incoming: true })] });
  await app.ready();
  assert.match(app.texts(), /sam@example\.com/);
  assert.match(app.texts(), /If you accept, Sam Haddad can message you and will receive recordings of your voice replies/);
  await app.press('Accept Sam Haddad');
  assert.deepEqual(app.calls.at(-1), { path: '/contacts/sam/accept', method: 'POST', body: undefined });
  assert.match(app.live(), /Sam Haddad is now your contact/);
  assert.ok(app.field('Nickname for Sam Haddad'), 'an accepted contact can be named');
  await app.press('Decline Léa Martin');
  assert.deepEqual(app.calls.at(-1), { path: '/contacts/lea', method: 'DELETE', body: undefined });
  assert.match(app.live(), /Declined the request from Léa Martin/);
  assert.equal(app.action('Accept Léa Martin'), undefined);
  app.cleanup();
});

test('a contact nickname is saved from its labeled field', async () => {
  const app = mount({ initial: [person('sam', 'Sam Haddad')] });
  await app.ready();
  assert.equal(app.action('Save nickname for Sam Haddad').props.disabled, true, 'nothing to save yet');
  app.input('Nickname for Sam Haddad', '  Sammy ');
  await app.press('Save nickname for Sam Haddad');
  assert.deepEqual(JSON.parse(JSON.stringify(app.calls.at(-1))), { path: '/contacts/sam', method: 'PATCH', body: { nickname: 'Sammy' } });
  assert.match(app.live(), /Saved the nickname “Sammy” for Sam Haddad/);
  assert.equal(app.field('Nickname for Sam Haddad').props.value, 'Sammy');
  assert.ok(app.action('Remove Sammy'));
  app.cleanup();
});

test('removing a contact asks first and warns that the conversation is deleted for both', async () => {
  const app = mount({ initial: [person('sam', 'Sam Haddad')] });
  await app.ready();
  await app.press('Remove Sam Haddad');
  assert.equal(app.calls.filter(call => call.method === 'DELETE').length, 0);
  const [title, warning, buttons] = app.alerts[0];
  assert.equal(title, 'Remove Sam Haddad?');
  assert.match(warning, /deletes your conversation with Sam Haddad, including voice recordings, for both of you/);
  buttons.find(button => button.text === 'Cancel');
  buttons.find(button => button.text === 'Remove').onPress();
  await flush(); app.render();
  assert.deepEqual(app.calls.at(-1), { path: '/contacts/sam', method: 'DELETE', body: undefined });
  assert.match(app.live(), /Removed Sam Haddad/);
  app.cleanup();
});

test('on the web, removing uses a confirmation and does nothing when cancelled', async () => {
  const app = mount({ initial: [person('sam', 'Sam Haddad')], platform: 'web', confirm: false });
  await app.ready();
  await app.press('Remove Sam Haddad');
  assert.match(app.confirms[0], /for both of you/);
  assert.equal(app.calls.filter(call => call.method === 'DELETE').length, 0);
  app.cleanup();
});

test('contacts loaded for a previous account are never shown', async () => {
  const app = mount({ initial: [person('sam', 'Sam Haddad')], onRequest: api => { api.tokens = { user: { id: 'someone-else' } }; } });
  await app.ready();
  assert.equal(app.field('Nickname for Sam Haddad'), undefined);
  assert.doesNotMatch(app.texts(), /sam@example\.com/);
  app.cleanup();
});
