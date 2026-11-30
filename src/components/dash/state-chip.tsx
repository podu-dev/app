import { Badge, type BadgeTone } from '@/components/ui/badge';
import { stateBadgeLabel, type PodState, type PodTone } from '@/lib/pods/lifecycle';

const TONE: Record<PodTone, BadgeTone> = { ok: 'ok', warn: 'warn', danger: 'bad', info: 'info', muted: 'outline' };

type Props = {
  state: Pick<PodState, 'label' | 'tone'> & { key?: PodState['key'] };
  short?: boolean;
};

export function StateChip({ state, short }: Props) {
  const tone = TONE[state.tone];
  const label = short && state.key ? stateBadgeLabel({ key: state.key, label: state.label }) : state.label;
  return (
    <Badge tone={tone} dot={tone !== 'outline'}>
      {label}
    </Badge>
  );
}
