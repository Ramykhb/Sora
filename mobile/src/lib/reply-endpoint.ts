// Decides when a spoken reply has ended, from the recorder's metering in dB.
const SPEECH_FLOOR_DB = -45;
const ABOVE_QUIET_DB = 12;
const SILENCE_END_MS = 2500;
const NO_SPEECH_MS = 8000;
const CAP_MS = 55000;

export type EndpointResult = 'continue' | 'done' | 'no-speech';
type Sample = { level: number; at: number };

export class ReplyEndpoint {
  // The quietest level heard so far.
  private floor = Infinity;
  // Each sample is louder than every sample after it, so the last one loud enough is the
  // latest speech. Speech before the room's quiet level was known counts once it is.
  private peaks: Sample[] = [];

  push(levelDb: number | undefined, elapsedMs: number): EndpointResult {
    if (typeof levelDb === 'number' && Number.isFinite(levelDb)) {
      this.floor = Math.min(this.floor, levelDb);
      while (this.peaks.length && this.peaks[this.peaks.length - 1].level <= levelDb) this.peaks.pop();
      this.peaks.push({ level: levelDb, at: elapsedMs });
    }
    const lastSpeech = this.lastSpeech();
    if (lastSpeech !== null && elapsedMs - lastSpeech >= SILENCE_END_MS) return 'done';
    // Without metering, silence cannot be told apart from speech: record until the cap.
    if (lastSpeech === null && this.floor !== Infinity && elapsedMs >= NO_SPEECH_MS) return 'no-speech';
    return elapsedMs >= CAP_MS ? 'done' : 'continue';
  }

  private lastSpeech() {
    const threshold = Math.max(SPEECH_FLOOR_DB, this.floor + ABOVE_QUIET_DB);
    for (let index = this.peaks.length - 1; index >= 0; index--) {
      if (this.peaks[index].level >= threshold) return this.peaks[index].at;
    }
    return null;
  }
}
