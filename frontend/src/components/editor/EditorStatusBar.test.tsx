import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EditorStatusBar from './EditorStatusBar';

const base = {
  compilationMode: 'repository' as const,
  autoCompile: true,
  repoCompilationResult: { success: true },
  openTabsCount: 2,
  unsavedCount: 0,
  userLogin: 'Ada',
};

describe('EditorStatusBar', () => {
  it('reads as sentences, not shouted labels', () => {
    render(<EditorStatusBar {...base} />);
    expect(screen.getByText('Repository build')).toBeInTheDocument();
    expect(screen.getByText('Auto-compile')).toBeInTheDocument();
    expect(screen.getByText('Succeeded')).toBeInTheDocument();
    expect(screen.getByText('Open tabs')).toBeInTheDocument();
    expect(screen.getByText('Unsaved changes')).toBeInTheDocument();
    expect(document.querySelector('footer')?.className).not.toMatch(/uppercase/);
  });

  it('reflects a failed build, single-file mode and disabled auto-compile', () => {
    render(<EditorStatusBar {...base} compilationMode="file" autoCompile={false} repoCompilationResult={{ success: false }} />);
    expect(screen.getByText('Single file')).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('opens the Problems panel from the error count', async () => {
    const onOpenProblems = vi.fn();
    render(<EditorStatusBar {...base} errorCount={2} onOpenProblems={onOpenProblems} />);
    await userEvent.click(screen.getByTitle('Open Problems panel'));
    expect(onOpenProblems).toHaveBeenCalled();
  });

  it('offers the follow-cursor switch only when the server build is in use', async () => {
    const { rerender } = render(<EditorStatusBar {...base} />);
    expect(screen.queryByRole('switch')).toBeNull();

    const onToggle = vi.fn();
    rerender(<EditorStatusBar {...base} sectionFollow={{ enabled: false, onToggle, label: 'Off' }} />);
    const toggle = screen.getByRole('switch', { name: /follow cursor/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(toggle);
    expect(onToggle).toHaveBeenCalled();

    rerender(<EditorStatusBar {...base} sectionFollow={{ enabled: true, onToggle, label: 'Building 1.1 A…' }} />);
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Building 1.1 A…')).toBeInTheDocument();
  });
});
