export function isFreshObservation(value, time = Date.now()) {
  return Boolean(value?.expires_at && Number.isFinite(Date.parse(value.expires_at)) && Date.parse(value.expires_at) > time);
}

export function descriptionStatus(frame) {
  if (frame?.caption) return frame.caption;
  if (['pending', 'processing'].includes(frame?.enrichment_status)) return 'Frame saved. AI description is being prepared.';
  if (frame?.enrichment_status === 'skipped') return 'Objects and text saved. Detailed caption can be backfilled when capture work is idle.';
  return 'Saved observations available below.';
}

export function guidedSearchView(search, time = Date.now()) {
  if (!search || ['expired', 'cancelled', 'camera_ended'].includes(search.status) || !isFreshObservation(search, time)) return null;
  const fresh = Number.isFinite(Date.parse(search.evidence_until)) && Date.parse(search.evidence_until) > time;
  const positional = ['visible', 'centered', 'possible', 'multiple', 'lost', 'uncertain', 'not_visible'].includes(search.status);
  return {
    target: search.target, mode: search.mode, status: positional && !fresh ? 'waiting for evidence' : search.status,
    message: positional && !fresh ? '' : search.message,
    position: fresh && ['visible', 'centered'].includes(search.status)
      ? [search.horizontal, search.vertical === 'middle' ? null : search.vertical].filter(Boolean).join(', ') : '',
    remaining: Math.ceil((Date.parse(search.expires_at) - time) / 1000),
  };
}
