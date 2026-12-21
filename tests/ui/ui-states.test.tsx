import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

import { EmptyState, ErrorState, LoadingState, Skeleton } from '@/components/ui/states';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';

describe('EmptyState', () => {
  it('a heading, a line and one action; the icon is decorative', () => {
    render(
      <EmptyState title="No pods yet" action={<a href="/claim">Claim a pod</a>}>
        Claim a name and point it at your host.
      </EmptyState>,
    );
    const h = screen.getByRole('heading', { level: 2, name: 'No pods yet' });
    expect(h.parentElement!.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Claim a name and point it at your host.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Claim a pod' })).toHaveAttribute('href', '/claim');
  });
});

describe('LoadingState', () => {
  it('announced once as a status; the bars are hidden from screen readers', () => {
    const { container } = render(<LoadingState label="Loading your pods" rows={4} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading your pods');
    expect(container.firstElementChild).toHaveAttribute('aria-busy', 'true');
    const rows = container.querySelectorAll('[aria-hidden="true"]');
    expect([...rows].filter((r) => r.children.length === 3)).toHaveLength(4);
  });

  it('a Skeleton is decorative', () => {
    const { container } = render(<Skeleton width="40%" />);
    expect(container.firstElementChild).toHaveAttribute('aria-hidden', 'true');
    expect((container.firstElementChild as HTMLElement).style.width).toBe('40%');
  });
});

describe('ErrorState', () => {
  it('an alert with a retry button', () => {
    const onRetry = vi.fn();
    render(
      <ErrorState title="We couldn't load your pods" onRetry={onRetry}>
        Your pods are not affected.
      </ErrorState>,
    );
    expect(screen.getByRole('alert')).toHaveTextContent("We couldn't load your pods");
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('or a retry link (server components)', () => {
    render(<ErrorState title="Failed" retryHref="/admin" retryLabel="Reload" />);
    expect(screen.getByRole('link', { name: 'Reload' })).toHaveAttribute('href', '/admin');
  });

  it('no retry offered when neither is given', () => {
    render(<ErrorState title="Failed" />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });
});

type Over = Partial<React.ComponentProps<typeof ConfirmDialog>>;

/** A page with an opener button, a later button, and the dialog. */
function Harness({ over = {}, onConfirm = vi.fn() }: { over?: Over; onConfirm?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Release alice-blog
      </button>
      <button type="button">Elsewhere</button>
      <ConfirmDialog
        open={open}
        title="Release alice-blog?"
        confirmLabel="Release alice-blog"
        destructive
        onCancel={() => setOpen(false)}
        onConfirm={onConfirm}
        {...over}
      >
        This removes its records. You can&apos;t undo this.
      </ConfirmDialog>
    </>
  );
}

const openIt = () => {
  const opener = screen.getByRole('button', { name: 'Release alice-blog' });
  opener.focus();
  fireEvent.click(opener);
  return opener;
};

describe('ConfirmDialog', () => {
  it('closed: nothing rendered', () => {
    render(<Harness />);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('labelled by its title, described by its text, modal; destructive focuses Cancel', () => {
    render(<Harness />);
    openIt();
    const d = screen.getByRole('alertdialog', { name: 'Release alice-blog?' });
    expect(d).toHaveAttribute('aria-modal', 'true');
    expect(d).toHaveAccessibleDescription("This removes its records. You can't undo this.");
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('a plain (non-destructive) confirm is a dialog and focuses the confirm button', () => {
    render(<Harness over={{ destructive: false, title: 'Send it?', confirmLabel: 'Send' }} />);
    openIt();
    expect(screen.getByRole('dialog', { name: 'Send it?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toHaveFocus();
  });

  it('the page behind is inert while open, and not after', () => {
    const { container } = render(<Harness />);
    openIt();
    expect(container).toHaveAttribute('inert');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(container).not.toHaveAttribute('inert');
  });

  it('Escape cancels and focus returns to the opener', () => {
    render(<Harness />);
    const opener = openIt();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('a press on the scrim cancels; a press inside does not', () => {
    render(<Harness />);
    openIt();
    const d = screen.getByRole('alertdialog');
    fireEvent.mouseDown(d);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    fireEvent.mouseDown(d.parentElement!);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('Tab and Shift+Tab stay inside', () => {
    render(<Harness />);
    openIt();
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const confirm = screen.getAllByRole('button', { name: 'Release alice-blog' }).at(-1)!;
    confirm.focus();
    fireEvent.keyDown(confirm, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
  });

  it('confirm runs the action', () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);
    openIt();
    fireEvent.click(screen.getAllByRole('button', { name: 'Release alice-blog' }).at(-1)!);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('typed confirm: focus starts in the box, the button unlocks only on an exact match', () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} over={{ title: 'Delete your account?', confirmLabel: 'Delete account', typedConfirm: 'octo' }} />);
    openIt();
    const box = screen.getByRole('textbox', { name: 'Type octo to confirm' });
    expect(box).toHaveFocus();
    const del = screen.getByRole('button', { name: 'Delete account' });
    expect(del).toBeDisabled();
    fireEvent.change(box, { target: { value: 'Octo' } });
    expect(del).toBeDisabled();
    fireEvent.change(box, { target: { value: 'octo ' } });
    expect(del).toBeEnabled();
    fireEvent.click(del);
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('busy: buttons disabled and Escape does nothing; an error is announced', () => {
    render(<Harness over={{ busy: true, error: 'That failed. Try again.' }} />);
    openIt();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('That failed. Try again.');
  });

  it('formId: confirm submits that form (for server actions)', () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <>
        <form id="release-form" onSubmit={onSubmit} />
        <Harness over={{ formId: 'release-form' }} />
      </>,
    );
    openIt();
    const confirm = screen.getAllByRole('button', { name: 'Release alice-blog' }).at(-1)!;
    expect(confirm).toHaveAttribute('type', 'submit');
    expect(confirm).toHaveAttribute('form', 'release-form');
  });

  it('reopening starts fresh (typed text cleared)', () => {
    render(<Harness over={{ typedConfirm: 'octo', confirmLabel: 'Delete account' }} />);
    openIt();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'octo' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    act(() => openIt());
    expect(screen.getByRole('textbox')).toHaveValue('');
  });
});
