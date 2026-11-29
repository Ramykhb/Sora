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
