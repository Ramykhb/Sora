import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { freshGuidance, terminalSearch, type GuidedSearch, type SearchSide } from '@/lib/guided-search';
import { Action } from './controls';
import { Card, Label } from './sora-ui';

const copy = {
  en: { title: 'Guided Search', stop: 'Stop searching', expires: 'Search ends at', stale: 'Waiting for a fresh camera view.', ended: 'Search time ended.', left: 'Left', center: 'Center', right: 'Right' },
  fr: { title: 'Recherche guidée', stop: 'Arrêter la recherche', expires: 'Fin de la recherche à', stale: 'En attente d’une nouvelle image de la caméra.', ended: 'Le temps de recherche est écoulé.', left: 'Gauche', center: 'Centre', right: 'Droite' },
  ar: { title: 'البحث الموجّه', stop: 'إيقاف البحث', expires: 'ينتهي البحث عند', stale: 'بانتظار صورة حديثة من الكاميرا.', ended: 'انتهى وقت البحث.', left: 'اليسار', center: 'الوسط', right: 'اليمين' },
};
const choice: Record<SearchSide, string> = { left: 'Choose the one on the left', center: 'Choose the one in the center', right: 'Choose the one on the right' };

export function GuidedSearchCard({ search, onCommand }: { search: GuidedSearch; onCommand: (command: string) => void }) {
  const [clock, setClock] = useState(Date.now);
  const expires = Date.parse(search.expires_at);
  const evidence = search.evidence_until ? Date.parse(search.evidence_until) : 0;
  const terminal = terminalSearch(search.status);
  useEffect(() => {
    if (terminal) return;
    const now = Date.now();
    const wake = [expires, evidence].filter(time => time > 0).map(time => setTimeout(() => setClock(Date.now()), Math.max(0, time - now)));
    return () => wake.forEach(clearTimeout);
  }, [expires, evidence, terminal]);
  const now = Math.max(clock, Date.parse(search.updated_at));
  const ended = terminal || now >= expires;
  const fresh = freshGuidance(search, now);
  const labels = copy[search.language];
  return <Card>
    <Label accessibilityRole="header" bold>{labels.title} · {search.target}</Label>
    <Label>{terminal || fresh ? search.message : ended ? labels.ended : labels.stale}</Label>
    {!ended && <>
      <Label muted size={12}>{labels.expires} {new Date(expires).toLocaleTimeString(search.language, { hour: 'numeric', minute: '2-digit' })}</Label>
      {fresh && search.status === 'multiple' && search.choices.length > 0 && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {search.choices.map(side => <Action key={side} title={labels[side]} onPress={() => onCommand(choice[side])} />)}
      </View>}
      <Action title={labels.stop} onPress={() => onCommand('Stop searching')} />
    </>}
  </Card>;
}
