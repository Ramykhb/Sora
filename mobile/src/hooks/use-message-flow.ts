import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from 'expo-audio';
import { File } from 'expo-file-system';
import * as Haptics from 'expo-haptics';
import { createMessageDriver, type Recorder } from '@/lib/message-driver';
import { contactNames, HostedFlow, InboxPoller } from '@/lib/message-host';
import { speech } from '@/lib/speech';
import { voiceAudioGate } from '@/lib/voice-commands';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';

// Metering gives the levels that tell when a reply has ended.
const REPLY_RECORDING = { ...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true };

async function appendAudio(form: FormData, uri: string) {
  if (Platform.OS === 'web') {
    const blob = await (await fetch(uri)).blob();
    form.append('audio', blob, blob.type.includes('mp4') ? 'reply.m4a' : 'reply.webm');
  } else form.append('audio', { uri, name: 'reply.m4a', type: 'audio/mp4' } as unknown as Blob);
}

function deleteFile(uri: string) {
  if (Platform.OS === 'web') { URL.revokeObjectURL(uri); return; }
  const file = new File(uri);
  if (file.exists) file.delete();
}

// One message flow for the provider's lifetime: it survives the speech recognizer
// restarting, which happens every time the microphone is handed to the reply recorder.
type FlowOptions = {
  enabled: boolean;
  canSpeak: () => boolean;
  muted: () => boolean;
  notify: (text: string) => void;
  progress: (text: string | null) => void;
};

export function useMessageFlow({ enabled, canSpeak, muted, notify, progress }: FlowOptions): HostedFlow {
  const { api } = useAuth();
  const { preferences } = usePreferences();
  const recorder = useAudioRecorder(REPLY_RECORDING);
  const latest = useRef({ canSpeak, muted, notify, progress, recorder, language: preferences.language, vibration: preferences.vibration });
  useEffect(() => {
    latest.current = { canSpeak, muted, notify, progress, recorder, language: preferences.language, vibration: preferences.vibration };
  }, [canSpeak, muted, notify, progress, recorder, preferences.language, preferences.vibration]);
  const [host] = useState(() => {
    const driver = createMessageDriver({
      api,
      fetch: (url, init) => fetch(url, init),
      speech: {
        say: (text, language, options) => speech.say(text, language, options),
        stop: () => speech.stop(),
        interrupted: callback => speech.registerInterruptor(callback),
      },
      gate: voiceAudioGate,
      recorder: (): Recorder => latest.current.recorder,
      requestPermission: () => requestRecordingPermissionsAsync(),
      setAudioMode: mode => setAudioModeAsync(mode),
      appendAudio,
      deleteFile,
      vibrate: style => {
        const impact = style === 'light' ? Haptics.ImpactFeedbackStyle.Light : Haptics.ImpactFeedbackStyle.Heavy;
        if (latest.current.vibration) void Haptics.impactAsync(impact).catch(() => {});
      },
      language: () => latest.current.language,
      canSpeak: () => latest.current.canSpeak(),
      muted: () => latest.current.muted(),
      notify: text => latest.current.notify(text),
      status: text => latest.current.progress(text),
      random: Math.random,
      now: Date.now,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    });
    const poller: InboxPoller = new InboxPoller({
      load: () => driver.inbox(),
      account: () => api.tokens?.user?.id ? `${api.baseUrl}:${api.tokens.user.id}` : null,
      deliver: inbox => { flow.names = contactNames(inbox); flow.offer(inbox); },
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: timer => clearTimeout(timer as ReturnType<typeof setTimeout>),
    });
    const flow = new HostedFlow(driver, () => poller.restart());
    return { flow, poller };
  });
  useEffect(() => {
    // Signed out, voice commands off, or in the background: nothing is announced or sent.
    if (!enabled) { host.flow.leave(); return; }
    host.poller.start();
    return () => host.poller.stop();
  }, [enabled, host]);
  useEffect(() => () => { host.poller.stop(); host.flow.reset(); }, [host]);
  return host.flow;
}
