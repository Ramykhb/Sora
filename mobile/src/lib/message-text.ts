// What Sora says during the voice message flow.
import { voiceLanguage, type VoiceLanguage } from './voice-language';

const english = {
  announceOne: 'You have a message from {name}. Do you want to hear it?',
  announceMany: 'You have {count} messages from {name}. Do you want to hear them?',
  askReply: 'Do you want to reply?',
  countdownIntro: 'OK. Speak after the countdown.',
  countdown3: 'Three',
  countdown2: 'two',
  countdown1: 'one',
  sent: 'Your message was sent to {name}.',
  notSent: 'Your message was not sent. Do you want to try again?',
  contactGone: 'Your message was not sent. {name} is no longer your contact.',
  composeIntro: 'OK. Speak your message for {name} after the countdown.',
  confirmCompose: 'Do you want to send a message to {name}?',
  confirmWhich: 'Do you mean {name}, {email}?',
  noContact: 'You have no contact named {name}.',
  noSpeech: 'I didn\'t hear anything. Do you want to try again?',
  nothingSent: 'Nothing was sent.',
  cancelled: 'Cancelled. Nothing was sent.',
  interruptedReply: 'Your recording was interrupted. Do you want to try again?',
  noText: 'This message has no text.',
  noUnread: 'You have no new messages.',
  allReplied: 'You have replied to every message.',
  unrepliedSummary: 'You haven\'t replied to: {list}.',
  unrepliedItem: '{count} from {name}',
  hearAgain: 'Do you want to hear the messages from {name} again?',
  contactRequest: '{name}, {email}, wants to message you. If you accept, they will receive recordings of your voice replies. Do you accept?',
  accepted: 'Contact added.',
  declined: 'Request declined.',
  failed: 'I couldn\'t reach your messages. Please try again.',
  // Shown and told to the screen reader, never said by Sora.
  muted: 'Sora is muted. Say Hey Sora, unmute to use messages.',
  sending: 'Sending your message to {name}…',
};
export type MessageKey = keyof typeof english;
const messages: Record<VoiceLanguage, Record<MessageKey, string>> = {
  en: english,
  ar: {
    announceOne: 'لديك رسالة من {name}. هل تريد سماعها؟',
    // The count follows the noun so that the sentence is correct for any number.
    announceMany: 'لديك رسائل من {name}، عددها {count}. هل تريد سماعها؟',
    askReply: 'هل تريد الرد؟',
    countdownIntro: 'حسناً. تحدث بعد العد التنازلي.',
    countdown3: 'ثلاثة',
    countdown2: 'اثنان',
    countdown1: 'واحد',
    sent: 'تم إرسال رسالتك إلى {name}.',
    notSent: 'لم يتم إرسال رسالتك. هل تريد المحاولة مرة أخرى؟',
    contactGone: 'لم يتم إرسال رسالتك. لم يعد {name} من جهات اتصالك.',
    composeIntro: 'حسناً. قل رسالتك إلى {name} بعد العد التنازلي.',
    confirmCompose: 'هل تريد إرسال رسالة إلى {name}؟',
    confirmWhich: 'هل تقصد {name}، {email}؟',
    noContact: 'ليس لديك جهة اتصال باسم {name}.',
    noSpeech: 'لم أسمع شيئاً. هل تريد المحاولة مرة أخرى؟',
    nothingSent: 'لم يتم إرسال أي شيء.',
    cancelled: 'تم الإلغاء. لم يتم إرسال أي شيء.',
    interruptedReply: 'انقطع التسجيل. هل تريد المحاولة مرة أخرى؟',
    noText: 'هذه الرسالة لا تحتوي على نص.',
    noUnread: 'ليس لديك رسائل جديدة.',
    allReplied: 'لقد رددت على كل الرسائل.',
    unrepliedSummary: 'لم ترد على: {list}.',
    unrepliedItem: '{count} من {name}',
    hearAgain: 'هل تريد سماع الرسائل من {name} مرة أخرى؟',
    contactRequest: '{name}، {email}، يريد مراسلتك. إذا وافقت، فسيتلقى تسجيلات لردودك الصوتية. هل توافق؟',
    accepted: 'تمت إضافة جهة الاتصال.',
    declined: 'تم رفض الطلب.',
    failed: 'تعذر الوصول إلى رسائلك. حاول مرة أخرى.',
    muted: 'صوت سورا مكتوم. قل «يا سورا، ألغِ كتم الصوت» لاستخدام الرسائل.',
    sending: 'جارٍ إرسال رسالتك إلى {name}…',
  },
  fr: {
    announceOne: 'Vous avez un message de {name}. Voulez-vous l’écouter ?',
    announceMany: 'Vous avez {count} messages de {name}. Voulez-vous les écouter ?',
    askReply: 'Voulez-vous répondre ?',
    countdownIntro: 'D’accord. Parlez après le compte à rebours.',
    countdown3: 'Trois',
    countdown2: 'deux',
    countdown1: 'un',
    sent: 'Votre message a été envoyé à {name}.',
    notSent: 'Votre message n’a pas été envoyé. Voulez-vous réessayer ?',
    contactGone: 'Votre message n’a pas été envoyé. {name} ne fait plus partie de vos contacts.',
    composeIntro: 'D’accord. Dites votre message pour {name} après le compte à rebours.',
    confirmCompose: 'Voulez-vous envoyer un message à {name} ?',
    confirmWhich: 'Voulez-vous dire {name}, {email} ?',
    noContact: 'Vous n’avez aucun contact nommé {name}.',
    noSpeech: 'Je n’ai rien entendu. Voulez-vous réessayer ?',
    nothingSent: 'Rien n’a été envoyé.',
    cancelled: 'Annulé. Rien n’a été envoyé.',
    interruptedReply: 'Votre enregistrement a été interrompu. Voulez-vous réessayer ?',
    noText: 'Ce message ne contient pas de texte.',
    noUnread: 'Vous n’avez aucun nouveau message.',
    allReplied: 'Vous avez répondu à tous les messages.',
    unrepliedSummary: 'Vous n’avez pas répondu à : {list}.',
    unrepliedItem: '{count} de {name}',
    hearAgain: 'Voulez-vous réécouter les messages de {name} ?',
    contactRequest: '{name}, {email}, souhaite vous envoyer des messages. Si vous acceptez, cette personne recevra des enregistrements de vos réponses vocales. Acceptez-vous ?',
    accepted: 'Contact ajouté.',
    declined: 'Demande refusée.',
    failed: 'Impossible d’accéder à vos messages. Réessayez.',
    muted: 'Sora est en sourdine. Dites « Hé Sora, rétablis le son » pour utiliser les messages.',
    sending: 'Envoi de votre message à {name}…',
  },
};
export function messageText(key: MessageKey, language: VoiceLanguage = voiceLanguage(), values: { name?: string; count?: number; email?: string; list?: string } = {}) {
  return messages[language][key].replace(/\{(name|count|email|list)\}/g, (_, field: keyof typeof values) => String(values[field] ?? ''));
}

// Only literal app prompts and the built-in Dashboard recipient are reusable audio.
export function fixedMessageTexts(language: VoiceLanguage) {
  return Object.entries(messages[language])
    .filter(([key]) => key !== 'muted' && key !== 'sending')
    .map(([key, text]) => [key, text.replace(/\{name\}/g, 'Dashboard')])
    .filter(([, text]) => !/[{}]/.test(text));
}
