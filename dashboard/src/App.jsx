import { useEffect, useRef, useState } from 'react';
import Layout from './components/Layout.jsx';
import DetailDialog from './components/DetailDialog.jsx';
import AuthScreen from './components/AuthScreen.jsx';
import Overview from './pages/Overview.jsx';
import LiveSession from './pages/LiveSession.jsx';
import FrameLibrary from './pages/FrameLibrary.jsx';
import Conversations from './pages/Conversations.jsx';
import Preferences from './pages/Preferences.jsx';
import Messages from './pages/Messages.jsx';
import usePage from './hooks/usePage.js';
import { AuthProvider, useAuth } from './providers/Auth.jsx';
import { DashboardProvider, useDashboard } from './providers/Dashboard.jsx';
export default function App() { return <AuthProvider><Gate /></AuthProvider>; }
function Gate() {
  const { tokens } = useAuth();
  return tokens ? <DashboardProvider key={tokens.user.id}><Workspace /></DashboardProvider> : <AuthScreen />;
}
function Workspace() {
  const page = usePage();
  const { selectedId, stopSpeaking } = useDashboard();
  const [detail, setDetail] = useState(null);
  // Held here, under the provider keyed by user, so unsent messages never cross accounts.
  const [messageDrafts, setMessageDrafts] = useState({});
  const [memorySearch, setMemorySearch] = useState({ query: '', revision: 0 });
  const searchMemory = query => { setMemorySearch(previous => ({ query, revision: previous.revision + 1 })); window.location.hash = 'frames'; };
  const mainRef = useRef(null);
  // Messages do not belong to a session, so a session change must not move focus away from them.
  const scope = page === 'messages' ? '' : selectedId;
  useEffect(() => { setDetail(null); stopSpeaking(); window.scrollTo(0, 0); mainRef.current?.focus({ preventScroll: true }); }, [page, scope, stopSpeaking]);
  const onFrame = (frame, onDeleted) => setDetail({ type: 'frame', frame, onDeleted });
  return <><Layout onSearch={searchMemory} page={page} onHelp={() => setDetail({ type: 'help' })} mainRef={mainRef}>
    {page === 'overview' && <Overview onFrame={onFrame} />}{page === 'live' && <LiveSession />}{page === 'frames' && <FrameLibrary key={`${selectedId}:${memorySearch.revision}`} initialQuery={memorySearch.query} onFrame={onFrame} />}{page === 'questions' && <Conversations key={selectedId} onFrame={onFrame} />}{page === 'messages' && <Messages drafts={messageDrafts} setDrafts={setMessageDrafts} />}{page === 'settings' && <Preferences />}
  </Layout><DetailDialog detail={detail} onClose={() => setDetail(null)} /></>;
}
