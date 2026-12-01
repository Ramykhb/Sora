import { RouteAnswer } from '@/components/route-answer';
import { useFullscreenTabBar } from '@/providers/tab-bar';
import { ScreenIntro, SoraHero } from '@/components/brand';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentRef } from 'react';
import { AppState, Platform, ScrollView, StyleSheet, Switch, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { NavigationBar } from 'expo-navigation-bar';
import { LinearGradient } from 'expo-linear-gradient';
import { useHandsFreeQuestions, useVoiceCommands, useVoiceStreamControls } from '@/providers/voice-commands';
import { useAuth } from '@/providers/auth';
import { answerFeedback, obstacleFailureMessage } from '@/lib/camera-feedback';
import { useConnectionFeedback, useTaskFeedback } from '@/hooks/use-camera-feedback';
import { usePreferences } from '@/providers/preferences';
import type { StreamCommand } from '@/lib/voice-commands';
import type { Answer, CaptureSession, Frame } from '@/lib/api';
import { speech } from '@/lib/speech';
import { connectLive } from '@/lib/live';
import { useGuidedSearch } from '@/hooks/use-guided-search';
import { GuidedSearchCard } from '@/components/guided-search-card';
import { questionLocation } from '@/lib/question-location';
import { speechLanguage, voiceText } from '@/lib/voice-language';
import { AuthScreen } from '@/components/auth-screen';
import { VoiceWaveform } from '@/components/voice-waveform';
import { LiveCamera } from '@/components/live-camera';
import { Card, Icon, Label, Page, Primary, Tap } from '@/components/sora-ui';
export default function CameraScreen() { const { tokens } = useAuth(); return tokens ? <Capture /> : <AuthScreen />; }
function Capture() {
  const params = useLocalSearchParams<{ mode?: string; sessionId?: string; voiceStart?: string }>();
  const mode = params.mode === 'text' ? 'text' : params.mode === 'scene' ? 'scene' : 'live';
  const { api } = useAuth(); const { preferences, colors, update, dark } = usePreferences();
  const language = preferences.language;
  const roundStyle = [cameraStyles.round, { backgroundColor: colors.cameraControl, borderColor: colors.heroEdge }];
  const controlColor = colors.cameraInk;
  const [permission, requestPermission] = useCameraPermissions();
  const camera = useRef<CameraView>(null);
  const [session, setSession] = useState<CaptureSession | null>(null);
  const [consent, setConsent] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const voice = useVoiceCommands();
  const [voiceAnswer, setVoiceAnswer] = useState('');
  const [obstacleAlert, setObstacleAlert] = useState<{ message: string; expiresAt: string } | null>(null);
  const routePlayback = useSyncExternalStore(speech.subscribeRoute, speech.getRoutePlayback, speech.getRoutePlayback);
  const [viewTip, setViewTip] = useState<string | null>(null);
  const answerScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  useEffect(() => { answerScroll.current?.scrollTo({ y: 0, animated: false }); }, [voiceAnswer, routePlayback]);
  const [connected, setConnected] = useState(false);
  const [facing, setFacing] = useState<'back' | 'front'>('back');
  const [focused, setFocused] = useState(true); const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const [streamPaused, setStreamPaused] = useState(false);
  const [obstacleUnavailable, setObstacleUnavailable] = useState<string | null>(null);
  const { search, send: searchCommand, connection: searchConnection, camera: searchCamera, onEvent: searchEvent } = useGuidedSearch(
    mode === 'live' && session?.status === 'active' && focused && foreground && !streamPaused ? session.id : undefined, language,
  );
  const viewGeneration = useRef(0);
  const cameraConnection = useCallback((ready: boolean) => {
    setConnected(ready); searchCamera(ready);
    if (!ready) { viewGeneration.current++; setViewTip(null); }
  }, [searchCamera]);
  const feedbackTask = mode === 'live' && focused && foreground && !streamPaused && !search && session?.status === 'active'
    ? session.id + ':' + facing : undefined;
  const connectionTip = useConnectionFeedback(preferences.guidance ? feedbackTask : undefined, connected, language);
  const currentTip = preferences.guidance && connected && !busy && feedbackTask ? viewTip : null;
  useTaskFeedback(currentTip ? feedbackTask + ':answer' : undefined, currentTip, language);
  useEffect(() => {
    if (!session || session.status !== 'active' || mode !== 'live' || !focused || !foreground) return;
    let cancelled = false;
    const receiveSession = (updated: CaptureSession) => {
      if (cancelled || updated.id !== session.id) return;
      if (updated.status === 'active') { setSession(updated); return; }
      cancelled = true;
      setSession(null); setStreamPaused(false); setConnected(false);
      setVoiceAnswer(''); setViewTip(null); setObstacleAlert(null); setObstacleUnavailable(null);
      void speech.stop();
    };
    const live = connectLive(api, `/sessions/${session.id}/events`, event => {
      if (cancelled) return;
      if (event.type === 'session_updated' && event.session) receiveSession(event.session);
      if (cancelled) return;
      searchEvent(event);
      if (event.type === 'obstacle_error') setObstacleUnavailable(event.code || 'gemini_obstacle_unavailable');
      if (event.type === 'obstacle_status') setObstacleUnavailable(null);
      if (event.type === 'ready') void api.request<CaptureSession>(`/sessions/${session.id}`).then(updated => { if (updated.status !== 'active') receiveSession(updated); }).catch(() => {});
      if (event.type === 'ready') void api.request<{ obstacle_error?: string }>(`/sessions/${session.id}/stream/status`).then(status => { if (!cancelled) setObstacleUnavailable(status.obstacle_error || null); }).catch(() => {});
      const urgentMessage = event.watch_delivery ? event.obstacle_message : event.message;
      if (!streamPaused && (session.alerts_enabled || event.label === 'ocr_stop_sign') && event.type === 'alert' && urgentMessage && event.id && event.expires_at && Date.parse(event.expires_at) > Date.now()) {
        setObstacleAlert({ message: urgentMessage, expiresAt: event.expires_at });
        const dynamicAlert = (!event.watch_delivery && event.label === 'remembered_detection') || event.label === 'ocr_stop_sign';
        void speech.alert(event.id, urgentMessage, event.language || session.language, event.expires_at, dynamicAlert).catch(() => {});
      }
    }, searchConnection);
    return () => { cancelled = true; live.close(); setObstacleAlert(null); };
  }, [api, session, mode, focused, foreground, streamPaused, searchEvent, searchConnection]);
  useEffect(() => {
    if (!obstacleAlert) return;
    const timer = setTimeout(() => setObstacleAlert(null), Math.max(0, Date.parse(obstacleAlert.expiresAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [obstacleAlert]);
  useFullscreenTabBar(!!session);
  useFocusEffect(useCallback(() => { setFocused(true); return () => { setFocused(false); void speech.stop(); }; }, []));
  useEffect(() => { const sub = AppState.addEventListener('change', value => { setForeground(value === 'active'); }); return () => sub.remove(); }, []);
  useEffect(() => { if (!session) return; const timer = setTimeout(() => { setSession(null); setError('This session expired. Start a new session.'); }, Math.max(0, Date.parse(session.expires_at) - Date.now())); return () => clearTimeout(timer); }, [session]);
  useEffect(() => {
    if (!session || session.status !== 'active' || session.language === language) return;
    let cancelled = false;
    void api.request<CaptureSession>(`/sessions/${session.id}`, 'PATCH', { language }).then(updated => {
      if (!cancelled) setSession(updated);
    }).catch(error => { if (!cancelled) setError(error instanceof Error ? error.message : 'Unable to update language.'); });
    return () => { cancelled = true; };
  }, [api, session, language]);
  const changingStream = useRef(false);
  const starting = useRef(false);
  const consumedVoiceStart = useRef<string | undefined>(undefined);
  const startCamera = useCallback(async (fromVoice = false) => {
    if (starting.current) return;
    if (session?.status === 'active') {
      if (streamPaused) setStreamPaused(false);
      if (fromVoice) void speech.answer(voiceText(streamPaused ? 'resumingStream' : 'alreadyRunning', language), speechLanguage(language));
      return;
    }
    starting.current = true;
    setBusy(true); setError('');
    if (fromVoice) { setConsent(true); void speech.answer(voiceText('startingStream', language), speechLanguage(language)); }
    try {
      const granted = permission?.granted ? permission : await requestPermission();
      if (!granted.granted) throw new Error(voiceText('cameraPermission', language));
      const previous = params.sessionId ? await api.request<CaptureSession>(`/sessions/${params.sessionId}`) : null;
      const created = previous?.status === 'active' ? previous : await api.request<CaptureSession>('/sessions', 'POST', { consent: true, language, alerts_enabled: mode === 'live', watches_enabled: mode === 'live' });
      setStreamPaused(false); setSession(created);
      if (preferences.guidance) void speech.answer(voiceText('cameraGuidance', language), speechLanguage(language));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to start your stream. Please try again.';
      setError(message);
      if (fromVoice) void speech.answer(message, message === voiceText('cameraPermission', language) ? speechLanguage(language) : 'en');
    } finally { starting.current = false; setBusy(false); }
  }, [api, params.sessionId, permission, requestPermission, preferences.guidance, session, streamPaused, language, mode]);
  useEffect(() => {
    if (!focused || !foreground || mode !== 'live' || !params.voiceStart || consumedVoiceStart.current === params.voiceStart) return;
    consumedVoiceStart.current = params.voiceStart;
    void startCamera(true);
  }, [focused, foreground, mode, params.voiceStart, startCamera]);
  useHandsFreeQuestions(async question => {
    if (!session || mode !== 'live') throw new Error('Say Hey Sora, start stream first. Then ask about your surroundings.');
    if (streamPaused) throw new Error('Your stream is paused. Say Hey Sora, resume stream first.');
    if (!connected) throw new Error('Your stream is still connecting. Please try your question again in a moment.');
    if (busy || starting.current) throw new Error('Please wait for the current request to finish, then ask again.');
    setBusy(true); setError(''); setViewTip(null);
    const generation = viewGeneration.current;
    try {
      const answer = await api.request<Answer>(`/sessions/${session.id}/questions`, 'POST', { question, scope: 'auto', language, location: await questionLocation(question) });
      setVoiceAnswer(answer.answer);
      if (generation === viewGeneration.current) setViewTip(answerFeedback(answer));
      return answer;
    } finally { setBusy(false); }
  }, `${session?.id}:${streamPaused}:${language}`);
  async function controlStream(command: StreamCommand) {
    if (changingStream.current || starting.current) throw new Error('Please wait for the stream to finish changing, then try again.');
    if (!session || mode !== 'live') throw new Error('There is no live stream open. Say Hey Sora, start stream first.');
    if (command === 'enable-obstacle-detection' || command === 'disable-obstacle-detection') {
      const enabled = command === 'enable-obstacle-detection';
      if (session.alerts_enabled === enabled) return voiceText(enabled ? 'detectionAlreadyOn' : 'detectionAlreadyOff', language);
      await setDetectionEnabled(enabled);
      return voiceText(enabled ? 'detectionOn' : 'detectionOff', language);
    }
    if (command === 'pause-stream') {
      setStreamPaused(true); setConnected(false);
      return voiceText(streamPaused ? 'alreadyPaused' : 'pausedConfirm', language);
    }
    if (command === 'resume-stream') {
      if (session.status !== 'active') throw new Error('This stream has ended. Say Hey Sora, start stream to begin a new one.');
      setStreamPaused(false);
      if (!focused) router.navigate({ pathname: '/camera', params: { mode: 'live' } });
      return voiceText(streamPaused || !focused ? 'resumingStream' : 'alreadyRunning', language);
    }
    changingStream.current = true;
    // Release the camera immediately, even if closing the server session is slow.
    setStreamPaused(true); setConnected(false); setError('');
    try {
      await api.request<CaptureSession>(`/sessions/${session.id}/close`, 'POST');
      setSession(null); setVoiceAnswer(''); setViewTip(null); setStreamPaused(false);
      return voiceText('stopConfirm', language);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to end the session. Please try stop stream again.');
      throw error;
    } finally { changingStream.current = false; }
  }
  useVoiceStreamControls(controlStream, !!session && mode === 'live', streamPaused);
  async function setDetectionEnabled(enabled: boolean) {
    if (!session) return;
    const updated = await api.request<CaptureSession>(`/sessions/${session.id}`, 'PATCH', {
      alerts_enabled: enabled, watches_enabled: session.watches_enabled ?? session.alerts_enabled,
    });
    setSession(updated);
    if (!enabled) { setObstacleAlert(null); await speech.stop(); }
  }
  async function controlFromButton(command: StreamCommand) {
    try { await speech.answer(await controlStream(command), speechLanguage(language)); }
    catch (error) { await speech.answer(error instanceof Error ? error.message : voiceText('controlFailed', language), error instanceof Error ? 'en' : speechLanguage(language)); }
  }
  async function run(work: () => Promise<void>) { setBusy(true); setError(''); try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'Capture failed. Please try again.'); } finally { setBusy(false); } }
  function result(frame: Frame, answerId?: string) {
    router.push({ pathname: mode === 'text' ? '/read-text' : '/scene', params: { sessionId: frame.session_id, frameId: frame.id, ...(answerId ? { answerId } : {}) } });
  }
  async function upload(uri: string, mime = 'image/jpeg', name = 'capture.jpg', sessionId = session?.id) {
    if (!sessionId) return;
    const form = new FormData();
    if (Platform.OS === 'web') form.append('image', await (await fetch(uri)).blob(), name);
    else form.append('image', { uri, type: mime, name } as unknown as Blob);
    form.append('force', 'true');
    if (mode === 'text') form.append('ocr_feedback', 'true');
    setUploading(true);
    let value: { frame?: Frame | null; reason?: string };
    try { value = await api.upload<{ frame?: Frame | null; reason?: string }>(`/sessions/${sessionId}/frames`, form); }
    finally { setUploading(false); }
    if (!value.frame) throw new Error(value.reason || 'This image could not be processed. Try another image.');
    result(value.frame);
  }
  async function capture() {
    if (!session) return;
    if (streamPaused) throw new Error('Resume your stream before capturing a scene.');
    if (mode === 'live') {
      // The existing current-view question path saves a fresh WebRTC snapshot
      // and returns its retained evidence IDs. Keep that capture policy on the server.
      const answer = await api.request<Answer>(`/sessions/${session.id}/questions`, 'POST', { question: 'Describe the current scene', scope: 'recent', language });
      if (!answer.evidence_frame_ids[0]) throw new Error(answer.answer || 'Waiting for a fresh scene. Keep the camera steady and try again.');
      const frame = await api.request<Frame>(`/sessions/${session.id}/frames/${answer.evidence_frame_ids[0]}`);
      result(frame, answer.id); return;
    }
    const picture = await camera.current?.takePictureAsync({ quality: 0.85 });
    if (!picture) throw new Error('Camera is not ready. Please try again.');
    await upload(picture.uri);
  }
  if (!session) return <Page title={mode === 'text' ? 'Read Text' : 'Live Assistance'}><View style={{ flex: 1, justifyContent: 'center', gap: 22 }}><View style={{ alignItems: 'center' }}><SoraHero size={180} /></View><ScreenIntro eyebrow={mode === 'text' ? 'Text to speech' : 'Camera & voice'} title={mode === 'text' ? 'Every word, out loud.' : 'Let’s see what’s around.'} /><Card><Label muted>Camera images are analyzed to describe scenes and read text. Selected images and conversations are stored until your session expires.</Label><View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}><Switch accessibilityLabel="Consent to camera processing and visual memory storage" value={consent} onValueChange={setConsent} trackColor={{ false: colors.trackOff, true: colors.primary }} /><Label size={13} style={{ flex: 1 }}>I consent to camera processing and visual memory storage.</Label></View></Card>{!!error && <Label accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Label>}<Primary title={busy ? uploading ? 'Processing image\u2026' : 'Starting\u2026' : 'Start camera'} disabled={!consent || busy} onPress={() => void startCamera()} /><Tap label="Choose image without camera" disabled={!consent || busy} onPress={() => void run(async () => {
    // Open the picker directly from the gesture; browser file pickers need user activation.
    const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
    if (picked.canceled) return;
    const previous = params.sessionId ? await api.request<CaptureSession>(`/sessions/${params.sessionId}`) : null;
    const created = previous?.status === 'active' ? previous : await api.request<CaptureSession>('/sessions', 'POST', { consent: true, language, alerts_enabled: false });
    const asset = picked.assets[0];
    await upload(asset.uri, asset.mimeType || 'image/jpeg', asset.fileName || 'gallery.jpg', created.id);
  })} style={{ alignItems: 'center', justifyContent: 'center' }}><Label bold>Choose from gallery</Label></Tap></View></Page>;
  return <View style={{ flex: 1, backgroundColor: colors.background }}>{focused && <><StatusBar style="light" /><NavigationBar style={dark ? 'light' : 'dark'} /></>}
    {focused && foreground && (mode === 'live' ? <LiveCamera sessionId={session.id} active={session.status === 'active' && !streamPaused} fullscreen facing={facing} onConnectionChange={cameraConnection} /> : <CameraView ref={camera} style={StyleSheet.absoluteFill} facing={facing} />)}
    <SafeAreaView style={{ flex: 1, justifyContent: 'space-between' }} pointerEvents="box-none">
      <View style={{ flexDirection: 'row', paddingHorizontal: 18, paddingTop: 12, gap: 12, alignItems: 'center' }}><Tap label="Back to home" onPress={() => router.canGoBack() ? router.back() : router.replace('/')} style={roundStyle}><Icon name="chevron-back" color={controlColor} /></Tap><View style={{ flex: 1, alignItems: 'center' }}><View style={{ backgroundColor: colors.cameraControl, borderColor: colors.heroEdge, borderWidth: 1, borderRadius: 30, padding: 12, flexDirection: 'row', gap: 8, alignItems: 'center' }}><View style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: mode !== 'live' || connected ? colors.success : colors.primary }} /><Label bold size={12} style={{ color: controlColor }}>{mode === 'live' ? streamPaused ? 'Stream paused' : connected ? 'Live Assistance' : 'Connecting...' : mode === 'text' ? 'Read Text' : 'Describe Scene'}</Label></View></View><Tap label={preferences.speak ? 'Mute descriptions' : 'Unmute descriptions'} onPress={() => { update({ speak: !preferences.speak }); void speech.stop(); }} style={roundStyle}><Icon name={preferences.speak ? 'volume-high-outline' : 'volume-mute-outline'} color={controlColor} size={23} /></Tap></View>
      <View pointerEvents="none" style={{ height: mode === 'live' ? '30%' : '40%', flexShrink: 1, marginHorizontal: 40 }}>{[0, 1, 2, 3].map(index => <View key={index} style={{ position: 'absolute', width: 42, height: 42, borderColor: colors.cameraFrame, ...(index < 2 ? { top: 0, borderTopWidth: 4 } : { bottom: 0, borderBottomWidth: 4 }), ...(index % 2 === 0 ? { left: 0, borderLeftWidth: 4 } : { right: 0, borderRightWidth: 4 }), borderTopLeftRadius: index === 0 ? 16 : 0, borderTopRightRadius: index === 1 ? 16 : 0, borderBottomLeftRadius: index === 2 ? 16 : 0, borderBottomRightRadius: index === 3 ? 16 : 0 }} />)}</View>
      <View style={{ gap: 8, maxHeight: '70%', flexShrink: 1 }}>
        <View style={{ gap: 13, flexShrink: 1, backgroundColor: colors.cameraOverlay, borderColor: colors.heroEdge, borderTopWidth: 1, padding: 18, borderTopLeftRadius: 22, borderTopRightRadius: 22 }}>
        <ScrollView ref={answerScroll} accessibilityLabel="Live assistance messages" style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 13, paddingRight: 6, paddingBottom: 4 }} showsVerticalScrollIndicator indicatorStyle={dark ? 'white' : 'black'} keyboardShouldPersistTaps="handled">
        {mode === 'live' && <><Label bold size={14} style={{ color: controlColor, textAlign: 'center' }}>Sora · live companion</Label><VoiceWaveform commandsOnly={streamPaused || !preferences.handsFreeQuestions} /></>}
        {mode === 'live' && <View style={{ flexDirection: 'row', justifyContent: 'space-around', gap: 12 }}><Tap label={streamPaused ? 'Resume stream' : 'Pause stream'} onPress={() => void controlFromButton(streamPaused ? 'resume-stream' : 'pause-stream')} style={{ alignItems: 'center', justifyContent: 'center' }}><Label bold style={{ color: controlColor }}>{streamPaused ? 'Resume stream' : 'Pause stream'}</Label></Tap><Tap label="Stop stream" onPress={() => void controlFromButton('stop-stream')} style={{ alignItems: 'center', justifyContent: 'center' }}><Label bold style={{ color: colors.danger }}>Stop stream</Label></Tap></View>}
        {mode === 'live' && <View style={{ gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <Label bold size={14} style={{ color: controlColor }}>Detect obstacles · {session.alerts_enabled ? 'On' : 'Off'}</Label>
            <Switch accessibilityLabel="Detect obstacles" value={session.alerts_enabled} disabled={busy || session.status !== 'active'} trackColor={{ false: colors.trackOff, true: colors.primary }} onValueChange={enabled => void run(() => setDetectionEnabled(enabled))} />
          </View>
          <Label size={11} style={{ color: controlColor }}>Checks every 2 seconds when on. Stop-sign text alerts stay on when obstacle detection is off.</Label>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <Label bold size={14} style={{ color: controlColor }}>Sora Watch</Label>
            <Switch accessibilityLabel="Sora Watch" value={session.watches_enabled ?? session.alerts_enabled} disabled={busy || session.status !== 'active'} trackColor={{ false: colors.trackOff, true: colors.primary }} onValueChange={enabled => void run(async () => {
              setSession(await api.request<CaptureSession>('/sessions/' + session.id, 'PATCH', { watches_enabled: enabled }));
            })} />
          </View>
        </View>}
        {!!obstacleAlert && <Label accessibilityRole="alert" style={{ color: controlColor }} size={14}>{obstacleAlert.message}</Label>}
        {search && <GuidedSearchCard search={search} onCommand={command => void searchCommand(command)
          .then(reply => { if (reply.message !== reply.search?.message) setError(reply.message); })
          .catch(e => setError(e instanceof Error ? e.message : voiceText('notAvailable', language)))} />}
        {session.alerts_enabled && obstacleUnavailable && <Label accessibilityRole="alert" style={{ color: colors.danger }} size={14}>{obstacleFailureMessage(obstacleUnavailable)}</Label>}
        {!!error && <Label accessibilityRole="alert" style={{ color: colors.danger, backgroundColor: colors.surface, padding: 12, borderRadius: 12 }}>{error}</Label>}
        {preferences.voiceCommands && <Label style={{ color: controlColor, textAlign: 'center' }} size={12}>{voice.status}</Label>}
        {mode === 'live' && routePlayback && routePlayback.text !== voiceAnswer && <RouteAnswer text={routePlayback.text} language={routePlayback.language} color={controlColor} onError={setError} />}
        {!!voiceAnswer && <RouteAnswer text={voiceAnswer} language={language} color={controlColor} onError={setError} />}
        {!!(currentTip || connectionTip) && <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}><Icon name="camera-outline" size={18} color={controlColor} /><Label accessibilityLiveRegion={preferences.speak ? 'none' : 'polite'} style={{ color: controlColor, flex: 1 }} size={12}>{currentTip || connectionTip}</Label></View>}
        {busy && <Label accessibilityLiveRegion="polite" style={{ color: controlColor, textAlign: 'center' }}>Processing your request…</Label>}
        </ScrollView>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Tap label="Choose image from gallery" disabled={busy} onPress={() => void run(async () => { const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 }); if (!picked.canceled) await upload(picked.assets[0].uri, picked.assets[0].mimeType || 'image/jpeg', picked.assets[0].fileName || 'gallery.jpg'); })} style={roundStyle}><Icon name="image-outline" color={dark ? controlColor : colors.primary} size={29} /></Tap>
          <Tap label={mode === 'live' ? 'Capture and describe current scene' : mode === 'text' ? 'Capture and read text' : 'Capture image'} disabled={busy || streamPaused} onPress={() => void run(capture)} style={{ width: 86, height: 86, borderRadius: 43, borderWidth: 5, borderColor: colors.cameraFrame, padding: 4, boxShadow: colors.primaryShadow }}><LinearGradient colors={colors.buttonGradient} style={{ flex: 1, borderRadius: 40 }} /></Tap>
          <Tap label="Switch camera" disabled={busy} onPress={() => { searchCamera(false); setFacing(value => value === 'back' ? 'front' : 'back'); }} style={roundStyle}><Icon name="camera-reverse-outline" color={controlColor} size={30} /></Tap>
        </View>
        </View>
      </View>
    </SafeAreaView>
  </View>;
}
const cameraStyles = StyleSheet.create({ round: { width: 54, height: 54, borderRadius: 27, borderWidth: 1, alignItems: 'center', justifyContent: 'center' } });
