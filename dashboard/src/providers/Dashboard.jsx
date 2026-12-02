import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useAuth } from './Auth.jsx';
import { chooseSession, subscribeEvents } from '../lib/live.js';
import { loadDashboard, needsHistoryRefresh, shareRefresh } from '../lib/dashboard.js';
import { isFreshObservation } from '../lib/observations.js';
const DashboardContext = createContext(null);
export function DashboardProvider({ children }) {
  const { api, tokens } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [followLive, setFollowLive] = useState(true);
  const [metrics, setMetrics] = useState(null);
  const [frames, setFrames] = useState([]);
  const [questions, setQuestions] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [events, setEvents] = useState([]);
  const [status, setStatus] = useState(null);
  const [observation, setObservation] = useState(null);
  const [guidedSearch, setGuidedSearch] = useState(null);
  const [connection, setConnection] = useState('Connecting');
  const [error, setError] = useState('');
  const [networkError, setNetworkError] = useState('');
  const [loading, setLoading] = useState(true);
  const [frameMore, setFrameMore] = useState(false);
  const [questionMore, setQuestionMore] = useState(false);
  const [spoken, setSpoken] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [playingPath, setPlayingPath] = useState('');
  const current = useRef('');
  const selection = useRef(0);
  const refreshes = useRef(new Map());
  const liveRevision = useRef(0);
  const streamRevision = useRef(0);
  const loaded = useRef({ frames: 50, questions: 50 });
  const spokenRef = useRef(spoken);
  useEffect(() => { spokenRef.current = spoken; }, [spoken]);
  const audio = useRef(null);
  const audioRequest = useRef(null);
  const mediaUrl = useRef(null);
  const speechGeneration = useRef(0);
  const urgentUntil = useRef(0);
  const session = sessions.find(item => item.id === selectedId) || null;
  const stopSpeaking = useCallback(() => {
    speechGeneration.current++;
    urgentUntil.current = 0;
    audioRequest.current?.abort(); audioRequest.current = null;
    setPlayingPath('');
    audio.current?.pause(); audio.current = null;
    if (mediaUrl.current) URL.revokeObjectURL(mediaUrl.current);
    mediaUrl.current = null;
  }, []);
  const play = useCallback(async (path, body, options = {}) => {
    if (!options.priority && urgentUntil.current > Date.now()) return;
    if (options.expires_at && !isFreshObservation(options)) return;
    stopSpeaking(); setMediaError('');
    // The deadline limits when an alert may start, not how long its speech
    // remains higher priority than an ordinary answer.
    if (options.priority) urgentUntil.current = Infinity;
    setPlayingPath(path);
    const controller = new AbortController();
    audioRequest.current = controller;
    const generation = speechGeneration.current;
    let blob;
    try {
      const response = await api.response(path, { signal: controller.signal, ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      blob = await response.blob();
    } catch (error) {
      if (generation !== speechGeneration.current) return;
      stopSpeaking();
      throw error;
    }
    if (generation !== speechGeneration.current) return;
    if (options.expires_at && !isFreshObservation(options)) { stopSpeaking(); return; }
    const url = URL.createObjectURL(blob); mediaUrl.current = url;
    const player = new Audio(url); audio.current = player;
    player.onerror = () => { if (audio.current === player) stopSpeaking(); setMediaError('Unable to play this audio.'); };
    player.onended = () => { if (audio.current === player) stopSpeaking(); };
    try { await player.play(); } catch {
      if (generation !== speechGeneration.current) return;
      stopSpeaking(); throw new Error('Playback was blocked. Use the answer’s Play button to hear it.');
    }
  }, [api, stopSpeaking]);
  useEffect(() => {
    if (!observation) return;
    const timer = setTimeout(() => setObservation(null), Math.max(0, Date.parse(observation.expires_at) - Date.now()));
    return () => clearTimeout(timer);
  }, [observation]);
  useEffect(() => () => stopSpeaking(), [stopSpeaking]);
  useEffect(() => {
    const hide = () => { if (document.hidden) stopSpeaking(); };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [stopSpeaking]);
  const refreshSessions = useCallback(async signal => {
    const snapshot = await loadDashboard(api, tokens.user.id, signal);
    if (signal?.aborted) return;
    setSessions(snapshot.sessions); setMetrics(snapshot.metrics);
    setNetworkError(snapshot.warning);
    setSelectedId(previous => chooseSession(snapshot.sessions, previous, followLive));
  }, [api, tokens.user.id, followLive]);
  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    let timer;
    async function poll() {
      try { await refreshSessions(controller.signal); }
      catch (e) { if (!disposed) setNetworkError(e.message); }
      finally { if (!disposed) { setLoading(false); timer = setTimeout(() => void poll(), 15000); } }
    }
    void poll();
    return () => { disposed = true; controller.abort(); clearTimeout(timer); };
  }, [refreshSessions]);
  const refreshData = useCallback(async (id = selectedId) => {
    if (!id) return;
    const generation = selection.current;
    const key = generation + ':' + id;
    const revision = liveRevision.current;
    const streamVersion = streamRevision.current;
    return shareRefresh(refreshes.current, key, async () => {
      const path = `/sessions/${id}`;
      async function readLoaded(kind) {
        const count = Math.max(50, loaded.current[kind]);
        const pages = [];
        for (let offset = 0; offset < count; offset += 200) pages.push(api.request(`${path}/${kind}?limit=${Math.min(200, count - offset)}&offset=${offset}`));
        return (await Promise.all(pages)).flat();
      }
      const [images, answers, warnings, live] = await Promise.all([
        readLoaded('frames'), readLoaded('questions'), api.request(`${path}/alerts?limit=50`), api.request(`${path}/stream/status`),
      ]);
      if (current.current !== id || selection.current !== generation) return false;
      if (streamRevision.current === streamVersion) setStatus(live);
      if (liveRevision.current !== revision) return false;
      setFrames(images); setQuestions(answers); setAlerts(warnings);
      setFrameMore(images.length >= loaded.current.frames); setQuestionMore(answers.length >= loaded.current.questions);
      return true;
    });
  }, [api, selectedId]);
  const recordQuestion = useCallback(answer => {
    if (answer.session_id !== current.current) return;
    liveRevision.current++;
    setQuestions(previous => [answer, ...previous.filter(item => item.id !== answer.id)]);
  }, []);
  useEffect(() => {
    current.current = selectedId;
    selection.current++;
    loaded.current = { frames: 50, questions: 50 };
    stopSpeaking(); setFrames([]); setQuestions([]); setAlerts([]); setEvents([]); setStatus(null); setObservation(null); setGuidedSearch(null);
    if (!selectedId) return;
    let disposed = false;
    let timer;
    let connected = false;
    let lastSync = 0;
    let guidedRevision = 0;
    const refresh = async () => {
      try { if (await refreshData(selectedId)) lastSync = Date.now(); }
      catch (e) { if (!disposed) setError(e.message); }
    };
    const unsubscribe = subscribeEvents(api, selectedId, event => {
      if (event.type === 'ready') {
        void refresh();
        const requested = guidedRevision;
        void api.request('/sessions/' + selectedId + '/stream/guided-search').then(result => {
          if (!disposed && connected && guidedRevision === requested) setGuidedSearch(result.search);
        }).catch(() => {});
      }
      if (event.frame || ['alert', 'frame_deleted'].includes(event.type)) liveRevision.current++;
      if (['obstacle_error', 'obstacle_status', 'stream_started', 'stream_stopped'].includes(event.type)) streamRevision.current++;
      if (event.guided_search) { guidedRevision++; setGuidedSearch(event.guided_search); }
      if (event.type === 'session_updated' && event.session) setSessions(previous => previous.map(item => item.id === event.session.id ? { ...item, ...event.session } : item));
      if (!['heartbeat', 'ready', 'observation'].includes(event.type)) setEvents(previous => [{ ...event, receivedAt: new Date().toISOString() }, ...previous].slice(0, 30));
      if (event.type === 'observation' && isFreshObservation(event)) setObservation(event);
      if (event.type === 'stream_started') setStatus({ streaming: true, source: event.source });
      if (event.type === 'stream_stopped') { guidedRevision++; setObservation(null); setGuidedSearch(null); setStatus({ streaming: false }); }
      if (event.type === 'frame_deleted') setFrames(previous => previous.filter(frame => frame.id !== event.frame_id));
      if (event.type === 'obstacle_error' || event.type === 'obstacle_status') setStatus(previous => previous ? { ...previous, obstacle_error: event.type === 'obstacle_error' ? event.code || 'unavailable' : null } : previous);
      if (event.frame) setFrames(previous => [event.frame, ...previous.filter(item => item.id !== event.frame.id)].sort((a, b) => Date.parse(b.captured_at) - Date.parse(a.captured_at)).slice(0, Math.max(50, previous.length)));
      if (event.question) {
        recordQuestion(event.question);
        if (spokenRef.current) void play(`/sessions/${selectedId}/questions/${event.question.id}/audio`).catch(e => setMediaError(e.message));
      }
      if (event.type === 'alert') {
        setAlerts(previous => [{ ...event, created_at: new Date().toISOString() }, ...previous].slice(0, 50));
        if (spokenRef.current && event.message && isFreshObservation(event)) void play('/speech/synthesis', { text: event.message, language: event.language || 'en' }, { priority: true, expires_at: event.expires_at }).catch(e => setMediaError(e.message));
      }
      if (event.type === 'processing_error') setError(event.message || event.code || 'Frame processing failed.');
    }, value => {
      connected = value === 'Connected';
      if (!connected) { guidedRevision++; setGuidedSearch(null); }
      setConnection(value);
    });
    async function poll() {
      try {
        if (needsHistoryRefresh(lastSync, connected)) await refresh();
        else {
          const revision = streamRevision.current;
          const live = await api.request('/sessions/' + selectedId + '/stream/status');
          if (!disposed && revision === streamRevision.current) setStatus(live);
        }
      } catch (e) { if (!disposed) setError(e.message); }
      finally { if (!disposed) timer = setTimeout(() => void poll(), 12000); }
    }
    void poll();
    return () => { disposed = true; current.current = ''; unsubscribe(); clearTimeout(timer); stopSpeaking(); };
  }, [api, selectedId, refreshData, play, stopSpeaking, recordQuestion]);
  async function loadMore(kind) {
    const id = selectedId;
    const previous = kind === 'frames' ? frames : questions;
    const result = await api.request(`/sessions/${id}/${kind}?limit=50&offset=${previous.length}`);
    if (current.current !== id) return;
    const update = kind === 'frames' ? setFrames : setQuestions;
    loaded.current[kind] = previous.length + result.length;
    update(items => [...new Map([...items, ...result].map(item => [item.id, item])).values()]);
    (kind === 'frames' ? setFrameMore : setQuestionMore)(result.length === 50);
  }
  function select(id) { setFollowLive(false); setSelectedId(id); }
  return <DashboardContext.Provider value={{ api, sessions, session, selectedId, select, followLive, setFollowLive, metrics, frames, questions, alerts, events, status, observation, guidedSearch, connection, error: error || networkError, setError, loading, refreshSessions, refreshData, loadMore, frameMore, questionMore, spoken, setSpoken, play, stopSpeaking, playingPath, mediaError, setMediaError, recordQuestion }}>{children}</DashboardContext.Provider>;
}
export function useDashboard() { return useContext(DashboardContext); }
