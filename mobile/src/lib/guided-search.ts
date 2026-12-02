import type { Language } from './api';

export type SearchStatus = 'searching' | 'visible' | 'centered' | 'possible' | 'uncertain'
  | 'multiple' | 'lost' | 'not_visible' | 'unavailable' | 'paused' | 'cancelled' | 'expired' | 'camera_ended';
export type SearchSide = 'left' | 'center' | 'right';
export type GuidedSearch = {
  id: string;
  target: string;
  language: Language;
  mode: 'local' | 'cloud';
  status: SearchStatus;
  horizontal: SearchSide | null;
  vertical: 'top' | 'middle' | 'bottom' | null;
  choices: SearchSide[];
  message: string;
  revision: number;
  expires_at: string;
  evidence_until: string | null;
  observed_at: string | null;
  updated_at: string;
  reacquired: boolean;
};
export type GuidedReply = { search: GuidedSearch | null; message: string; language: Language };
export type GuidedCommandResult = GuidedReply & { stillRelevant?: () => boolean };

export function terminalSearch(status: SearchStatus) {
  return status === 'cancelled' || status === 'expired' || status === 'camera_ended';
}

export function evidenceStatus(status: SearchStatus) {
  return ['visible', 'centered', 'possible', 'uncertain', 'multiple', 'lost', 'not_visible'].includes(status);
}

export function freshGuidance(value: GuidedSearch, now: number) {
  if (terminalSearch(value.status)) return now < Date.parse(value.updated_at) + 5000;
  if (now >= Date.parse(value.expires_at)) return false;
  return !evidenceStatus(value.status) || !!value.evidence_until && now < Date.parse(value.evidence_until);
}

export function unavailableSearch(language: Language) {
  return {
    en: 'Start a live camera session to search. Say “Hey Sora, start stream.”',
    fr: 'Démarrez la caméra pour chercher. Dites « Hé Sora, démarre le flux ».',
    ar: 'شغّل البث المباشر للبحث. قل «يا سورا، شغّل البث».',
  }[language];
}

const POSITION_SPEECH = {
  en: { left: 'On the left.', center: 'Near the center.', right: 'On the right.', centered: 'Centered.' },
  fr: { left: 'À gauche.', center: 'Près du centre.', right: 'À droite.', centered: 'Centré.' },
  ar: { left: 'على اليسار.', center: 'بالقرب من الوسط.', right: 'على اليمين.', centered: 'في الوسط.' },
} as const;

function spokenGuidance(value: GuidedSearch) {
  const phrases = POSITION_SPEECH[value.language];
  if (!value.reacquired && value.horizontal && value.vertical === 'middle') {
    if (value.status === 'centered') return phrases.centered;
    if (value.status === 'visible') return phrases[value.horizontal];
  }
  return value.message;
}

// This is a replaceable cue, not a queue. Speech and haptics are attempted
// only for a fresh semantic update and use the app's existing audio policy.
export class GuidedDelivery {
  private latest: GuidedSearch | null = null;
  private seen: string | null = null;
  private acquired = false;
  private id: string | null = null;
  private last = -Infinity;

  offer(value: GuidedSearch | null) {
    if (value && this.latest && value.updated_at < this.latest.updated_at) return;
    this.latest = value;
    if (value && this.id !== value.id) {
      this.id = value.id;
      this.acquired = false;
    }
  }

  pending(now: number) {
    const value = this.latest;
    return !!value && this.seen !== (value.id + ':' + value.revision) && freshGuidance(value, now);
  }

  markSpoken(value: GuidedSearch) {
    if (this.latest?.id === value.id && this.latest.revision === value.revision) {
      this.seen = value.id + ':' + value.revision;
    }
  }

  take(now: number, allowSpeech: boolean, allowVibration: boolean) {
    const value = this.latest;
    if (!value || !this.pending(now) || now - this.last < 1050 || (!allowSpeech && !allowVibration)) return null;
    let haptic: 'acquired' | 'centered' | null = null;
    if (value.status === 'centered') haptic = 'centered';
    else if (value.status === 'visible' && (!this.acquired || value.reacquired)) haptic = 'acquired';
    if (value.status === 'visible' || value.status === 'centered') this.acquired = true;
    this.seen = value.id + ':' + value.revision;
    this.last = now;
    return {
      message: allowSpeech ? spokenGuidance(value) : null,
      language: value.language,
      haptic: allowVibration ? haptic : null,
      isCurrent: (at: number) => !!this.latest && this.latest.id === value.id && this.latest.revision === value.revision
        && freshGuidance(this.latest, at),
    };
  }
}
