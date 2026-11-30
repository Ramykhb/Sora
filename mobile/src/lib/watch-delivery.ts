import type { WatchNotice } from './api';

export function watchNoticeText(notice: WatchNotice) {
  const when = Date.parse(notice.observed_at ?? notice.created_at);
  if (!Number.isFinite(when)) return notice.message;
  const stamp = new Intl.DateTimeFormat(notice.language, { dateStyle: 'medium', timeStyle: 'short' }).format(when);
  const heading = notice.observed_at
    ? { en: 'Camera observation from', fr: 'Observation de la caméra du', ar: 'ملاحظة الكاميرا من' }
    : { en: 'Watch update from', fr: 'Mise à jour de la surveillance du', ar: 'تحديث المراقبة من' };
  return heading[notice.language] + ' ' + stamp + '. ' + notice.message;
}

// A completed utterance remains done locally even if its acknowledgment fails.
// A cut-off utterance stays pending on the server. The shared controller retains
// ownership of all playback and interruption.
export class WatchDelivery {
  private completed = new Set<string>();
  private busy = false;

  async offer(
    notices: readonly WatchNotice[],
    allowed: () => boolean,
    speak: (text: string, language: WatchNotice['language']) => Promise<boolean>,
    acknowledge: (id: string) => Promise<unknown>,
  ) {
    if (this.busy || !allowed() || !notices.length) return;
    this.busy = true;
    try {
      const notice = notices[0];
      if (!this.completed.has(notice.id)) {
        if (!await speak(watchNoticeText(notice), notice.language)) return;
        this.completed.add(notice.id);
      }
      await acknowledge(notice.id);
      if (this.completed.size > 128) this.completed.delete(this.completed.values().next().value!);
    } finally {
      this.busy = false;
    }
  }
}
