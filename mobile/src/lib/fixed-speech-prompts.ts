import { fixedMessageTexts } from './message-text';
import { fixedVoiceTexts, speechText, VOICE_LANGUAGES } from './voice-language';

// Generate from the same translations used by the UI so a wording change cannot
// accidentally play an older recording. Personal names and message bodies stay live.
export function fixedSpeechPrompts() {
  return VOICE_LANGUAGES.flatMap(({ id: language }) => {
    const seen = new Set<string>();
    return [
      ...fixedVoiceTexts(language).map(([id, text]) => ({ id: `${language}-voice-${id}`, language, text })),
      ...fixedMessageTexts(language).map(([id, text]) => ({ id: `${language}-message-${id}`, language, text })),
    ].map(prompt => ({ ...prompt, text: speechText(prompt.text, language) }))
      .filter(({ text }) => { if (seen.has(text)) return false; seen.add(text); return true; });
  });
}
