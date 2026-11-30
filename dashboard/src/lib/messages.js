export const MAX_MESSAGE = 1000;

export function statusLabel(message) {
  return message.replied_at ? 'Replied' : message.heard_at ? 'Heard' : 'Sent';
}

export function sendMessage(api, contactId, text, clientId) {
  const data = new FormData();
  data.append('client_id', clientId);
  data.append('text', text);
  return api.upload(`/contacts/${contactId}/messages`, data);
}

// A v4 UUID for a send. Browsers only offer randomUUID on HTTPS and localhost, so a
// dashboard opened at a plain-HTTP network address builds one from random bytes.
export function clientId(source = globalThis.crypto) {
  if (typeof source.randomUUID === 'function') return source.randomUUID();
  const bytes = source.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// Pass the previous failed attempt: the server stores each client ID once.
export function sendAttempt(previous, text, makeId = () => clientId()) {
  return previous?.text === text ? previous : { text, clientId: makeId() };
}

// Unsent and failed messages, keyed by contact ID, so that leaving a conversation loses nothing.
const noDraft = { draft: '', attempt: null, sending: false, error: '' };

export function draftFor(drafts, id) {
  return drafts[id] ?? noDraft;
}

function change(drafts, id, values) {
  return { ...drafts, [id]: { ...draftFor(drafts, id), ...values } };
}

export const editDraft = (drafts, id, draft) => change(drafts, id, { draft });

export const startSend = (drafts, id, attempt) => change(drafts, id, { attempt, sending: true, error: '' });

// A result is ignored when its contact was removed or a newer attempt replaced it.
export function failSend(drafts, id, attempt, error) {
  return drafts[id]?.attempt === attempt ? change(drafts, id, { sending: false, error }) : drafts;
}

export function finishSend(drafts, id, attempt) {
  return drafts[id]?.attempt === attempt ? dropDraft(drafts, id) : drafts;
}

export function keepDrafts(drafts, ids) {
  const entries = Object.entries(drafts);
  const kept = entries.filter(([id]) => ids.includes(id));
  return kept.length === entries.length ? drafts : Object.fromEntries(kept);
}

export function dropDraft(drafts, id) {
  return keepDrafts(drafts, Object.keys(drafts).filter(other => other !== id));
}

// Form uploads send every line break as CRLF, and the server counts both characters.
export function messageLength(text) {
  return text.trim().replace(/\r\n|\r|\n/g, '\r\n').length;
}

export function unheardIncoming(messages) {
  return messages.filter(message => !message.outgoing && !message.heard_at).map(message => message.id);
}

export function pollWhileVisible(work, interval = 4000, doc = document) {
  let stopped = false;
  let timer;
  async function run() {
    try { if (!doc.hidden) await work(); }
    catch { /* The work reports its own errors; the next round retries. */ }
    finally { if (!stopped) timer = setTimeout(run, interval); }
  }
  void run();
  return () => { stopped = true; clearTimeout(timer); };
}
