import { setAudioModeAsync } from 'expo-audio';
import { SpeechController } from './speech-policy';
import { voiceAudioGate } from './voice-commands';
import { speechText } from './voice-language';
import { serverSpeech } from './server-speech';

let audioGeneration = 0;
let releaseAudio: (() => void) | undefined;
export const speech = new SpeechController({
  async stop() {
    audioGeneration++;
    const release = releaseAudio;
    releaseAudio = undefined;
    try { serverSpeech.stop(); } finally { release?.(); }
  },
  async speak(text, options) {
    const generation = ++audioGeneration;
    releaseAudio?.();
    const release = voiceAudioGate.playback(text);
    releaseAudio = release;
    const done = (callback?: () => void) => {
      release();
      if (releaseAudio === release) releaseAudio = undefined;
      callback?.();
    };
    try {
      let audioReady: Promise<void> | undefined;
      const prepareAudio = async () => {
        audioReady ??= (async () => {
          const ready = await voiceAudioGate.waitForRecognitionReady();
          if (generation !== audioGeneration) return;
          if (!ready) await setAudioModeAsync({ allowsRecording: voiceAudioGate.recognitionExpected, playsInSilentMode: true });
        })();
        await audioReady;
        if (options.stillRelevant?.() === false) throw new Error('Speech evidence expired');
      };
      const callbacks = {
        onDone: () => done(options.onDone),
        onError: (error: Error) => done(() => options.onError?.(error)),
      };
      const language = options.language.toLowerCase().split(/[-_]/)[0];
      const handled = await serverSpeech.speak(
        speechText(text, options.language), callbacks, prepareAudio, language, options.private,
      );
      if (generation !== audioGeneration) { done(); return; }
      if (!handled) throw new Error('Supertonic speech is unavailable. Please try again.');
    } catch (error) {
      if (options.stillRelevant?.() === false) { done(options.onStopped); return; }
      done(() => options.onError?.(error instanceof Error ? error : new Error('Supertonic speech failed')));
    }
  },
});
