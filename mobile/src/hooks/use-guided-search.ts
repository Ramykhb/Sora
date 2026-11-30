import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import type { Language, LiveEvent } from '@/lib/api';
import { evidenceStatus, freshGuidance, terminalSearch, unavailableSearch, type GuidedCommandResult, type GuidedReply, type GuidedSearch } from '@/lib/guided-search';
import { guidedSearchAction } from '@/lib/voice-commands';
import { useAuth } from '@/providers/auth';
import { useVoiceCommands } from '@/providers/voice-commands';

export function useGuidedSearch(sessionId: string | undefined, language: Language) {
  const { api, serverUrl, tokens } = useAuth();
  const { offerSearch, registerSearch } = useVoiceCommands();
  const owner = tokens?.user.id;
  const context = useMemo(() => sessionId && owner ? {
    path: '/sessions/' + sessionId + '/stream/guided-search', owner, serverUrl,
  } : null, [sessionId, owner, serverUrl]);
  const current = useRef<typeof context>(null);
  const media = useRef({ ready: false, lastBeforeLoss: 0 });
  const latest = useRef<GuidedSearch | null>(null);
  const [view, setView] = useState<{ context: typeof context; search: GuidedSearch | null }>({ context: null, search: null });
  const valid = useCallback(() => !!context && current.current === context && AppState.currentState === 'active'
    && api.tokens?.user.id === context.owner && api.baseUrl === context.serverUrl, [api, context]);
  const accept = useCallback((next: GuidedSearch | null, announce = true) => {
    if (!valid()) return;
    if (next?.observed_at && !terminalSearch(next.status) &&
      (!media.current.ready || Date.parse(next.observed_at) <= media.current.lastBeforeLoss)) return;
    const previous = latest.current;
    if (next && previous && (next.updated_at < previous.updated_at
      || (next.id === previous.id && next.revision < previous.revision))) return;
    latest.current = next;
    if (announce) offerSearch(next);
    if (previous?.id !== next?.id || previous?.revision !== next?.revision
        || previous?.evidence_until !== next?.evidence_until) {
      setView({ context, search: next });
    }
  }, [context, valid, offerSearch]);
  const send = useCallback(async (phrase: string): Promise<GuidedCommandResult> => {
    if (!context || !valid()) return { search: null, message: unavailableSearch(language), language };
    const action = guidedSearchAction(phrase);
    if (action === 'start' && !media.current.ready) return { search: null, message: unavailableSearch(language), language };
    const reply = await api.request<GuidedReply>(context.path, 'POST', { command: phrase, language });
    if (action === 'status' && reply.search?.observed_at && !media.current.ready && !terminalSearch(reply.search.status)) {
      return { search: null, message: unavailableSearch(language), language };
    }
    if (reply.search) accept(reply.search, action !== 'status' && reply.search.message === reply.message);
    const reported = reply.search;
    if (action === 'status' && reported?.message === reply.message && evidenceStatus(reported.status)) {
      return { ...reply, stillRelevant: () => valid() && media.current.ready && latest.current?.id === reported.id
        && latest.current.revision === reported.revision && freshGuidance(latest.current, Date.now()) };
    }
    return reply;
  }, [api, context, valid, language, accept]);
  useEffect(() => {
    current.current = context;
    return () => { current.current = null; latest.current = null; media.current = { ready: false, lastBeforeLoss: 0 }; };
  }, [context]);
  useEffect(() => {
    if (context) return registerSearch(send);
  }, [context, registerSearch, send]);
  const connection = useCallback((status: string) => {
    if (context && status !== 'Connected') accept(null);
  }, [context, accept]);
  const camera = useCallback((ready: boolean) => {
    media.current.ready = ready;
    if (!ready) {
      if (latest.current?.observed_at) media.current.lastBeforeLoss = Date.parse(latest.current.observed_at);
      if (latest.current && !terminalSearch(latest.current.status)) accept(null);
    }
  }, [accept]);
  const onEvent = useCallback((event: LiveEvent) => {
    if (!context || !valid()) return;
    if (event.guided_search) accept(event.guided_search);
    if (event.type === 'ready') {
      const before = latest.current;
      void api.request<{ search: GuidedSearch | null }>(context.path).then(reply => {
        if (reply.search || latest.current === before) accept(reply.search);
      }).catch(() => {});
    } else if (event.type === 'stream_stopped' && latest.current && !terminalSearch(latest.current.status)) {
      accept(null);
    }
  }, [context, valid, api, accept]);
  return { search: context && view.context === context ? view.search : null, send, connection, camera, onEvent };
}
