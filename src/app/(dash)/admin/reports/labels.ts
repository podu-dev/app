import { REPORT_REASONS } from '@/app/(slim)/report/report-check';
import type { BadgeTone } from '@/components/ui/badge';

export const REASON_LABEL: Record<string, string> = Object.fromEntries(REPORT_REASONS.map((r) => [r.id, r.label]));

export const REPORT_STATUS: Record<'open' | 'actioned' | 'dismissed', { word: string; tone: BadgeTone }> = {
  open: { word: 'Open', tone: 'bad' },
  actioned: { word: 'Taken down', tone: 'outline' },
  dismissed: { word: 'Dismissed', tone: 'outline' },
};

const POD_WORD: Record<string, string> = {
  reserved: 'Reserved',
  pending: 'Setting up',
  active: 'Live',
  broken: 'Not reaching site',
  suspended: 'Taken down',
  deleting: 'Releasing',
};

export const podLine = (status: string | null): string => (status === null ? 'No pod with this name' : (POD_WORD[status] ?? status));

export const canTakeDown = (podStatus: string | null): boolean => podStatus !== null && podStatus !== 'suspended' && podStatus !== 'deleting';
