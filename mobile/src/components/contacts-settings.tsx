import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Platform, View } from 'react-native';
import { useFocusEffect } from 'expo-router';

import type { ContactInfo } from '@/lib/api';
import { useAuth } from '@/providers/auth';
import { usePreferences } from '@/providers/preferences';
import { Action, Field } from './controls';
import { Card, Label } from './sora-ui';

export function ContactsSettings() {
  const { tokens, serverUrl } = useAuth();
  return tokens ? <ContactsForm key={`${serverUrl}:${tokens.user.id}`} /> : null;
}

const nameOf = (contact: ContactInfo) => contact.nickname || contact.display_name;

function ContactsForm() {
  const { api, tokens, serverUrl } = useAuth();
  const { colors } = usePreferences();
  const ownerId = tokens?.user.id;
  const mounted = useRef(true);
  const [contacts, setContacts] = useState<ContactInfo[]>([]);
  const [nicknames, setNicknames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const lock = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  function currentAccount() { return mounted.current && api.tokens?.user?.id === ownerId && api.baseUrl === serverUrl; }
  useFocusEffect(useCallback(() => {
    let active = true;
    void api.request<ContactInfo[]>('/contacts').then(values => {
      if (!active || api.tokens?.user?.id !== ownerId || api.baseUrl !== serverUrl) return;
      setContacts(values);
      setNicknames(Object.fromEntries(values.map(value => [value.id, value.nickname])));
    }).catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, ownerId, serverUrl]));

  async function run(work: () => Promise<void>) {
    if (lock.current || !currentAccount()) return;
    lock.current = true; setBusy(true); setError(''); setMessage('');
    try { await work(); }
    catch (e) { if (currentAccount()) setError(e instanceof Error ? e.message : 'Unable to update your contacts.'); }
    finally { lock.current = false; if (currentAccount()) setBusy(false); }
  }
  function replace(value: ContactInfo) {
    setContacts(previous => previous.map(item => item.id === value.id ? value : item));
    setNicknames(previous => ({ ...previous, [value.id]: value.nickname }));
  }
  function drop(id: string) { setContacts(previous => previous.filter(item => item.id !== id)); }
  async function accept(contact: ContactInfo) {
    await run(async () => {
      const value = await api.request<ContactInfo>(`/contacts/${contact.id}/accept`, 'POST');
      if (!currentAccount()) return;
      replace(value);
      setMessage(`${nameOf(value)} is now your contact. Sora will read you their messages.`);
    });
  }
  async function decline(contact: ContactInfo) {
    await run(async () => {
      await api.request(`/contacts/${contact.id}`, 'DELETE');
      if (!currentAccount()) return;
      drop(contact.id);
      setMessage(`Declined the request from ${contact.display_name}.`);
    });
  }
  async function saveNickname(contact: ContactInfo) {
    await run(async () => {
      const value = await api.request<ContactInfo>(`/contacts/${contact.id}`, 'PATCH', { nickname: (nicknames[contact.id] ?? '').trim() });
      if (!currentAccount()) return;
      replace(value);
      setMessage(value.nickname ? `Saved the nickname “${value.nickname}” for ${value.display_name}.` : `Removed the nickname for ${value.display_name}.`);
    });
  }
  function remove(contact: ContactInfo) {
    const name = nameOf(contact);
    const work = () => run(async () => {
      await api.request(`/contacts/${contact.id}`, 'DELETE');
      if (!currentAccount()) return;
      drop(contact.id);
      setMessage(`Removed ${name}. Your conversation was deleted.`);
    });
    const warning = `This deletes your conversation with ${name}, including voice recordings, for both of you. They need a new approved request to message you again.`;
    if (Platform.OS === 'web') {
      if (window.confirm(`Remove ${name}? ${warning}`)) void work();
    } else Alert.alert(`Remove ${name}?`, warning, [
      { text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => void work() },
    ]);
  }

  const requests = contacts.filter(contact => contact.status === 'pending' && contact.incoming);
  const accepted = contacts.filter(contact => contact.status === 'accepted');
  const disabled = busy || loading;
  return <Card style={{ gap: 14 }}>
    <Label bold>Message contacts</Label>
    <Label muted size={12}>People you approve can send you messages from the Sora dashboard. Sora reads them to you and records your spoken replies. Say “read my messages” or “send a message to” and a name.</Label>
    {!!message && <Label accessibilityLiveRegion="polite" size={12}>{message}</Label>}
    {!!error && <Label accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ color: colors.danger }}>{error}</Label>}
    {loading && <Label muted size={12}>Loading contacts…</Label>}
    {requests.length > 0 && <Label bold size={13}>Requests</Label>}
    {requests.map(contact => <View key={contact.id} style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 12, gap: 8 }}>
      <Label bold>{contact.display_name}</Label>
      <Label muted selectable size={12}>{contact.email}</Label>
      <Label size={12}>If you accept, {contact.display_name} can message you and will receive recordings of your voice replies.</Label>
      <Action title={`Accept ${contact.display_name}`} variant="primary" disabled={disabled} onPress={() => void accept(contact)} />
      <Action title={`Decline ${contact.display_name}`} disabled={disabled} onPress={() => void decline(contact)} />
    </View>)}
    <Label bold size={13}>Your contacts</Label>
    {!loading && !accepted.length && <Label muted size={12}>No contacts yet. Ask someone to send you a request from the Sora dashboard with your email address.</Label>}
    {accepted.map(contact => <View key={contact.id} style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 12, gap: 8 }}>
      <Label bold>{nameOf(contact)}</Label>
      <Label muted selectable size={12}>{contact.nickname ? `${contact.display_name} · ` : ''}{contact.email}</Label>
      <Field accessibilityLabel={`Nickname for ${contact.display_name}`} accessibilityHint="The name Sora uses for this contact, and the name you can say to message them." placeholder="Nickname, e.g. Mom" value={nicknames[contact.id] ?? ''} maxLength={80} onChangeText={value => setNicknames(previous => ({ ...previous, [contact.id]: value }))} editable={!disabled} autoCorrect={false} />
      <Action title={`Save nickname for ${contact.display_name}`} disabled={disabled || (nicknames[contact.id] ?? '').trim() === contact.nickname} onPress={() => void saveNickname(contact)} />
      <Action title={`Remove ${nameOf(contact)}`} variant="danger" disabled={disabled} onPress={() => remove(contact)} />
    </View>)}
    <Label muted size={11}>Your replies are kept on the Sora server (30 days by default) as text and a voice recording that your contact can play. Removing a contact deletes the conversation for both of you.</Label>
  </Card>;
}
