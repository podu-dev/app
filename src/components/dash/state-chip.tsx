import { Badge, type BadgeTone } from '@/components/ui/badge';
import { stateBadgeLabel, type PodState, type PodTone } from '@/lib/pods/lifecycle';

/** Reserved and Releasing… are muted (outline); Setting up is info: normal progress. */
const TONE: Record<PodTone, BadgeTone> = { ok: 'ok', warn: 'warn', danger: 'bad', info: 'info', muted: 'outline' };

type Props = {
  state: Pick<PodState, 'label' | 'tone'> & { key?: PodState['key'] };
  /** In a row that already says where the pod points: "Reserved" instead of "Reserved · not pointed yet". */
  short?: boolean;
};

/**
 * A pod's lifecycle state (src/lib/pods/lifecycle.ts) as a Badge: the word is always shown, the dot is decoration.
 * Tones map onto the badge tones, each at least 4.5:1 in both themes.
 */
export function StateChip({ state, short }: Props) {
  const tone = TONE[state.tone];
  const label = short && state.key ? stateBadgeLabel({ key: state.key, label: state.label }) : state.label;
  return (
    <Badge tone={tone} dot={tone !== 'outline'}>
      {label}
    </Badge>
  );
}
