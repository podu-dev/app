import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const { default: Loading } = await import('@/app/(dash)/pods/(list)/loading');
const { default: PodsError } = await import('@/app/(dash)/pods/error');

describe('My Pods loading', () => {
  it('a skeleton that says it is loading, busy for assistive tech', () => {
    render(<Loading />);
    const region = screen.getByRole('status');
    expect(region).toHaveTextContent('Loading your pods…');
    expect(region.closest('[aria-busy="true"]')).not.toBeNull();
  });
});

describe('My Pods error', () => {
  it('says what happened without the error text, and Try again refreshes and retries', () => {
    const reset = vi.fn();
    const error = Object.assign(new Error('connect ECONNREFUSED db.internal:5432'), { digest: 'abc' });
    render(<PodsError error={error} reset={reset} />);
    expect(screen.getByRole('heading', { name: "We couldn't load your pods" })).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('ECONNREFUSED');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh).toHaveBeenCalled();
    expect(reset).toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'support@podu.dev' })).toHaveAttribute('href', 'mailto:support@podu.dev');
  });
});
