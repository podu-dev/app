type Props = { tone: 'ink' | 'paper'; width: number; className?: string };

// The drawn Podu wordmark (the brand artwork). Never retype it in a font.
export function Wordmark({ tone, width, className }: Props) {
  const stroke = tone === 'ink' ? 'var(--ink)' : '#F6F8F4';
  return (
    <svg
      viewBox="0 0 304 144"
      width={width}
      height={Math.round((width * 144) / 304)}
      role="img"
      aria-label="Podu"
      className={className}
    >
      <g fill="none" stroke={stroke} strokeWidth={14} strokeLinecap="round">
        <circle cx="32" cy="72" r="25" />
        <path d="M7 47V137" />
        <circle cx="112" cy="72" r="25" />
        <circle cx="192" cy="72" r="25" />
        <path d="M217 7V97" />
        <path d="M247 47V72a25 25 0 0 0 50 0M297 47V97" />
      </g>
      <circle cx="32" cy="72" r="9" fill="var(--pea)" />
    </svg>
  );
}
