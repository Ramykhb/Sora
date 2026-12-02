const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');
require.extensions['.ts'] = (module, filename) => module._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, filename);
const { VoiceLevelMeter } = require('../src/lib/voice-level.ts');
const { guidedSearchAction, voiceCommand, voiceInput, isWatchManagement, hasSORAWakeWord, stripSORAWakeWord, parse, VoiceAudioGate } = require('../src/lib/voice-commands.ts');
const { SpeechController } = require('../src/lib/speech-policy.ts');
const { HostedFlow } = require('../src/lib/message-host.ts');

test('only a wake-prefixed start-stream command controls the app', () => {
  for (const phrase of ['Hey Sora, start stream!', 'HEY SORA START THE STREAM', 'hey sora start stream please']) assert.equal(voiceCommand(phrase), 'start-stream');
  for (const phrase of ['start stream', 'hey sora', 'hello hey sora start stream', 'hey sora do not start stream', 'hey sora start streaming', 'hey sora start stream tomorrow', 'hey sora start stream 123']) assert.equal(voiceCommand(phrase), null);
});

test('obstacle detection commands require Hey Sora in English, French, and Arabic', () => {
  for (const [phrase, action] of [
    ['Hey Sora, turn off obstacle detection', 'disable-obstacle-detection'],
    ['Hey Sora, turn on obstacle detection', 'enable-obstacle-detection'],
    ['Hé Sora, désactive la détection des obstacles', 'disable-obstacle-detection'],
    ['Hé Sora, active la détection des obstacles', 'enable-obstacle-detection'],
    ['يا سورا أوقف كشف العوائق', 'disable-obstacle-detection'],
    ['يا سورا شغل كشف العوائق', 'enable-obstacle-detection'],
  ]) {
    assert.equal(voiceCommand(phrase), action, phrase);
    assert.deepEqual(voiceInput(phrase), { kind: 'command', action }, phrase);
  }
  for (const phrase of ['turn off obstacle detection', 'désactive la détection des obstacles', 'أوقف كشف العوائق', 'Hey Sora do not turn off obstacle detection', 'Hey Sora turn on obstacle detection tomorrow']) {
    assert.equal(voiceCommand(phrase), null, phrase);
  }
});

test('Arabic and French wake-word commands match their English actions', () => {
  for (const [action, phrases] of [
    ['start-stream', ['يا سورا ابدأ البث', 'يا سورا، شغّل البث المباشر', 'هي سورا ابدأ البث', 'Hé Sora, démarre le flux', 'Hé Sora lance le direct']],
    ['pause-stream', ['يا سورا أوقف البث مؤقتاً', 'Hé Sora, mets le flux en pause', 'Hé Sora, pause le flux']],
    ['resume-stream', ['يا سورا استأنف البث', 'يا سورا واصل البث', 'Hé Sora, reprends le flux', 'Hé Sora continue le direct']],
    ['stop-stream', ['يا سورا أوقف البث', 'يا سورا أغلق البث', 'Hé Sora, arrête le flux', 'Hé Sora stoppe le direct']],
    ['stop-listening', ['يا سورا توقف عن الاستماع', "Hé Sora, arrête d'écouter", "Hé Sora, arrête l'écoute"]],
    ['start-listening', ['يا سورا ابدأ الاستماع', 'يا سورا استأنف الاستماع', "Hé Sora, commence à écouter", "Hé Sora, reprends l'écoute"]],
    ['mute', ['يا سورا اكتم الصوت', 'يا سورا صامت', 'Hé Sora, coupe le son', 'Hé Sora, mets le son en sourdine']],
    ['unmute', ['يا سورا ألغِ كتم الصوت', 'يا سورا شغّل الصوت', 'Hé Sora, rétablis le son', 'Hé Sora, réactive le son']],
  ]) {
    for (const phrase of phrases) assert.equal(voiceCommand(phrase), action, phrase);
  }
  // The wake word is still required for app controls.
  for (const phrase of ['ابدأ البث', 'démarre le flux', 'أوقف البث', 'arrête le flux']) assert.equal(voiceCommand(phrase), null);
});

test('Arabic and French playback and SOS phrases work without the wake word', () => {
  for (const [action, phrases] of [
    ['repeat-answer', ['أعد الإجابة', 'أعد ما قلته', 'قل ذلك مرة أخرى', 'Répète la réponse', 'Répète ça, s’il te plaît']],
    ['repeat-directions', ['أعد الاتجاهات', 'أعد المسار', 'Répète les directions', "Répète l'itinéraire"]],
    ['stop-speaking', ['توقف عن الكلام', 'أوقف الصوت', 'Arrête de parler', "Arrête l'audio"]],
  ]) {
    for (const phrase of phrases) assert.deepEqual(voiceInput(phrase), { kind: 'command', action }, phrase);
  }
  for (const phrase of ['أرسل موقعي إلى جهة اتصال الطوارئ', 'أرسل رسالة استغاثة', "Envoie ma position à mon contact d'urgence", 'envoie un SOS', 'يا سورا إس أو إس']) {
    assert.deepEqual(voiceInput(phrase), { kind: 'command', action: 'send-sos-location' }, phrase);
  }
  // Unrelated speech in those languages stays a question.
  for (const phrase of ['ما هو هذا', 'أوقف', 'qu’est-ce que c’est', 'répète la question de demain']) {
    assert.equal(voiceInput(phrase)?.kind, 'question', phrase);
  }
});

test('Arabic recognizer spellings and short start commands remain wake-prefixed', () => {
  for (const phrase of ['يا سورا ابدأ', 'يا سورة ابدأ البث', 'يا صورة إبدأ البث', 'هاي سورا بلّش البث', 'ياصورا ابدأ', 'Hey سورا ابدأ البث', 'يا Sora ابدأ البث']) {
    assert.deepEqual(voiceInput(phrase), { kind: 'command', action: 'start-stream' }, phrase);
  }
  assert.equal(voiceCommand('يا سورا وقف البث'), 'stop-stream');
  for (const phrase of ['ابدأ', 'بلش البث', 'يا سورا لا تبدأ البث', 'يا سورا ابدأ رحلة إلى بيروت', 'يا سورا ابدأ البث غداً']) {
    assert.equal(voiceCommand(phrase), null, phrase);
  }
});

test('Arabic speaker echoes match vocalized text without losing user transcript offsets', () => {
  const gate = new VoiceAudioGate();
  gate.playback('اِبْدَأْ البث بقول «يا سُورا، اِبْدَأْ البث».');
  assert.equal(gate.userTranscript('يا سورا ابدأ البث'), '');
  assert.equal(gate.userTranscript('ابدأ البث بقول ما الذي أمامي'), 'ما الذي أمامي');
  assert.equal(gate.userTranscript('يا سورا أوقف البث'), 'يا سورا أوقف البث');
});

test('listening stays paused until every audio user releases it', () => {
  const gate = new VoiceAudioGate();
  const states = [];
  const unsubscribe = gate.subscribe(() => states.push(gate.paused));
  const speech = gate.suspend();
  const recording = gate.suspend();
  speech(); speech();
  assert.equal(gate.paused, true);
  recording();
  assert.equal(gate.paused, false);
  assert.deepEqual(states, [true, true, true, false]);
  unsubscribe(); gate.suspend();
  assert.equal(states.length, 4);
});

const providerSource = ts.transpileModule(fs.readFileSync(require.resolve('../src/providers/voice-commands.tsx'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
// Most legacy tests explicitly exercise the optional open-listening mode. Protected mode has
// dedicated crowd, playback and dialogue tests below; real preferences default it on.
function mount({ native = true, granted = true, permissionPromise, enabled = true, questionsEnabled = true, language = 'en', watchApi, vibration = false, guidance = true, wakeWordRequired = false } = {}) {
  const effects = [], cleanups = [], listeners = new Map(), navigation = [], starts = [], spoken = [], spokenLanguages = [], statuses = [], timers = new Map();
  const speaking = [], appListeners = [], events = [], announcements = [];
  const preferences = { speak: true, onboarded: true, voiceCommands: enabled, handsFreeQuestions: questionsEnabled, wakeWordRequired, language, vibration, guidance };
  const preferenceUpdates = [], timerDelays = [];
  const sosCalls = [];
  const gate = new VoiceAudioGate();
  const meter = new VoiceLevelMeter();
  const appState = { currentState: 'active', addEventListener: (_, fn) => { appListeners.push(fn); return { remove() {} }; } };
  let imports = 0, aborts = 0, stops = 0, speechStops = 0, now = 10000;
  const speech = new SpeechController({
    async stop() { speechStops++; events.push('speech-stop'); },
    speak(text, options) { spoken.push(text); spokenLanguages.push(options.language); speaking.push(options); },
  });
  // The real message flow, with a fake device side.
  const messages = { inbox: { requests: [], contacts: [], messages: [] }, waits: [], records: [], sayOptions: [], inboxCalls: 0 };
  let flow, flowOptions;
  const messageDriver = {
    language: () => language,
    canSpeak: () => flowOptions.canSpeak(),
    muted: () => flowOptions.muted(),
    now: () => now,
    notify: text => flowOptions.notify(text),
    progress: text => flowOptions.progress(text),
    say(text, lang, options) { messages.sayOptions.push(options); return speech.say(text, lang, options); },
    wait: ms => new Promise(resolve => messages.waits.push({ ms, resolve })),
    buzz() {},
    async inbox() { messages.inboxCalls++; return messages.inbox; },
    async markHeard() {}, async accept() {}, async decline() {},
    record: signal => new Promise(resolve => messages.records.push({ signal, resolve })),
    async transcribe() { return { text: 'On my way', language: 'en' }; },
    send: (...args) => messages.send ? messages.send(...args) : Promise.resolve(),
    discard() {},
    newId: () => 'message-id',
  };
  const recognizer = {
    isRecognitionAvailable: () => true,
    requestPermissionsAsync: () => permissionPromise || Promise.resolve({ granted }),
    start(options) { starts.push(options); },
    abort() { aborts++; },
    stop() { stops++; },
    addListener(name, fn) { listeners.set(name, fn); return { remove() { listeners.delete(name); } }; },
  };
  const exports = {};
  vm.runInNewContext(providerSource, {
    exports, Error, Date: { now: () => now },
    setTimeout(fn, ms) { timerDelays.push(ms); const id = Symbol(); timers.set(id, fn); return id; }, clearTimeout(id) { timers.delete(id); },
    require(name) {
      if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }) };
      if (name === 'react') return {
        useCallback: fn => fn,
        createContext: value => ({ Provider: 'Provider', value }), useContext: ctx => ctx.value,
        useRef: current => ({ current }), useEffect: fn => effects.push(fn),
        useState: initial => [typeof initial === 'function' ? initial() : initial, value => statuses.push(value)],
      };
      if (name === 'react-native') return { Platform: { OS: 'ios' }, AppState: appState, AccessibilityInfo: { announceForAccessibility(text) { announcements.push(text); } } };
      if (name === 'expo') return { requireOptionalNativeModule: () => native ? {} : null };
      if (name === 'expo-haptics') return { selectionAsync: async () => events.push('acquired'), impactAsync: async () => events.push('centered'), ImpactFeedbackStyle: { Light: 'light' } };
      if (name === 'expo-router') return { router: { navigate: route => navigation.push(route) } };
      if (name === './auth') return { useAuth: () => ({ ready: true, tokens: watchApi?.tokens ?? {}, api: watchApi, serverUrl: watchApi?.baseUrl }) };
      if (name === './preferences') return { usePreferences: () => ({ preferences, update(value) { preferenceUpdates.push(value); Object.assign(preferences, value); } }) };
      if (name === '@/lib/emergency') return { shareSOSLocation: async () => { sosCalls.push(true); return 'Your location email was submitted to your SOS contact.'; } };
      if (name === '@/lib/voice-level') return { voiceLevel: meter };
      if (name === '@/lib/voice-commands') return { voiceAudioGate: gate, voiceInput, isWatchManagement, guidedSearchAction, hasSORAWakeWord, stripSORAWakeWord, parse };
      if (name === '@/lib/guided-search') return require('../src/lib/guided-search.ts');
      if (name === '@/lib/watch-delivery') return require('../src/lib/watch-delivery.ts');
      if (name === '@/lib/message-intent') return require('../src/lib/message-intent.ts');
      if (name === '@/hooks/use-message-flow') return { useMessageFlow(options) { flowOptions = options; flow ??= new HostedFlow(messageDriver, () => events.push('reset')); return flow; } };
      if (name === '@/lib/voice-language') return { ...require('../src/lib/voice-language.ts'), voiceLanguage: () => 'en' };
      if (name === '@/lib/speech') return { speech };
      if (name === '@/lib/server-speech') return { serverSpeech: { configure: () => () => {} } };
      if (name === 'expo-speech-recognition') { imports++; assert.equal(native, true); return { ExpoSpeechRecognitionModule: recognizer }; }
      throw new Error(`Unexpected import ${name}`);
    },
  });
  const view = exports.VoiceCommandsProvider({ children: null });
  effects.forEach(fn => { const cleanup = fn(); if (cleanup) cleanups.push(cleanup); });
  return {
    navigation, starts, spoken, spokenLanguages, statuses, sosCalls, gate, appState, view, imports, preferenceUpdates, preferences, meter, speech,
    flow, flowOptions, messages, events, speaking, announcements, timerDelays,
    // Ends the speech playing now, as if it was said to the end.
    finishSpeech() { const options = speaking.at(-1); speaking.length = 0; options?.onDone?.(); },
    appChange: state => { appState.currentState = state; appListeners.forEach(fn => fn(state)); },
    advance(ms) { now += ms; },
    get stops() { return stops; },
    get speechStops() { return speechStops; },
    get aborts() { return aborts; },
    emit: (name, event) => listeners.get(name)?.(event),
    tick() { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); now += 1000; },
    cleanup() { cleanups.forEach(fn => fn()); },
  };
}
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };

test('explicit repeat and stop-speaking commands work with or without the wake phrase', () => {
  for (const [action, phrases] of [
    ['repeat-answer', ['Repeat that', 'say that again', 'Hey Sora, repeat the last answer please']],
    ['repeat-directions', ['repeat the directions', 'repeat directions', 'Hey Sora, repeat my route please']],
    ['stop-speaking', ['stop speaking', 'Stop talking please', 'Hey Sora, stop audio']],
  ]) {
    for (const phrase of phrases) {
      assert.equal(voiceCommand(phrase), action);
      assert.deepEqual(voiceInput(phrase), { kind: 'command', action });
    }
  }
  for (const phrase of ['stop', 'repeat', 'do not stop speaking', 'How do I repeat that?', 'repeat the directions to McDonalds', 'Hey Sora repeat that tomorrow']) {
    assert.equal(voiceCommand(phrase), null);
  }
});

test('repeat replays the exact last reply and language without sending another question', async () => {
  const app = mount(), questions = [];
  app.view.props.value.registerQuestions(async question => {
    questions.push(question);
    return { answer: 'Une porte est visible.', language: 'fr' };
  });
  await flush(); app.tick();
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('what is in front of me');
  await say('Hey Sora repeat that');
  assert.deepEqual(questions, ['what is in front of me']);
  assert.deepEqual(app.spoken, ['Une porte est visible.', 'Une porte est visible.']);
  assert.deepEqual(app.spokenLanguages, ['fr', 'fr']);
  app.cleanup();
});

test('repeat directions retains the route after a camera answer and app confirmation', async () => {
  const app = mount(), questions = [];
  const route = 'Cafe is approximately 500 m away on foot. Walking directions from Google Maps:\n1. Head north (100 m).\n2. Turn right (400 m).';
  app.view.props.value.registerQuestions(async question => {
    questions.push(question);
    return { answer: questions.length === 1 ? route : 'A chair is visible.', language: 'en' };
  });
  await flush(); app.tick();
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('start trip to the nearest cafe');
  await say('what is in front of me');
  await say('hey sora unmute');
  await say('repeat the directions');
  assert.equal(app.spoken.at(-1), route);
  assert.equal(questions.length, 2);
  assert.equal(app.preferenceUpdates.length, 1);
  app.cleanup();
});

test('missing replay content gives guidance and never becomes a backend question', async () => {
  const app = mount(), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('repeat that');
  assert.match(app.spoken.at(-1), /no answer to repeat/);
  await say('repeat the directions');
  assert.match(app.spoken.at(-1), /no directions to repeat/);
  await say('say that again');
  assert.match(app.spoken.at(-1), /no answer to repeat/);
  assert.equal(questions.length, 0);
  app.cleanup();
});

test('stop speaking silences pending answers without muting, changing the stream, or disabling questions', async () => {
  const app = mount(), controls = [];
  let resolve;
  app.view.props.value.registerStream(async command => { controls.push(command); return 'Unexpected'; });
  app.view.props.value.registerQuestions(() => new Promise(done => { resolve = done; }));
  await flush(); app.tick();
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('describe the scene');
  await say('stop speaking');
  resolve({ answer: 'Delayed answer must stay silent.', language: 'en' }); await flush();
  assert.equal(app.spoken.length, 0);
  assert.equal(await app.speech.repeatLastAnswer(), false);
  assert.equal(app.preferences.handsFreeQuestions, true);
  assert.equal(app.preferences.speak, true);
  assert.deepEqual(controls, []);
  assert.equal(app.preferenceUpdates.length, 0);
  assert.ok(app.speechStops > 0);
  app.view.props.value.registerQuestions(async () => ({ answer: 'A fresh answer.', language: 'en' }));
  await say('what is ahead');
  assert.equal(app.spoken.at(-1), 'A fresh answer.');
  app.cleanup();
});

test('a stop command cancels a repeat still waiting to stop previous audio', async () => {
  const app = mount();
  await flush(); app.tick();
  app.speech.rememberAnswer('An earlier answer.', 'en');
  const stop = app.speech.stop.bind(app.speech);
  let release, stops = 0;
  app.speech.stop = async () => {
    await stop();
    if (++stops === 1) await new Promise(done => { release = done; });
  };
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('repeat that');
  await say('stop speaking');
  release(); await flush();
  assert.equal(app.spoken.length, 0);
  app.cleanup();
});

test('replay works while questions or the stream are paused and still respects mute', async () => {
  const app = mount({ questionsEnabled: false }), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  app.view.props.value.registerStream(async () => 'Unexpected', () => true);
  await flush(); app.tick();
  app.speech.rememberAnswer('The last answer.', 'en');
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('repeat that');
  assert.equal(app.spoken.at(-1), 'The last answer.');
  await say('hey sora mute');
  const count = app.spoken.length;
  await say('say that again');
  assert.equal(app.spoken.length, count);
  assert.ok(app.statuses.some(value => typeof value === 'string' && /Voice is muted/.test(value)));
  assert.equal(questions.length, 0);
  app.cleanup();
});

test('cleanup clears replay history and rejects a reply arriving after logout or unmount', async () => {
  const app = mount();
  let resolve;
  app.view.props.value.registerQuestions(() => new Promise(done => { resolve = done; }));
  await flush(); app.tick();
  app.speech.rememberAnswer('Previous private answer.', 'en');
  app.emit('result', { results: [{ transcript: 'describe the scene' }], isFinal: true });
  app.cleanup();
  resolve({ answer: 'Late private answer.', language: 'en' }); await flush();
  assert.equal(app.spoken.length, 0);
  assert.equal(await app.speech.repeatLastAnswer(), false);
});

test('speaker echoes of playback commands cannot trigger replay or stop speech', async () => {
  const app = mount();
  await flush(); app.tick();
  const release = app.gate.playback('You can say repeat that, repeat the directions, or stop speaking.');
  for (const transcript of ['repeat that', 'repeat the directions', 'stop speaking']) {
    app.emit('result', { results: [{ transcript }], isFinal: true });
  }
  await flush();
  assert.equal(app.spoken.length, 0);
  assert.equal(app.speechStops, 0);
  release(); app.cleanup();
});

test('recognizer restarts after silence and ignores unrelated speech, duplicates, audio playback and background commands', async () => {
  const app = mount();
  await flush(); app.tick();
  assert.equal(app.starts.length, 1);
  assert.equal(app.starts[0].continuous, true);
  assert.equal(app.starts[0].recordingOptions.persist, false);
  const result = text => app.emit('result', { results: [{ transcript: text }], isFinal: true });
  result('start stream'); assert.equal(app.navigation.length, 0);
  result('Hey Sora start stream'); result('Hey Sora start stream');
  assert.equal(app.navigation.length, 1);
  assert.equal(app.navigation[0].pathname, '/camera');
  assert.equal(app.navigation[0].params.mode, 'live');
  app.emit('end'); app.tick(); assert.equal(app.starts.length, 2);
  const release = app.gate.suspend();
  for (let i = 0; i < 5; i++) app.tick();
  result('Hey Sora start stream'); assert.equal(app.navigation.length, 1);
  release(); app.appState.currentState = 'background';
  result('Hey Sora start stream'); assert.equal(app.navigation.length, 1);
  app.cleanup();
  const previous = app.starts.length;
  app.tick(); assert.equal(app.starts.length, previous);
  assert.ok(app.aborts > 0);
});

test('denied permissions do not start recognition or cause retry loops', async () => {
  const app = mount({ granted: false });
  await flush(); app.tick();
  assert.equal(app.starts.length, 0);
  assert.ok(app.statuses.some(value => typeof value === 'string' && /Allow microphone/.test(value)));
  app.emit('end'); app.tick(); assert.equal(app.starts.length, 0);
  app.cleanup();
});

test('unmounting while permissions are pending cannot start a listener later', async () => {
  let resolve;
  const app = mount({ permissionPromise: new Promise(done => { resolve = done; }) });
  app.cleanup(); resolve({ granted: true });
  await flush(); app.tick();
  assert.equal(app.starts.length, 0);
});

test('the selected language drives recognition and spoken feedback', async () => {
  const app = mount({ language: 'fr' });
  await flush(); app.tick();
  assert.equal(app.starts[0].lang, 'fr-FR');
  app.emit('result', { results: [{ transcript: 'décris la scène' }], isFinal: true });
  await flush();
  assert.match(app.spoken.at(-1), /Démarrez d’abord un flux/);
  assert.equal(app.spokenLanguages.at(-1), 'fr-FR');
  app.cleanup();
});

test('Arabic recognition routes a short start command to the live camera', async () => {
  const app = mount({ language: 'ar' });
  await flush(); app.tick();
  assert.equal(app.starts[0].lang, 'ar-SA');
  assert.ok(app.starts[0].contextualStrings.includes('يا سورا ابدأ'));
  app.emit('result', { results: [{ transcript: 'يا صورة، إبدأ' }], isFinal: true });
  assert.equal(app.navigation.length, 1);
  assert.equal(app.navigation[0].pathname, '/camera');
  assert.equal(app.navigation[0].params.mode, 'live');
  app.cleanup();
});

test('Arabic full start command accepts a recognizer spelling of Sora as Sarah', async () => {
  const app = mount({ language: 'ar' });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'يا سارة ابدأ البث' }], isFinal: true });
  assert.equal(app.navigation.length, 1);
  app.cleanup();
});

test('an unmatched Arabic wake command can use a supported stream alternative', async () => {
  const app = mount({ language: 'ar' });
  await flush(); app.tick();
  assert.equal(app.starts[0].maxAlternatives, 5);
  app.emit('result', { results: [{ transcript: 'يا سورا ابدأ البحث' }, { transcript: 'يا سورا ابدأ البث' }], isFinal: true });
  assert.equal(app.navigation.length, 1);
  app.cleanup();
});

test('recognition alternatives cannot replace questions or speaker echoes with stream commands', async () => {
  for (const echo of [false, true]) {
    const app = mount({ language: 'ar' });
    await flush(); app.tick();
    const primary = echo ? 'يا سورا ابدأ البث' : 'ما الذي أمامي';
    if (echo) app.gate.playback(primary);
    app.emit('result', { results: [{ transcript: primary }, { transcript: 'يا سورا ابدأ البث' }], isFinal: true });
    assert.equal(app.navigation.length, 0);
    app.cleanup();
  }
});

test('unmatched commands show the actual transcript for troubleshooting', async () => {
  const app = mount({ language: 'ar' });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'يا سورا ابدأ البحث' }], isFinal: true });
  assert.ok(app.statuses.includes('Unrecognized Sora command: “يا سورا ابدأ البحث”'));
  assert.equal(app.navigation.length, 0);
  app.cleanup();
});

test('old native builds and disabled voice commands leave the app usable', async () => {
  const old = mount({ native: false });
  assert.equal(old.imports, 0);
  assert.match(old.view.props.value.status, /new development build/);
  old.cleanup();
  const disabled = mount({ enabled: false });
  await flush(); disabled.tick(); assert.equal(disabled.starts.length, 0);
  disabled.cleanup();
});


const cameraSource = ts.transpileModule(fs.readFileSync(require.resolve('../src/app/(tabs)/camera.tsx'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
async function voiceStartCamera(granted, { active = false, sessionStatus = 'active', serverSessionStatus, paused = false, question, command, closeError, language = 'en', event, detectionEnabled = true, toggleDetection, detectionError } = {}) {
  const effects = [], requests = [], spoken = [], updates = [], alerts = [], sessionUpdates = [], obstacleStatusUpdates = [];
  const session = { id: 'voice-session', status: sessionStatus, language: 'en', alerts_enabled: detectionEnabled };
  const reply = { answer: 'A chair beside a table.', language: 'en' };
  let voiceQuestion, voiceControl, liveEvent, stateIndex = 0;
  const exports = {};
  const jsx = (type, props) => ({ type, props });
  vm.runInNewContext(cameraSource + '\nexports.captureForTest = Capture;', {
    exports, setTimeout, clearTimeout, Error,
    require(name) {
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === 'react') return {
        useState: initial => { const index = stateIndex++; return [active && index === 0 ? session : active && index === 8 ? true : index === 12 ? paused : initial, value => { updates.push(value); if (index === 0) sessionUpdates.push(value); if (index === 13) obstacleStatusUpdates.push(value); }]; }, useRef: current => ({ current }),
        useCallback: fn => fn, useEffect: fn => effects.push(fn), useSyncExternalStore: (_, snapshot) => snapshot(),
      };
      if (name === 'react-native') return { AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }, StyleSheet: { create: value => value }, Platform: { OS: 'ios' } };
      if (name === '@/providers/tab-bar') return { useFullscreenTabBar() {} };
      if (name === 'expo-camera') return { useCameraPermissions: () => [null, async () => ({ granted })] };
      if (name === 'expo-router') return { useFocusEffect() {}, useLocalSearchParams: () => ({ mode: 'live', voiceStart: '123' }) };
      if (name === '@/providers/voice-commands') return { useHandsFreeQuestions(handler) { voiceQuestion = handler; }, useVoiceStreamControls(handler) { voiceControl = handler; }, useVoiceCommands: () => ({ status: '' }) };
      if (name === '@/providers/auth') return { useAuth: () => ({ api: { async request(...args) { requests.push(args); if (args[0].endsWith('/close') && closeError) throw closeError; if (args[1] === 'PATCH') { if (detectionError) throw detectionError; return { ...session, ...args[2] }; } if (args[0] === '/sessions' && args[1] === 'POST') return session.status === 'active' ? session : { ...session, status: 'active' }; return args[0].endsWith('/questions') ? reply : { ...session, status: serverSessionStatus || session.status }; } } }) };
      if (name === '@/providers/preferences') return { usePreferences: () => ({ colors: {}, preferences: { guidance: false, language } }) };
      if (name === '@/lib/voice-language') return { ...require('../src/lib/voice-language.ts'), voiceLanguage: () => 'en' };
      if (name === '@/lib/speech') return { speech: { async answer(text) { spoken.push(text); }, async stop() {}, async alert(...args) { alerts.push(args); }, getRoutePlayback: () => null, subscribeRoute: () => () => {} } };
      if (name === '@/lib/live') return { connectLive: (_, path, handler) => { liveEvent = handler; return { close() {} }; } };
      if (name === '@/hooks/use-guided-search') return { useGuidedSearch: () => ({ connection() {}, camera() {}, onEvent() {} }) };
      if (name === '@/lib/camera-feedback') return { answerFeedback: () => null };
      if (name === '@/hooks/use-camera-feedback') return { useTaskFeedback() {}, useConnectionFeedback: () => null };
      if (name === '@/lib/question-location') return { questionLocation: async () => ({ latitude: 33.89, longitude: 35.5 }) };
      return {};
    },
  });
  const view = exports.captureForTest();
  const cleanups = effects.map(fn => fn());
  await flush(); await flush();
  // React effects may run again: one voice request must create only one session.
  effects.forEach(fn => fn());
  await flush();
  if (event) for (const item of Array.isArray(event) ? event : [event]) liveEvent?.(item);
  await flush();
  if (typeof toggleDetection === 'boolean') {
    const findSwitch = node => {
      if (!node || typeof node !== 'object') return null;
      if (Array.isArray(node)) return node.map(findSwitch).find(Boolean);
      if (node.props?.accessibilityLabel === 'Detect obstacles') return node;
      return findSwitch(node.props?.children);
    };
    const toggle = findSwitch(view);
    assert.ok(toggle, 'The live camera must expose Detect obstacles');
    assert.equal(toggle.props.value, detectionEnabled);
    toggle.props.onValueChange(toggleDetection);
    await flush(); await flush();
  }
  const askedReply = question ? await voiceQuestion(question) : null;
  let controlReply, controlError;
  try { if (command) controlReply = await voiceControl(command); } catch (error) { controlError = error; }
  cleanups.forEach(fn => { if (typeof fn === 'function') fn(); });
  return { requests, spoken, updates, alerts, sessionUpdates, obstacleStatusUpdates, session, askedReply, controlReply, controlError };
}

test('a voice start requests camera permission and creates exactly one streaming session without taps', async () => {
  const app = await voiceStartCamera(true);
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0][0], '/sessions');
  assert.equal(app.requests[0][1], 'POST');
  assert.equal(app.requests[0][2].consent, true);
  assert.equal(app.requests[0][2].alerts_enabled, true);
  assert.ok(app.updates.includes(app.session));
  assert.ok(app.spoken.includes('Starting your stream.'));
});

test('a camera session uses the selected language for answers', async () => {
  const app = await voiceStartCamera(true, { language: 'ar' });
  assert.equal(app.requests[0][2].language, 'ar');
  assert.ok(app.spoken.includes('جارٍ بدء البث.'));
});

test('denied camera permission is spoken and never creates a streaming session', async () => {
  const app = await voiceStartCamera(false);
  assert.equal(app.requests.length, 0);
  assert.ok(app.spoken.some(text => /Camera access is required/.test(text)));
});


test('all Hey Sora prefixes stay reserved, including future commands', () => {
  for (const phrase of ['Hey Sora zoom in', 'hey sora', 'Hey, Sora: describe the scene', 'HEY SORA turn up the volume']) {
    assert.equal(voiceInput(phrase).kind, 'command');
    assert.equal(voiceInput(phrase).action, null);
  }
  assert.deepEqual(voiceInput('Describe the scene'), { kind: 'question', question: 'Describe the scene' });
  assert.deepEqual(voiceInput('What is in front of me?'), { kind: 'question', question: 'What is in front of me?' });
  assert.equal(voiceInput('  '), null);
});

test('partial questions wait for finalization, then submit once and speak the answer', async () => {
  const app = mount();
  const questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'A chair is in front of you.', language: 'en' }; });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'describe the' }], isFinal: false });
  assert.equal(questions.length, 0);
  app.tick(); assert.equal(app.stops, 1);
  assert.equal(questions.length, 0);
  app.emit('result', { results: [{ transcript: 'describe the scene' }], isFinal: true });
  app.emit('result', { results: [{ transcript: 'describe the scene' }], isFinal: true });
  await flush();
  assert.deepEqual(questions, ['describe the scene']);
  assert.deepEqual(app.spoken, ['A chair is in front of you.']);
  app.cleanup();
});

test('unknown commands never reach the question handler', async () => {
  const app = mount();
  const questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'Hey Sora rotate the screen' }], isFinal: true });
  await flush();
  assert.equal(questions.length, 0);
  assert.equal(app.navigation.length, 0);
  assert.match(app.spoken[0], /not available yet/);
  app.cleanup();
});

test('questions without a session receive spoken startup guidance', async () => {
  const app = mount(); await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'describe the scene' }], isFinal: true });
  await flush();
  assert.match(app.spoken[0], /Start a stream first/);
  app.cleanup();
});

test('only one question runs at a time and replies from a previous screen are discarded', async () => {
  const app = mount();
  let resolve;
  const questions = [];
  const unregister = app.view.props.value.registerQuestions(question => { questions.push(question); return new Promise(done => { resolve = done; }); });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'what is in front of me' }], isFinal: true });
  app.emit('result', { results: [{ transcript: 'describe the scene' }], isFinal: true });
  assert.equal(questions.length, 1);
  unregister(); resolve({ answer: 'An old answer', language: 'en' });
  await flush();
  assert.equal(app.spoken.length, 0);
  app.cleanup();
});

test('question errors are spoken and listening can accept the next question', async () => {
  const app = mount();
  app.view.props.value.registerQuestions(async () => { throw new Error('The server is unavailable. Try again.'); });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'describe the scene' }], isFinal: true });
  await flush();
  assert.match(app.spoken[0], /server is unavailable/);
  app.view.props.value.registerQuestions(async () => ({ answer: 'A table.', language: 'en' }));
  app.emit('result', { results: [{ transcript: 'what is here' }], isFinal: true });
  await flush(); assert.equal(app.spoken[1], 'A table.');
  app.cleanup();
});


test('describe the scene uses the live session question endpoint without navigating away or capturing with a button', async () => {
  const app = await voiceStartCamera(true, { active: true, question: 'describe the scene' });
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0][0], '/sessions/voice-session/questions');
  assert.equal(app.requests[0][1], 'POST');
  assert.equal(app.requests[0][2].question, 'describe the scene');
  assert.equal(app.requests[0][2].scope, 'auto');
  assert.equal(app.requests[0][2].language, 'en');
  assert.equal(app.askedReply.answer, 'A chair beside a table.');
  assert.ok(app.updates.includes('A chair beside a table.'));
});

test('a historical hands-free question uses automatic scope without a manual Memory selection', async () => {
  const app = await voiceStartCamera(true, { active: true, question: 'What was written on the sign five minutes ago?' });
  assert.equal(app.requests[0][2].scope, 'auto');
  assert.equal(app.requests[0][2].question, 'What was written on the sign five minutes ago?');
});


test('a hands-free route question includes the current location for saved destinations', async () => {
  const app = await voiceStartCamera(true, { active: true, question: 'start route home' });
  assert.equal(app.requests[0][0], '/sessions/voice-session/questions');
  assert.deepEqual(app.requests[0][2].location, { latitude: 33.89, longitude: 35.5 });
  assert.equal(app.requests[0][2].question, 'start route home');
});

test('stream controls require a complete Hey Sora command', () => {
  for (const action of ['pause', 'resume', 'stop']) {
    assert.equal(voiceCommand(`Hey Sora ${action} stream`), `${action}-stream`);
    assert.equal(voiceCommand(`HEY SORA, ${action.toUpperCase()} THE STREAM PLEASE!`), `${action}-stream`);
    for (const phrase of [`${action} stream`, `hey sora do not ${action} stream`, `hey sora ${action} stream tomorrow`]) assert.equal(voiceCommand(phrase), null);
  }
});

test('pause, resume and stop dispatch to stream controls and never become questions', async () => {
  const app = mount(), controls = [], questions = [];
  app.view.props.value.registerStream(async command => { controls.push(command); return 'Stream command confirmed.'; });
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  for (const action of ['pause', 'resume', 'stop']) {
    const event = { results: [{ transcript: `hey sora ${action} stream` }], isFinal: true };
    app.emit('result', event); app.emit('result', event);
    await flush();
  }
  assert.deepEqual(controls, ['pause-stream', 'resume-stream', 'stop-stream']);
  assert.equal(questions.length, 0);
  assert.equal(app.navigation.length, 0);
  assert.equal(app.spoken.length, 3);
  app.cleanup();
});

test('stream controls give spoken guidance when no stream is open', async () => {
  const app = mount(); await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'hey sora resume stream' }], isFinal: true });
  await flush(); assert.match(app.spoken[0], /no active stream/);
  app.cleanup();
});

test('obstacle detection voice commands do not pause a live stream', async () => {
  const app = mount(), controls = [], questions = [];
  app.view.props.value.registerStream(async command => { controls.push(command); return 'Obstacle detection is off.'; }, () => false);
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'hey sora turn off obstacle detection' }], isFinal: true });
  await flush();
  assert.deepEqual(controls, ['disable-obstacle-detection']);
  assert.deepEqual(questions, []);
  assert.equal(app.view.props.value.status.includes('paused'), false);
  assert.equal(app.spoken.at(-1), 'Obstacle detection is off.');
  app.cleanup();
});

test('closing a session can unregister its controls and still receive spoken confirmation', async () => {
  const app = mount();
  const unregister = app.view.props.value.registerStream(async () => { unregister(); return 'Stream stopped.'; });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'hey sora stop stream' }], isFinal: true });
  await flush(); assert.equal(app.spoken[0], 'Stream stopped.');
  app.cleanup();
});

test('stream controls survive other screen registrations and restore the previous open session', async () => {
  const app = mount(), controls = [];
  app.view.props.value.registerStream(async command => { controls.push(command); return 'Stream paused.'; });
  const unregister = app.view.props.value.registerStream(async () => 'Other session');
  unregister();
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'hey sora pause stream' }], isFinal: true });
  await flush(); assert.deepEqual(controls, ['pause-stream']);
  app.cleanup();
});

test('camera pause and resume keep the same server session', async () => {
  const paused = await voiceStartCamera(true, { active: true, command: 'pause-stream' });
  assert.equal(paused.requests.length, 0);
  assert.match(paused.controlReply, /Stream paused/);
  const resumed = await voiceStartCamera(true, { active: true, paused: true, command: 'resume-stream' });
  assert.equal(resumed.requests.length, 0);
  assert.match(resumed.controlReply, /Resuming/);
  assert.ok(resumed.updates.includes(false));
});

test('camera stop closes capture without deleting saved moments', async () => {
  const app = await voiceStartCamera(true, { active: true, command: 'stop-stream' });
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0][0], '/sessions/voice-session/close');
  assert.equal(app.requests[0][1], 'POST');
  assert.ok(app.sessionUpdates.includes(null));
  assert.match(app.controlReply, /Stream stopped/);
});

test('failed session closure keeps the camera paused and propagates the error for spoken feedback', async () => {
  const failure = new Error('Server unavailable.');
  const app = await voiceStartCamera(true, { active: true, command: 'stop-stream', closeError: failure });
  assert.equal(app.controlError, failure);
  assert.equal(app.sessionUpdates.includes(null), false);
  assert.ok(app.updates.includes(true));
});


test('listening controls require Hey Sora and allow start/resume aliases', () => {
  assert.equal(voiceCommand('Hey Sora, stop listening please'), 'stop-listening');
  assert.equal(voiceCommand('hey sora start listening'), 'start-listening');
  assert.equal(voiceCommand('hey sora resume listening'), 'start-listening');
  for (const text of ['stop listening', 'hey sora do not stop listening', 'hey sora stop listening tomorrow']) assert.equal(voiceCommand(text), null);
});

test('stop listening ignores conversation silently, retains app commands, and start listening restores questions', async () => {
  const app = mount(), questions = [], controls = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'A chair.', language: 'en' }; });
  app.view.props.value.registerStream(async command => { controls.push(command); return 'Command confirmed.'; });
  await flush(); app.tick();
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('hey sora stop listening');
  assert.equal(app.preferences.handsFreeQuestions, false);
  const confirmations = app.spoken.length;
  await say('describe the scene'); await say('how was your day');
  assert.equal(questions.length, 0); assert.equal(app.spoken.length, confirmations);
  await say('hey sora resume stream');
  assert.deepEqual(controls, ['resume-stream']);
  await say('what is around me'); assert.equal(questions.length, 0);
  await say('hey sora start listening');
  assert.equal(app.preferences.handsFreeQuestions, true);
  await say('what is ahead'); assert.deepEqual(questions, ['what is ahead']);
  app.cleanup();
});

test('a paused stream ignores ordinary speech without errors, while Hey Sora resume restores questions', async () => {
  const app = mount(), questions = [];
  let paused = true;
  app.view.props.value.registerStream(async command => { paused = command !== 'resume-stream'; return 'Stream resumed.'; }, () => paused);
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'A table.', language: 'en' }; });
  await flush(); app.tick();
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('describe the scene'); await say('hello friend');
  assert.equal(questions.length, 0); assert.equal(app.spoken.length, 0);
  await say('hey sora resume stream');
  await say('what is here'); assert.deepEqual(questions, ['what is here']);
  app.cleanup();
});

test('manual pause updates block speech across screens and start listening does not override a paused stream', async () => {
  const app = mount(), questions = [];
  let paused = false;
  app.view.props.value.registerStream(async () => 'Confirmed.', () => paused);
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Answer', language: 'en' }; });
  await flush(); app.tick();
  paused = true; app.view.props.value.refreshStreamState();
  app.emit('result', { results: [{ transcript: 'hey sora start listening' }], isFinal: true }); await flush();
  assert.match(app.spoken[0], /Resume your stream/);
  app.emit('result', { results: [{ transcript: 'describe the scene' }], isFinal: true }); await flush();
  assert.equal(questions.length, 0); assert.equal(app.spoken.length, 1);
  app.cleanup();
});

test('stop listening cancels pending spoken replies and re-enabling can ask immediately', async () => {
  const app = mount();
  let resolve;
  app.view.props.value.registerQuestions(() => new Promise(done => { resolve = done; }));
  await flush(); app.tick();
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('what is nearby');
  await say('hey sora stop listening');
  await say('hey sora start listening');
  resolve({ answer: 'Old answer that should stay silent.', language: 'en' }); await flush();
  assert.ok(!app.spoken.includes('Old answer that should stay silent.'));
  app.view.props.value.registerQuestions(async () => ({ answer: 'Fresh answer.', language: 'en' }));
  await say('what is new');
  assert.equal(app.spoken.at(-1), 'Fresh answer.');
  app.cleanup();
});

test('saved commands-only preference ignores questions immediately after launch and permits Hey Sora commands', async () => {
  const app = mount({ questionsEnabled: false }), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'describe the scene' }], isFinal: true }); await flush();
  assert.equal(questions.length, 0); assert.equal(app.spoken.length, 0);
  app.emit('result', { results: [{ transcript: 'hey sora start stream' }], isFinal: true }); await flush();
  assert.equal(app.navigation.length, 1);
  app.cleanup();
});


test('answer playback keeps the microphone available, ignores echoes, and preserves exclusive recording', () => {
  const gate = new VoiceAudioGate();
  const release = gate.playback('There is a blue chair near the table.');
  assert.equal(gate.paused, false);
  assert.equal(gate.playing, true);
  assert.equal(gate.userTranscript('a blue chair'), '');
  assert.equal(gate.userTranscript('What is beside it?'), 'What is beside it?');
  assert.equal(gate.userTranscript('blue chair near the table hey sora pause stream'), 'hey sora pause stream');
  const recorded = gate.suspend();
  assert.equal(gate.paused, true);
  release();
  assert.equal(gate.playing, false);
  assert.equal(gate.paused, true);
  recorded(); assert.equal(gate.paused, false);
});

test('speaking interrupts an answer on a partial result while the complete question is still accepted', async () => {
  const app = mount(), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Beside the window.', language: 'en' }; });
  await flush(); app.tick();
  const release = app.gate.playback('There is a blue chair near the table.');
  assert.equal(app.starts[0].iosVoiceProcessingEnabled, true);
  assert.equal(app.starts[0].iosCategory.mode, 'voiceChat');
  const aborts = app.aborts;
  app.emit('result', { results: [{ transcript: 'What is beside' }], isFinal: false });
  await flush();
  assert.equal(app.speechStops, 1);
  assert.equal(app.aborts, aborts, 'interrupting speech must keep the current recognition session');
  assert.equal(questions.length, 0);
  release();
  app.emit('result', { results: [{ transcript: 'What is beside the chair?' }], isFinal: true });
  await flush();
  assert.deepEqual(questions, ['What is beside the chair?']);
  assert.equal(app.spoken.at(-1), 'Beside the window.');
  app.cleanup();
});

test('speaker echoes do not interrupt or execute commands, including delayed final results', async () => {
  const app = mount(), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  const release = app.gate.playback('Say Hey Sora stop listening to chat freely.');
  for (const final of [false, true]) app.emit('result', { results: [{ transcript: 'Hey Sora stop listening' }], isFinal: final });
  assert.equal(app.speechStops, 0);
  assert.equal(app.preferenceUpdates.length, 0);
  release();
  app.emit('result', { results: [{ transcript: 'Hey Sora stop listening' }], isFinal: true });
  assert.equal(app.speechStops, 0);
  assert.equal(app.preferenceUpdates.length, 0);
  assert.equal(questions.length, 0);
  app.cleanup();
});

test('ordinary speech can interrupt in commands-only mode without submitting a question', async () => {
  const app = mount({ questionsEnabled: false }), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  const release = app.gate.playback('I will only respond to Hey Sora commands.');
  app.emit('result', { results: [{ transcript: 'Hello how are you' }], isFinal: false });
  await flush(); assert.equal(app.speechStops, 1);
  release();
  app.emit('result', { results: [{ transcript: 'Hello how are you' }], isFinal: true });
  await flush(); assert.equal(questions.length, 0);
  app.cleanup();
});


test('an interrupted speaker prefix is removed from the final command even after its echo tail expires', async t => {
  const app = mount(), controls = [], questions = [];
  app.view.props.value.registerStream(async command => { controls.push(command); return 'Stream paused.'; });
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  const release = app.gate.playback('There is a blue chair near the table.');
  app.emit('result', { results: [{ transcript: 'a blue chair hey sora pause' }], isFinal: false });
  await flush(); release();
  const later = Date.now() + 2000;
  t.mock.method(Date, 'now', () => later);
  app.emit('result', { results: [{ transcript: 'a blue chair hey sora pause stream' }], isFinal: true });
  await flush();
  assert.deepEqual(controls, ['pause-stream']);
  assert.equal(questions.length, 0);
  app.cleanup();
});


test('a new Hey Sora command keeps its wake words when the answer also mentions Hey Sora', () => {
  const gate = new VoiceAudioGate();
  const release = gate.playback('I will only respond to Hey Sora commands.');
  assert.equal(gate.userTranscript('Hey Sora pause stream'), 'Hey Sora pause stream');
  release();
});


test('native voice levels feed the waveform and reset on silence, end and cleanup', async () => {
  const app = mount(); await flush(); app.tick();
  assert.equal(app.starts[0].volumeChangeEventOptions.enabled, true);
  assert.equal(app.starts[0].volumeChangeEventOptions.intervalMillis, 80);
  app.emit('start');
  app.emit('volumechange', { value: 7 });
  assert.equal(app.meter.getSnapshot().listening, true);
  assert.ok(app.meter.getSnapshot().level > 0.5);
  app.tick(); assert.equal(app.meter.getSnapshot().level, 0);
  app.emit('volumechange', { value: 9 });
  app.emit('end');
  assert.deepEqual(app.meter.getSnapshot(), { listening: false, level: 0 });
  app.emit('start'); app.emit('volumechange', { value: 8 });
  app.cleanup(); assert.deepEqual(app.meter.getSnapshot(), { listening: false, level: 0 });
});

test('background microphone events cannot animate the voice waveform', async () => {
  const app = mount(); await flush(); app.tick();
  app.emit('start'); app.appState.currentState = 'background';
  app.emit('volumechange', { value: 10 });
  assert.equal(app.meter.getSnapshot().level, 0);
  app.cleanup();
});


test('mute and unmute require a complete Hey Sora command', () => {
  for (const text of ['Hey Sora mute', 'Hey Sora, mute your voice please']) assert.equal(voiceCommand(text), 'mute');
  assert.equal(voiceCommand('Hey Sora unmute'), 'unmute');
  for (const text of ['mute', 'unmute', 'hey sora do not mute', 'hey sora mute tomorrow']) assert.equal(voiceCommand(text), null);
});

test('muting persists the voice preference while recognition and questions stay active', async () => {
  const app = mount(), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'A chair.', language: 'en' }; });
  await flush(); app.tick();
  const say = async transcript => { app.emit('result', { results: [{ transcript }], isFinal: true }); await flush(); };
  await say('Hey Sora mute');
  assert.equal(app.preferences.speak, false);
  assert.equal(app.preferences.handsFreeQuestions, true);
  assert.ok(app.speechStops > 0);
  await say('What is in front of me');
  assert.deepEqual(questions, ['What is in front of me']);
  assert.equal(app.spoken.length, 0);
  await say('Hey Sora unmute');
  assert.equal(app.preferences.speak, true);
  assert.equal(app.spoken.at(-1), 'Voice unmuted.');
  await say('Describe the scene');
  assert.equal(app.spoken.at(-1), 'A chair.');
  app.cleanup();
});

test('SOS sharing accepts only an explicit location-to-contact instruction', () => {
  for (const text of ['Send my location to my SOS contact', 'Hey Sora, share my location with my emergency contact', 'send location to s o s contact please', 'SOS', 'send SOS', 'send SOS contact', 'Hey Sora SOS', 'S.O.S.', 'send an SOS to my contact please']) {
    assert.deepEqual(voiceInput(text), { kind: 'command', action: 'send-sos-location' });
  }
  for (const text of ['do not send my location to my SOS contact', 'what happens if I send my location to my SOS contact', 'send my location', 'what is SOS', 'do not send SOS', 'SOS tomorrow']) {
    assert.equal(voiceInput(text)?.kind, 'question');
  }
});

test('SOS voice command works without a camera session and suppresses duplicate recognition', async () => {
  const app = mount({ questionsEnabled: false });
  await flush(); app.tick();
  const event = { results: [{ transcript: 'send my location to my sos contact' }], isFinal: true };
  app.emit('result', event); app.emit('result', event);
  await flush();
  assert.equal(app.sosCalls.length, 1);
  assert.ok(app.spoken.includes('Your location email was submitted to your SOS contact.'));
  assert.equal(app.navigation.length, 0);
  app.cleanup();
});

test('route playback phrases are local commands with or without the wake word', () => {
  for (const [action, phrases] of [
    ['next-step', ['next step', 'Hey Sora next step please', 'Étape suivante', 'الخطوة التالية']],
    ['previous-step', ['previous step', 'Hey Sora previous step', 'Étape précédente', 'الخطوة السابقة']],
    ['show-full-route', ['show full route', 'show the full route please', 'Hey Sora show full route', 'Affiche l’itinéraire complet', 'اعرض المسار كاملاً']],
  ]) {
    for (const phrase of phrases) {
      assert.equal(voiceCommand(phrase), action, phrase);
      assert.deepEqual(voiceInput(phrase), { kind: 'command', action });
    }
  }
  for (const phrase of ['What is the next step to the cafe?', 'show full route to the library', 'do not go to the previous step']) {
    assert.equal(voiceInput(phrase).kind, 'question');
  }
});


test('live camera announces fresh obstacle alerts and ignores stale or non-alert results', async () => {
  const alert = { type: 'alert', id: 'obstacle', message: 'A chair blocks the passage.', language: 'en', expires_at: new Date(Date.now() + 5000).toISOString() };
  const fresh = await voiceStartCamera(true, { active: true, event: alert });
  assert.equal(fresh.alerts.length, 1);
  assert.equal(fresh.alerts[0][1], alert.message);
  for (const event of [{ ...alert, expires_at: new Date(Date.now() - 1000).toISOString() }, { ...alert, type: 'observation' }]) {
    const ignored = await voiceStartCamera(true, { active: true, event });
    assert.equal(ignored.alerts.length, 0);
  }
});

test('live camera shows cloud degradation and clears it on provider recovery', async () => {
  const app = await voiceStartCamera(true, { active: true, event: [
    { type: 'obstacle_error', code: 'gemini_unavailable' },
    { type: 'obstacle_status', code: null },
  ] });
  assert.deepEqual(app.obstacleStatusUpdates, ['gemini_unavailable', null]);
  assert.equal(app.alerts.length, 0);
});


test('remembered target notifications preserve their custom speech flag', async () => {
  const event = { type: 'alert', id: 'watch-stop', label: 'remembered_detection', message: 'Detected: a stop sign.', language: 'en', expires_at: new Date(Date.now() + 5000).toISOString() };
  const app = await voiceStartCamera(true, { active: true, event });
  assert.equal(app.alerts.length, 1);
  assert.equal(app.alerts[0][4], true);
});


test('camera detection toggle persists both on and off to the backend session', async () => {
  for (const enabled of [false, true]) {
    const app = await voiceStartCamera(true, { active: true, detectionEnabled: !enabled, toggleDetection: enabled });
    const patch = app.requests.find(request => request[1] === 'PATCH');
    assert.equal(patch[0], '/sessions/voice-session');
    assert.equal(patch[2].alerts_enabled, enabled);
    assert.ok(app.sessionUpdates.some(session => session?.alerts_enabled === enabled));
  }
});

test('voice detection commands update the active session without stopping the stream', async () => {
  for (const [command, initiallyEnabled, expected] of [
    ['disable-obstacle-detection', true, false],
    ['enable-obstacle-detection', false, true],
  ]) {
    const app = await voiceStartCamera(true, { active: true, detectionEnabled: initiallyEnabled, command });
    const patch = app.requests.find(request => request[1] === 'PATCH');
    assert.equal(patch[0], '/sessions/voice-session');
    assert.equal(patch[2].alerts_enabled, expected);
    assert.ok(app.sessionUpdates.some(session => session?.alerts_enabled === expected));
    assert.match(app.controlReply, /Obstacle detection is (on|off)/);
    assert.equal(app.requests.some(request => request[0].endsWith('/close')), false);
  }
});

test('failed detection updates leave the session state unchanged and show the error', async () => {
  const app = await voiceStartCamera(true, { active: true, detectionEnabled: true, toggleDetection: false, detectionError: new Error('Detection update failed') });
  assert.equal(app.sessionUpdates.length, 0);
  assert.ok(app.updates.includes('Detection update failed'));
});

test('detection off ignores late automatic alerts on mobile', async () => {
  const event = { type: 'alert', id: 'late-watch', label: 'remembered_detection', message: 'Detected: a laptop.', language: 'en', expires_at: new Date(Date.now() + 5000).toISOString() };
  const app = await voiceStartCamera(true, { active: true, detectionEnabled: false, event });
  assert.equal(app.alerts.length, 0);
});

const spokenRouteIntro = 'Burger King - Baabda is approximately 8.8 km away on foot. Walking directions from Google Maps: 1. Head south on Bmekkine (127 m).';

test('route distance and instruction echoes match spoken numbers and expanded metric units', () => {
  const gate = new VoiceAudioGate();
  gate.playback(spokenRouteIntro);
  for (const text of [
    'Burger King Baabda is approximately eight point eight kilometers away on foot',
    'approximately eight point eight kilometres',
    'eight point eight kilometers away',
    'Burger King Baabda is approximately eight point',
    'Burger King Baabda is approximately eight',
    'one head south on Bmekkine one hundred and twenty seven meters',
    'Head south on Bmekkine 127 metres',
  ]) assert.equal(gate.userTranscript(text), '', text);
  assert.equal(gate.userTranscript('What is the next turn?'), 'What is the next turn?');
  assert.equal(gate.userTranscript('next step'), 'next step');
  assert.equal(gate.userTranscript('show full route'), 'show full route');
  assert.equal(gate.userTranscript('Is Burger King eight kilometers away?'), 'Is Burger King eight kilometers away?');
  assert.equal(gate.userTranscript('eight point eight kilometers away next step'), 'next step');
});

test('distance echoes cannot cut route playback off after the destination summary', async () => {
  const app = mount(), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await flush(); app.tick();
  const release = app.gate.playback(spokenRouteIntro);
  for (const isFinal of [false, true]) {
    app.emit('result', { results: [{ transcript: 'Burger King Baabda is approximately eight point eight kilometers away on foot' }], isFinal });
  }
  await flush();
  assert.equal(app.speechStops, 0);
  assert.equal(questions.length, 0);
  release(); app.cleanup();
});


test('wake-prefixed alert requests reach backend memory instead of becoming unsupported app commands', async () => {
  for (const phrase of ['Hey Sora, alert me when you detect a laptop', 'Hey Sora notify me if you see a car', 'يا سورا نبهني عندما ترى سيارة', 'Hé Sora préviens-moi quand tu vois un panneau stop']) {
    assert.deepEqual(voiceInput(phrase), { kind: 'question', question: phrase });
  }
  assert.deepEqual(voiceInput('Hey Sora, do something unknown'), { kind: 'command', action: null });
  const app = mount(), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: "I'll alert you once when I detect a laptop.", language: 'en' }; });
  await flush(); app.tick();
  app.emit('result', { results: [{ transcript: 'Hey Sora alert me when you detect a laptop' }], isFinal: true });
  await flush();
  assert.deepEqual(questions, ['Hey Sora alert me when you detect a laptop']);
  assert.ok(app.spoken.some(answer => answer.includes("I'll alert you once")));
  app.cleanup();
});


test('voice start replaces an ended camera session', async () => {
  const app = await voiceStartCamera(true, { active: true, sessionStatus: 'closed' });
  assert.equal(app.requests.filter(request => request[0] === '/sessions' && request[1] === 'POST').length, 1);
  assert.ok(app.sessionUpdates.some(session => session?.status === 'active'));
  assert.equal(app.spoken.some(text => /already running/i.test(text)), false);
});

test('remote closure releases active and paused cameras and ignores late alerts', async () => {
  for (const paused of [false, true]) {
    const app = await voiceStartCamera(true, { active: true, paused, event: [
      { type: 'session_updated', session: { id: 'voice-session', status: 'closed' } },
      { type: 'alert', id: 'late', message: 'Late alert', expires_at: new Date(Date.now() + 5000).toISOString() },
    ] });
    assert.ok(app.sessionUpdates.includes(null));
    assert.equal(app.alerts.length, 0);
    assert.equal(app.requests.some(request => request[1] === 'POST'), false);
  }
});

test('reconnection checks for closure missed while disconnected', async () => {
  const app = await voiceStartCamera(true, { active: true, serverSessionStatus: 'closed', event: { type: 'ready' } });
  assert.ok(app.requests.some(request => request[0] === '/sessions/voice-session'));
  assert.ok(app.sessionUpdates.includes(null));
});

for (const [language, question] of [['ar', 'ما الذي أمامي؟'], ['fr', 'Que vois-tu devant moi ?']]) {
  test(`an existing English camera session sends questions in selected ${language} and updates alert language`, async () => {
    const app = await voiceStartCamera(true, { active: true, language, question });
    const request = app.requests.find(([path]) => path.endsWith('/questions'));
    assert.equal(request[2].language, language);
    assert.equal(request[2].question, question);
    const update = app.requests.find(([path, method, body]) => method === 'PATCH' && body.language === language);
    assert.ok(update, 'The session language must follow Settings for automatic alerts');
  });
}

for (const detectionEnabled of [true, false]) {
  test(`OCR stop alerts use server speech with obstacle detection ${detectionEnabled ? 'on' : 'off'}`, async () => {
    const event = { type: 'alert', id: 'stop-text', label: 'ocr_stop_sign', message: 'A stop sign is visible.', language: 'en', expires_at: new Date(Date.now() + 5000).toISOString() };
    const app = await voiceStartCamera(true, { active: true, detectionEnabled, event });
    assert.equal(app.alerts.length, 1);
    assert.equal(app.alerts[0][1], event.message);
    assert.equal(app.alerts[0][4], true);
  });
}

test('paused streams do not speak OCR stop alerts', async () => {
  const event = { type: 'alert', id: 'stop-paused', label: 'ocr_stop_sign', message: 'A stop sign is visible.', expires_at: new Date(Date.now() + 5000).toISOString() };
  const app = await voiceStartCamera(true, { active: true, paused: true, detectionEnabled: false, event });
  assert.equal(app.alerts.length, 0);
});

const sam = { id: 'contact-sam', user_id: 'user-sam', display_name: 'Sam Haddad', nickname: '', email: 'sam@example.com', status: 'accepted', incoming: false, unread: 1 };
const note = { id: 'message-1', contact_id: sam.id, sender_id: sam.user_id, sender_name: 'Sam Haddad', text: 'I will be home at seven tonight', language: 'en', has_audio: false, outgoing: false, created_at: '2026-11-30T10:00:00Z', heard_at: null, replied_at: null };
async function listening(options) {
  const app = mount(options);
  await flush(); app.tick(); app.emit('start');
  return app;
}
const final = (app, transcript, alternatives = []) => app.emit('result', { results: [{ transcript }, ...alternatives.map(value => ({ transcript: value }))], isFinal: true });
const partial = (app, transcript) => app.emit('result', { results: [{ transcript }], isFinal: false });
async function announce(app) {
  app.messages.inbox = { requests: [], contacts: [sam], messages: [note] };
  app.flow.offer(app.messages.inbox); await flush();
  assert.equal(app.spoken.at(-1), 'You have a message from Sam Haddad. Do you want to hear it?');
  app.finishSpeech(); await flush();
}
async function countdown(app) {
  for (let i = 0; i < 5; i++) {
    app.finishSpeech();
    app.messages.waits.filter(wait => wait.ms === 1000).forEach(wait => wait.resolve());
    await flush(); await flush();
  }
}

test('a yes to a message announcement reaches the flow before questions and commands', async () => {
  const app = await listening(), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await announce(app);
  final(app, 'yes'); await flush();
  assert.equal(app.spoken.at(-1), note.text);
  assert.deepEqual(app.messages.sayOptions.at(-1), { private: true });
  assert.deepEqual(questions, []);
  app.cleanup();
});

test('a wake-prefixed message request starts a message without the camera, questions or a stream command', async () => {
  const app = await listening({ questionsEnabled: false });
  app.view.props.value.registerStream(async () => 'Unexpected', () => true);
  app.messages.inbox = { requests: [], contacts: [sam], messages: [] };
  app.flow.offer(app.messages.inbox);
  final(app, 'Hey Sora, send a message to Sam', ['Hey Sora start stream']); await flush(); await flush();
  assert.equal(app.navigation.length, 0);
  assert.equal(app.messages.inboxCalls, 1);
  assert.equal(app.spoken.at(-1), 'OK. Speak your message for Sam Haddad after the countdown.');
  assert.equal(app.spoken.some(text => /not available/.test(text)), false);
  app.cleanup();
});

test('a partial answer keeps the message question waiting', async () => {
  const app = await listening();
  await announce(app);
  const timers = () => app.messages.waits.filter(wait => wait.ms === 8000).length;
  assert.equal(timers(), 1);
  partial(app, 'ye');
  assert.equal(timers(), 2);
  app.cleanup();
});

test('stop speaking ends a reading and holds new announcements for about 30 seconds', async () => {
  const app = await listening();
  await announce(app);
  final(app, 'yes'); await flush();
  const stops = app.speechStops;
  final(app, 'stop speaking'); await flush();
  assert.equal(app.flow.active, false);
  assert.ok(app.speechStops > stops);
  app.advance(5000);
  assert.equal(app.flowOptions.canSpeak(), false);
  app.advance(26000);
  assert.equal(app.flowOptions.canSpeak(), true);
  app.cleanup();
});

test('messages wait for the recognizer, other speech, recording, the user, questions and mute', async () => {
  const app = mount();
  let resolve;
  app.view.props.value.registerQuestions(() => new Promise(done => { resolve = done; }));
  await flush(); app.tick();
  const can = () => app.flowOptions.canSpeak();
  assert.equal(can(), false, 'the recognizer is not listening yet');
  app.emit('start');
  assert.equal(can(), true);
  const playback = app.gate.playback('An answer.');
  assert.equal(can(), false, 'other speech');
  playback();
  assert.equal(can(), false, 'right after other speech');
  app.advance(2000);
  assert.equal(can(), true);
  const recording = app.gate.suspend();
  assert.equal(can(), false, 'a question recording');
  recording(); app.advance(2000);
  partial(app, 'what is');
  assert.equal(can(), false, 'the user is speaking');
  final(app, 'what is ahead'); await flush();
  app.advance(2000);
  assert.equal(can(), false, 'a question is in flight');
  resolve({ answer: 'A door.', language: 'en' }); await flush();
  assert.equal(can(), true);
  await app.speech.setMuted(true);
  assert.equal(can(), false, 'muted');
  app.cleanup();
});

test('a safety warning holds message announcements until it ends', async () => {
  const app = await listening();
  void app.speech.alert('car', 'Car ahead.', 'en', new Date(Date.now() + 60000).toISOString()); await flush();
  app.messages.inbox = { requests: [], contacts: [sam], messages: [note] };
  app.flow.offer(app.messages.inbox); await flush();
  assert.equal(app.spoken.at(-1), 'Car ahead.');
  app.finishSpeech(); await flush();
  app.flow.offer(app.messages.inbox); await flush();
  assert.equal(app.spoken.at(-1), 'You have a message from Sam Haddad. Do you want to hear it?');
  app.cleanup();
});

test('leaving the app ends the message conversation', async () => {
  const app = await listening();
  await announce(app);
  assert.equal(app.flow.active, true);
  app.appChange('background');
  assert.equal(app.flow.active, false);
  app.cleanup();
});

test('signing out stops speech, then drops the message conversation', async () => {
  const app = await listening();
  await announce(app);
  app.cleanup();
  assert.deepEqual(app.events.slice(-2), ['speech-stop', 'reset']);
  assert.equal(app.flow.active, false);
});

test('an echo of the message being read does not cut it off, while the user still can', async () => {
  const app = await listening();
  await announce(app);
  final(app, 'yes'); await flush();
  const release = app.gate.playback('Unrelated playback.');
  const stops = app.speechStops;
  partial(app, 'be home at seven tonight'); await flush();
  assert.equal(app.speechStops, stops);
  partial(app, 'what time is it'); await flush();
  assert.ok(app.speechStops > stops);
  release(); app.cleanup();
});

test('contact names and message phrases help the recognizer', async () => {
  const app = await listening();
  app.flow.names = ['Sammy', 'Sam Haddad'];
  app.emit('end'); app.tick();
  const strings = app.starts.at(-1).contextualStrings;
  for (const phrase of ['Sammy', 'Sam Haddad', 'Send a message to', 'Read my messages', 'Lis mes messages', 'اقرأ رسائلي', 'Hey Sora']) assert.ok(strings.includes(phrase), phrase);
  app.cleanup();
});

test('handing the microphone to the reply recorder does not cancel the recording', async () => {
  const app = await listening();
  app.messages.inbox = { requests: [], contacts: [sam], messages: [] };
  app.flow.offer(app.messages.inbox);
  final(app, 'send a message to Sam'); await flush(); await flush();
  await countdown(app);
  assert.equal(app.messages.records.length, 1);
  const release = app.gate.suspend();
  assert.equal(app.messages.records[0].signal.aborted, false);
  assert.equal(app.flow.active, true);
  release();
  app.appChange('background');
  assert.equal(app.messages.records[0].signal.aborted, true);
  app.cleanup();
});

test('a message announcement never replaces an answer that is still preparing its voice', async () => {
  const app = await listening();
  let stopped;
  app.speech.driver.stop = () => new Promise(resolve => { stopped = resolve; });
  const answering = app.speech.answer('Turn left at the corner.', 'en');
  app.messages.inbox = { requests: [], contacts: [sam], messages: [note] };
  app.flow.offer(app.messages.inbox); await flush();
  assert.equal(app.flowOptions.canSpeak(), false);
  assert.deepEqual(app.messages.sayOptions, []);
  stopped(); await answering;
  assert.equal(app.spoken.at(-1), 'Turn left at the corner.');
  app.speech.driver.stop = async () => {};
  app.flow.offer(app.messages.inbox); await flush();
  assert.equal(app.spoken.at(-1), 'You have a message from Sam Haddad. Do you want to hear it?');
  app.cleanup();
});

async function composing(app) {
  app.messages.inbox = { requests: [], contacts: [sam], messages: [] };
  app.flow.offer(app.messages.inbox);
  final(app, 'send a message to Sam'); await flush(); await flush();
  assert.equal(app.flow.replying, 'record');
}

function watchInbox() {
  const row = { id: 'watch-result', target: 'door', language: 'en', code: 'condition',
    message: 'The door appeared open.', observed_at: '2026-11-30T08:00:00Z', created_at: '2026-11-30T08:00:01Z' };
  const calls = [], heard = [];
  return {
    baseUrl: 'https://test.sora.example', tokens: { user: { id: 'watch-owner' } }, rows: [],
    calls, heard, row,
    async request(path, method, body) {
      calls.push([path, method, body]);
      if (path.endsWith('/notices')) return this.rows;
      if (path.endsWith('/heard')) { heard.push(path); return; }
      return { answer: 'Registered watches: the door.' };
    },
  };
}

test('wake-prefixed visual watch requests route to the assistant in three languages', () => {
  for (const phrase of [
    'Hey Sora, tell me whenever the door opens',
    'Hé Sora, lis le panneau toutes les cinq minutes',
    'يا سورا خبرني لما الباب بيفتح',
    'Hey Sora, stop all watches',
  ]) assert.deepEqual(voiceInput(phrase), { kind: 'question', question: phrase });
  assert.equal(isWatchManagement('Hey Sora did you say stop all watches'), false);
  assert.equal(isWatchManagement('Hey Sora yes'), false);
});

test('only explicit guided commands are routed in English, French and Lebanese Arabic', () => {
  for (const [phrase, action] of [
    ['Hey Sora, help me find my laptop', 'start'],
    ['Hé Sora, aide-moi à trouver mon ordi', 'start'],
    ['يا سورا، ساعدني لاقي القنينة', 'start'],
    ['Continue searching', 'control'],
    ['Arrête de chercher', 'control'],
    ['اختار يلي بالنص', 'control'],
    ['شو عم تفتش عليه؟', 'status'],
  ]) {
    assert.equal(guidedSearchAction(phrase), action, phrase);
    assert.deepEqual(voiceInput(phrase), { kind: 'question', question: phrase });
  }
  for (const phrase of ['Where is my laptop?', 'Alert me when you see a laptop', 'Tell me when the laptop screen turns on',
    'Help me find the laptop I saw yesterday', 'Aide-moi à trouver le sac vu hier', 'ساعدني لاقي اللابتوب اللي شفته امبارح',
    'Guide me to the nearest hospital', 'Guide me to Starbucks', 'Help me find the laptop at 2:30 PM',
    'Start route to the nearest park', 'yes']) {
    assert.equal(guidedSearchAction(phrase), null, phrase);
  }
});

const cueTime = ms => new Date(ms).toISOString();
function searchCue(revision, message, status = 'visible', at = 11000, life = 20000) {
  return {
    id: 'search', revision, message, status, observed_at: cueTime(at), updated_at: cueTime(at),
    evidence_until: cueTime(at + life), expires_at: cueTime(at + 120000), language: 'en',
  };
}

test('automatic position speech uses a reusable short phrase and still expires with evidence', () => {
  const { GuidedDelivery } = require('../src/lib/guided-search.ts');
  const delivery = new GuidedDelivery();
  const cue = { ...searchCue(2, 'A match for my blue book is visible on the right.', 'visible', 11000, 1000),
    horizontal: 'right', vertical: 'middle' };
  delivery.offer(cue);
  const speech = delivery.take(11200, true, true);
  assert.equal(speech.message, 'On the right.');
  assert.equal(delivery.take(13000, true, true), null);
  assert.equal(speech.isCurrent(13000), false);
});

test('guided cues deduplicate revisions, respect vibration, and invalidate speech before playback', async () => {
  const { GuidedDelivery } = require('../src/lib/guided-search.ts');
  const delivery = new GuidedDelivery();
  const right = searchCue(2, 'Laptop on the right.');
  delivery.offer(right);
  const original = delivery.take(11000, true, false);
  assert.equal(original.haptic, null);
  for (let i = 0; i < 20; i++) {
    delivery.offer(right);
    assert.equal(delivery.take(12000 + i * 300, true, true), null);
  }
  delivery.offer(searchCue(3, 'Laptop centered.', 'centered', 15000));
  assert.equal(original.isCurrent(15000), false);
  const center = delivery.take(15000, false, true);
  assert.equal(center.haptic, 'centered');
  assert.equal(center.message, null);
  assert.equal(center.isCurrent(35000), false);
  delivery.offer(null);
  assert.equal(center.isCurrent(16000), false);
});

test('speech skips a guided cue superseded while the previous audio is stopping', async () => {
  let release;
  const spoken = [];
  const speech = new SpeechController({
    stop: () => new Promise(resolve => { release = resolve; }),
    speak: text => spoken.push(text),
  });
  let fresh = true;
  const result = speech.say('Target on the right.', 'en', { stillRelevant: () => fresh });
  fresh = false;
  release();
  assert.equal(await result, false);
  assert.deepEqual(spoken, []);
});

test('explicit searches bypass snapshot routing and respect the focused live camera', async () => {
  const app = await listening({ watchApi: watchInbox(), questionsEnabled: false });
  const context = app.view.props.value;
  const commands = [];
  const unregister = context.registerSearch(async phrase => {
    commands.push(phrase);
    return { search: null, message: 'Searching for the laptop.', language: 'en' };
  });
  final(app, 'Hey Sora help me find the laptop'); await flush();
  assert.deepEqual(commands, ['Hey Sora help me find the laptop']);
  app.finishSpeech();
  unregister();
  final(app, 'Stop searching'); await flush();
  assert.match(app.spoken.at(-1), /Start a live camera session/);
  app.cleanup();
});

test('guided search discards outdated positions while speech is busy and yields to obstacle alerts', async () => {
  const app = await listening({ watchApi: watchInbox(), vibration: true });
  const context = app.view.props.value;
  app.speech.rememberAnswer('An ordinary scene answer.', 'en');
  const release = app.gate.playback('An ordinary scene answer.');
  context.offerSearch(searchCue(2, 'Laptop on the right.'));
  app.tick(); await flush();
  assert.deepEqual(app.spoken, []);
  context.offerSearch(searchCue(3, 'Laptop on the left.', 'visible', 12000));
  app.tick(); await flush();
  release(); app.advance(1600); app.tick(); await flush();
  assert.deepEqual(app.spoken, ['Laptop on the left.']);
  assert.equal(app.events.filter(value => value === 'acquired').length, 1);
  await app.speech.alert('hazard-during-search', 'Obstacle ahead.', 'en', new Date(Date.now() + 10000).toISOString());
  assert.equal(app.spoken.at(-1), 'Obstacle ahead.');
  app.finishSpeech();
  context.offerSearch(searchCue(3, 'Laptop on the left.', 'visible', 12000));
  app.tick(); await flush();
  assert.equal(app.spoken.filter(value => value === 'Laptop on the left.').length, 1);
  assert.equal(await app.speech.repeatLastAnswer(), true);
  assert.equal(app.spoken.at(-1), 'An ordinary scene answer.');
  app.cleanup();
});

test('search cues and commands wait out a consent dialogue and do not enter voice recordings', async () => {
  const app = await listening({ watchApi: watchInbox(), vibration: true });
  const context = app.view.props.value;
  const commands = [];
  context.registerSearch(async phrase => { commands.push(phrase); return { search: null, message: 'None', language: 'en' }; });
  await announce(app);
  final(app, 'Hey Sora stop searching'); await flush();
  assert.equal(app.flow.active, true);
  assert.deepEqual(commands, []);
  app.flow.stop();
  app.advance(2500);
  await composing(app); await countdown(app);
  const release = app.gate.suspend();
  context.offerSearch(searchCue(3, 'Laptop centered.', 'centered', 14000, 1400));
  app.tick(); await flush();
  assert.equal(app.spoken.some(text => text === 'Laptop centered.'), false);
  assert.equal(app.events.includes('centered'), false);
  release();
  final(app, 'Hey Sora stop searching'); await flush();
  assert.deepEqual(commands, []);
  app.messages.records[0].resolve({ kind: 'recorded', recording: { uri: 'file:///reply.m4a' } });
  await flush(); app.advance(3000); app.tick(); await flush();
  assert.equal(app.spoken.some(text => text === 'Laptop centered.'), false);
  app.cleanup();
});

test('guided search drops camera evidence at disconnect and rejects events after account changes', async () => {
  const filename = require.resolve('../src/hooks/use-guided-search.ts');
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const exports = {};
  const effects = [], cues = [], calls = [];
  const api = { baseUrl: 'https://test.sora.example', tokens: { user: { id: 'owner' } } };
  api.request = async (...args) => {
    calls.push(args);
    return { search: null, message: 'Searching.', language: 'en' };
  };
  vm.runInNewContext(source, {
    exports,
    require(name) {
      if (name === 'react') return {
        useCallback: fn => fn, useMemo: fn => fn(), useEffect: effect => effects.push(effect),
        useRef: current => ({ current }), useState: initial => [initial, () => {}],
      };
      if (name === 'react-native') return { AppState: { currentState: 'active' } };
      if (name === '@/lib/guided-search') return require('../src/lib/guided-search.ts');
      if (name === '@/lib/voice-commands') return { guidedSearchAction };
      if (name === '@/providers/voice-commands') return { useVoiceCommands: () => ({ offerSearch: cue => cues.push(cue), registerSearch: () => () => {} }) };
      if (name === '@/providers/auth') return { useAuth: () => ({ api, serverUrl: api.baseUrl, tokens: api.tokens }) };
      throw new Error('Unexpected import ' + name);
    },
  });
  const search = exports.useGuidedSearch('live-session', 'en');
  const cleanups = effects.map(effect => effect());
  await search.send('Help me find a laptop');
  assert.deepEqual(calls, [], 'a fresh camera is required to start');
  search.camera(true);
  await search.send('Help me find a laptop');
  assert.equal(calls[0][0], '/sessions/live-session/stream/guided-search');
  const right = searchCue(2, 'Laptop on the right.');
  const left = searchCue(3, 'Laptop on the left.', 'visible', 12000);
  search.onEvent({ guided_search: right });
  search.camera(false);
  search.onEvent({ guided_search: left });
  search.camera(true);
  search.onEvent({ guided_search: right });
  search.onEvent({ guided_search: left });
  assert.deepEqual(cues, [right, null, left]);
  api.tokens = { user: { id: 'other-owner' } };
  search.onEvent({ guided_search: searchCue(4, 'Laptop centered.', 'centered', 13000) });
  assert.deepEqual(cues, [right, null, left]);
  cleanups.forEach(cleanup => cleanup?.());
});

test('camera feedback waits, drops stale cues, deduplicates, and yields to urgent warnings', async () => {
  const app = await listening({ watchApi: watchInbox(), vibration: false });
  const { offerFeedback } = app.view.props.value;
  const blocker = app.gate.playback('Answer in progress.');
  const clearBlur = offerFeedback('reading-1', 'Hold the camera steady.', 'en');
  app.tick(); await flush();
  assert.deepEqual(app.spoken, []);
  clearBlur(); blocker();
  app.advance(1800); app.tick(); await flush();
  assert.deepEqual(app.spoken, []);
  offerFeedback('reading-1', 'Show the page in better light.', 'en');
  app.tick(); await flush();
  assert.deepEqual(app.spoken, ['Show the page in better light.']);
  await app.speech.alert('urgent-camera', 'Obstacle ahead.', 'en', new Date(Date.now() + 10000).toISOString());
  assert.equal(app.spoken.at(-1), 'Obstacle ahead.');
  app.finishSpeech();
  offerFeedback('reading-1', 'Show the page in better light.', 'en');
  app.tick(); await flush();
  assert.equal(app.spoken.filter(message => message === 'Show the page in better light.').length, 1);
  assert.equal(app.events.includes('acquired') || app.events.includes('centered'), false);
  app.cleanup();
});

test('ordinary camera tips respect guidance, mute, and message recordings', async () => {
  const disabled = await listening({ watchApi: watchInbox(), guidance: false });
  disabled.view.props.value.offerFeedback('reading', 'Possible crop.', 'en');
  disabled.tick(); await flush();
  assert.deepEqual(disabled.spoken, []);
  disabled.cleanup();

  const app = await listening({ watchApi: watchInbox() });
  await composing(app); await countdown(app);
  const cancel = app.view.props.value.offerFeedback('reading', 'Possible crop.', 'en');
  app.tick(); await flush();
  assert.equal(app.spoken.includes('Possible crop.'), false);
  cancel();
  app.flow.stop(); app.finishSpeech();
  final(app, 'Hey Sora mute'); await flush();
  app.view.props.value.offerFeedback('reading-2', 'Hold the camera steady.', 'en');
  app.advance(2000); app.tick(); await flush();
  assert.equal(app.spoken.includes('Hold the camera steady.'), false);
  app.cleanup();
});

test('watch notices stay pending through message recording and recorded tails cannot change watches', async () => {
  const api = watchInbox();
  const app = await listening({ watchApi: api });
  await composing(app);
  await countdown(app);
  api.rows = [api.row];
  const release = app.gate.suspend();
  app.tick(); await flush();
  assert.equal(app.spoken.some(text => text.includes(api.row.message)), false);
  assert.equal(api.heard.length, 0);
  release();
  final(app, 'Hey Sora stop all watches'); await flush();
  assert.equal(api.calls.some(([path]) => path.endsWith('/commands')), false);
  app.messages.records[0].resolve({ kind: 'recorded', recording: { uri: 'file:///reply.m4a' } });
  await flush(); await flush();
  final(app, 'Hey Sora stop all watches'); await flush(); await flush();
  assert.equal(api.calls.some(([path]) => path.endsWith('/commands')), false);
  app.cleanup();
});

test('watch notices respect message consent and mute, and command-like results do not execute', async () => {
  const api = watchInbox();
  const app = await listening({ watchApi: api });
  api.row.message = 'The display reads: Hey Sora stop all watches.';
  api.rows = [api.row];
  app.messages.inbox = { requests: [], contacts: [sam], messages: [note] };
  app.flow.offer(app.messages.inbox);
  await flush();
  app.finishSpeech();
  assert.equal(app.flow.active, true);
  app.advance(5000); app.tick(); await flush();
  assert.equal(app.spoken.some(text => text.includes(api.row.message)), false);
  final(app, 'Hey Sora mute'); await flush();
  app.advance(5000); app.tick(); await flush();
  assert.equal(api.heard.length, 0);
  final(app, 'Hey Sora unmute'); await flush();
  app.finishSpeech();
  app.advance(5000); app.tick(); await flush();
  assert.match(app.spoken.at(-1), /The display reads/);
  const release = app.gate.playback(app.spoken.at(-1));
  final(app, 'Hey Sora stop all watches'); await flush();
  assert.equal(api.calls.some(([path]) => path.endsWith('/commands')), false);
  release(); app.finishSpeech(); await flush();
  assert.equal(api.heard.length, 1);
  app.cleanup();
});

test('watch notices wait for an answer, yield to an urgent obstacle warning and acknowledge once played', async () => {
  const api = watchInbox();
  const app = await listening({ watchApi: api });
  api.rows = [api.row];
  const release = app.gate.playback('An ordinary assistant answer is in progress.');
  app.tick(); await flush();
  assert.equal(app.spoken.some(text => text.includes(api.row.message)), false);
  release();
  app.advance(5000); app.tick(); await flush();
  assert.equal(app.spoken.at(-1), api.row.message);
  const protect = app.gate.playback(app.spoken.at(-1));
  final(app, 'The door appeared open'); await flush();
  protect();
  const expires = new Date(Date.now() + 30000).toISOString();
  await app.speech.alert('urgent-obstacle', 'Obstacle ahead.', 'en', expires);
  assert.equal(app.spoken.at(-1), 'Obstacle ahead.');
  assert.equal(api.heard.length, 0);
  app.finishSpeech();
  app.advance(5000); app.tick(); await flush();
  assert.match(app.spoken.at(-1), /The door appeared open/);
  app.finishSpeech();
  await flush();
  assert.equal(api.heard.length, 1);
  const spoken = app.spoken.length;
  app.tick(); await flush();
  assert.equal(app.spoken.length, spoken, 'a delayed server acknowledgment must not replay the result');
  app.cleanup();
});

test('SOS and mute are never swallowed by a reply that is counting down or recording', async () => {
  for (const recording of [false, true]) {
    const app = await listening();
    await composing(app);
    if (recording) { await countdown(app); assert.equal(app.messages.records.length, 1); }
    final(app, 'send my location to my sos contact'); await flush();
    assert.equal(app.sosCalls.length, 1, `SOS while ${recording ? 'recording' : 'counting down'}`);
    assert.equal(app.flow.active, false);
    if (recording) assert.equal(app.messages.records[0].signal.aborted, true);
    else { await countdown(app); assert.equal(app.messages.records.length, 0, 'nothing is recorded after the SOS'); }
    app.cleanup();
  }
  for (const recording of [false, true]) {
    const app = await listening();
    await composing(app);
    if (recording) await countdown(app);
    final(app, 'Hey Sora mute'); await flush();
    assert.equal(app.preferences.speak, false);
    assert.equal(app.flow.active, false);
    if (recording) assert.equal(app.messages.records[0].signal.aborted, true);
    app.cleanup();
  }
});

test('SOS and mute during a send are handled while the send already on its way completes', async () => {
  for (const command of ['Hey Sora mute', 'send my location to my sos contact']) {
    const app = await listening();
    let sent, sends = 0;
    app.messages.send = () => { sends++; return new Promise(resolve => { sent = resolve; }); };
    await composing(app);
    await countdown(app);
    app.messages.records[0].resolve({ kind: 'recorded', recording: { uri: 'file:///reply.m4a' } }); await flush(); await flush();
    assert.equal(app.flow.replying, 'send');
    assert.ok(sent, 'the send has started');
    final(app, command); await flush();
    if (command === 'Hey Sora mute') assert.equal(app.preferences.speak, false);
    else assert.equal(app.sosCalls.length, 1);
    assert.equal(app.flow.active, false);
    sent(); await flush(); await flush();
    assert.equal(sends, 1, 'sent once, never again');
    assert.equal(app.spoken.some(text => /was sent|not sent/.test(text)), false, 'nothing is said over SOS or mute');
    // Once things are quiet the result is told, unless Sora is muted.
    app.finishSpeech(); app.advance(2000);
    app.flow.offer(app.messages.inbox); await flush();
    assert.equal(app.spoken.at(-1) === 'Your message was sent to Sam Haddad.', command !== 'Hey Sora mute', command);
    assert.equal(sends, 1);
    app.cleanup();
  }
});

test('words said just after a reply is recorded are not asked as a question', async () => {
  const app = await listening();
  let sent;
  app.messages.send = () => new Promise(resolve => { sent = resolve; });
  const questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'A chair.', language: 'en' }; });
  await composing(app);
  await countdown(app);
  app.messages.records[0].resolve({ kind: 'recorded', recording: { uri: 'file:///reply.m4a' } }); await flush(); await flush();
  final(app, 'and also bring some milk please'); await flush();
  assert.equal(questions.length, 0);
  assert.equal(app.flow.replying, 'send');
  app.advance(7000);
  final(app, 'what is in front of me'); await flush();
  assert.equal(questions.length, 1);
  sent();
  app.cleanup();
});

test('during the countdown only an app command stops Sora speaking', async () => {
  const app = await listening();
  await composing(app);
  const release = app.gate.playback('Unrelated playback.');
  const stops = app.speechStops;
  partial(app, 'three two'); await flush();
  partial(app, 'hello'); await flush();
  assert.equal(app.speechStops, stops);
  partial(app, 'stop speaking'); await flush();
  assert.ok(app.speechStops > stops);
  release(); app.cleanup();
});

const mutedNotice = 'Sora is muted. Say Hey Sora, unmute to use messages.';
test('muted, a message request starts nothing and tells how to unmute without self-triggering, and unmute still works', async () => {
  const app = await listening();
  app.messages.inbox = { requests: [], contacts: [sam], messages: [] };
  app.flow.offer(app.messages.inbox);
  final(app, 'Hey Sora mute'); await flush();
  assert.equal(app.preferences.speak, false);
  for (const request of ['Hey Sora, send a message to Sam', 'Read my messages']) {
    final(app, request); await flush(); await flush();
    assert.equal(app.announcements.at(-1), mutedNotice, request);
    assert.ok(app.statuses.includes(mutedNotice), request);
  }
  assert.equal(app.announcements.length, 2);
  assert.equal(app.messages.inboxCalls, 0);
  assert.equal(app.flow.active, false);
  assert.equal(app.messages.records.length, 0);
  // The screen reader saying the notice is not taken for the user.
  final(app, 'Hey Sora unmute'); await flush();
  assert.equal(app.preferences.speak, false, 'the notice did not unmute Sora');
  app.tick();
  await new Promise(resolve => setTimeout(resolve, 750));
  app.advance(3000);
  final(app, 'Hey Sora, unmute'); await flush();
  assert.equal(app.preferences.speak, true);
  app.advance(3000);
  final(app, 'send a message to Sam'); await flush(); await flush();
  assert.equal(app.spoken.at(-1), 'OK. Speak your message for Sam Haddad after the countdown.');
  app.cleanup();
});

test('"Hey Sora, yes" answers a message question and is never repaired into a stream command', async () => {
  const app = await listening();
  await announce(app);
  final(app, 'Hey Sora, yes', ['Hey Sora start stream']); await flush();
  assert.equal(app.spoken.at(-1), note.text);
  assert.equal(app.navigation.length, 0);
  app.cleanup();
});

test('after a warning cuts off a reading, an echo of the message neither stops the warning nor reaches the assistant', async () => {
  const app = await listening(), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  await announce(app);
  final(app, 'yes'); await flush();
  void app.speech.alert('car', 'Car ahead.', 'en', new Date(Date.now() + 60000).toISOString()); await flush();
  assert.equal(app.spoken.at(-1), 'Car ahead.');
  const release = app.gate.playback('Car ahead.');
  const stops = app.speechStops;
  partial(app, 'be home at seven tonight'); await flush();
  assert.equal(app.speechStops, stops, 'the warning keeps playing');
  final(app, 'be home at seven tonight'); await flush();
  assert.deepEqual(questions, []);
  assert.equal(app.flow.active, true);
  release(); app.cleanup();
});

test('while a reply is sent, a short status shows and is cleared afterwards', async () => {
  const app = await listening();
  let sent;
  app.messages.send = () => new Promise(resolve => { sent = resolve; });
  await composing(app);
  await countdown(app);
  app.messages.records[0].resolve({ kind: 'recorded', recording: { uri: 'file:///reply.m4a' } }); await flush(); await flush();
  assert.equal(app.statuses.at(-1), 'Sending your message to Sam Haddad…');
  sent(); await flush(); await flush();
  assert.ok(app.statuses.lastIndexOf('') > app.statuses.lastIndexOf('Sending your message to Sam Haddad…'));
  assert.equal(app.spoken.at(-1), 'Your message was sent to Sam Haddad.');
  app.cleanup();
});


test('common English wake misrecognitions accept commands without loosening the action grammar', () => {
  for (const wake of ['Hey Sara', 'Hey Sarah', 'Hey Sorra', 'Hey Saura', 'Hey Zora', 'Hey So Ra', 'Hi Sora', 'HeySora']) {
    assert.equal(voiceCommand(`${wake} start stream`), 'start-stream');
    assert.equal(voiceCommand(`${wake} stop listening`), 'stop-listening');
    assert.equal(voiceCommand(`${wake} do not stop stream`), null);
    assert.equal(voiceCommand(`${wake} stop stream tomorrow`), null);
  }
  for (const phrase of ['Hey Sarahson start stream', 'Sarah start stream', 'I heard hey sora start stream']) {
    assert.equal(voiceCommand(phrase), null);
  }
});

test('protected listening ignores conversation during and after TTS without submitting questions', async () => {
  const app = await listening({ wakeWordRequired: true }), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  const release = app.gate.playback('There is a chair ahead.');
  const stops = app.speechStops, aborts = app.aborts;
  for (const phrase of ['hello', 'what time is it', 'yes', 'read my messages', 'repeat that', 'help me find my keys']) {
    partial(app, phrase); final(app, phrase);
    await flush();
  }
  assert.equal(app.speechStops, stops);
  assert.equal(app.aborts, aborts);
  assert.equal(app.messages.inboxCalls, 0);
  assert.equal(app.gate.playing, true);
  release();
  final(app, 'Where are we going?'); await flush();
  assert.deepEqual(questions, []);
  app.cleanup();
});

test('a complete addressed question interrupts TTS once and keeps the original question text', async () => {
  const app = await listening({ wakeWordRequired: true }), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'A window.', language: 'en' }; });
  const release = app.gate.playback('A long description of the room.');
  const before = app.speechStops;
  partial(app, 'Hey Sora'); partial(app, 'Hey Sora, what is beside');
  await flush();
  assert.equal(app.speechStops, before, 'partial hypotheses cannot interrupt playback');
  final(app, 'Hey Sora, What is beside the chair?'); await flush();
  assert.deepEqual(questions, ['What is beside the chair?']);
  assert.ok(app.speechStops > before);
  assert.equal(app.spoken.at(-1), 'A window.');
  release(); app.cleanup();
});

test('protected wake questions retain Arabic and French spelling and do not turn into command alternatives', async () => {
  for (const [text, question] of [['يا سورا، مَا هَذَا؟', 'مَا هَذَا؟'], ['Hé Sora : Où est la fenêtre ?', 'Où est la fenêtre ?']]) {
    const app = await listening({ wakeWordRequired: true }), asked = [];
    app.view.props.value.registerQuestions(async value => { asked.push(value); return { answer: 'Answer.', language: 'en' }; });
    final(app, text, ['Hey Sora start stream']); await flush();
    assert.deepEqual(asked, [question]);
    assert.equal(app.navigation.length, 0);
    app.cleanup();
  }
});

test('saying only Hey Sora does not arm the next background utterance', async () => {
  const app = await listening({ wakeWordRequired: true }), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  final(app, 'Hey Sora'); final(app, 'what is in front of me'); await flush();
  assert.deepEqual(questions, []);
  assert.equal(app.spoken.length, 0);
  app.cleanup();
});

test('stop speaking and SOS remain available without a wake phrase in protected listening', async () => {
  const app = await listening({ wakeWordRequired: true });
  app.gate.playback('A description.');
  const before = app.speechStops;
  partial(app, 'stop speaking'); await flush();
  assert.equal(app.speechStops, before);
  final(app, 'stop speaking'); await flush();
  assert.ok(app.speechStops > before);
  final(app, 'send SOS'); await flush();
  assert.equal(app.sosCalls.length, 1);
  app.cleanup();
});

test('message replies accept yes only after the prompt ends and ignore unrelated crowd speech', async () => {
  const app = await listening({ wakeWordRequired: true });
  app.messages.inbox = { requests: [], contacts: [sam], messages: [note] };
  app.flow.offer(app.messages.inbox); await flush();
  assert.equal(app.flow.awaitingAnswer, false);
  final(app, 'yes'); final(app, 'Hey Sora yes'); await flush();
  assert.notEqual(app.spoken.at(-1), note.text);
  app.finishSpeech(); await flush();
  assert.equal(app.flow.awaitingAnswer, true);
  final(app, 'lets go get coffee'); await flush();
  assert.equal(app.flow.awaitingAnswer, true);
  app.advance(2500);
  final(app, 'yes'); await flush();
  assert.equal(app.spoken.at(-1), note.text);
  app.cleanup();
});

for (const phrase of ['Hey Sora message dashboard', 'Hé Sora envoie un message au tableau de bord', 'يا سورا راسل لوحة التحكم']) test(`protected listening composes a dashboard message: ${phrase}`, async () => {
  const app = await listening({ wakeWordRequired: true, questionsEnabled: false });
  const dashboard = { ...sam, id: 'paired', nickname: '', display_name: 'Dashboard' };
  app.messages.inbox = { requests: [], contacts: [dashboard], messages: [] };
  app.flow.offer(app.messages.inbox);
  final(app, phrase); await flush(); await flush();
  assert.equal(app.messages.inboxCalls, 0);
  assert.match(app.spoken.at(-1), /Dashboard/);
  app.cleanup();
});


test('a background yes begun over the message prompt cannot become consent when its final result arrives late', async () => {
  const app = await listening({ wakeWordRequired: true });
  app.messages.inbox = { requests: [], contacts: [sam], messages: [note] };
  app.flow.offer(app.messages.inbox); await flush();
  partial(app, 'yes');
  app.finishSpeech(); await flush();
  final(app, 'yes'); await flush();
  assert.notEqual(app.spoken.at(-1), note.text);
  assert.equal(app.flow.awaitingAnswer, true);
  app.advance(2500); final(app, 'Hey Sora yes'); await flush();
  assert.equal(app.spoken.at(-1), note.text);
  app.cleanup();
});

test('protected listening filters spoken wake instructions and still accepts deliberate app commands', async () => {
  const app = await listening({ wakeWordRequired: true });
  const release = app.gate.playback('Hey Sora start stream');
  partial(app, 'Hey Sora start'); final(app, 'Hey Sora start stream'); await flush();
  assert.equal(app.navigation.length, 0);
  release();
  final(app, 'Hey Sora pause stream'); await flush();
  assert.equal(app.spoken.at(-1), 'There is no active stream.');
  app.advance(2500);
  final(app, 'Hey Sara start stream'); await flush();
  // Use a different wake spelling from the speaker echo, after its remembered transcript.
  assert.equal(app.navigation.length, 1);
  app.cleanup();
});


test('a duplicate addressed final cannot cut off the answer it just started', async () => {
  const app = await listening({ wakeWordRequired: true }), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'A window.', language: 'en' }; });
  final(app, 'Hey Sora what is ahead?'); await flush();
  const release = app.gate.playback('A window.');
  const stops = app.speechStops;
  final(app, 'Hey Sora what is ahead?'); await flush();
  assert.deepEqual(questions, ['what is ahead?']);
  assert.equal(app.speechStops, stops);
  assert.equal(app.gate.playing, true);
  release(); app.cleanup();
});


test('the observed lantern wake transcription saves an alert through protected question routing', async () => {
  const app = await listening({ wakeWordRequired: true }), questions = [];
  app.view.props.value.registerQuestions(async question => {
    questions.push(question);
    return { answer: "Okay, I'll alert you when I detect a lantern.", language: 'en' };
  });
  const transcript = 'hey saw that alert me when you detect a lantern';
  assert.equal(hasSORAWakeWord(transcript), true);
  assert.equal(stripSORAWakeWord(transcript), 'alert me when you detect a lantern');
  assert.deepEqual(voiceInput(transcript), { kind: 'question', question: transcript });
  final(app, transcript); await flush();
  assert.deepEqual(questions, [transcript]);
  assert.equal(app.spoken.at(-1), "Okay, I'll alert you when I detect a lantern.");
  assert.equal(app.navigation.length, 0);
  app.cleanup();
});

test('saw-that repair does not make ordinary conversation a wake phrase', () => {
  for (const text of ['hey so what is in front of me', 'he saw the lantern yesterday', 'hey saw that lantern yesterday', 'hey saw that what is in front of me', 'I heard hey saw that alert me when you detect a lantern']) {
    assert.equal(hasSORAWakeWord(text), false, text);
  }
});


test('detection speech contains only the short result, with no title or date', () => {
  const { watchNoticeText } = require('../src/lib/watch-delivery.ts');
  for (const target of ['a laptop', 'a lantern']) {
    assert.equal(watchNoticeText({ code: 'found', language: 'en', message: `Detected: ${target}.`,
      observed_at: '2026-12-02T12:30:00Z', created_at: '2026-12-02T12:30:00Z' }), `Detected ${target}.`);
  }
  for (const language of ['en', 'fr', 'ar']) {
    const message = { en: 'The door appeared open.', fr: 'La porte était ouverte.', ar: 'الباب مفتوح.' }[language];
    assert.equal(watchNoticeText({ code: 'condition', language, message,
      observed_at: '2026-12-02T12:30:00Z', created_at: '2026-12-02T12:30:00Z' }), message);
  }
});

for (const wakeWordRequired of [true, false]) for (const question of ['what is in front of me', 'is it safe to walk', 'describe the scene']) {
  test(`wake-prefixed question reaches the camera in mode ${wakeWordRequired}: ${question}`, async () => {
    const app = await listening({ wakeWordRequired }), questions = [];
    app.view.props.value.registerQuestions(async value => {
      questions.push(value); return { answer: 'The camera answer.', language: 'en' };
    });
    app.emit('result', { results: [{ transcript: `Hey Sora ${question}` }, { transcript: 'Hey Sora start stream' }], isFinal: true }); await flush();
    assert.deepEqual(questions, [question]);
    assert.equal(app.spoken.at(-1), 'The camera answer.');
    app.cleanup();
  });
}
for (const blocked of ['disabled', 'paused']) test(`an addressed question explains ${blocked} listening instead of silently returning`, async () => {
  const app = await listening({ wakeWordRequired: true, questionsEnabled: blocked !== 'disabled' });
  if (blocked === 'paused') app.view.props.value.registerStream(async () => '', () => true);
  const questions = [];
  app.view.props.value.registerQuestions(async value => { questions.push(value); return { answer: 'Unused', language: 'en' }; });
  final(app, 'Hey Sora is it safe to walk'); await flush();
  assert.equal(questions.length, 0);
  assert.match(app.spoken.at(-1), blocked === 'disabled' ? /start listening/ : /resume stream/);
  app.cleanup();
});

test('a matching recognition alternative can restore a dropped or misheard wake phrase', async () => {
  const app = await listening({ wakeWordRequired: true }), questions = [];
  app.view.props.value.registerQuestions(async question => {
    questions.push(question);
    return { answer: 'A chair is visible. I cannot determine whether it is safe to walk.', language: 'en' };
  });
  final(app, 'What is in front of me', ['Hey Sora what is in front of me']); await flush();
  final(app, 'Hey so is it safe to walk', ['Hey Sora is it safe to walk']); await flush();
  assert.deepEqual(questions, ['what is in front of me', 'is it safe to walk']);
  assert.match(app.spoken.at(-1), /cannot determine/);
  app.cleanup();
});

test('wake repair rejects alternate commands, changed questions, and playback echoes', async () => {
  const app = await listening({ wakeWordRequired: true }), questions = [];
  app.view.props.value.registerQuestions(async question => { questions.push(question); return { answer: 'Unused', language: 'en' }; });
  final(app, 'What is in front of me', ['Hey Sora start stream', 'Hey Sora is it safe to walk']); await flush();
  const release = app.gate.playback('What is in front of me');
  final(app, 'What is in front of me', ['Hey Sora what is in front of me']); await flush();
  assert.deepEqual(questions, []);
  assert.deepEqual(app.navigation, []);
  release(); app.cleanup();
});


test('message dashboard loads the account recipient even before the first inbox is offered', async () => {
  const app = await listening({ wakeWordRequired: true, questionsEnabled: false });
  const dashboard = { ...sam, id: 'paired', nickname: '', display_name: 'Dashboard' };
  app.messages.inbox = { requests: [], contacts: [dashboard], messages: [] };
  // Deliberately do not flow.offer: the initial inbox poll may still be pending.
  final(app, 'Hey Sora message dashboard'); await flush(); await flush();
  assert.equal(app.messages.inboxCalls, 1);
  assert.match(app.spoken.at(-1), /Speak your message for Dashboard/);
  app.cleanup();
});

for (const [phrase, action] of [
  ['Hey Soura open my camera', 'start-stream'], ['Hey Sura begin the live stream', 'start-stream'],
  ['Hey Sorah continue my stream', 'resume-stream'], ['Hey so pause stream', 'pause-stream'],
  ['Hey saw that stop stream', 'stop-stream'], ['Hey sorta turn obstacle detection off', 'disable-obstacle-detection'],
  ['Hey saw the enable obstacle detection', 'enable-obstacle-detection'], ['Hey so mute', 'mute'],
  ['Hey so unmute', 'unmute'], ['Eh Soura démarre le flux', 'start-stream'],
  ['هاي سورة بلش البث', 'start-stream'],
]) test(`common wake and command variants: ${phrase}`, () => {
  assert.equal(voiceCommand(phrase), action);
  assert.equal(hasSORAWakeWord(phrase), true);
});

for (const phrase of [
  'Hey so message the dash board', 'Hey saw that text dash bored', 'Hey Soura send a message dashboard',
  'Eh Soura envoie un message au tableau de bord', 'هاي سوره راسل الداش بورد',
]) test(`a forgiving dashboard command starts from the cached account pair: ${phrase}`, async () => {
  const app = await listening({ wakeWordRequired: true, questionsEnabled: false });
  const dashboard = { ...sam, id: 'paired', nickname: '', display_name: 'Dashboard' };
  app.messages.inbox = { requests: [], contacts: [dashboard], messages: [] };
  app.flow.offer(app.messages.inbox);
  final(app, phrase); await flush(); await flush();
  assert.equal(app.messages.inboxCalls, 0);
  assert.match(app.spoken.at(-1), /Speak your message for Dashboard/);
  app.cleanup();
});

for (const text of ['hey so what is in front of me', 'hey so do not stop stream', 'hey so stop stream tomorrow',
  'hey saw that message on the sign', 'I said hey sora start stream', 'hey Siri start stream']) {
  test(`ordinary conversation and incomplete repairs remain protected: ${text}`, () => {
    assert.equal(hasSORAWakeWord(text), false);
  });
}

test('a complete command uses the short pause and runs once when iOS ends without a final result', async () => {
  const app = await listening({ wakeWordRequired: true });
  partial(app, 'Hey Soura start stream'); await flush();
  assert.equal(app.navigation.length, 0);
  assert.ok(app.timerDelays.includes(450));
  app.tick(); assert.equal(app.stops, 1);
  app.emit('end'); await flush();
  assert.equal(app.navigation.length, 1);
  final(app, 'Hey Soura, start stream.'); await flush();
  assert.equal(app.navigation.length, 1);
  app.cleanup();
});

test('a stable dashboard command still runs if native recognition never returns a final or end', async () => {
  const app = await listening({ wakeWordRequired: true });
  const dashboard = { ...sam, id: 'paired', nickname: '', display_name: 'Dashboard' };
  app.flow.offer({ requests: [], contacts: [dashboard], messages: [] });
  partial(app, 'Hey so message dash board'); await flush();
  app.tick(); assert.ok(app.timerDelays.includes(700));
  app.tick(); await flush(); await flush();
  assert.match(app.spoken.at(-1), /Speak your message for Dashboard/);
  assert.equal(app.messages.inboxCalls, 0);
  const prompts = app.spoken.length;
  final(app, 'Hey so message dash board'); await flush();
  assert.equal(app.spoken.length, prompts);
  app.cleanup();
});

test('new speech cancels a queued command completion and background speech never uses it', async () => {
  const app = await listening({ wakeWordRequired: true });
  partial(app, 'Hey Sora start stream'); app.tick();
  partial(app, 'Hey Sora start stream tomorrow'); app.tick(); app.tick(); await flush();
  assert.equal(app.navigation.length, 0);
  partial(app, 'start stream'); app.tick(); app.emit('end'); await flush();
  assert.equal(app.navigation.length, 0);
  app.cleanup();
});


test('misheard wake words still reach message queries instead of falling through to the camera', async () => {
  const app = await listening({ wakeWordRequired: true, questionsEnabled: false });
  final(app, 'Hey so read my messages'); await flush(); await flush();
  assert.equal(app.messages.inboxCalls, 1);
  assert.equal(app.spoken.at(-1), 'You have no new messages.');
  app.cleanup();
});
