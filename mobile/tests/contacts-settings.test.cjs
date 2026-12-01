const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
const source = ts.transpileModule(fs.readFileSync(require.resolve('../src/components/contacts-settings.tsx'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
function render(tokens) {
  const exports = {};
  const jsx = (type, props) => ({ type, props });
  vm.runInNewContext(source, { exports, require(name) {
    if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
    if (name === '@/providers/auth') return { useAuth: () => ({ tokens }) };
    if (name === './sora-ui') return { Card: 'Card', Label: 'Label' };
    throw new Error(`Unexpected dependency: ${name}`);
  } });
  return exports.ContactsSettings();
}
function text(node) {
  if (node == null) return '';
  if (typeof node !== 'object') return String(node);
  return [node.props?.children].flat(Infinity).map(text).join(' ');
}
test('messaging uses the signed-in email and describes the automatic dashboard pair', () => {
  const tree = render({ user: { id: 'one', email: 'me@example.com' } });
  assert.match(text(tree), /me@example.com/);
  assert.match(text(tree), /same email/);
  assert.match(text(tree), /Hey Sora, message dashboard/);
  assert.match(text(tree), /Hé Sora, envoie un message au tableau de bord/);
  assert.match(text(tree), /يا سورا، راسل لوحة التحكم/);
  assert.doesNotMatch(text(tree), /Accept|Decline|Remove contact|Add a contact/);
});
test('signing out hides account messaging and account switches use the current email', () => {
  assert.equal(render(null), null);
  const tree = render({ user: { id: 'two', email: 'new@example.com' } });
  assert.match(text(tree), /new@example.com/);
  assert.doesNotMatch(text(tree), /me@example.com/);
});
