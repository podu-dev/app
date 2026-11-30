type Props = { name: string; size?: 'sm' | 'md' | 'lg' | 'xl' };

const SIZES = { sm: '14px', md: '18px', lg: '28px', xl: 'clamp(24px, 6.4vw, 56px)' } as const;

export function PodAddress({ name, size = 'md' }: Props) {
  return (
    <span
      style={{
        fontFamily: 'var(--mono)',
        fontWeight: 500,
        fontSize: SIZES[size],
        lineHeight: 1.3,
        overflowWrap: 'anywhere',
      }}
    >
      <span style={{ color: 'var(--pea-text)' }}>{name}</span>
      <span style={{ color: 'var(--muted)' }}>.podu.dev</span>
    </span>
  );
}
