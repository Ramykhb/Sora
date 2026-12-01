import { View } from 'react-native';
import { useState } from 'react';
import { usePreferences, type Preferences } from '@/providers/preferences';
import { useVoiceCommands } from '@/providers/voice-commands';
import { EmergencySettings } from './emergency-settings';
import { speech } from '@/lib/speech';
import { VOICE_LANGUAGES } from '@/lib/voice-language';
import { Card, Icon, Label, Tap, Toggle, type IconName } from './sora-ui';
const rows: { key: keyof Pick<Preferences, 'speak' | 'guidance' | 'vibration' | 'largerText' | 'highContrast'>; title: string; detail: string; icon: IconName }[] = [
  { key: 'speak', title: 'Speak descriptions', detail: 'Read results out loud', icon: 'volume-high-outline' },
  { key: 'guidance', title: 'Voice guidance', detail: 'Give step-by-step prompts', icon: 'pulse-outline' },
  { key: 'vibration', title: 'Vibration feedback', detail: 'Confirm key actions', icon: 'phone-portrait-outline' },
  { key: 'largerText', title: 'Larger text', detail: 'Increase text size in the app', icon: 'text-outline' },
  { key: 'highContrast', title: 'High contrast', detail: 'Use stronger colors for visibility', icon: 'contrast-outline' },
];
export function PreferenceControls() {
  const { preferences, colors, update, storageError } = usePreferences();
  const voice = useVoiceCommands();
  const [voiceExpanded, setVoiceExpanded] = useState(false);
  return <View style={{ gap: 10 }}>
    <EmergencySettings />
    {rows.map(row => <Card key={row.key} tone={row.key === 'highContrast' ? 'accent' : 'default'} style={{ padding: 14, minHeight: 76, flexDirection: 'row', alignItems: 'center', gap: 14 }}><Icon name={row.icon} color={colors.primary} size={25} /><View style={{ flex: 1, gap: 3 }}><Label bold size={14}>{row.title}</Label><Label muted size={11}>{row.detail}</Label></View><Toggle label={row.title} value={preferences[row.key]} onChange={value => { update({ [row.key]: value }); if (row.key === 'speak' && !value) void speech.stop(); }} /></Card>)}
    <Label muted bold size={11} style={{ marginTop: 18, letterSpacing: 1.4 }}>APPEARANCE</Label>
    <View style={{ flexDirection: 'row', borderRadius: 18, backgroundColor: colors.elevated, padding: 5, borderWidth: 1, borderColor: colors.border }}>{(['system', 'light', 'dark'] as const).map(theme => <Tap key={theme} label={`${theme} appearance`} selected={preferences.theme === theme} onPress={() => update({ theme })} style={{ flex: 1, backgroundColor: preferences.theme === theme ? colors.primary : 'transparent', borderRadius: 13, alignItems: 'center', justifyContent: 'center', ...(preferences.theme === theme ? { boxShadow: colors.quietShadow } : {}) }}><Label size={12} bold style={{ color: preferences.theme === theme ? colors.onPrimary : colors.muted }}>{theme[0].toUpperCase() + theme.slice(1)}</Label></Tap>)}</View>
    <Label muted bold size={11} style={{ marginTop: 18, letterSpacing: 1.4 }}>LANGUAGE</Label>
    <View style={{ flexDirection: 'row', borderRadius: 18, backgroundColor: colors.elevated, padding: 5, borderWidth: 1, borderColor: colors.border }}>{VOICE_LANGUAGES.map(item => <Tap key={item.id} label={`${item.label} language`} selected={preferences.language === item.id} onPress={() => update({ language: item.id })} style={{ flex: 1, backgroundColor: preferences.language === item.id ? colors.primary : 'transparent', borderRadius: 13, alignItems: 'center', justifyContent: 'center', ...(preferences.language === item.id ? { boxShadow: colors.quietShadow } : {}) }}><Label size={12} bold style={{ color: preferences.language === item.id ? colors.onPrimary : colors.muted }}>{item.label}</Label></Tap>)}</View>
    <Label muted size={11}>Voice commands and live-stream answers use this language.</Label>
    <Tap label="Hands-free voice controls" expanded={voiceExpanded} onPress={() => setVoiceExpanded(value => !value)}><Card tone="quiet" style={{ padding: 14, flexDirection: 'row', alignItems: 'center', gap: 12 }}><Icon name="mic-outline" size={22} /><View style={{ flex: 1 }}><Label bold size={13}>Hands-free voice controls</Label><Label muted size={11}>Listening and spoken questions</Label></View><Icon name={voiceExpanded ? 'chevron-down' : 'chevron-forward'} size={20} color={colors.muted} /></Card></Tap>
    {voiceExpanded && <>
      <Card style={{ gap: 10 }}><View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}><Icon name="mic-outline" /><View style={{ flex: 1 }}><Label bold>Hands-free voice</Label><Label muted size={12}>Start questions and app commands with “Hey Sora” while SORA is open. “Hey Sora, start stream” consents to camera processing and starts live assistance.</Label></View><Toggle label="Hands-free voice" value={preferences.voiceCommands} onChange={voiceCommands => { update({ voiceCommands }); voice.retry(); }} /></View><Label accessibilityLiveRegion="polite" muted size={12}>{voice.status}</Label><Label muted size={11}>Your phone’s speech service processes your speech and may require internet access.</Label>{preferences.voiceCommands && <Tap label="Retry voice listening" onPress={voice.retry}><Label bold size={13}>Retry voice listening</Label></Tap>}</Card>
      <Card style={{ gap: 10 }}><View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}><View style={{ flex: 1 }}><Label bold>Require Hey Sora</Label><Label muted size={12}>Recommended around other people. New requests must start with “Hey Sora”, so nearby conversation is ignored. Say “Hey Sora” followed by your question. “Stop speaking” and SOS still work directly; answer message prompts after Sora finishes.</Label></View><Toggle label="Require Hey Sora" value={preferences.wakeWordRequired} onChange={wakeWordRequired => update({ wakeWordRequired })} /></View></Card>
      <Card style={{ gap: 10 }}><View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}><View style={{ flex: 1 }}><Label bold>Hands-free questions</Label><Label muted size={12}>Allow spoken questions after Hey Sora. Turn off to keep only commands available. Say “Hey Sora, stop listening” or “Hey Sora, start listening”. Paused streams ignore ordinary speech automatically.</Label></View><Toggle label="Hands-free questions" value={preferences.handsFreeQuestions} onChange={voice.setQuestionListening} /></View></Card>
    </>}
    {!!storageError && <Label accessibilityRole="alert" style={{ color: colors.danger }}>{storageError}</Label>}
  </View>;
}
