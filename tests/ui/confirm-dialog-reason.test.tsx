import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ConfirmDialog, reasonOk } from '@/components/ui/confirm-dialog';

describe('ConfirmDialog reason box', () => {
  it('reasonOk: required needs min..max trimmed characters; optional may be empty', () => {
    const req = { label: 'Reason', required: true, min: 3, max: 10 };
    expect(reasonOk(req, '')).toBe(false);
    expect(reasonOk(req, '  ab  ')).toBe(false);
    expect(reasonOk(req, ' abc ')).toBe(true);
    expect(reasonOk(req, 'x'.repeat(11))).toBe(false);
    expect(reasonOk({ label: 'Note', min: 3 }, '')).toBe(true);
    expect(reasonOk({ label: 'Note', min: 3 }, 'ab')).toBe(false);
    expect(reasonOk(undefined, '')).toBe(true);
  });

  it('labelled box with its hint, focused first even when destructive; confirm passes the trimmed text', () => {
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog open title="Take down alice?" confirmLabel="Take down alice" destructive reason={{ label: 'Reason', hint: 'Sent to the owner.', required: true, min: 3 }} onConfirm={onConfirm} onCancel={() => {}}>
        Goes offline.
      </ConfirmDialog>,
    );
    const box = screen.getByLabelText('Reason');
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription('Sent to the owner.');
    const confirm = screen.getByRole('button', { name: 'Take down alice' });
    expect(confirm).toBeDisabled();
    fireEvent.change(box, { target: { value: '  Phishing  ' } });
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledWith('Phishing');
  });

  it('without a reason box nothing changes: destructive focuses Cancel, confirm gets an empty string', () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog open title="Release?" confirmLabel="Release" destructive onConfirm={onConfirm} onCancel={() => {}} />);
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Release' }));
    expect(onConfirm).toHaveBeenCalledWith('');
  });
});
