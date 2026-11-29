import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Heading } from '../components/Shared.jsx';
import Icon from '../components/Icon.jsx';
import { MAX_MESSAGE, draftFor, dropDraft, editDraft, failSend, finishSend, keepDrafts, messageLength, pollWhileVisible, sendAttempt, sendMessage, startSend, statusLabel, unheardIncoming } from '../lib/messages.js';
import { useAuth } from '../providers/Auth.jsx';
import { useDashboard } from '../providers/Dashboard.jsx';

const contactName = contact => contact.nickname || contact.display_name;

function useAction() {
  const [state, setState] = useState({ busy: false, notice: '', error: '' });
  async function run(work) {
    setState({ busy: true, notice: '', error: '' });
    try { setState({ busy: false, notice: await work() || '', error: '' }); }
    catch (error) { setState({ busy: false, notice: '', error: error.message }); }
  }
  return { ...state, run };
}

// The status region stays mounted so that screen readers announce each change.
function Feedback({ action, failure = '' }) {
  return <><div className="form-status" role="status">{action.notice}</div>{action.error && <div className="notice error" role="alert">{failure}{action.error}</div>}</>;
}

function RequestForm() {
  const { api } = useAuth();
  const [email, setEmail] = useState('');
  const action = useAction();
  function submit(event) {
    event.preventDefault();
    void action.run(async () => {
      await api.request('/contacts', 'POST', { email: email.trim() });
      setEmail('');
      return 'If that email has a Sora account, they\'ll see your request.';
    });
  }
  return <section className="panel panel-body form-stack" aria-labelledby="add-contact-title"><h2 id="add-contact-title">Add a contact</h2>
    <form className="form-stack" onSubmit={submit}><label>Contact's email<input type="email" required maxLength={320} autoComplete="off" value={email} onChange={e => setEmail(e.target.value)} /></label><button className="button" disabled={action.busy}>{action.busy ? 'Sending request…' : 'Send request'}</button></form>
    <Feedback action={action} />
  </section>;
}

function Requests({ requests, onAnswered }) {
  const { api } = useAuth();
  const action = useAction();
  function answer(contact, approve) {
    void action.run(async () => {
      await api.request(`/contacts/${contact.id}${approve ? '/accept' : ''}`, approve ? 'POST' : 'DELETE');
      onAnswered(contact.id);
      return `${approve ? 'Approved' : 'Declined'} the request from ${contact.display_name}.`;
    });
  }
  // Stays mounted when the list empties, so the outcome of the last answer is still announced.
  return <section className={requests.length || action.notice || action.error ? 'panel panel-body form-stack' : 'visually-hidden'} aria-label="Contact requests">
    {requests.length > 0 && <><h2>Contact requests</h2><p id="recording-consent">Contacts receive recordings of your voice replies.</p>
      <ul className="plain-list">{requests.map(contact => <li className="contact-request" key={contact.id}><div><strong dir="auto">{contact.display_name}</strong><span>{contact.email}</span></div>
        <div className="action-row"><button className="button primary" disabled={action.busy} aria-label={`Approve request from ${contact.display_name}, ${contact.email}`} aria-describedby="recording-consent" onClick={() => answer(contact, true)}>Approve</button><button className="button" disabled={action.busy} aria-label={`Decline request from ${contact.display_name}, ${contact.email}`} onClick={() => answer(contact, false)}>Decline</button></div></li>)}</ul></>}
    <Feedback action={action} />
  </section>;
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

function Conversation({ contact, messages, entry, setDrafts, onSent, onRenamed, onRemoved }) {
  const { api } = useAuth();
  const { draft, sending, error } = entry;
  const [nickname, setNickname] = useState(null);
  const [sentNotice, setSentNotice] = useState('');
  const wasSending = useRef(sending);
  const heading = useRef(null);
  const composer = useRef(null);
  const managing = useAction();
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
  function rename(event) {
    event.preventDefault();
    void managing.run(async () => {
      onRenamed(await api.request(`/contacts/${contact.id}`, 'PATCH', { nickname: nickname ?? contact.nickname }));
      setNickname(null);
      return 'Nickname saved.';
    });
  }
  function remove() {
    if (!window.confirm(`Remove ${name} (${contact.email})? The conversation, including voice recordings, will be deleted for both of you.`)) return;
    void managing.run(async () => { await api.request(`/contacts/${contact.id}`, 'DELETE'); onRemoved(contact.id); });
  }
  return <section className="panel panel-body form-stack conversation" aria-labelledby="conversation-title">
    <div className="conversation-head"><div><h2 id="conversation-title" ref={heading} tabIndex={-1} dir="auto">{name}</h2><span>{contact.nickname ? `${contact.display_name} · ` : ''}{contact.email}</span></div><button className="button danger" disabled={managing.busy} onClick={remove}>Remove contact</button></div>
    <form className="inline-form" onSubmit={rename}><label>Nickname<input value={nickname ?? contact.nickname} onChange={e => setNickname(e.target.value)} maxLength={80} autoComplete="off" aria-describedby="nickname-help" /></label><button className="button" disabled={managing.busy}>Save nickname</button></form>
    <p id="nickname-help" className="field-help">Only you see this name. Sora uses it for voice commands and announcements.</p>
    <Feedback action={managing} />
    {messages ? <Thread name={name} messages={messages} /> : <div className="empty" role="status">Loading conversation…</div>}
    {messages?.length >= 100 && <p className="field-help">Showing the newest 100 messages.</p>}
    <form className="form-stack" onSubmit={send}><label>Message<textarea dir="auto" value={draft} onChange={e => { setSentNotice(''); setDrafts(drafts => editDraft(drafts, contact.id, e.target.value)); }} maxLength={MAX_MESSAGE} readOnly={sending} aria-describedby="message-length" aria-invalid={tooLong || undefined} ref={composer} /></label>
      <div className="composer-foot"><span id="message-length" className={tooLong ? 'too-long' : undefined}>{length} of {MAX_MESSAGE.toLocaleString('en')} characters{tooLong && '. Line breaks count twice; shorten the message to send it.'}</span><button className="button primary" disabled={sending || !draft.trim() || tooLong}>{sending ? 'Sending…' : 'Send message'}</button></div></form>
    <Feedback action={{ notice: sentNotice, error }} failure="Not sent. Your draft is kept; send again to retry. " />
  </section>;
}

// The drafts live above this page so that they survive navigation within one signed-in account.
export default function Messages({ drafts, setDrafts }) {
  const { api } = useAuth();
  const [contacts, setContacts] = useState(null);
  const [openId, setOpenId] = useState('');
  const [thread, setThread] = useState(null);
  const [revision, setRevision] = useState(0);
  const [syncError, setSyncError] = useState('');
  const [closed, setClosed] = useState('');
  const contactsTitle = useRef(null);
  // Restarting the poll discards any response requested before a change.
  const refresh = () => setRevision(value => value + 1);

  function close(notice) {
    setOpenId(''); setThread(null); setClosed(notice); contactsTitle.current?.focus();
  }

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const read = path => api.request(path, 'GET', undefined, controller.signal);
    const stop = pollWhileVisible(async () => {
      try {
        const rows = await read('/contacts');
        if (disposed) return;
        setContacts(rows);
        setDrafts(current => keepDrafts(current, rows.filter(row => row.status === 'accepted').map(row => row.id)));
        if (openId) {
          if (!rows.some(row => row.id === openId && row.status === 'accepted')) { close('That contact is no longer available, so the conversation was closed.'); return; }
          const messages = await read(`/contacts/${openId}/messages`);
          if (disposed) return;
          setThread({ contactId: openId, messages });
          const unheard = unheardIncoming(messages);
          for (const id of unheard) {
            if (disposed || document.hidden) return;
            await api.request(`/messages/${id}/heard`, 'POST');
          }
          if (disposed) return;
          if (unheard.length) setContacts(rows.map(row => row.id === openId ? { ...row, unread: Math.max(0, row.unread - unheard.length) } : row));
        }
        setSyncError('');
      } catch (error) { if (!disposed) setSyncError(error.message); }
    });
    return () => { disposed = true; controller.abort(); stop(); };
  }, [api, openId, revision, setDrafts]);

  function open(id) {
    if (id === openId) return;
    setThread(null); setClosed(''); setOpenId(id);
  }
  function replace(contact) {
    setContacts(rows => rows.map(row => row.id === contact.id ? contact : row)); refresh();
  }
  function drop(id) {
    setContacts(rows => rows.filter(row => row.id !== id)); refresh();
  }
  function sent(message) {
    setThread(current => current?.contactId === message.contact_id ? { ...current, messages: [...current.messages.filter(item => item.id !== message.id), message] } : current);
    refresh();
  }
  function answered(id) {
    drop(id); contactsTitle.current?.focus();
  }
  function removed(id) {
    drop(id);
    setDrafts(current => dropDraft(current, id));
    // Another conversation may have been opened while the removal was pending.
    setOpenId(current => current === id ? '' : current);
    setThread(current => current?.contactId === id ? null : current);
    setClosed('Contact removed.'); contactsTitle.current?.focus();
  }

  const accepted = contacts?.filter(contact => contact.status === 'accepted') ?? [];
  const requests = contacts?.filter(contact => contact.status === 'pending' && contact.incoming) ?? [];
  const selected = accepted.find(contact => contact.id === openId);
  const unread = accepted.reduce((total, contact) => total + contact.unread, 0);

  return <><Heading title="Messages" subtitle="Write to people you trust. Sora reads your messages to them and sends their spoken replies back." />
    <div className="visually-hidden" role="status">{[unread && `${unread} unread ${unread === 1 ? 'message' : 'messages'}.`, requests.length && `${requests.length} contact ${requests.length === 1 ? 'request' : 'requests'} waiting.`].filter(Boolean).join(' ')}</div>
    {syncError && <div className="notice error" role="status">Messages could not update. {syncError} Retrying automatically.</div>}
    <div role="status">{closed && <div className="notice">{closed}</div>}</div>
    <div className="messages-grid"><div className="messages-side">
      <Requests requests={requests} onAnswered={answered} />
      <section className="panel panel-body form-stack" aria-labelledby="contacts-title"><h2 id="contacts-title" ref={contactsTitle} tabIndex={-1}>Contacts</h2>
        {!contacts ? <p role="status">Loading contacts…</p> : accepted.length ? <ul className="plain-list">{accepted.map(contact => <li key={contact.id}><button className="contact-button" aria-current={contact.id === openId ? 'true' : undefined} onClick={() => open(contact.id)}><span><strong dir="auto">{contactName(contact)}</strong><small>{contact.email}</small></span>{contact.unread > 0 && <span className="pill">{contact.unread} unread</span>}</button></li>)}</ul> : <p>No contacts yet. A contact appears here after the request is approved.</p>}
      </section>
      <RequestForm />
    </div>
      {selected ? <Conversation key={selected.id} contact={selected} messages={thread?.contactId === selected.id ? thread.messages : null} entry={draftFor(drafts, selected.id)} setDrafts={setDrafts} onSent={sent} onRenamed={replace} onRemoved={removed} />
        : <section className="panel empty"><strong>No conversation open</strong><p>Choose a contact to read and write messages.</p></section>}
    </div>
  </>;
}
