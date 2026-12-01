// Keeps the message flow fed while the app is open: the inbox poll, and the contact names
// that help the speech recognizer. Device-free, so that it can be tested.
import { DASHBOARD_NAMES } from './message-intent';
import type { Inbox } from './api';
import { MessageFlow, type FlowDriver } from './message-flow';

export const POLL_MS = 4000;
const MAX_NAMES = 20;

// Polls one request at a time. A response for another account, or one that started
// before a restart, is dropped.
export class InboxPoller {
  private epoch = 0;
  private running = false;
  private timer: unknown;
  private inflight: Promise<unknown> = Promise.resolve();

  constructor(private deps: {
    load(): Promise<Inbox>;
    account(): string | null;
    deliver(inbox: Inbox): void;
    setTimeout(fn: () => void, ms: number): unknown;
    clearTimeout(timer: unknown): void;
  }) {}

  start() {
    if (this.running) return;
    this.running = true;
    void this.tick(++this.epoch);
  }

  stop() {
    this.running = false;
    this.epoch++;
    this.deps.clearTimeout(this.timer);
    this.timer = undefined;
  }

  // Drops any response still on its way; polling goes on if it was running.
  restart() {
    const running = this.running;
    this.stop();
    if (running) this.start();
  }

  private async tick(epoch: number) {
    // Never two requests at once, also across a restart.
    await this.inflight;
    if (epoch !== this.epoch) return;
    const account = this.deps.account();
    if (account) {
      const request = Promise.resolve().then(() => this.deps.load());
      this.inflight = request.catch(() => {});
      try {
        const inbox = await request;
        if (epoch === this.epoch && this.deps.account() === account) this.deps.deliver(inbox);
      } catch { /* The next poll tries again. */ }
    }
    if (epoch !== this.epoch) return;
    this.timer = this.deps.setTimeout(() => { void this.tick(epoch); }, POLL_MS);
  }
}

// Nicknames, full names and first names of accepted contacts, for the recognizer.
export function contactNames(inbox: Inbox): string[] {
  const names = new Set<string>();
  for (const contact of inbox.contacts) {
    if (contact.status !== 'accepted') continue;
    const full = contact.display_name.trim();
    for (const name of [contact.nickname.trim(), full, full.split(/\s+/)[0], ...(full === 'Dashboard' ? DASHBOARD_NAMES : [])]) if (name) names.add(name);
  }
  return [...names].slice(0, MAX_NAMES);
}

// The flow, plus what the app around it needs: resetting also drops a poll in flight.
export class HostedFlow extends MessageFlow {
  names: string[] = [];

  constructor(driver: FlowDriver, private onReset: () => void) { super(driver); }

  override reset() {
    this.names = [];
    try { this.onReset(); } catch { /* The flow is reset regardless. */ }
    super.reset();
  }
}
