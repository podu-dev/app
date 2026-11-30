import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PodAddress } from '@/components/pod-address';
import { StatusChip } from '@/components/status-chip';
import { Wordmark } from '@/components/wordmark';

describe('PodAddress', () => {
  it('renders the name and the suffix as two spans', () => {
    const { container } = render(<PodAddress name="alice" />);
    const spans = container.querySelectorAll('span span');
    expect(spans).toHaveLength(2);
    expect(spans[0]).toHaveTextContent('alice');
    expect(spans[1]).toHaveTextContent('.podu.dev');
  });
});

describe('StatusChip', () => {
  it.each([
    ['live', 'Live'],
    ['updating', 'Updating…'],
    ['broken', 'Not reaching site'],
    ['taken-down', 'Taken down'],
    ['deleting', 'Deleting'],
  ] as const)('shows the word for %s', (status, word) => {
    render(<StatusChip status={status} />);
    expect(screen.getByText(word)).toBeVisible();
  });
});

describe('Wordmark', () => {
  it('is an image named Podu', () => {
    render(<Wordmark tone="ink" width={90} />);
    const img = screen.getByRole('img', { name: 'Podu' });
    expect(img).toHaveAttribute('aria-label', 'Podu');
  });
});
