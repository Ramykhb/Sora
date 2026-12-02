import type { VoiceLanguage } from './voice-language';
import type { Answer } from './api';

const ADVICE = {
  en: {
    ground: "The ground isn't visible—tilt the camera slightly downward and try again.",
    dark: 'The image looks too dark. Move toward better light and try again.',
    blur: 'The image looks blurry. Hold the camera steady, let it focus, and try again.',
    partial: 'Part of the subject is outside the view. Move back slightly and center it in the frame.',
    stale: 'A fresh view was not available. Hold the camera steady and ask again.',
    generic: 'For a clearer answer, center what you want to identify, hold the camera steady, and try again in good light.',
  },
  fr: {
    ground: 'Le sol n’est pas visible. Inclinez légèrement la caméra vers le bas et réessayez.',
    dark: 'L’image est trop sombre. Déplacez-vous vers un meilleur éclairage et réessayez.',
    blur: 'L’image est floue. Tenez la caméra immobile, laissez-la faire la mise au point, puis réessayez.',
    partial: 'Une partie du sujet est hors du champ. Reculez légèrement et centrez-le dans le cadre.',
    stale: 'Aucune vue récente n’était disponible. Tenez la caméra immobile et posez de nouveau la question.',
    generic: 'Pour une réponse plus claire, centrez ce que vous voulez identifier, tenez la caméra immobile et réessayez avec un bon éclairage.',
  },
  ar: {
    ground: 'الأرض غير ظاهرة. أمل الكاميرا قليلاً إلى الأسفل وحاول مرة أخرى.',
    dark: 'الصورة شديدة الظلمة. انتقل إلى إضاءة أفضل وحاول مرة أخرى.',
    blur: 'الصورة غير واضحة. ثبّت الكاميرا وانتظر التركيز ثم حاول مرة أخرى.',
    partial: 'جزء من الهدف خارج الإطار. تراجع قليلاً وضعه في وسط الإطار.',
    stale: 'لم تتوفر صورة حديثة. ثبّت الكاميرا واطرح السؤال مرة أخرى.',
    generic: 'للحصول على إجابة أوضح، ضع ما تريد التعرف عليه في وسط الإطار، وثبّت الكاميرا، وحاول مجدداً في إضاءة جيدة.',
  },
} as const;

/** Recapture advice belongs to current-view questions, not saved observations. */
export function isHistoricalQuestion(question: string): boolean {
  return /\b(?:earlier|previous|ago|remember|last\s+\w+\s+(?:minutes?|hours?)|pass[ée]|pr[ée]c[ée]dent|dernières?|tout à l'heure)\b|il y a\s+\w+\s+(?:minutes?|heures?)|(?:^|\s)(?:قبل\s+قليل|(?:قبل|من|منذ|خلال\s+(?:آخر|اخر))\s+\S+\s*(?:دقائق|دقيقة|دقايق|ساعات|ساعة)|سابق)/i.test(question)
    || /(?:\bdid\s+(?:i|we)\s+(?:see|pass|notice)|\b(?:saw|had seen|was|were)|\b(?:ai-je|j'ai|avons-nous)\s+(?:vu|pass[ée])|رأيت|شفت)[^?.!]{0,80}(?:\bbefore\b|\bavant\b|قبل)/i.test(question)
    || /(?:\b(?:around|about|between|at|vers|entre|a)\s+|(?:حوالي|بين|الساعة)\s+)(?:الساعة\s+)?[0-9٠-٩۰-۹]{1,2}\s*(?::\s*[0-9٠-٩۰-۹]{1,2}|h\s*[0-9]{1,2}|\s*(?:a\.?m\.?|p\.?m\.?|صباح|مساء))/i.test(question);
}

const READING = {
  en: {
    detected: 'Text detected', none: 'No text confidently detected', unreadable: 'Text may be visible, but is unreadable',
    partial: 'Some text is readable. Other parts may be unclear.', timeout: 'Reading timed out', unavailable: 'Text reading is unavailable',
    retry: 'Try again with a smaller area of text in the camera view.', busy: 'Text reading is busy. Try again in a moment.',
    dark: 'There isn’t enough light to read the text clearly. Try again in better light.',
    blur: 'The text looks blurry. Hold the camera steady, let it focus, and try again.',
    contrast: 'The image has low contrast. Try more even light and avoid glare.',
    crop: 'Some text is near the edge. Part of the page may be outside the image. Center the page and try again.',
    small: 'The text appears small. Bring the camera a little closer and keep the text in view.',
    generic: 'Keep the text in view and try again with steady, even lighting.',
  },
  fr: {
    detected: 'Texte détecté', none: 'Aucun texte détecté avec certitude', unreadable: 'Le texte semble visible, mais reste illisible',
    partial: 'Une partie du texte est lisible. Le reste peut être flou ou incomplet.', timeout: 'Délai de lecture dépassé', unavailable: 'La lecture de texte est indisponible',
    retry: 'Réessayez en cadrant une zone de texte plus petite.', busy: 'La lecture est occupée. Réessayez dans un instant.',
    dark: 'La lumière est insuffisante pour lire le texte. Réessayez avec un meilleur éclairage.',
    blur: 'Le texte semble flou. Tenez la caméra immobile, laissez-la faire la mise au point, puis réessayez.',
    contrast: 'L’image manque de contraste. Essayez un éclairage uniforme et évitez les reflets.',
    crop: 'Le texte est près du bord. Une partie de la page est peut-être hors du cadre. Centrez la page et réessayez.',
    small: 'Le texte semble petit. Rapprochez un peu la caméra en gardant le texte dans le cadre.',
    generic: 'Gardez le texte dans le cadre et réessayez avec un éclairage uniforme.',
  },
  ar: {
    detected: 'تم اكتشاف نص', none: 'لم يتم اكتشاف نص بوضوح كافٍ', unreadable: 'قد يظهر نص، لكنه غير مقروء',
    partial: 'يمكن قراءة بعض النص. وقد تكون أجزاء منه غير واضحة.', timeout: 'انتهت مهلة قراءة النص', unavailable: 'قراءة النص غير متاحة',
    retry: 'حاول مرة أخرى مع إظهار مساحة أصغر من النص.', busy: 'خدمة القراءة مشغولة. حاول مجدداً بعد قليل.',
    dark: 'الإضاءة لا تكفي لقراءة النص بوضوح. حاول مرة أخرى بإضاءة أفضل.',
    blur: 'يبدو النص غير واضح. ثبّت الكاميرا وانتظر ضبط التركيز ثم حاول مرة أخرى.',
    contrast: 'تباين الصورة ضعيف. جرّب إضاءة متساوية وتجنّب الانعكاسات.',
    crop: 'بعض النص قريب من الحافة. قد يكون جزء من الصفحة خارج الصورة. وسّط الصفحة وحاول مرة أخرى.',
    small: 'يبدو النص صغيراً. قرّب الكاميرا قليلاً مع إبقاء النص داخل الإطار.',
    generic: 'أبقِ النص داخل الإطار وحاول مجدداً بإضاءة متساوية.',
  },
} as const;

export function readingFeedback(text: string, warnings: readonly string[], language: VoiceLanguage) {
  const copy = READING[language];
  const partial = !!text && warnings.includes('ocr_partial');
  if (!text && warnings.includes('ocr_timeout')) return { status: copy.timeout, tip: copy.retry };
  if (!text && warnings.includes('ocr_busy')) return { status: copy.unavailable, tip: copy.busy };
  if (!text && warnings.includes('ocr_unavailable')) return { status: copy.unavailable, tip: null };
  const quality = !text || partial;
  const tip = quality && warnings.includes('too_dark') ? copy.dark
    : quality && warnings.includes('too_blurry') ? copy.blur
    : quality && warnings.includes('ocr_low_contrast') ? copy.contrast
    : warnings.includes('ocr_possible_crop') ? copy.crop
    : warnings.includes('ocr_text_small') ? copy.small
    : quality ? copy.generic : null;
  const unreadable = warnings.includes('ocr_unreadable') || warnings.includes('ocr_possible_crop') || warnings.includes('ocr_text_small');
  return { status: text ? partial ? copy.partial : copy.detected : unreadable ? copy.unreadable : copy.none, tip };
}

const STALE_CODES = ['current_view_timeout', 'evidence_expired_during_inference', 'current_view_unavailable', 'gemini_evidence_stale'];
const HIDDEN_CODES = new Set([...STALE_CODES, 'too_dark', 'too_blurry', 'ocr_low_contrast', 'ocr_no_text',
  'ocr_partial', 'ocr_unreadable', 'ocr_possible_crop', 'ocr_text_small', 'ocr_busy', 'ocr_unavailable',
  'ocr_timeout', 'historical_evidence', 'metadata_history', 'watch_history', 'task_handles_feedback',
  'target_not_visible', 'scene_uncertain', 'quality_override']);
export const technicalWarnings = (warnings: readonly string[]) => warnings.filter(code => !HIDDEN_CODES.has(code));

const CONNECTION = {
  en: { unavailable: 'The live camera connection was lost. Wait for it to reconnect or restart live assistance.', recovered: 'Live assistance has reconnected.' },
  fr: { unavailable: 'La caméra a perdu la connexion. Attendez la reconnexion ou relancez l’assistance en direct.', recovered: 'L’assistance en direct est reconnectée.' },
  ar: { unavailable: 'انقطع اتصال الكاميرا. انتظر عودة الاتصال أو أعد تشغيل المساعدة المباشرة.', recovered: 'عاد اتصال المساعدة المباشرة.' },
} as const;
export const connectionFeedback = (status: 'unavailable' | 'recovered', language: VoiceLanguage) => CONNECTION[language][status];

export class CameraConnectionFeedback {
  private previous: boolean | undefined;
  confirm(ready: boolean) {
    const previous = this.previous;
    if (ready || previous !== undefined) this.previous = ready;
    if (previous === undefined || previous === ready) return null;
    return ready ? 'recovered' : 'unavailable';
  }
}

export function answerFeedback(answer: Answer) {
  const warnings = answer.processing_warnings;
  if (warnings.includes('historical_evidence') || warnings.includes('task_handles_feedback') || isHistoricalQuestion(answer.question)) return null;
  const reading = /\b(?:read|text|lis|lire|texte)\b|اقرأ|إقرأ|النص|شو مكتوب/i.test(answer.question);
  const walking = !reading && /\b(?:walk|cross|path|ground|stairs?|obstacle|curb|marcher|traverser|sol|escalier|passage)\b|المشي|العبور|الطريق|المسار|الأرض|عائق/i.test(answer.question);
  if (warnings.some(code => ['ocr_partial', 'ocr_unreadable', 'ocr_busy', 'ocr_unavailable', 'ocr_timeout'].includes(code))) {
    return readingFeedback('', warnings, answer.language).tip;
  }
  if (reading && answer.uncertain && answer.evidence_frame_ids.length && !warnings.some(code => STALE_CODES.includes(code))) {
    return readingFeedback('', warnings, answer.language).tip;
  }
  return cameraFeedback(answer.uncertain, answer.answer, warnings,
    answer.evidence_frame_ids.length > 0 || warnings.some(code => STALE_CODES.includes(code)), answer.language, walking ? 'walking' : 'scene');
}

/** Actionable recapture advice grounded in an uncertain visual answer. */
export function cameraFeedback(uncertain: boolean, answer: string, warnings: readonly string[] = [], visualContext = true, language: VoiceLanguage = 'en', task: 'walking' | 'scene' = 'walking'): string | null {
  if (!uncertain || !visualContext) return null;
  const text = answer.toLowerCase();
  const advice = ADVICE[language];
  if (warnings.some(code => STALE_CODES.includes(code))) return advice.stale;
  if (warnings.includes('too_dark')) return advice.dark;
  if (warnings.includes('too_blurry')) return advice.blur;
  if (warnings.includes('target_not_visible')) return {
    en: 'Show the area where you expect to see the object and try again.',
    fr: 'Montrez la zone où vous pensez voir l’objet et réessayez.',
    ar: 'وجّه الكاميرا نحو المكان الذي تتوقّع ظهور الجسم فيه وحاول مجدداً.',
  }[language];
  if (task === 'walking' && (
    (/ground|floor|walking surface|path ahead/.test(text) && /not visible|isn't visible|can't see|cannot see|out of (?:the )?(?:view|frame)|not shown|unclear/.test(text))
    || (/sol|surface|passage/.test(text) && /pas visible|invisible|non visible|hors (?:du )?(?:champ|cadre)|impossible de voir|peu visible/.test(text))
    || (/(?:الأرض|أرضية|المسار)/.test(text) && /غير مرئي|لا يظهر|خارج الإطار|غير واضح/.test(text))
  )) {
    return advice.ground;
  }
  if (/too dark|low light|poor lighting|not enough light|underexposed|dim image|image is dark|sombre|obscur|peu de lumière|éclairage faible|مظلم|مظلمة|إضاءة ضعيفة|قاتم/.test(text)) {
    return advice.dark;
  }
  if (/blurr|out of focus|motion blur|shak|flou|brouill|secou|bougé|ضبابي|غير حاد|اهتزاز|مهزوز/.test(text)) {
    return advice.blur;
  }
  if (/partially (?:visible|hidden)|cut off|out of (?:the )?frame|not fully visible|partiellement|coupé|hors (?:du )?(?:champ|cadre)|pas entièrement|جزء|جزئي|خارج الإطار|غير كامل/.test(text)) {
    return advice.partial;
  }
  return advice.generic;
}

export function obstacleFailureMessage(code: string) {
  const reason = code === 'gemini_quota_exhausted'
    ? 'Gemini detection quota is exhausted. Retrying automatically.'
    : code === 'gemini_timeout'
      ? 'Gemini detection timed out. Retrying automatically.'
      : 'Gemini obstacle detection is temporarily unavailable. Retrying automatically.';
  return `${reason} Using limited local object warnings; saved alert requests are paused.`;
}
