const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const vm = require('node:vm');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { ApiClient } = require('../src/lib/api.ts');
const { createMessageDriver } = require('../src/lib/message-driver.ts');
const mobile = path.resolve(__dirname, '..');
function load(filename, imports = {}, globals = {}) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(source, { exports, Blob, TextEncoder, Uint8Array, ...globals, require(name) {
    if (name in imports) return imports[name];
    throw new Error(`Unexpected dependency ${name}`);
  } });
  return exports;
}
const { installFormDataPatch } = load(path.join(mobile, 'node_modules/expo/src/winter/FormData.ts'));
const { convertFormDataAsync } = load(path.join(mobile, 'node_modules/expo/src/winter/fetch/convertFormData.ts'), {
  '../../utils/blobUtils': { blobToArrayBufferAsync: blob => blob.arrayBuffer() },
});
class NativeFormData { constructor() { this._parts = []; } }
const ExpoFormData = installFormDataPatch(NativeFormData);
const audioBytes = new Uint8Array([0, 1, 2, 3, 255]);
class NativeFile {
  constructor(uri) { this.uri = uri; this.name = 'recording.m4a'; this.type = 'audio/mp4'; }
  async bytes() { return audioBytes; }
}
const { appendRecording } = load(path.join(mobile, 'src/lib/recording-upload.ts'), {
  'expo-file-system': { File: NativeFile }, 'react-native': { Platform: { OS: 'ios' } },
});

test('the installed Expo multipart encoder rejects the old URI-only recording part', async () => {
  const form = new ExpoFormData();
  form.append('audio', { uri: 'file:///reply.m4a', name: 'reply.m4a', type: 'audio/mp4' });
  await assert.rejects(convertFormDataAsync(form), /Unsupported FormDataPart implementation/);
});

test('native recordings encode actual binary audio with the installed Expo multipart encoder', async () => {
  const form = new ExpoFormData();
  await appendRecording(form, 'file:///reply.m4a');
  const { body } = await convertFormDataAsync(form, 'test-boundary');
  const bytes = Buffer.from(body);
  assert.notEqual(bytes.indexOf(Buffer.from(audioBytes)), -1);
  assert.match(bytes.toString('latin1'), /name="audio"; filename="recording.m4a"/);
  assert.match(bytes.toString('latin1'), /content-type: audio\/mp4/);
  assert.doesNotMatch(bytes.toString('latin1'), /file:\/\/\/reply/);
});

test('reply transcription and sending both upload file bytes and preserve account direction', async () => {
  const savedForm = global.FormData;
  global.FormData = ExpoFormData;
  try {
    const api = new ApiClient('https://sora.test', async () => {});
    await api.setTokens({ access_token: 'access', refresh_token: 'refresh', expires_in: 3600, user: { id: 'account' } });
    const requests = [];
    const driver = createMessageDriver({
      api, appendAudio: appendRecording, language: () => 'en', random: Math.random,
      setTimeout, clearTimeout,
      async fetch(url, init) {
        const { body } = await convertFormDataAsync(init.body, 'wire-boundary');
        assert.notEqual(Buffer.from(body).indexOf(Buffer.from(audioBytes)), -1);
        requests.push({ url, headers: init.headers });
        return new Response(JSON.stringify({ text: 'On my way', language: 'en' }), { status: url.includes('transcriptions') ? 200 : 201 });
      },
    });
    const recording = { uri: 'file:///reply.m4a' };
    assert.deepEqual(await driver.transcribe(recording, 'en'), { text: 'On my way', language: 'en' });
    await driver.send('paired', { clientId: 'reply-id', recording, text: 'On my way', language: 'en' });
    assert.deepEqual(requests.map(item => item.url), ['https://sora.test/api/v1/speech/transcriptions', 'https://sora.test/api/v1/contacts/paired/messages']);
    for (const request of requests) {
      assert.equal(request.headers['X-Message-Client'], 'mobile');
      assert.equal(request.headers.Authorization, 'Bearer access');
    }
  } finally { global.FormData = savedForm; }
});

test('web recordings remain binary blobs with a supported audio filename', async () => {
  const { appendRecording: appendWeb } = load(path.join(mobile, 'src/lib/recording-upload.ts'), {
    'expo-file-system': { File: NativeFile }, 'react-native': { Platform: { OS: 'web' } },
  }, { fetch: async () => new Response(new Blob([audioBytes], { type: 'audio/webm' })) });
  const form = new FormData();
  await appendWeb(form, 'blob:recording', 'question');
  const part = form.get('audio');
  assert.equal(part.name, 'question.webm');
  assert.equal(part.type, 'audio/webm');
  assert.deepEqual(new Uint8Array(await part.arrayBuffer()), audioBytes);
});
