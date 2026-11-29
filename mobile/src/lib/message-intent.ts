// Fixed phrases for voice messages, in English, French and Arabic including Lebanese.
// Every phrase must match the whole utterance, so that a question is never taken as consent.
// Patterns are written as `normalize` leaves text: no accents or Arabic marks, أ as ا,
// ى as ي, ة as ه, ئ as ي, and punctuation as spaces.
import { isSOSLocationCommand, normalize, parse } from './voice-commands';

const phrases = (...values: string[]) => new Set(values.map(normalize));
const YES = phrases(
  'yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'of course', 'please do', 'yes please', 'yes sure', 'yeah sure',
  'oui', 'ouais', 'd’accord', 'oui d’accord', 'bien sûr', 'oui bien sûr', 'oui merci', 'oui s’il te plaît', 'oui s’il vous plaît', 'volontiers',
  'نعم', 'ايه', 'إي', 'أيوه', 'أيوا', 'أكيد', 'ايه أكيد', 'طبعا', 'تمام', 'ماشي', 'أوكي', 'اوكيه',
  'نعم من فضلك', 'ايه من فضلك', 'نعم لو سمحت', 'ايه عمول معروف',
);
const NO = phrases(
  'no', 'nope', 'nah', 'no thanks', 'no thank you', 'not now', 'no not now',
  'non', 'non merci', 'pas maintenant', 'non pas maintenant',
  'لا', 'كلا', 'لا شكرا', 'ليس الآن', 'مش هلق', 'مش هلأ', 'لا مش هلق', 'لا مش هلأ',
);
export function yesNo(transcript: string): 'yes' | 'no' | null {
  const words = normalize(transcript);
  return YES.has(words) ? 'yes' : NO.has(words) ? 'no' : null;
}

const CANCEL = phrases('cancel', 'annuler', 'إلغاء');
export function isCancel(text: string) { return CANCEL.has(normalize(text)); }

const PLEASE = '(?: please| s il te plait| s il vous plait| من فضلك| لو سمحت| عمول معروف| اذا بتريد)?';
const whole = (...bodies: string[]) => new RegExp(`^(?:${bodies.join('|')})${PLEASE}$`);
const UNREAD = whole(
  '(?:do i have|are there|have i got)(?: any)?(?: new| unread)? messages', 'any(?: new| unread)? messages',
  '(?:read|check|play)(?: me)?(?: my| the)?(?: new| unread)? messages?',
  '(?:est ce que j ai|ai je|j ai)(?: des| de nouveaux| un)?(?: nouveaux| nouveau)? messages?',
  '(?:lis|lisez|ecoute|ecouter|lire)(?: moi)? (?:mes|les)(?: nouveaux)? messages',
  '(?:هل )?(?:عندي|لدي|في|في عندي|عندي شي|في شي|وصلني|وصلتني)(?: اي| شي)? (?:رسايل|رساله)(?: جديده)?',
  '(?:اقرا|اقري|قرالي|سمعني)(?: لي)? (?:رسايلي|رسالتي|الرسايل|رسايل)(?: الجديده)?',
);
const UNREPLIED = whole(
  'did i not (?:reply|respond) to any(?: of my)? messages', 'did i miss (?:replying to )?any messages',
  '(?:which|what) messages (?:haven ?t i|have i not|did i not|didn ?t i) (?:replied|reply|responded|respond|answered|answer)(?: to)?',
  '(?:(?:do i have|are there)(?: any)? )?(?:unanswered|unreplied) messages',
  'a quels messages (?:(?:est ce que )?(?:je n ai pas|j ai pas)|n ai je pas)(?: encore)? repondu',
  '(?:quels messages sont|(?:est ce que j ai|ai je)(?: des)? messages) sans reponse',
  '(?:علي )?اي رسايل (?:لم|ما) (?:ارد|رديت)(?: عليها| بعد)?',
  '(?:هل )?(?:في|هناك|عندي)(?: اي| شي)? (?:رسايل|رساله) (?:لم ارد|ما رديت) (?:عليها|عليهن|عليهم)',
  '(?:شو |ما هي )?الرسايل (?:التي|اللي|يلي) (?:لم ارد|ما رديت) (?:عليها|عليهن|عليهم)',
);
export function messageQuery(transcript: string): 'unread' | 'unreplied' | null {
  const { words } = parse(transcript);
  return UNREAD.test(words) ? 'unread' : UNREPLIED.test(words) ? 'unreplied' : null;
}

// The first group is the request, the second the spoken name.
const compose = (request: string) => new RegExp(`^(${request}) (.+?)${PLEASE}$`);
const COMPOSE = [
  compose('send (?:a |an )?(?:new )?(?:voice )?(?:message|text) to|chat with'),
  // "Message" and "text" also start ordinary sentences, which are not names.
  compose('(?:message|text)(?! (?:me|us|you|is|on|in|of|at|for|from|about|says?|reads?|this|that|these|the|a|an|and|it|to)(?: |$))'),
  compose('(?:envoie|envoyer|envoyez) (?:un )?(?:message|texto|sms) a|(?:ecris|ecrire|ecrivez)(?: un message)? a|discute(?:r)? avec'),
  // An attached ل ("لسامي") stays in the name; matchContacts removes it if needed.
  compose('(?:ارسل|ابعت|ابعث|بعات) (?:رساله|مسج)(?: (?:الي|ل)(?= )|(?= ل))|راسل|راسلي|احكي مع|حاكي|دردش مع|تحدث مع'),
];
const count = (words: string) => words.split(' ').length;
export function composeTarget(transcript: string): string | null {
  if (isSOSLocationCommand(transcript)) return null;
  // Keep each word's place so that the name is spoken back as it was written.
  const tokens = [...transcript.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
    .flatMap(match => normalize(match[0]).split(' ').filter(Boolean)
      .map(word => ({ word, start: match.index, end: match.index + match[0].length })));
  const all = tokens.map(token => token.word).join(' ');
  const { words } = parse(all);
  for (const pattern of COMPOSE) {
    const match = pattern.exec(words);
    if (!match) continue;
    const wakeWords = tokens.length - count(words);
    const first = wakeWords + count(match[1]);
    return transcript.slice(tokens[first].start, tokens[first + count(match[2]) - 1].end);
  }
  return null;
}

export function matchContacts<T extends { nickname: string; display_name: string }>(spoken: string, contacts: T[]): T[] {
  const find = (name: string) => name ? contacts.filter(contact => {
    const full = normalize(contact.display_name);
    return [normalize(contact.nickname ?? ''), full, full.split(' ')[0]].includes(name);
  }) : [];
  const name = normalize(spoken);
  const matches = find(name);
  // Try the name as heard first: it may itself start with ل, as "ليلى" does.
  return matches.length || !name.startsWith('ل') ? matches : find(name.slice(1).trim());
}
