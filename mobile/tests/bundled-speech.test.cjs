const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, filename);
let asset = 0;
require.extensions['.m4a'] = (module, filename) => {
  assert.ok(fs.statSync(filename).size > 256, `Missing audio: ${filename}`);
  module.exports = ++asset;
};
const { fixedSpeechSource } = require('../src/lib/bundled-speech.ts');
const { FIXED_SPEECH_ASSETS, FIXED_SPEECH_PROFILE } = require('../src/lib/fixed-speech-assets.ts');
const { fixedSpeechPrompts } = require('../src/lib/fixed-speech-prompts.ts');
const { voiceText } = require('../src/lib/voice-language.ts');
const { messageText } = require('../src/lib/message-text.ts');

test('every fixed translated prompt has a matching Supertonic recording with the current wording', () => {
  assert.match(FIXED_SPEECH_PROFILE, /^supertonic-3-[FM][1-5]-\d+-v1$/);
  const prompts = fixedSpeechPrompts();
  assert.equal(FIXED_SPEECH_ASSETS.length, prompts.length);
  for (const { language, text } of prompts) {
    assert.equal(typeof fixedSpeechSource(text, language), 'number', `${language}: ${text}`);
    assert.doesNotMatch(text, /[{}]/);
  }
});

test('countdowns, dashboard composition and home guidance use local audio in all three languages', () => {
  for (const language of ['en', 'fr', 'ar']) {
    for (const key of ['countdownIntro', 'countdown3', 'countdown2', 'countdown1']) {
      assert.equal(typeof fixedSpeechSource(messageText(key, language), language), 'number');
    }
    assert.equal(typeof fixedSpeechSource(messageText('composeIntro', language, { name: 'Dashboard' }), language), 'number');
    assert.equal(typeof fixedSpeechSource(voiceText('homeGuidance', language), `${language.toUpperCase()}-XX`), 'number');
  }
});

test('recordings cannot match the wrong language, a personal message, or changed prompt text', () => {
  assert.equal(fixedSpeechSource(voiceText('homeGuidance', 'en'), 'fr'), undefined);
  assert.equal(fixedSpeechSource('Meet me at my house tomorrow.', 'en'), undefined);
  assert.equal(fixedSpeechSource(messageText('composeIntro', 'en', { name: 'Mira' }), 'en'), undefined);
  assert.equal(fixedSpeechSource(`${voiceText('homeGuidance', 'en')} Updated.`, 'en'), undefined);
});
