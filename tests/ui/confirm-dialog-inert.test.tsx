import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

import { ConfirmDialog } from '@/components/ui/confirm-dialog';

/** The dialog must leave other code's inert state alone, and leave nothing inert behind. */
function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <ConfirmDialog open={open} title="Sure?" confirmLabel="Yes" onCancel={() => setOpen(false)} onConfirm={() => setOpen(false)} />
    </>
  );
}

describe('ConfirmDialog inert bookkeeping', () => {
  it('keeps a sibling that was already inert (e.g. made inert by other code) inert after closing', () => {
    const other = document.createElement('div');
    other.setAttribute('inert', '');
    document.body.appendChild(other);
    const launch = document.createElement('dialog'); // a body-level native dialog, like the announcement popup
    document.body.appendChild(launch);
    const { container } = render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(launch).toHaveAttribute('inert');
    expect(container).toHaveAttribute('inert');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(other).toHaveAttribute('inert');
    expect(launch).not.toHaveAttribute('inert');
    expect(container).not.toHaveAttribute('inert');
    expect([...document.body.querySelectorAll('[data-confirm-scrim]')]).toHaveLength(0);
    expect(document.body.style.overflow).toBe('');
    other.remove();
    launch.remove();
  });

  it('confirm (not cancel) also clears inert and the scroll lock, and returns focus', () => {
    const { container } = render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open' });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole('button', { name: 'Yes' }));
    expect(container).not.toHaveAttribute('inert');
    expect(document.body.style.overflow).toBe('');
    expect(opener).toHaveFocus();
  });

  it('unmounting the whole page while open clears inert and the scroll lock', () => {
    const { container, unmount } = render(<Page />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(container).toHaveAttribute('inert');
    unmount();
    expect(container).not.toHaveAttribute('inert');
    expect(document.body.style.overflow).toBe('');
  });
});
