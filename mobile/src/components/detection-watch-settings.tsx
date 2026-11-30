import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useAuth } from '@/providers/auth';
import type { WatchNotice } from '@/lib/api';
import { watchNoticeText } from '@/lib/watch-delivery';
import { Action, Field } from './controls';
import { Card, Label } from './sora-ui';

type Watch = {
  id: string; target: string; expires_at: string; mode: string; status: string;
  next_at: string | null; observed_at: string | null; status_code: string | null; conditions: string[];
  last_event_at: string | null; last_result: string | null;
};

export function DetectionWatchSettings() {
  const { tokens } = useAuth();
  const [expanded, setExpanded] = useState(false);
  if (!tokens) return null;
  return <Card><Action title={expanded ? 'Hide Sora Watch' : 'Manage Sora Watch'} onPress={() => setExpanded(value => !value)} />{expanded && <WatchList key={tokens.user.id} />}</Card>;
}

function WatchList() {
  const { api, tokens, serverUrl } = useAuth();
  const owner = tokens?.user.id;
  const [watches, setWatches] = useState<Watch[]>([]);
  const [notices, setNotices] = useState<WatchNotice[]>([]);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [target, setTarget] = useState('');
  const mounted = useRef(true);
  const lock = useRef(false);
  const current = () => mounted.current && api.tokens?.user.id === owner && api.baseUrl === serverUrl;
  function load() {
    return Promise.all([
      api.request<Watch[]>('/detection-watches'),
      api.request<WatchNotice[]>('/detection-watches/notices'),
    ]);
  }
  function display([rows, updates]: [Watch[], WatchNotice[]]) {
    if (current()) { setWatches(rows); setNotices(updates); }
  }
  async function refresh() { display(await load()); }
  async function run(work: () => Promise<void>) {
    if (lock.current || !current()) return;
    lock.current = true; setBusy(true); setMessage('');
    try { await work(); }
    catch (error) { if (current()) setMessage(error instanceof Error ? error.message : 'Unable to manage pending alerts.'); }
    finally { lock.current = false; if (current()) setBusy(false); }
  }
  useEffect(() => {
    mounted.current = true;
    void load().then(display).catch(error => { if (current()) setMessage(error.message); }).finally(() => { if (current()) setBusy(false); });
    return () => { mounted.current = false; };
    // This list is remounted when opened and when its account changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pending = (watch: Watch) => !['completed', 'cancelled', 'expired', 'missed'].includes(watch.status);
  return <View style={{ gap: 10 }}>
    <Label bold>Visual monitoring</Label>
    <Label muted size={12}>Watches need a fresh view from an active camera with Sora Watch enabled. If a target needs confirmation, point at it before checking again.</Label>
    <Action title="Refresh watches and results" disabled={busy} onPress={() => void run(refresh)} />
    {!busy && !watches.length && <Label>No watches.</Label>}
    {notices.map(notice => <View key={notice.id} style={{ gap: 6 }}>
      <Label>{watchNoticeText(notice)}</Label>
      <Action title={'Dismiss watch result for ' + notice.target} disabled={busy} onPress={() => void run(async () => {
        await api.request('/detection-watches/notices/' + notice.id + '/heard', 'POST');
        await refresh();
      })} />
    </View>)}
    {watches.map(watch => <View key={watch.id} style={{ gap: 8 }}>
      <Label bold>{watch.target}</Label>
      <Label muted size={12}>{watch.status === 'waiting' ? 'Waiting for target' : watch.status === 'paused' ? 'Paused: no usable camera' : watch.status}</Label>
      {!!watch.conditions?.length && <Label muted size={12}>{watch.conditions.join(' · ')}</Label>}
      {!!watch.observed_at && <Label muted size={12}>Last reliable observation {new Date(watch.observed_at).toLocaleString()}</Label>}
      {!!watch.last_result && !!watch.last_event_at && <Label muted size={12}>{new Date(watch.last_event_at).toLocaleString()} · {watch.last_result}</Label>}
      {!!watch.next_at && watch.status === 'scheduled' && <Label muted size={12}>Next check {new Date(watch.next_at).toLocaleString()}</Label>}
      <Label muted size={12}>Expires {new Date(watch.expires_at).toLocaleString()}</Label>
      {pending(watch) && watch.mode === 'presence' && <Action title={`Edit alert for ${watch.target}`} disabled={busy} onPress={() => { setEditing(watch.id); setTarget(watch.target); }} />}
      {pending(watch) && watch.mode !== 'presence' && <Action title={'Check again: ' + watch.target} disabled={busy} onPress={() => void run(async () => {
        await api.request('/detection-watches/' + watch.id + '/recheck', 'POST');
        await refresh();
      })} />}
      {pending(watch) && <Action title={`Cancel watch for ${watch.target}`} variant="danger" disabled={busy} onPress={() => void run(async () => { await api.request(`/detection-watches/${watch.id}`, 'DELETE'); if (current()) { setEditing(null); await refresh(); } })} />}
    </View>)}
    {editing && <><Field accessibilityLabel="Object or sign to watch for" value={target} onChangeText={setTarget} maxLength={200} editable={!busy} />
      <Action title="Save alert changes" disabled={busy || !target.trim()} onPress={() => void run(async () => { await api.request(`/detection-watches/${editing}`, 'PUT', { target }); if (current()) { setEditing(null); await refresh(); } })} />
      <Action title="Cancel editing alert" disabled={busy} onPress={() => setEditing(null)} /></>}
    {watches.some(pending) && <Action title="Cancel all active watches" variant="danger" disabled={busy} onPress={() => void run(async () => { await api.request('/detection-watches', 'DELETE'); if (current()) { setEditing(null); await refresh(); } })} />}
    {!!message && <Label accessibilityRole="alert">{message}</Label>}
  </View>;
}
