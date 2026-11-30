import { useEffect, useRef, useState } from 'react';
import type { Language } from '@/lib/api';
import { CameraConnectionFeedback, connectionFeedback } from '@/lib/camera-feedback';
import { useVoiceCommands } from '@/providers/voice-commands';

export function useTaskFeedback(task: string | undefined, message: string | null, language: Language) {
  const { offerFeedback } = useVoiceCommands();
  useEffect(() => {
    if (task && message) return offerFeedback(task, message, language);
  }, [task, message, language, offerFeedback]);
}

export function useConnectionFeedback(id: string | undefined, connected: boolean, language: Language) {
  const { offerFeedback } = useVoiceCommands();
  const observations = useRef<{ id: string; state: CameraConnectionFeedback } | null>(null);
  const [result, setResult] = useState<{ id: string; status: 'unavailable' | 'recovered' } | null>(null);
  useEffect(() => {
    if (!id) {
      observations.current = null;
      return;
    }
    let cancel: (() => void) | undefined;
    const clear = setTimeout(() => setResult(null), 0);
    const timer = setTimeout(() => {
      if (observations.current?.id !== id) observations.current = { id, state: new CameraConnectionFeedback() };
      const status = observations.current.state.confirm(connected);
      if (status) {
        setResult({ id, status });
        cancel = offerFeedback(id + ':' + status, connectionFeedback(status, language), language);
      }
    }, 1200);
    return () => { clearTimeout(clear); clearTimeout(timer); cancel?.(); };
  }, [id, connected, language, offerFeedback]);
  const status = id && result?.id === id && connected === (result.status === 'recovered') ? result.status : null;
  const message = status ? connectionFeedback(status, language) : null;
  return message;
}
