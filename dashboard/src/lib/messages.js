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

// Pass the previous failed attempt: the server stores each client ID once.
export function sendAttempt(previous, text, makeId = () => crypto.randomUUID()) {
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
