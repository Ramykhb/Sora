import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Heading } from '../components/Shared.jsx';
import Icon from '../components/Icon.jsx';
import { MAX_MESSAGE, draftFor, editDraft, failSend, finishSend, keepDrafts, messageLength, pollWhileVisible, sendAttempt, sendMessage, startSend, statusLabel, unheardIncoming } from '../lib/messages.js';
import { useAuth } from '../providers/Auth.jsx';
import { useDashboard } from '../providers/Dashboard.jsx';

const contactName = contact => contact.nickname || contact.display_name;

// The status region stays mounted so that screen readers announce each change.
function Feedback({ action, failure = '' }) {
  return <><div className="form-status" role="status">{action.notice}</div>{action.error && <div className="notice error" role="alert">{failure}{action.error}</div>}</>;
}

function Thread({ name, messages }) {
  const { play, stopSpeaking } = useDashboard();
  const [audioError, setAudioError] = useState('');
  const scroller = useRef(null);
  const played = useRef(false);
  const newest = messages.at(-1)?.id;
  useLayoutEffect(() => { scroller.current.scrollTop = scroller.current.scrollHeight; }, [newest]);
  // The shared player owns the blob URL and revokes it when playback is stopped or ends.
  useEffect(() => () => { if (played.current) stopSpeaking(); }, [stopSpeaking]);
  function listen(id) {
    played.current = true; setAudioError('');
    void play(`/messages/${id}/audio`).catch(error => setAudioError(error.message));
  }
  return <>
    <div className="thread" ref={scroller} role="log" aria-relevant="additions" aria-label={`Conversation with ${name}`} tabIndex={0}>
      {messages.length ? <ol className="plain-list">{messages.map(message => {
        const sender = message.outgoing ? 'You' : message.sender_name;
        const time = new Date(message.created_at).toLocaleString();
        return <li className={`message${message.outgoing ? ' outgoing' : ''}`} key={message.id}>
          <div className="message-meta"><strong dir="auto">{sender}</strong><time dateTime={message.created_at}>{time}</time></div>
          {message.text ? <p dir="auto">{message.text}</p> : <p className="muted">No transcript</p>}
          {(message.has_audio || message.outgoing) && <div className="message-foot">
            {message.has_audio && <button className="button" aria-label={`Play recording from ${sender}, ${time}`} onClick={() => listen(message.id)}><Icon name="play" />Play recording</button>}
            {message.outgoing && <span className={`pill${message.heard_at || message.replied_at ? '' : ' gray'}`}>{statusLabel(message)}</span>}
          </div>}
        </li>;
      })}</ol> : <p className="muted">No messages yet.</p>}
    </div>
    {messages.some(message => message.has_audio) && <button className="text-link" onClick={stopSpeaking}>Stop audio</button>}
    {audioError && <div className="notice error" role="alert">Could not play the recording. {audioError}</div>}
  </>;
}

function Conversation({ contact, messages, entry, setDrafts, onSent }) {
  const { api } = useAuth();
  const { draft, sending, error } = entry;
  const [sentNotice, setSentNotice] = useState('');
  const wasSending = useRef(sending);
  const heading = useRef(null);
  const composer = useRef(null);
  const name = contactName(contact);
  const length = messageLength(draft);
  const tooLong = length > MAX_MESSAGE;
  useEffect(() => { heading.current.focus(); }, []);
  // A send can finish after the user has left this conversation and come back.
  useEffect(() => {
    if (wasSending.current && !sending && !error) setSentNotice('Message sent.');
    wasSending.current = sending;
  }, [sending, error]);
  async function send(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || tooLong || sending) return;
    setSentNotice('');
    let attempt = entry.attempt;
    try {
      attempt = sendAttempt(attempt, text);
      setDrafts(drafts => startSend(drafts, contact.id, attempt));
      const message = await sendMessage(api, contact.id, text, attempt.clientId);
      setDrafts(drafts => finishSend(drafts, contact.id, attempt));
      onSent(message); composer.current?.focus();
    } catch (failure) { setDrafts(drafts => failSend(drafts, contact.id, attempt, failure.message)); }
  }
  return <section className="panel panel-body form-stack conversation" aria-labelledby="conversation-title">
    <div className="conversation-head"><div><h2 id="conversation-title" ref={heading} tabIndex={-1} dir="auto">{name}</h2><span>{contact.email}</span></div></div>
    {messages ? <Thread name={name} messages={messages} /> : <div className="empty" role="status">Loading conversation…</div>}
    {messages?.length >= 100 && <p className="field-help">Showing the newest 100 messages.</p>}
    <form className="form-stack" onSubmit={send}><label>Message<textarea dir="auto" value={draft} onChange={e => { setSentNotice(''); setDrafts(drafts => editDraft(drafts, contact.id, e.target.value)); }} maxLength={MAX_MESSAGE} readOnly={sending} aria-describedby="message-length" aria-invalid={tooLong || undefined} ref={composer} /></label>
      <div className="composer-foot"><span id="message-length" className={tooLong ? 'too-long' : undefined}>{length} of {MAX_MESSAGE.toLocaleString('en')} characters{tooLong && '. Line breaks count twice; shorten the message to send it.'}</span><button className="button primary" disabled={sending || !draft.trim() || tooLong}>{sending ? 'Sending…' : 'Send message'}</button></div></form>
    <Feedback action={{ notice: sentNotice, error }} failure="Not sent. Your draft is kept; send again to retry. " />
  </section>;
}

// Drafts survive navigation within the signed-in account, as before.
export default function Messages({ drafts, setDrafts }) {
  const { api } = useAuth();
  const [channel, setChannel] = useState(null);
  const [thread, setThread] = useState(null);
  const [revision, setRevision] = useState(0);
  const [syncError, setSyncError] = useState('');

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const read = path => api.request(path, 'GET', undefined, controller.signal);
    const stop = pollWhileVisible(async () => {
      try {
        const [paired] = await read('/contacts');
        if (disposed) return;
        if (!paired) throw new Error('Your account conversation is unavailable.');
        setChannel(paired);
        setDrafts(current => keepDrafts(current, [paired.id]));
        const messages = await read(`/contacts/${paired.id}/messages`);
        if (disposed) return;
        setThread({ contactId: paired.id, messages });
        for (const id of unheardIncoming(messages)) {
          if (disposed || document.hidden) return;
          await api.request(`/messages/${id}/heard`, 'POST');
        }
        if (!disposed) setSyncError('');
      } catch (error) { if (!disposed) setSyncError(error.message); }
    });
    return () => { disposed = true; controller.abort(); stop(); };
  }, [api, revision, setDrafts]);

  function sent(message) {
    setThread(current => current?.contactId === message.contact_id ? { ...current, messages: [...current.messages.filter(item => item.id !== message.id), message] } : current);
    setRevision(value => value + 1);
  }

  return <><Heading title="Messages" subtitle="Chat with the mobile app signed in with the same email. Sora reads your messages and sends spoken replies back." />
    {syncError && <div className="notice error" role="status">Messages could not update. {syncError} Retrying automatically.</div>}
    {channel ? <Conversation key={channel.id} contact={channel} messages={thread?.contactId === channel.id ? thread.messages : null} entry={draftFor(drafts, channel.id)} setDrafts={setDrafts} onSent={sent} />
      : <section className="panel empty" role="status">Connecting your account conversation…</section>}
  </>;
}
