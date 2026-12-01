export function parseWalkingRoute(text: string) {
  const [intro, ...lines] = text.split('\n');
  if (!/(?:Walking directions from Google Maps:|Itinéraire piéton de Google Maps\s*:|اتجاهات المشي من Google Maps:)\s*$/.test(intro)) return null;
  const steps: string[] = [];
  while (lines.length && new RegExp(`^${steps.length + 1}\\.\\s+`).test(lines[0])) steps.push(lines.shift()!);
  if (!steps.length) return null;
  return { intro, steps, notes: lines.join('\n') };
}
export type RoutePlayback = { text: string; language: string; route: NonNullable<ReturnType<typeof parseWalkingRoute>>; index: number; full: boolean };

// All speech uses server Supertonic. The legacy local hint does not select a different voice.
// private: read a person's message as written, without the assistant-answer filter.
type SayOptions = { local?: boolean; private?: boolean; stillRelevant?: () => boolean };
type Driver = {
  stop: () => Promise<void>;
  speak: (text: string, options: SayOptions & { language: string; urgent?: boolean; dynamicAlert?: boolean; onDone?: () => void; onStopped?: () => void; onError?: (error: Error) => void }) => void | Promise<void>;
};

// Shared by automatic answers and obstacle alerts. No device APIs in this policy.
export class SpeechController {
  private generation = 0;
  private muted = false;
  private urgent = false;
  private seen = new Set<string>();
  private interruptors = new Set<() => void>();
  private alertListeners = new Set<(finished: Promise<void>) => void>();
  private lastAnswer: { text: string; language: string } | null = null;
  private lastDirections: { text: string; language: string } | null = null;
  private routePlayback: RoutePlayback | null = null;
  private routeListeners = new Set<() => void>();
  getRoutePlayback = () => this.routePlayback;
  subscribeRoute = (listener: () => void) => {
    this.routeListeners.add(listener);
    return () => { this.routeListeners.delete(listener); };
  };
  private updateRoute(value: RoutePlayback | null) {
    this.routePlayback = value;
    this.routeListeners.forEach(listener => listener());
  }
  constructor(private driver: Driver) {}
  rememberAnswer(text: string, language: string) {
    if (!text.trim()) return;
    const reply = { text, language };
    this.lastAnswer = reply;
    const route = parseWalkingRoute(text);
    if (route) {
      this.lastDirections = reply;
      if (this.routePlayback?.text !== text || this.routePlayback.language !== language) {
        this.updateRoute({ ...reply, route, index: 0, full: false });
      }
    }
  }
  clearHistory() {
    this.lastAnswer = null;
    this.lastDirections = null;
    this.updateRoute(null);
  }
  async repeatLastAnswer(directionsOnly = false) {
    const reply = directionsOnly ? this.lastDirections : this.lastAnswer;
    if (!reply) return false;
    if (directionsOnly) return this.showFullRoute();
    await this.answer(reply.text, reply.language);
    return true;
  }
  async showFullRoute() {
    const current = this.routePlayback;
    if (!current) return false;
    this.updateRoute({ ...current, full: true });
    await this.answer(current.text, current.language, undefined, true);
    return true;
  }
  async moveRouteStep(offset: -1 | 1) {
    const current = this.routePlayback;
    if (!current) return false;
    const index = Math.max(0, Math.min(current.route.steps.length - 1, current.index + offset));
    this.updateRoute({ ...current, index, full: false });
    const lang = current.language.split(/[-_]/)[0];
    const boundary = index === current.index ? (lang === 'fr'
      ? (offset < 0 ? 'Vous êtes à la première étape.' : 'Vous êtes à la dernière étape.')
      : lang === 'ar' ? (offset < 0 ? 'هذه هي الخطوة الأولى.' : 'هذه هي الخطوة الأخيرة.')
      : (offset < 0 ? 'This is the first step.' : 'This is the last step.')) : '';
    await this.answer([boundary, current.route.steps[index]].filter(Boolean).join(' '), current.language);
    return true;
  }
  get isMuted() { return this.muted; }
  // Speech that was asked for and has not finished yet, also while the driver is still
  // stopping the previous audio or preparing this one. It ends when the driver reports
  // the end, when its speak call settles, or when speech is stopped or replaced.
  private pendingSpeech: object | null = null;
  get pending() { return this.pendingSpeech !== null; }
  private beginSpeech() {
    const token = {};
    this.pendingSpeech = token;
    return () => { if (this.pendingSpeech === token) this.pendingSpeech = null; };
  }
  setMuted(muted: boolean) {
    this.muted = muted;
    return muted ? this.stop() : Promise.resolve();
  }
  registerInterruptor(callback: () => void) {
    this.interruptors.add(callback);
    return () => { this.interruptors.delete(callback); };
  }
  // Told as each warning starts; `finished` resolves when it ends or is stopped.
  subscribeAlert(listener: (finished: Promise<void>) => void) {
    this.alertListeners.add(listener);
    return () => { this.alertListeners.delete(listener); };
  }
  async stop() {
    this.generation++;
    this.urgent = false;
    this.pendingSpeech = null;
    this.interruptors.forEach(callback => callback());
    await this.driver.stop();
  }
  async answer(text: string, language: string, onDone?: () => void, fullRoute = false) {
    if (this.muted) { onDone?.(); return; }
    if (this.urgent) return;
    const route = !fullRoute && parseWalkingRoute(text);
    if (route) {
      this.rememberAnswer(text, language);
      const current = this.routePlayback!;
      this.updateRoute({ ...current, full: false });
      text = [route.intro, route.steps[current.index], route.notes].filter(Boolean).join('\n');
    }
    const generation = ++this.generation;
    const ended = this.beginSpeech();
    this.interruptors.forEach(callback => callback());
    try {
      await this.driver.stop();
      if (generation === this.generation) await this.driver.speak(text, { language, ...(onDone ? { onDone, onStopped: onDone, onError: onDone } : {}) });
    } finally { ended(); }
  }
  // True only when the text was voiced to the end. Unlike an answer, it is not kept for "repeat".
  say(text: string, language: string, options: SayOptions = {}): Promise<boolean> {
    if (this.muted || this.urgent) return Promise.resolve(false);
    const generation = ++this.generation;
    const ended = this.beginSpeech();
    this.interruptors.forEach(callback => callback());
    return new Promise(resolve => {
      // Registered after the preemption above, so that it only hears about later ones.
      const unregister = this.registerInterruptor(() => finish(false));
      const finish = (completed: boolean) => { ended(); unregister(); resolve(completed); };
      const failed = () => finish(false);
      // Not awaited: stopping must settle the result even if the driver never returns.
      void (async () => {
        await this.driver.stop();
        if (generation !== this.generation || options.stillRelevant?.() === false) { failed(); return; }
        await this.driver.speak(text, { ...options, language, onDone: () => finish(true), onStopped: failed, onError: failed });
      })().catch(failed).finally(ended);
    });
  }
  async alert(id: string, text: string, language: string, expiresAt: string, dynamicAlert = false) {
    if (this.muted) return;
    const deadline = Date.parse(expiresAt);
    if (!Number.isFinite(deadline) || deadline <= Date.now() || this.seen.has(id)) return;
    this.seen.add(id);
    if (this.seen.size > 128) this.seen.delete(this.seen.values().next().value!);
    const generation = ++this.generation;
    this.urgent = true;
    const ended = this.beginSpeech();
    this.interruptors.forEach(callback => callback());
    let end!: () => void;
    const finished = new Promise<void>(resolve => { end = resolve; });
    const unregister = this.registerInterruptor(() => finish());
    const finish = () => { ended(); unregister(); end(); };
    this.alertListeners.forEach(listener => {
      try { listener(finished); } catch { /* A subscriber must never silence a safety warning. */ }
    });
    try {
      await this.driver.stop();
      if (generation !== this.generation) return;
      if (deadline <= Date.now()) { this.urgent = false; finish(); return; }
      const done = () => { if (generation === this.generation) this.urgent = false; finish(); };
      await this.driver.speak(text, { language, urgent: true, stillRelevant: () => deadline > Date.now(), ...(dynamicAlert ? { dynamicAlert: true } : {}), onDone: done, onStopped: done, onError: done });
    } catch (error) { finish(); throw error; } finally { ended(); }
  }
}
