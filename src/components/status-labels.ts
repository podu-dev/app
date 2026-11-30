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
