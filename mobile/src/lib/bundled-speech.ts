import { FIXED_SPEECH_ASSETS } from './fixed-speech-assets';
import { speechText } from './voice-language';

const sources = new Map(FIXED_SPEECH_ASSETS.map(({ language, text, source }) => [`${language}\0${text}`, source]));

export function fixedSpeechSource(text: string, language: string): number | undefined {
  const base = language.toLowerCase().split(/[-_]/)[0];
  return sources.get(`${base}\0${speechText(text, base)}`);
}
