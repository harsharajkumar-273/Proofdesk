import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ConfirmDialog, { useConfirmDialog } from './ConfirmDialog';

describe('ConfirmDialog', () => {
  it('renders the consequence and runs the action when confirmed', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <ConfirmDialog
        request={{
          title: 'Discard changes to chapter-1.xml?',
          message: 'This file has edits that were never saved.',
          confirmLabel: 'Discard',
          tone: 'danger',
          onConfirm,
        }}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText('Discard changes to chapter-1.xml?')).toBeInTheDocument();
    expect(screen.getByText('This file has edits that were never saved.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('cancels on Escape instead of confirming', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();

    render(
      <ConfirmDialog
        request={{ title: 'Close all tabs?', onConfirm }}
        onCancel={onCancel}
      />,
    );

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('focuses the safe choice so a stray Enter does not destroy work', () => {
    render(
      <ConfirmDialog
        request={{ title: 'Close all tabs?', confirmLabel: 'Close', onConfirm: vi.fn() }}
        onCancel={vi.fn()}
      />,
    );

    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);
  });

  it('renders nothing without a pending request', () => {
    const { container } = render(<ConfirmDialog request={null} onCancel={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('useConfirmDialog', () => {
  const Harness: React.FC<{ onConfirm: () => void }> = ({ onConfirm }) => {
    const { confirm, confirmDialog } = useConfirmDialog();
    return (
      <div>
        <button
          onClick={() => confirm({ title: 'Close others?', confirmLabel: 'Close', onConfirm })}
        >
          ask
        </button>
        {confirmDialog}
      </div>
    );
  };

  it('closes the dialog before running the confirmed action', () => {
    const onConfirm = vi.fn();
    render(<Harness onConfirm={onConfirm} />);

    fireEvent.click(screen.getByRole('button', { name: 'ask' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});
