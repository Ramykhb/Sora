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
  // A question is never consent: «إيه؟» asks "what?".
  if (/[?؟]/.test(transcript)) return null;
  // "Hey Sora, yes" is the same answer, and so is "oui oui".
  const words = once(parse(transcript).words);
  return YES.has(words) ? 'yes' : NO.has(words) ? 'no' : null;
}

// A phrase said several times over, exactly, counts once.
function once(words: string) {
  const tokens = words.split(' ');
  for (let size = 1; size <= tokens.length / 2; size++) {
    if (tokens.length % size === 0 && tokens.every((token, index) => token === tokens[index % size])) return tokens.slice(0, size).join(' ');
  }
  return words;
}

const CANCEL = phrases('cancel', 'cancel it', 'cancel that', 'cancel please', 'annuler', 'annule', 'annulez', 'إلغاء', 'ألغِ', 'الغي');
export function isCancel(text: string) { return CANCEL.has(parse(text).words); }

const PLEASE = '(?: please| s il te plait| s il vous plait| من فضلك| لو سمحت| عمول معروف| اذا بتريد)?';
const whole = (...bodies: string[]) => new RegExp(`^(?:${bodies.join('|')})${PLEASE}$`);
const UNREAD = whole(
  '(?:do i have|are there|have i got)(?: any)?(?: new| unread)? messages', 'any(?: new| unread)? messages',
  // "The message" may be something in view, so one message must be "my" message.
  '(?:read|check|play)(?: me)?(?: my(?: new| unread)? messages?|(?: the)?(?: new| unread)? messages)',
  '(?:est ce que j ai|ai je|j ai)(?: des| de nouveaux| un)?(?: nouveaux| nouveau)? messages?',
  '(?:lis|lisez|ecoute|ecouter|lire)(?: moi)? (?:mes|les)(?: nouveaux)? messages',
  '(?:هل )?(?:عندي|لدي|في عندي|عندي شي|وصلني|وصلتني)(?: اي| شي)? (?:رسايل|رساله)(?: جديده)?',
  '(?:هل )?(?:في|في شي)(?: اي| شي)? رسايل(?: جديده)?',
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

// The first group is the request, the second the spoken name. A request is explicit
// when it clearly asks to send; other wording also starts questions about the camera.
const compose = (explicit: boolean, request: string) => ({ explicit, pattern: new RegExp(`^(${request}) (.+?)${PLEASE}$`) });
const COMPOSE = [
  compose(true, 'send (?:a |an )?(?:new )?(?:voice )?(?:message|text)(?: to)?'),
  compose(false, 'chat with'),
  // "Message" and "text" also start ordinary sentences, which are not names.
  compose(false, '(?:message|text)(?! (?:you|is|on|in|of|at|for|from|about|says?|reads?|this|that|these|a|an|and|it|to)(?: |$))'),
  compose(true, '(?:envoie|envoyer|envoyez) (?:un )?(?:message|texto|sms) (?:a|au)|(?:ecris|ecrire|ecrivez)(?: un message)? a'),
  compose(false, 'discute(?:r)? avec'),
  // An attached ل ("لسامي") stays in the name; matchContacts removes it if needed.
  compose(true, '(?:ارسل|ابعت|ابعث|بعات) (?:رساله|مسج)(?: (?:الي|ل)(?= )|(?= ل))'),
  compose(false, 'راسل|راسلي|احكي مع|حاكي|دردش مع|تحدث مع'),
];
// Places, descriptions, question words and pronouns. Some names start with them too
// ("Le", "La Toya", «لي»), so such a name is flagged and only a matching contact makes it one.
const NOT_A_NAME = new RegExp(`^(?:${[
  'here|there|above|below|over|under|near|written|color|size|what|who|where|me|us|the',
  'ici|la|le|les|l|dessus|dessous|au dessus|au dessous|en dessous|sous|sur|pres|ecrit|ecrite|couleur|taille|quoi|que|qui|ou|moi|nous',
  'هنا|هناك|هون|هونيك|فوق|تحت|قرب|بالقرب|جنب|مكتوب|المكتوب|لون|اللون|حجم|الحجم|شو|ماذا|ما|مين|من|لمين|وين|اين|انا|نحن|احنا|نحنا|لي|لنا',
].join('|')})(?: |$)`);
const count = (words: string) => words.split(' ').length;
export type ComposeTarget = { name: string; explicit: boolean; unlikely?: true };
export function composeTarget(transcript: string): ComposeTarget | null {
  if (isSOSLocationCommand(transcript)) return null;
  // Keep each word's place so that the name is spoken back as it was written.
  const tokens = [...transcript.matchAll(/[\p{L}\p{M}\p{N}]+/gu)]
    .flatMap(match => normalize(match[0]).split(' ').filter(Boolean)
      .map(word => ({ word, start: match.index, end: match.index + match[0].length })));
  const all = tokens.map(token => token.word).join(' ');
  const { words } = parse(all);
  for (const { explicit, pattern } of COMPOSE) {
    const match = pattern.exec(words);
    if (!match) continue;
    const wakeWords = tokens.length - count(words);
    const first = wakeWords + count(match[1]);
    const name = transcript.slice(tokens[first].start, tokens[first + count(match[2]) - 1].end);
    if (name.split(/\s+/).length > 4) return null;
    // Dashboard is the built-in account recipient, even before the first inbox poll.
    const dashboard = DASHBOARD_NAMES.some(alias => normalize(alias) === normalize(name));
    const request = { name, explicit: explicit || dashboard };
    return NOT_A_NAME.test(match[2]) && !dashboard ? { ...request, unlikely: true as const } : request;
  }
  return null;
}

export const DASHBOARD_NAMES = ['Dashboard', 'dash board', 'dash bored', 'the dashboard', 'the dash board', 'the dash bored', 'tableau de bord', 'le tableau de bord', 'داشبورد', 'داش بورد', 'الداشبورد', 'الداش بورد', 'لوحة التحكم'];

export function matchContacts<T extends { nickname: string; display_name: string }>(spoken: string, contacts: T[]): T[] {
  const find = (name: string) => name ? contacts.filter(contact => {
    const full = normalize(contact.display_name);
    return [normalize(contact.nickname ?? ''), full, full.split(' ')[0],
      ...(full === 'dashboard' ? DASHBOARD_NAMES.map(normalize) : [])].includes(name);
  }) : [];
  const name = normalize(spoken);
  const matches = find(name);
  // Try the name as heard first: it may itself start with ل, as "ليلى" does.
  return matches.length || !name.startsWith('ل') ? matches : find(name.slice(1).trim());
}
