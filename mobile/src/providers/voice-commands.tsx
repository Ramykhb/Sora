import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, AppState, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import * as Haptics from 'expo-haptics';
import { router, useFocusEffect } from 'expo-router';
import type { ExpoSpeechRecognitionModule } from 'expo-speech-recognition';
import { guidedSearchAction, hasSORAWakeWord, isWatchManagement, parse, stripSORAWakeWord, voiceAudioGate, voiceInput, type StreamCommand } from '@/lib/voice-commands';
import { GuidedDelivery, unavailableSearch, type GuidedCommandResult, type GuidedSearch } from '@/lib/guided-search';
import { WatchDelivery } from '@/lib/watch-delivery';
import type { Answer, WatchNotice } from '@/lib/api';
import { matchContacts, composeTarget, isCancel, messageQuery, yesNo } from '@/lib/message-intent';
import { useMessageFlow } from '@/hooks/use-message-flow';
import { shareSOSLocation } from '@/lib/emergency';
import { voiceLevel } from '@/lib/voice-level';
import { speech } from '@/lib/speech';
import { serverSpeech } from '@/lib/server-speech';
import { recognitionLanguage, speechLanguage, voiceText } from '@/lib/voice-language';
import { useAuth } from './auth';
import { usePreferences } from './preferences';

type QuestionHandler = (question: string) => Promise<Pick<Answer, 'answer' | 'language'>>;
type QuestionTarget = { ask: QuestionHandler; contextKey?: string };
type StreamHandler = (command: StreamCommand) => Promise<string>;
type StreamTarget = { control: StreamHandler; isPaused: () => boolean };
type SearchHandler = (phrase: string) => Promise<GuidedCommandResult>;
type FeedbackCue = { key: string; message: string; language: GuidedSearch['language']; expires: number; started: boolean };
const Context = createContext<{
  status: string; retry: () => void; setQuestionListening: (enabled: boolean) => void;
  registerStream: (control: StreamHandler, isPaused?: () => boolean) => () => void; refreshStreamState: () => void;
  registerQuestions: (ask: QuestionHandler, contextKey?: string) => () => void;
  registerSearch: (handle: SearchHandler) => () => void; offerSearch: (value: GuidedSearch | null) => void;
  offerFeedback: (task: string, message: string, language: GuidedSearch['language']) => () => void;
}>({
  status: '', retry: () => {}, setQuestionListening: () => {}, registerStream: () => () => {},
  refreshStreamState: () => {}, registerQuestions: () => () => {}, registerSearch: () => () => {}, offerSearch: () => {},
  offerFeedback: () => () => {},
});
// Nudges the phone's speech service toward commands in all three supported languages.
const COMMAND_PHRASES = [
  'Hey Sora', 'Hé Sora', 'يا سورا',
  'Hey Sora what is in front of me', 'Hey Sora is it safe to walk',
  'Hé Sora qu’est-ce qui est devant moi', 'Hé Sora est-ce que je peux avancer',
  'يا سورا ماذا يوجد أمامي', 'يا سورا هل المشي آمن',
  'Hey Sora start stream', 'Hey Sora pause stream', 'Hey Sora resume stream', 'Hey Sora stop stream',
  'Hey Sora turn off obstacle detection', 'Hey Sora turn on obstacle detection',
  'Hey Sora stop listening', 'Hey Sora start listening', 'Hey Sora resume listening',
  'Hey Sora mute', 'Hey Sora unmute', 'Repeat that', 'Repeat the directions', 'Stop speaking',
  'Alert me when you detect', 'Alert me when you see', 'Hey Sora alert me when you detect a laptop',
  'Alert me when you detect a car', 'Alert me when you detect a stop sign', 'Start route to the nearest',
  'Help me find my laptop', 'Stop searching', 'Continue searching', 'What are you looking for',
  'Aide-moi à trouver', 'Arrête de chercher', 'Continue à chercher', 'Que cherches-tu',
  'ساعدني لاقي', 'وقف البحث', 'كمل دور', 'شو عم تدور عليه',
  'Next step', 'Previous step', 'Show full route', 'Étape suivante', 'Étape précédente', 'Affiche l’itinéraire complet',
  'الخطوة التالية', 'الخطوة السابقة', 'اعرض المسار كاملاً',
  'Hey Sora repeat that', 'Hey Sora repeat the directions', 'Hey Sora stop speaking', 'Describe the scene',
  'Hey Sora what is in front of me', 'Hey Sora is it safe to walk',
  'Hé Sora démarre le flux', 'Hé Sora mets le flux en pause', 'Hé Sora reprends le flux', 'Hé Sora arrête le flux',
  'Hé Sora désactive la détection des obstacles', 'Hé Sora active la détection des obstacles',
  "Hé Sora arrête d'écouter", 'Hé Sora commence à écouter', 'Hé Sora coupe le son', 'Hé Sora rétablis le son',
  'Répète la réponse', 'Répète les directions', 'Arrête de parler', 'Décris la scène',
  "Envoie ma position à mon contact d'urgence",
  'يا سورا ابدأ البث', 'يا سورا أوقف البث مؤقتاً', 'يا سورا استأنف البث', 'يا سورا أوقف البث',
  'يا سورا أوقف كشف العوائق', 'يا سورا شغل كشف العوائق',
  'يا سورا ابدأ', 'يا سورا بلش البث', 'يا سورا وقف البث', 'هاي سورا ابدأ البث',
  'يا سورا توقف عن الاستماع', 'يا سورا ابدأ الاستماع', 'يا سورا اكتم الصوت', 'يا سورا ألغ كتم الصوت',
  'أعد الإجابة', 'أعد الاتجاهات', 'توقف عن الكلام', 'صف المشهد',
  'أرسل موقعي إلى جهة اتصال طوارئ',
  // Voice messages.
  'Hey Sora message dashboard', 'Hé Sora envoie un message au tableau de bord', 'يا سورا راسل لوحة التحكم',
  'Do I have any messages', 'Read my messages', 'Which messages haven’t I replied to', 'Send a message to', 'Chat with',
  'Est-ce que j’ai des messages', 'Lis mes messages', 'À quels messages je n’ai pas répondu', 'Envoie un message à',
  'هل عندي رسائل', 'اقرأ رسائلي', 'أي رسائل لم أرد عليها', 'أرسل رسالة إلى', 'راسل',
];
// After the user says "stop speaking", Sora does not bring up messages for a while.
const MESSAGE_HOLD_MS = 30000;
// Messages wait until nobody has spoken for a moment.
const MESSAGE_QUIET_MS = 1500;
// About how long the screen reader takes to say a message notice; its words heard back
// meanwhile are filtered like Sora's own.
const NOTICE_MS = 4000;
const QUESTION_START = /^(?:what|where|who|when|why|how|is|are|am|can|could|should|do|does|did|describe|tell me|qu|que|quel|quelle|quels|quelles|comment|est ce|puis je|decris|هل|ما|ماذا|شو|وين|اين|كيف|صف)(?: |$)/;
export function VoiceCommandsProvider({ children }: { children: ReactNode }) {
  const { api, tokens, ready, serverUrl } = useAuth();
  const { preferences, update } = usePreferences();
  const language = preferences.language;
  const authenticated = !!tokens;
  const userId = tokens?.user?.id;
  useEffect(() => serverSpeech.configure(authenticated ? api : null), [api, authenticated, userId, serverUrl]);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [paused, setPaused] = useState(voiceAudioGate.paused);
  const [status, setStatus] = useState('Preparing voice listening…');
  // Shown while a voice message is being sent; the recognizer restarting does not replace it.
  const [messageStatus, setMessageStatus] = useState('');
  const [attempt, setAttempt] = useState(0);
  const lastInput = useRef({ text: '', time: 0 });
  const questionTarget = useRef<QuestionTarget | null>(null);
  const searchTarget = useRef<SearchHandler | null>(null);
  const searchCue = useRef(new GuidedDelivery());
  const feedbackCue = useRef<FeedbackCue | null>(null);
  const lastFeedback = useRef('');
  const wakeSearch = useRef<() => void>(() => {});
  const offerFeedback = useCallback((task: string, message: string, language: GuidedSearch['language']) => {
    const key = task + ':' + language + ':' + message;
    if (lastFeedback.current === key) return () => {};
    const cue = { key, message, language, expires: Date.now() + 12000, started: false };
    feedbackCue.current = cue;
    wakeSearch.current();
    return () => { if (feedbackCue.current === cue) feedbackCue.current = null; };
  }, []);
  const offerSearch = useCallback((value: GuidedSearch | null) => {
    searchCue.current.offer(value);
    wakeSearch.current();
  }, []);
  const registerSearch = useCallback((handle: SearchHandler) => {
    searchTarget.current = handle;
    return () => {
      if (searchTarget.current !== handle) return;
      searchTarget.current = null;
      searchCue.current.offer(null);
    };
  }, []);
  const asking = useRef(false);
  const sendingSOS = useRef(false);
  const questionGeneration = useRef(0);
  const questionsEnabled = useRef(preferences.handsFreeQuestions);
  const streamPaused = useRef(false);
  const [commandsOnlyForStream, setCommandsOnlyForStream] = useState(false);
  const [thinking, setThinking] = useState(false);
  const cancelQuestions = useCallback(() => {
    questionGeneration.current++;
    asking.current = false;
    setThinking(false);
  }, []);
  useEffect(() => {
    if (questionsEnabled.current !== preferences.handsFreeQuestions) {
      questionGeneration.current++;
      asking.current = false;
    }
    questionsEnabled.current = preferences.handsFreeQuestions;
  }, [preferences.handsFreeQuestions]);
  const setQuestionListening = useCallback((enabled: boolean) => {
    questionsEnabled.current = enabled;
    cancelQuestions();
    update({ handsFreeQuestions: enabled });
  }, [cancelQuestions, update]);
  const registerQuestions = useCallback((ask: QuestionHandler, contextKey?: string) => {
    const target = { ask, contextKey };
    questionTarget.current = target;
    return () => { if (questionTarget.current === target) questionTarget.current = null; };
  }, []);
  const streamTarget = useRef<StreamTarget | null>(null);
  const streamTargets = useRef<StreamTarget[]>([]);
  const controllingStream = useRef(false);
  const refreshStreamState = useCallback(() => {
    const next = streamTarget.current?.isPaused() ?? false;
    if (streamPaused.current !== next) cancelQuestions();
    streamPaused.current = next;
    setCommandsOnlyForStream(next);
  }, [cancelQuestions]);
  const registerStream = useCallback((control: StreamHandler, isPaused: () => boolean = () => false) => {
    const target = { control, isPaused };
    streamTargets.current.push(target);
    streamTarget.current = target;
    refreshStreamState();
    return () => {
      streamTargets.current = streamTargets.current.filter(value => value !== target);
      streamTarget.current = streamTargets.current.at(-1) || null;
      refreshStreamState();
    };
  }, [refreshStreamState]);
  const blocked = useRef(false);
  const [recognizer] = useState<typeof ExpoSpeechRecognitionModule | null>(() => {
    // An older development build must still open without the new native module.
    if (Platform.OS === 'web' || !requireOptionalNativeModule('ExpoSpeechRecognition')) return null;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-speech-recognition').ExpoSpeechRecognitionModule;
  });
  const recognizerReady = useRef(false);
  const utterance = useRef(false);
  const quietSince = useRef(0);
  const messagesHeldUntil = useRef(0);
  const messagesEnabled = ready && authenticated && preferences.onboarded && preferences.voiceCommands && !!recognizer && foreground;
  const messageState = useRef({ enabled: messagesEnabled, speak: preferences.speak });
  useEffect(() => { messageState.current = { enabled: messagesEnabled, speak: preferences.speak }; }, [messagesEnabled, preferences.speak]);
  // Messages are brought up only when nothing else is said or asked, and nobody is speaking.
  const audioIdle = useCallback(() => AppState.currentState === 'active'
      && !voiceAudioGate.paused && !voiceAudioGate.playing && !speech.pending
      && !asking.current && !controllingStream.current && !sendingSOS.current && !utterance.current, []);
  const quiet = useCallback(() => Date.now() - quietSince.current >= MESSAGE_QUIET_MS
    && Date.now() >= messagesHeldUntil.current, []);
  const audioAvailable = useCallback(() => messageState.current.speak && !speech.isMuted && audioIdle() && quiet(),
    [audioIdle, quiet]);
  const canSpeak = useCallback(() => messageState.current.enabled && recognizerReady.current && audioAvailable(), [audioAvailable]);
  const messagesMuted = useCallback(() => speech.isMuted || !messageState.current.speak, []);
  // Muted, Sora cannot say it, so the screen and the screen reader do.
  const notifyMessages = useCallback((text: string) => {
    setStatus(text);
    // The screen reader's voice must not reach the recognizer as "Hey Sora, unmute".
    const release = voiceAudioGate.playback(text);
    setTimeout(release, NOTICE_MS);
    AccessibilityInfo.announceForAccessibility(text);
  }, []);
  const messageProgress = useCallback((text: string | null) => setMessageStatus(text ?? ''), []);
  const flow = useMessageFlow({ enabled: messagesEnabled, canSpeak, muted: messagesMuted, notify: notifyMessages, progress: messageProgress });
  useEffect(() => {
    if (!ready || !userId || !foreground) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deliver = () => {
      timer = undefined;
      if (api.tokens?.user.id !== userId || api.baseUrl !== serverUrl) return;
      const speak = messageState.current.speak && !speech.isMuted;
      if (!speak && !preferences.vibration) return;
      const cues = searchCue.current;
      const feedback = feedbackCue.current;
      const feedbackValid = () => !!feedback && feedbackCue.current === feedback
        && Date.now() < feedback.expires && AppState.currentState === 'active'
        && api.tokens?.user.id === userId && api.baseUrl === serverUrl;
      const feedbackPending = () => preferences.guidance && speak && feedbackValid() && !feedback?.started;
      if (audioIdle() && quiet() && !flow.active) {
        const cue = cues.take(Date.now(), speak, preferences.vibration);
        if (cue?.haptic === 'acquired') void Haptics.selectionAsync().catch(() => {});
        if (cue?.haptic === 'centered') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
        if (cue?.message) void speech.say(cue.message, speechLanguage(cue.language), {
          stillRelevant: () => cue.isCurrent(Date.now()) && AppState.currentState === 'active'
            && api.tokens?.user.id === userId && api.baseUrl === serverUrl
            && !flow.active && !utterance.current && !sendingSOS.current && !voiceAudioGate.paused,
        }).catch(() => {});
        else if (feedback && feedbackPending() && !cues.pending(Date.now())) {
          feedback.started = true;
          lastFeedback.current = feedback.key;
          void speech.say(feedback.message, speechLanguage(feedback.language), {
            stillRelevant: () => feedbackValid() && !flow.active && !utterance.current
              && !sendingSOS.current && !voiceAudioGate.paused,
          }).catch(() => {});
        }
      }
      if (cues.pending(Date.now()) || feedbackPending()) timer = setTimeout(deliver, 240);
    };
    wakeSearch.current = () => {
      if (timer === undefined) timer = setTimeout(deliver, 0);
    };
    wakeSearch.current();
    return () => { clearTimeout(timer); wakeSearch.current = () => {}; };
  }, [api, audioIdle, flow, foreground, preferences.guidance, preferences.speak, preferences.vibration, quiet, ready, serverUrl, userId]);
  const watchDelivery = useRef<{ owner?: string; server?: string; delivery: WatchDelivery } | null>(null);
  useEffect(() => {
    if (watchDelivery.current?.owner !== userId || watchDelivery.current?.server !== serverUrl) {
      watchDelivery.current = { owner: userId, server: serverUrl, delivery: new WatchDelivery() };
    }
    if (!ready || !userId || !foreground || !preferences.speak) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const delivery = watchDelivery.current!.delivery;
    const sameAccount = () => api.tokens?.user.id === userId && api.baseUrl === serverUrl;
    const allowed = () => !disposed && sameAccount() && audioAvailable() && !flow.active;
    const poll = async () => {
      try {
        if (allowed()) {
          const notices = await api.request<WatchNotice[]>('/detection-watches/notices');
          await delivery.offer(notices, allowed,
            (text, lang) => speech.say(text, speechLanguage(lang)),
            id => sameAccount() ? api.request('/detection-watches/notices/' + id + '/heard', 'POST') : Promise.reject());
        }
      } catch { /* The durable notice is available for the next poll. */ }
      if (!disposed) timer = setTimeout(() => { void poll(); }, 6000);
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [api, audioAvailable, flow, foreground, preferences.speak, ready, serverUrl, userId]);
  useEffect(() => {
    void speech.setMuted(!preferences.speak).catch(() => {});
    if (!preferences.speak) flow.stop();
  }, [preferences.speak, flow]);
  useEffect(() => {
    const cues = searchCue.current;
    speech.clearHistory();
    flow.reset();
    return () => {
      cancelQuestions();
      cues.offer(null);
      feedbackCue.current = null;
      lastFeedback.current = '';
      speech.clearHistory();
      // Speech stops first, then the previous account's conversation is dropped.
      void speech.stop().catch(() => {});
      flow.reset();
    };
  }, [tokens?.user?.id, serverUrl, cancelQuestions, flow]);
  // A safety warning holds the conversation: Sora asks again once it ends.
  useEffect(() => speech.subscribeAlert(finished => flow.interrupt(finished)), [flow]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      setForeground(state === 'active');
      // Leaving the app ends the conversation, discards any recording and sends nothing more.
      if (state !== 'active') { flow.leave(); searchCue.current.offer(null); feedbackCue.current = null; }
    });
    return () => sub.remove();
  }, [flow]);
  useEffect(() => {
    let audio = { paused: voiceAudioGate.paused, playing: voiceAudioGate.playing };
    return voiceAudioGate.subscribe(() => {
      if (voiceAudioGate.paused) recognizer?.abort();
      if (audio.paused !== voiceAudioGate.paused || audio.playing !== voiceAudioGate.playing) quietSince.current = Date.now();
      audio = { paused: voiceAudioGate.paused, playing: voiceAudioGate.playing };
      setPaused(voiceAudioGate.paused);
    });
  }, [recognizer]);
  useEffect(() => {
    if (!ready || !tokens || !preferences.onboarded || !preferences.voiceCommands) return;
    if (!recognizer) return;
    if (!foreground || paused || blocked.current) return;
    let disposed = false;
    voiceAudioGate.setRecognitionState('starting');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let interrupting = false;
    let utterancePlayback: string[] = [];
    let utterancePromptOverlap = false;
    let utteranceTimer: ReturnType<typeof setTimeout> | undefined;
    let commandTimer: ReturnType<typeof setTimeout> | undefined;
    let finishCommand: (() => void) | undefined;
    let levelTimer: ReturnType<typeof setTimeout> | undefined;
    const protectedListening = preferences.wakeWordRequired !== false;
    const listeningStatus = protectedListening
      ? 'Listening for Hey Sora. Say “Hey Sora” followed by your question or command.'
      : 'Listening. Ask a question, or say “Hey Sora” for an app command.';
    function stillHere(target: QuestionTarget) {
      return questionTarget.current === target && questionsEnabled.current && !streamPaused.current && AppState.currentState === 'active';
    }
    async function askQuestion(question: string, addressed = false) {
      if (asking.current || !questionsEnabled.current || streamPaused.current) {
        // Unaddressed conversation stays quiet; a deliberate question gets an explanation.
        if (addressed) {
          const message = voiceText(!questionsEnabled.current ? 'questionsDisabled'
            : streamPaused.current ? 'questionsStreamPaused' : 'questionInProgress', language);
          setStatus(message);
          // Do not preempt an answer that is already being generated.
          if (!asking.current) void speech.answer(message, speechLanguage(language));
        }
        return;
      }
      const target = questionTarget.current;
      if (!target) {
        const message = voiceText('startStreamFirst', language);
        setStatus(message);
        void speech.answer(message, speechLanguage(language));
        return;
      }
      const generation = questionGeneration.current;
      asking.current = true; setThinking(true);
      try {
        const reply = await target.ask(question);
        if (generation === questionGeneration.current && stillHere(target)) {
          speech.rememberAnswer(reply.answer, reply.language);
          await speech.answer(reply.answer, reply.language);
        }
      } catch (error) {
        if (generation === questionGeneration.current && stillHere(target)) {
          const message = error instanceof Error ? error.message : voiceText('answerFailed', language);
          setStatus(message);
          await speech.answer(message, error instanceof Error ? 'en' : speechLanguage(language));
        }
      } finally { if (generation === questionGeneration.current) { asking.current = false; setThinking(false); } }
    }
    async function controlStream(command: StreamCommand) {
      if (controllingStream.current) return;
      const target = streamTarget.current;
      if (!target) {
        void speech.answer(voiceText('noStream', language), speechLanguage(language));
        return;
      }
      controllingStream.current = true;
      if (command === 'pause-stream' || command === 'stop-stream') {
        streamPaused.current = true; setCommandsOnlyForStream(true); cancelQuestions();
      }
      try {
        const message = await target.control(command);
        if (command === 'resume-stream') { streamPaused.current = false; setCommandsOnlyForStream(false); }
        if (AppState.currentState === 'active') await speech.answer(message, speechLanguage(language));
      } catch (error) {
        refreshStreamState();
        if (AppState.currentState === 'active') await speech.answer(error instanceof Error ? error.message : voiceText('controlFailed', language), error instanceof Error ? 'en' : speechLanguage(language));
      } finally { controllingStream.current = false; }
    }
    async function repeatReply(directionsOnly: boolean) {
      cancelQuestions();
      const generation = questionGeneration.current;
      try {
        await speech.stop();
        if (disposed || generation !== questionGeneration.current || AppState.currentState !== 'active') return;
        if (speech.isMuted) {
          setStatus('Voice is muted. Say Hey Sora, unmute before repeating an answer.');
          return;
        }
        const repeated = await speech.repeatLastAnswer(directionsOnly);
        if (repeated) {
          setStatus(directionsOnly ? 'Repeating the last directions.' : 'Repeating the last answer.');
        } else {
          setStatus(directionsOnly
            ? 'There are no directions to repeat yet. Ask for a walking route first.'
            : 'There is no answer to repeat yet. Ask a question first.');
          await speech.answer(voiceText(directionsOnly ? 'noDirections' : 'noAnswer', language), speechLanguage(language));
        }
      } catch {
        setStatus('Unable to repeat the answer. Please try again.');
      }
    }
    function fail(message: string) {
      blocked.current = true;
      clearTimeout(levelTimer); voiceLevel.setListening(false);
      voiceAudioGate.setRecognitionState('off');
      setStatus(message);
      AccessibilityInfo.announceForAccessibility(message);
    }
    function start() {
      if (disposed || AppState.currentState !== 'active' || voiceAudioGate.paused || blocked.current) return;
      try {
        recognizer!.start({ lang: recognitionLanguage(language), continuous: true, interimResults: true, maxAlternatives: 5, volumeChangeEventOptions: { enabled: true, intervalMillis: 80 }, iosVoiceProcessingEnabled: true, iosCategory: { category: 'playAndRecord', categoryOptions: ['defaultToSpeaker', 'allowBluetooth'], mode: 'voiceChat' }, contextualStrings: [...COMMAND_PHRASES, ...flow.names], recordingOptions: { persist: false } });
      } catch { fail('Voice listening could not start. Retry voice commands in Preferences.'); }
    }
    const subscriptions = [
      recognizer.addListener('start', () => { recognizerReady.current = true; voiceLevel.setListening(true); voiceAudioGate.setRecognitionState('ready'); utterancePlayback = []; utterancePromptOverlap = false; if (!disposed) setStatus(listeningStatus); }),
      recognizer.addListener('volumechange', event => {
        if (disposed || AppState.currentState !== 'active' || voiceAudioGate.paused || blocked.current) return;
        voiceLevel.update(event.value);
        clearTimeout(levelTimer);
        levelTimer = setTimeout(() => voiceLevel.update(0), 300);
      }),
      recognizer.addListener('result', function handleResult(event) {
        if (disposed || AppState.currentState !== 'active' || voiceAudioGate.paused || blocked.current) return;
        if (event.isFinal && !event.results[0]?.transcript?.trim()) {
          finishCommand?.();
          return;
        }
        failures = 0;
        clearTimeout(utteranceTimer); clearTimeout(commandTimer); finishCommand = undefined;
        if (!utterancePlayback.length) utterancePlayback = voiceAudioGate.playbackTexts;
        let transcript = voiceAudioGate.userTranscript(event.results[0]?.transcript || '', utterancePlayback);
        const primary = voiceInput(transcript);
        if (event.isFinal && primary?.kind === 'question' && !hasSORAWakeWord(transcript)
            && !flow.active && !voiceAudioGate.playing && !utterancePromptOverlap && !utterancePlayback.length) {
          // A lower-ranked hypothesis can keep the wake word that the first lost.
          // It must preserve the entire question, and it cannot supply a command.
          const words = parse(transcript).words.replace(/^(?:hey|he|hay) (?:so|sorta|saw that|saw the) /, '');
          for (const result of event.results.slice(1)) {
            const candidate = voiceAudioGate.userTranscript(result.transcript, utterancePlayback);
            const parsed = parse(candidate);
            const input = voiceInput(candidate);
            if (parsed.wake && parsed.words === words && QUESTION_START.test(words) && input?.kind === 'command' && !input.action
                && composeTarget(candidate) === null && messageQuery(candidate) === null) {
              transcript = candidate;
              break;
            }
          }
        }
        // Only repair a recognized wake-prefixed but unmatched command. A normal
        // question or speaker echo must never turn into an alternative command, and
        // neither must a message request or answer that starts with Sora's name.
        if (event.isFinal && /^(?:start|pause|resume|stop|turn|demarre|commence|lance|mets|reprends|arrete|active|desactive|ابدا|بلش|شغل|اوقف|وقف|استانف|تابع)(?: |$)/.test(parse(transcript).words) && primary?.kind === 'command' && !primary.action && composeTarget(transcript) === null && messageQuery(transcript) === null && !(flow.active && yesNo(transcript))) {
          for (const result of event.results.slice(1)) {
            const candidate = voiceAudioGate.userTranscript(result.transcript, utterancePlayback);
            const input = voiceInput(candidate);
            if (input?.kind === 'command' && input.action && (/^(?:start|pause|resume|stop)-stream$/.test(input.action) || /^(?:enable|disable)-obstacle-detection$/.test(input.action))) {
              transcript = candidate;
              break;
            }
          }
        }
        const promptInProgress = flow.active && !flow.awaitingAnswer;
        const overlappedPrompt = utterancePromptOverlap || voiceAudioGate.playing || promptInProgress;
        if (!event.isFinal && (voiceAudioGate.playing || promptInProgress)) utterancePromptOverlap = true;
        if (event.isFinal) { utterancePlayback = []; utterance.current = false; utterancePromptOverlap = false; }
        if (!transcript) return;
        const heard = voiceInput(transcript);
        const appCommand = heard?.kind === 'command' && !!heard.action;
        const addressed = hasSORAWakeWord(transcript);
        const directControl = heard?.kind === 'command'
          && (heard.action === 'stop-speaking' || heard.action === 'send-sos-location');
        const answer = yesNo(transcript);
        const dialogueAnswer = flow.awaitingAnswer && !voiceAudioGate.playing && !overlappedPrompt && !!answer;
        const dialogueCancel = flow.active && isCancel(transcript);
        if (protectedListening && ((!addressed && !directControl && !dialogueAnswer && !dialogueCancel)
            || (flow.active && answer && !dialogueAnswer))) {
          // Ambient speech neither cuts playback off, extends a dialogue, nor becomes a question.
          // Still finalize native cumulative recognition after a pause so background words
          // do not stay attached to the next deliberate wake phrase.
          if (!event.isFinal) utteranceTimer = setTimeout(() => {
            if (!disposed && !voiceAudioGate.paused) recognizer.stop();
          }, 1200);
          return;
        }
        // A wake phrase by itself does not open an unattended listening window in a crowd.
        if (protectedListening && addressed && !stripSORAWakeWord(transcript)) {
          if (event.isFinal) setStatus(listeningStatus);
          return;
        }
        const inputKey = `${addressed ? 'sora:' : ''}${parse(transcript).words}`;
        // A repeated final result must not stop the answer that the first result just started.
        if (protectedListening && event.isFinal && lastInput.current.text === inputKey
            && Date.now() - lastInput.current.time < 2000) return;
        quietSince.current = Date.now();
        if (!event.isFinal) utterance.current = true;
        const guided = guidedSearchAction(transcript);
        // A misheard echo of the message being read must not cut the reading off, and
        // during the countdown only an app command may stop it.
        if (voiceAudioGate.playing && !interrupting && (!protectedListening || event.isFinal) && !flow.isEcho(transcript) && !guided && (flow.replying !== 'record' || appCommand || dialogueCancel)) {
          // Protected listening waits for a complete, deliberately addressed utterance.
          // Recognition remains active while speech is stopped.
          interrupting = true;
          void speech.stop().catch(() => {}).finally(() => { interrupting = false; });
        }
        if (!event.isFinal) {
          // The user is still answering: a message question keeps waiting.
          flow.extend();
          // iOS continuous recognition may only finalize when explicitly stopped.
          // Wait for a pause, then request the final transcript before acting.
          const target = composeTarget(transcript);
          const completeCommand = addressed && (appCommand || !!messageQuery(transcript)
            || (!!target && matchContacts(target.name, [{ nickname: '', display_name: 'Dashboard' }]).length > 0));
          utteranceTimer = setTimeout(() => {
            if (disposed || voiceAudioGate.paused) return;
            // iOS can end a task without delivering its final transcript. Only a
            // complete addressed command may use the stable, quiet-time result.
            if (completeCommand && !voiceAudioGate.playing && !flow.active) {
              finishCommand = () => {
                clearTimeout(commandTimer); finishCommand = undefined;
                handleResult({ ...event, isFinal: true });
              };
              commandTimer = setTimeout(() => finishCommand?.(), 700);
            }
            recognizer.stop();
          }, completeCommand ? 450 : 1200);
          return;
        }
        let input = voiceInput(transcript);
        if (!input) return;
        if (addressed && input.kind === 'command' && !input.action
            && (protectedListening || QUESTION_START.test(parse(transcript).words))) {
          input = { kind: 'question', question: stripSORAWakeWord(transcript) };
        }
        const key = inputKey;
        if (lastInput.current.text === key && Date.now() - lastInput.current.time < 2000) return;
        lastInput.current = { text: key, time: Date.now() };
        // Reset cumulative transcripts before listening for the next utterance.
        recognizer.abort();
        if (protectedListening && dialogueCancel) {
          flow.stop();
          void speech.stop().catch(() => {});
          return;
        }
        // Message answers, queries and new messages, also those starting with Sora's name,
        // go to the message flow first. SOS and mute are never swallowed by a reply: a reply
        // being counted down or recorded ends first, so nothing half-recorded is sent, while
        // one being sent still goes out once and its result is told later.
        const urgent = input.kind === 'command' && (input.action === 'send-sos-location' || input.action === 'mute');
        if (urgent && flow.replying === 'record') flow.stop();
        else if (flow.hear(transcript)) return;
        if (guided && input.kind === 'question') {
          if (controllingStream.current || sendingSOS.current || flow.active) return;
          const target = searchTarget.current;
          const report = (message: string, lang: typeof language, speak: boolean, result?: GuidedCommandResult) => {
            if (result?.stillRelevant?.() === false) return;
            if (!result?.stillRelevant) setStatus(message);
            if (speak && audioIdle() && !flow.active && messageState.current.speak && !speech.isMuted) {
              void speech.say(message, speechLanguage(lang), {
                stillRelevant: () => result?.stillRelevant?.() !== false && !flow.active
                  && !utterance.current && !sendingSOS.current && !voiceAudioGate.paused,
              }).then(spoken => { if (spoken && result?.search && result.stillRelevant) searchCue.current.markSpoken(result.search); }).catch(() => {});
            }
          };
          if (!target) { report(unavailableSearch(language), language, true); return; }
          const current = () => !disposed && searchTarget.current === target
            && api.tokens?.user.id === userId && api.baseUrl === serverUrl;
          void target(transcript).then(reply => {
            if (current()) report(reply.message, reply.language, guided === 'status' || reply.search?.message !== reply.message, reply);
          }).catch(() => {
            if (current()) report(voiceText('notAvailable', language), language, true);
          });
          return;
        }
        if (input.kind === 'question' && isWatchManagement(transcript)) {
          if (controllingStream.current || sendingSOS.current || flow.active) return;
          controllingStream.current = true;
          void api.request<{ answer: string }>('/detection-watches/commands', 'POST', { command: transcript, language })
            .then(({ answer }) => {
              if (disposed || api.tokens?.user.id !== userId || api.baseUrl !== serverUrl) return;
              setStatus(answer);
              if (!flow.active && !voiceAudioGate.paused && !speech.pending && !sendingSOS.current && !utterance.current) {
                return speech.say(answer, speechLanguage(language));
              }
            })
            .catch(() => { if (!disposed) setStatus(voiceText('notAvailable', language)); })
            .finally(() => { controllingStream.current = false; });
          return;
        }
        if (input.kind === 'command') {
          if (input.action === 'stop-speaking') {
            flow.stop();
            messagesHeldUntil.current = Date.now() + MESSAGE_HOLD_MS;
            cancelQuestions();
            void speech.stop().catch(() => {});
            setStatus('Speech stopped. Listening is still on.');
          } else if (input.action === 'next-step' || input.action === 'previous-step' || input.action === 'show-full-route') {
            cancelQuestions();
            const action = input.action;
            const generation = questionGeneration.current;
            void speech.stop().then(async () => {
              if (disposed || generation !== questionGeneration.current || AppState.currentState !== 'active') return;
              const found = action === 'show-full-route'
                ? await speech.showFullRoute()
                : await speech.moveRouteStep(action === 'next-step' ? 1 : -1);
              if (!found) await speech.answer(voiceText('noDirections', language), speechLanguage(language));
              setStatus(found ? (speech.isMuted ? 'Route updated. Voice is muted.' : 'Route updated.') : voiceText('noDirections', language));
            }).catch(() => setStatus('Unable to play the route. Please try again.'));
          } else if (input.action === 'repeat-answer' || input.action === 'repeat-directions') {
            void repeatReply(input.action === 'repeat-directions');
          } else if (input.action === 'send-sos-location') {
            if (sendingSOS.current) return;
            sendingSOS.current = true;
            setStatus(voiceText('sosGetting', language));
            void shareSOSLocation(api, language).then(message => {
              setStatus(message); return speech.answer(message, speechLanguage(language));
            }).catch(error => {
              const message = error instanceof Error ? error.message : voiceText('sosFailed', language);
              setStatus(message); return speech.answer(message, speechLanguage(language));
            }).finally(() => { sendingSOS.current = false; });
          } else if (input.action === 'mute' || input.action === 'unmute') {
            const muted = input.action === 'mute';
            if (muted) flow.stop();
            // Apply immediately, including an answer already waiting to speak.
            void speech.setMuted(muted).catch(() => {});
            update({ speak: !muted });
            setStatus(muted ? 'Sora voice muted. Say Hey Sora, unmute to restore it.' : listeningStatus);
            if (!muted) void speech.answer(voiceText('voiceUnmuted', language), speechLanguage(language));
          } else if (input.action === 'stop-listening' || input.action === 'start-listening') {
            const enabled = input.action === 'start-listening';
            setQuestionListening(enabled);
            void speech.answer(voiceText(enabled
              ? streamPaused.current ? 'listeningOnPausedStream' : protectedListening ? 'listeningProtected' : 'listeningOn'
              : 'listeningOff', language), speechLanguage(language));
          } else if (input.action === 'start-stream') router.navigate({ pathname: '/camera', params: { mode: 'live', voiceStart: String(Date.now()) } });
          else if (input.action) void controlStream(input.action);
          else {
            setStatus(`Unrecognized Sora command: “${transcript}”`);
            void speech.answer(voiceText('notAvailable', language), speechLanguage(language));
          }
        } else void askQuestion(input.question, addressed);
      }),
      recognizer.addListener('error', event => {
        clearTimeout(commandTimer); finishCommand = undefined;
        recognizerReady.current = false; utterance.current = false;
        clearTimeout(levelTimer); voiceLevel.setListening(false);
        utterancePlayback = []; utterancePromptOverlap = false;
        clearTimeout(utteranceTimer);
        if (disposed || event.error === 'aborted' || event.error === 'no-speech') return;
        failures++;
        if (['not-allowed', 'service-not-allowed', 'language-not-supported', 'audio-capture'].includes(event.error) || failures >= 3) {
          fail('Voice listening is unavailable. Check microphone and speech permissions, then retry in Preferences.');
        }
      }),
      recognizer.addListener('end', () => {
        const complete = finishCommand; finishCommand = undefined; clearTimeout(commandTimer);
        if (!disposed && !blocked.current) complete?.();
        recognizerReady.current = false; utterance.current = false;
        clearTimeout(levelTimer); voiceLevel.setListening(false);
        voiceAudioGate.setRecognitionState(disposed || blocked.current ? 'off' : 'starting');
        utterancePlayback = []; utterancePromptOverlap = false;
        clearTimeout(utteranceTimer);
        if (!disposed && !blocked.current) { clearTimeout(timer); timer = setTimeout(start, Math.min(500 * 2 ** failures, 5000)); }
      }),
    ];
    void (async () => {
      try {
        if (!recognizer.isRecognitionAvailable()) { fail('Speech recognition is unavailable on this phone.'); return; }
        const permission = await recognizer.requestPermissionsAsync();
        if (disposed) return;
        if (!permission.granted) { fail('Allow microphone and speech recognition access in device settings to use Hey Sora.'); return; }
        // Leave a short gap after SORA speaks so its audio cannot trigger a command.
        timer = setTimeout(start, 350);
      } catch { if (!disposed) fail('Unable to enable voice listening. Retry in Preferences.'); }
    })();
    return () => { disposed = true; recognizerReady.current = false; utterance.current = false; clearTimeout(levelTimer); voiceLevel.setListening(false); voiceAudioGate.setRecognitionState('off'); clearTimeout(timer); clearTimeout(utteranceTimer); clearTimeout(commandTimer); finishCommand = undefined; subscriptions.forEach(sub => sub.remove()); recognizer.abort(); };
  }, [api, ready, tokens, preferences.onboarded, preferences.voiceCommands, preferences.wakeWordRequired, recognizer, foreground, paused, attempt, cancelQuestions, refreshStreamState, setQuestionListening, update, language, flow, audioIdle, userId, serverUrl]);
  const displayStatus = !ready || !tokens || !preferences.onboarded || !preferences.voiceCommands ? 'Voice commands are off.' : !recognizer ? Platform.OS === 'web' ? 'Voice commands are available in the mobile app.' : 'Install a new development build to enable Hey Sora voice commands.' : !foreground ? 'Voice listening pauses while SORA is in the background.' : paused ? 'Voice listening paused for audio.' : messageStatus ? messageStatus : commandsOnlyForStream ? 'Stream paused. Playback and Hey Sora commands are active.' : !preferences.handsFreeQuestions ? 'Playback and Hey Sora commands are active. Say “Hey Sora, start listening” for questions.' : thinking ? 'Thinking about your question…' : status;
  return <Context.Provider value={{ status: displayStatus, registerQuestions, registerStream, refreshStreamState, setQuestionListening, registerSearch, offerSearch, offerFeedback, retry: () => { blocked.current = false; setAttempt(value => value + 1); } }}>{children}</Context.Provider>;
}
export function useVoiceCommands() { return useContext(Context); }

// The focused screen owns the question context; background screens cannot receive it.
export function useHandsFreeQuestions(handler: QuestionHandler, contextKey?: string) {
  const { registerQuestions } = useVoiceCommands();
  const latest = useRef(handler);
  useEffect(() => { latest.current = handler; }, [handler]);
  useFocusEffect(useCallback(() => registerQuestions(question => latest.current(question), contextKey), [registerQuestions, contextKey]));
}

export function useVoiceStreamControls(handler: StreamHandler, available: boolean, paused = false) {
  const { registerStream, refreshStreamState } = useVoiceCommands();
  const latest = useRef({ handler, paused });
  useEffect(() => { latest.current = { handler, paused }; refreshStreamState(); }, [handler, paused, refreshStreamState]);
  // Keep a session controllable from Settings and other screens until it closes.
  useEffect(() => {
    if (available) return registerStream(command => latest.current.handler(command), () => latest.current.paused);
  }, [registerStream, available]);
}
