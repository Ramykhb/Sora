const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { yesNo, messageQuery, isCancel, composeTarget, matchContacts } = require('../src/lib/message-intent.ts');
const { messageText } = require('../src/lib/message-text.ts');

for (const [expected, phrases] of [
  ['yes', ['yes', 'Yeah.', 'sure', 'okay', 'yes please', 'oui', 'd\'accord', 'D’accord.', 'نعم', 'ايه', 'إيه', 'أكيد']],
  ['no', ['no', 'No, thanks.', 'not now', 'non merci', 'لا', 'لأ', 'لا شكراً']],
  [null, ['no there is a car', 'yesterday', 'what is in front of me', 'yes what is that', 'oui mais attends', 'لا أعرف', '', '   ']],
]) {
  test(`yes or no: ${expected}`, () => {
    for (const phrase of phrases) assert.equal(yesNo(phrase), expected, phrase);
  });
}

for (const [expected, phrases] of [
  ['unread', ['Do I have any messages?', 'Read my messages', 'Hey Sora, read my messages', 'Read my messages please',
    'Est-ce que j\'ai des messages ?', 'Lis mes messages', 'عندي رسائل؟', 'اقرأ رسائلي', 'يا سورا، اقرأ رسائلي']],
  ['unreplied', ['Did I not reply to any messages?', 'Which messages haven\'t I replied to?', 'Which messages haven’t I replied to?',
    'À quels messages je n\'ai pas répondu ?', 'على أي رسائل لم أرد؟', 'في رسائل ما رديت عليها؟']],
  [null, ['what does the message say', 'read the sign', 'read my messages and then describe the room', 'send a message to Sam', 'what is in front of me', '']],
]) {
  test(`message query: ${expected}`, () => {
    for (const phrase of phrases) assert.equal(messageQuery(phrase), expected, phrase);
  });
}

test('only the whole word cancels a reply', () => {
  for (const phrase of ['Cancel.', 'cancel', 'Annuler', 'إلغاء']) assert.equal(isCancel(phrase), true, phrase);
  for (const phrase of ['cancel the meeting', 'annuler la réunion', 'إلغاء الموعد', 'no', '']) assert.equal(isCancel(phrase), false, phrase);
});

test('send-message phrases give the spoken name in its original spelling', () => {
  for (const [phrase, name] of [
    ['Send a message to Sam', 'Sam'], ['Message Sam', 'Sam'], ['Text Sam please', 'Sam'], ['Chat with Sam', 'Sam'],
    ['Hey Sora, send a message to Sam', 'Sam'], ['Send a message to Sam.', 'Sam'], ['Envoie un message à Sam', 'Sam'], ['Écris à Sam', 'Sam'],
    ['Hé Sora, écris à Zoé s\'il te plaît', 'Zoé'], ['Message Jean-Pierre O\'Brien', 'Jean-Pierre O\'Brien'], ['Message Zoé', 'Zoé'],
    // An attached Arabic "to" stays: only matching can tell it from a name that starts with the same letter.
    ['ابعت رسالة لسامي', 'لسامي'], ['ابعت رسالة ل سامي', 'سامي'], ['أرسل رسالة إلى سامي', 'سامي'], ['راسل سامي', 'سامي'],
    ['احكي مع سامي', 'سامي'], ['يا سورا، راسل أحمد من فضلك', 'أحمد'], ['راسل لينا', 'لينا'],
  ]) assert.equal(composeTarget(phrase), name, phrase);
});

test('other requests are not send-message phrases', () => {
  for (const phrase of [
    'read my messages', 'what does the message say', 'send my location to my SOS contact', 'Hey Sora, send my location to my SOS contact',
    'ارسل رسالة استغاثة', 'message', 'send a message', 'message me when you see a bus', 'text on the sign', 'ابعت رسالة', 'Sam', '',
  ]) assert.equal(composeTarget(phrase), null, phrase);
});

const contacts = [
  { nickname: 'Sammy', display_name: 'Sam Haddad' },
  { nickname: '', display_name: 'Sam Martin' },
  { nickname: 'ليلى', display_name: 'Zoé Dupont' },
  { nickname: 'سامي', display_name: 'Rami Khoury' },
];

test('contacts match by nickname, full name or first name, ignoring case and accents', () => {
  const [haddad, martin, zoe, sami] = contacts;
  for (const [spoken, expected] of [
    ['sammy', [haddad]], ['SAM HADDAD', [haddad]], ['Sam', [haddad, martin]], ['zoe', [zoe]], ['Zoe Dupont', [zoe]],
    ['ليلى', [zoe]], ['لليلى', [zoe]], ['سامي', [sami]], ['لسامي', [sami]],
    ['Sa', []], ['Haddad', []], ['', []], ['ل', []],
  ]) assert.deepEqual(matchContacts(spoken, contacts), expected, spoken);
});

const keys = ['announceOne', 'announceMany', 'askReply', 'countdownIntro', 'countdown3', 'countdown2', 'countdown1', 'sent', 'notSent',
  'contactGone', 'composeIntro', 'confirmCompose', 'confirmWhich', 'noContact', 'noSpeech', 'nothingSent', 'cancelled', 'interruptedReply',
  'noText', 'noUnread', 'allReplied', 'unrepliedSummary', 'unrepliedItem', 'hearAgain', 'contactRequest', 'accepted', 'declined', 'failed'];

test('every message phrase is complete in all three languages', () => {
  const values = { name: 'Sam', count: 3, email: 'sam@example.com', list: '2 from Sam' };
  for (const language of ['en', 'fr', 'ar']) for (const key of keys) {
    const text = messageText(key, language, values);
    assert.ok(text.trim(), `${language} ${key}`);
    assert.doesNotMatch(text, /[{}]/, `${language} ${key}`);
    // Whatever English says about a person or number, the other languages say too.
    for (const value of Object.values(values)) {
      assert.equal(text.includes(String(value)), messageText(key, 'en', values).includes(String(value)), `${language} ${key} ${value}`);
    }
  }
});

test('English phrases follow the agreed wording', () => {
  const values = { name: 'Sam', count: 3, email: 'sam@example.com', list: '3 from Sam' };
  for (const [key, text] of [
    ['announceOne', 'You have a message from Sam. Do you want to hear it?'],
    ['announceMany', 'You have 3 messages from Sam. Do you want to hear them?'],
    ['askReply', 'Do you want to reply?'], ['countdownIntro', 'OK. Speak after the countdown.'],
    ['countdown3', 'Three'], ['countdown2', 'two'], ['countdown1', 'one'], ['sent', 'Your message was sent to Sam.'],
    ['notSent', 'Your message was not sent. Do you want to try again?'],
    ['contactGone', 'Your message was not sent. Sam is no longer your contact.'],
    ['composeIntro', 'OK. Speak your message for Sam after the countdown.'], ['confirmCompose', 'Do you want to send a message to Sam?'],
    ['confirmWhich', 'Do you mean Sam, sam@example.com?'], ['noContact', 'You have no contact named Sam.'],
    ['noSpeech', 'I didn\'t hear anything. Do you want to try again?'], ['nothingSent', 'Nothing was sent.'],
    ['cancelled', 'Cancelled. Nothing was sent.'], ['interruptedReply', 'Your recording was interrupted. Do you want to try again?'],
    ['noText', 'This message has no text.'], ['noUnread', 'You have no new messages.'], ['allReplied', 'You have replied to every message.'],
    ['unrepliedSummary', 'You haven\'t replied to: 3 from Sam.'], ['unrepliedItem', '3 from Sam'],
    ['hearAgain', 'Do you want to hear the messages from Sam again?'],
    ['contactRequest', 'Sam, sam@example.com, wants to message you. If you accept, they will receive recordings of your voice replies. Do you accept?'],
    ['accepted', 'Contact added.'], ['declined', 'Request declined.'], ['failed', 'I couldn\'t reach your messages. Please try again.'],
  ]) assert.equal(messageText(key, 'en', values), text, key);
});

test('names are inserted literally', () => {
  assert.equal(messageText('sent', 'en', { name: '$& {count}' }), 'Your message was sent to $& {count}.');
});
