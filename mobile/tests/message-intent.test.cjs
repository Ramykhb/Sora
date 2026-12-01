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
  [null, ['no there is a car', 'yesterday', 'what is in front of me', 'yes what is that', 'oui mais attends', 'إيه؟', 'ايه ?', 'Yes?', 'no?', 'Oui ?', 'لا؟', 'لا أعرف', '', '   ']],
]) {
  test(`yes or no: ${expected}`, () => {
    for (const phrase of phrases) assert.equal(yesNo(phrase), expected, phrase);
  });
}

for (const [expected, phrases] of [
  ['unread', ['Read my message', 'Check my new message', 'Read the messages', 'Check messages', 'Lis les messages', 'عندي رسالة؟', 'اقرأ رسالتي', 'في رسائل؟',
    'Do I have any messages?', 'Read my messages', 'Hey Sora, read my messages', 'Read my messages please',
    'Est-ce que j\'ai des messages ?', 'Lis mes messages', 'عندي رسائل؟', 'اقرأ رسائلي', 'يا سورا، اقرأ رسائلي']],
  ['unreplied', ['Did I not reply to any messages?', 'Which messages haven\'t I replied to?', 'Which messages haven’t I replied to?',
    'À quels messages je n\'ai pas répondu ?', 'على أي رسائل لم أرد؟', 'في رسائل ما رديت عليها؟']],
  [null, ['read the message', 'Check the message', 'play the message', 'read message', 'Read the new message', 'read me the message',
    'Lis le message', 'Écoute le message', 'اقرأ الرسالة', 'سمعني الرسالة', 'في رسالة', 'هل في رسالة جديدة؟',
    'what does the message say', 'read the sign', 'read my messages and then describe the room', 'send a message to Sam', 'what is in front of me', '']],
]) {
  test(`message query: ${expected}`, () => {
    for (const phrase of phrases) assert.equal(messageQuery(phrase), expected, phrase);
  });
}

test('an answer may start with Sora’s name or be said twice', () => {
  for (const [phrase, expected] of [
    ['Hey Sora, yes', 'yes'], ['Hé Sora, oui', 'yes'], ['يا سورا، نعم', 'yes'], ['Hey Sora, no thanks', 'no'],
    ['yes yes', 'yes'], ['Yes, yes.', 'yes'], ['oui oui', 'yes'], ['ouais ouais', 'yes'], ['no no', 'no'], ['Non, non !', 'no'],
    ['ايه ايه', 'yes'], ['إيه إيه', 'yes'], ['نعم نعم', 'yes'], ['لا لا', 'no'], ['yes please yes please', 'yes'], ['no no no', 'no'],
    ['Hey Sora, oui oui', 'yes'],
  ]) assert.equal(yesNo(phrase), expected, phrase);
  // Only an exact repetition of a whole answer, and still never a question.
  for (const phrase of ['yes no', 'no yes', 'oui non', 'yes yes what is that', 'yes yes?', 'Hey Sora, yes?', 'Hey Sora', 'Hey Sora, yes start stream', 'yes please yes']) {
    assert.equal(yesNo(phrase), null, phrase);
  }
});

test('only a whole cancel phrase cancels a reply', () => {
  for (const phrase of ['Cancel.', 'cancel', 'Cancel it.', 'cancel that', 'Cancel, please.', 'Annuler', 'Annule.', 'Annulez', 'إلغاء', 'ألغِ', 'الغي',
    'Hey Sora, cancel', 'Hé Sora, annule', 'يا سورا، إلغاء']) assert.equal(isCancel(phrase), true, phrase);
  for (const phrase of ['cancel the meeting', 'Hey Sora, cancel the meeting', 'cancel that meeting', 'annuler la réunion', 'إلغاء الموعد', 'ألغِ الموعد',
    'Hey Sora', 'no', '']) assert.equal(isCancel(phrase), false, phrase);
});

for (const [explicit, cases] of [
  [true, [
    ['Send a message to Sam', 'Sam'], ['Hey Sora, send a message to Sam', 'Sam'], ['Send a message to Sam.', 'Sam'], ['Send a text to Sam please', 'Sam'],
    ['Envoie un message à Sam', 'Sam'], ['Écris à Sam', 'Sam'], ['Hé Sora, écris à Zoé s\'il te plaît', 'Zoé'],
    ['Send a message to Jean-Pierre O\'Brien', 'Jean-Pierre O\'Brien'], ['Send a message to Mary Jane van Dyke', 'Mary Jane van Dyke'],
    // An attached Arabic "to" stays: only matching can tell it from a name that starts with the same letter.
    ['ابعت رسالة لسامي', 'لسامي'], ['ابعت رسالة ل سامي', 'سامي'], ['أرسل رسالة إلى سامي', 'سامي'], ['ابعت رسالة لعلي', 'لعلي'],
  ]],
  [false, [
    ['Message Sam', 'Sam'], ['Text Sam please', 'Sam'], ['Chat with Sam', 'Sam'], ['Message Jean-Pierre O\'Brien', 'Jean-Pierre O\'Brien'],
    ['Message Zoe\u0301', 'Zoe\u0301'], ['Discute avec Sam', 'Sam'], ['راسل سامي', 'سامي'], ['احكي مع سامي', 'سامي'],
    ['يا سورا، راسل أحمد من فضلك', 'أحمد'], ['راسل لينا', 'لينا'], ['راسل علي', 'علي'], ['راسل إيلي', 'إيلي'],
    // These could be names, so only a matching contact makes them messages.
    ['Text: STOP', 'STOP'], ['Message board', 'board'], ['Message received', 'received'],
  ]],
]) {
  test(`send-message phrases give the name as written (explicit: ${explicit})`, () => {
    for (const [phrase, name] of cases) assert.deepEqual(composeTarget(phrase), { name, explicit }, phrase);
  });
}

test('other requests are not send-message phrases', () => {
  for (const phrase of [
    'read my messages', 'what does the message say', 'send my location to my SOS contact', 'Hey Sora, send my location to my SOS contact',
    'ارسل رسالة استغاثة', 'message', 'text my friend who lives next door', 'Send a message to Sam and tell him now',
    'احكي معي', 'send a message', 'message me when you see a bus', 'text on the sign', 'ابعت رسالة', 'Sam', '',
  ]) assert.equal(composeTarget(phrase), null, phrase);
});

// Real names can start with these words ("Le", "La Toya", «لي»), so only a matching contact decides.
for (const [explicit, cases] of [
  [false, [
    ['Text written on the door', 'written on the door'], ['Text color', 'color'], ['text over there', 'over there'], ['text above the door', 'above the door'],
    ['text below the sign', 'below the sign'], ['text under it', 'under it'], ['text near me', 'near me'], ['Text here', 'here'], ['message there', 'there'],
    ['text size', 'size'], ['text what', 'what'], ['text who is that', 'who is that'], ['text where is the exit', 'where is the exit'], ['text us', 'us'],
    ['message the driver', 'the driver'], ['Chat with the bus driver', 'the bus driver'], ['Chat with me', 'me'], ['Chat with us', 'us'],
    ['discute avec nous', 'nous'], ['discute avec le chauffeur', 'le chauffeur'], ['message ici', 'ici'], ['text au-dessus de la porte', 'au-dessus de la porte'],
    ['text écrit sur la porte', 'écrit sur la porte'], ['text couleur', 'couleur'], ['text qui est là', 'qui est là'],
    ['راسل هنا', 'هنا'], ['احكي مع مين', 'مين'], ['راسل فوق الباب', 'فوق الباب'], ['راسل المكتوب', 'المكتوب'],
    ['Message La Toya', 'La Toya'], ['Message Le', 'Le'], ['Chat with Les', 'Les'], ['راسل آنا', 'آنا'], ['راسل لي', 'لي'],
  ]],
  [true, [
    ['Send a message to me', 'me'], ['Send a message to the bus driver', 'the bus driver'], ['écris à la pharmacie', 'la pharmacie'],
    ['écris à l\'infirmière', 'l\'infirmière'], ['envoie un message à moi', 'moi'], ['ابعت رسالة لمين', 'لمين'],
  ]],
]) {
  test(`unlikely names are flagged rather than dropped (explicit: ${explicit})`, () => {
    for (const [phrase, name] of cases) assert.deepEqual(composeTarget(phrase), { name, explicit, unlikely: true }, phrase);
  });
}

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

test('the automatic dashboard recipient matches English, French and Arabic names', () => {
  const dashboard = { display_name: 'Dashboard', nickname: '' };
  for (const name of ['Dashboard', 'tableau de bord', 'داشبورد', 'لوحة التحكم', 'لداشبورد']) {
    assert.deepEqual(matchContacts(name, [dashboard]), [dashboard], name);
  }
  assert.deepEqual(matchContacts('Sam', [dashboard]), []);
});
