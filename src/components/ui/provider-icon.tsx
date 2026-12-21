import { loginText, PROVIDER_NAMES, type KnownProvider } from '@/lib/account/provider-login';
import s from './provider-icon.module.css';

/**
 * Sign-in provider marks: inline line drawings in currentColor (no icon font, no request). Adding a provider is one
 * entry here plus its name in src/lib/account/provider-login.ts.
 */
const MARKS: Record<KnownProvider, React.ReactNode> = {
  github: (
    <>
      <path d="M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.4 5.4 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4" />
      <path d="M9 18c-4.51 2-5-2-7-2" />
    </>
  ),
  gitlab: (
    <path d="m22 13.29-3.33-10a.42.42 0 0 0-.14-.18.38.38 0 0 0-.22-.11.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18l-2.26 6.67H8.32L6.1 3.26a.42.42 0 0 0-.1-.18.38.38 0 0 0-.26-.08.39.39 0 0 0-.23.07.42.42 0 0 0-.14.18L2 13.29a.74.74 0 0 0 .27.83L12 21l9.69-6.88a.71.71 0 0 0 .31-.83Z" />
  ),
  google: <path d="M20.5 8.5A9 9 0 1 0 21 12h-9" />,
};

type IconProps = {
  provider: KnownProvider;
  /** "none" (default): decorative, the text beside it names the provider. "visible": the name after the mark. "sr-only": the name for screen readers only. */
  label?: 'none' | 'visible' | 'sr-only';
  /** Pixels; 16 by default. */
  size?: number;
  className?: string;
};

/** A provider's mark, hidden from screen readers unless asked to carry its name. */
export function ProviderIcon({ provider, label = 'none', size = 16, className }: IconProps) {
  const svg = (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={label === 'none' ? [s.mark, className].filter(Boolean).join(' ') : s.mark}
      data-provider={provider}
    >
      {MARKS[provider]}
    </svg>
  );
  if (label === 'none') return svg;
  return (
    <span className={[s.named, className].filter(Boolean).join(' ')}>
      {svg}
      <span className={label === 'sr-only' ? 'sr-only' : undefined}>{PROVIDER_NAMES[provider]}</span>
    </span>
  );
}

type LoginProps = {
  provider: KnownProvider;
  login: string;
  /** One line, cut with an ellipsis (the full "GitHub @alice" stays in the tooltip and for screen readers). Wraps otherwise. */
  truncate?: boolean;
  className?: string;
};

/** "@alice" with the provider's mark; screen readers hear "GitHub @alice", and the tooltip says the same. */
export function ProviderLogin({ provider, login, truncate, className }: LoginProps) {
  const full = loginText({ provider, login });
  return (
    <span className={[s.login, truncate && s.truncate, className].filter(Boolean).join(' ')} title={full} data-provider={provider}>
      <ProviderIcon provider={provider} />
      <span className={s.text}>
        <span className="sr-only">{PROVIDER_NAMES[provider]} </span>@{login}
      </span>
    </span>
  );
}
