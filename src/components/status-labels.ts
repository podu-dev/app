/**
 * The pod status words shown by StatusChip. Plain data (no React), so `npm run site:content` exports them too.
 * 'reserved' is a claimed pod not pointed yet; 'setting-up' is a new pod whose records aren't live yet (public lookup);
 * 'updating' is an owner's change on its way.
 */
export type PodStatus = 'reserved' | 'live' | 'setting-up' | 'updating' | 'broken' | 'taken-down' | 'deleting';

export const STATUS_LABELS: Readonly<Record<PodStatus, string>> = {
  reserved: 'Reserved',
  live: 'Live',
  'setting-up': 'Setting up',
  updating: 'Updating…',
  broken: 'Not reaching site',
  'taken-down': 'Taken down',
  deleting: 'Deleting',
};
