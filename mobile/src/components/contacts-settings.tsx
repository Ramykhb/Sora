import { useAuth } from '@/providers/auth';
import { Card, Label } from './sora-ui';

export function ContactsSettings() {
  const { tokens } = useAuth();
  if (!tokens) return null;
  return <Card style={{ gap: 12 }}>
    <Label bold>Dashboard messaging</Label>
    <Label muted selectable size={12}>{tokens.user.email}</Label>
    <Label size={12}>Sign in to the Sora dashboard with this same email to chat with this phone. Your conversation connects automatically.</Label>
    <Label muted size={12}>Sora reads incoming messages and sends your spoken replies back to the dashboard. Say “Hey Sora, read my messages” to hear incoming messages.</Label>
    <Label muted size={12}>English: “Hey Sora, message dashboard”</Label>
    <Label muted size={12}>Français : “Hé Sora, envoie un message au tableau de bord”</Label>
    <Label muted size={12}>العربية: «يا سورا، راسل لوحة التحكم»</Label>
    <Label muted size={11}>Replies are kept on the Sora server as text and a voice recording, for 30 days by default. You can play them from the dashboard.</Label>
  </Card>;
}
