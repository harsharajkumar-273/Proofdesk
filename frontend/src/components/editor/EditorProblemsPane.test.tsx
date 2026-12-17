import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EditorProblemsPane, { type Diagnostic } from './EditorProblemsPane';

const diagnostic = (overrides: Partial<Diagnostic> = {}): Diagnostic => ({
  filePath: 'source/ch1.xml',
  fileName: 'ch1.xml',
  startLineNumber: 40,
  startColumn: 3,
  endLineNumber: 40,
  endColumn: 9,
  message: 'A theorem is not closed before the end of the section, so the rest of the chapter is read as part of it.',
  severity: 'error',
  source: 'pretext',
  ...overrides,
});

describe('EditorProblemsPane', () => {
  it('shows the whole message in place, not a shortened one with a hover tooltip', () => {
    const long = diagnostic();
    render(<EditorProblemsPane diagnostics={[long]} onNavigate={vi.fn()} />);

    const message = screen.getByText(long.message);
    expect(message).toBeInTheDocument();
    expect(message.className).toContain('whitespace-pre-wrap');
    expect(message.className).toContain('break-words');
    expect(message.className).not.toContain('truncate');
    // Nothing is hidden behind a tooltip any more.
    expect(screen.queryByTitle(long.message)).toBeNull();
  });

  it('opens the file at the line when a problem is clicked', async () => {
    const onNavigate = vi.fn();
    const problem = diagnostic({ hint: 'Add </theorem>.' });
    render(<EditorProblemsPane diagnostics={[problem]} onNavigate={onNavigate} />);

    await userEvent.click(screen.getByText(problem.message));
    expect(onNavigate).toHaveBeenCalledWith('source/ch1.xml', 40);
    expect(screen.getByText('Add </theorem>.')).toBeInTheDocument();
  });

  it('says only the open files are checked, and claims nothing about the book', () => {
    render(<EditorProblemsPane diagnostics={[]} onNavigate={vi.fn()} />);

    expect(screen.getByText('No problems in the files you have open')).toBeInTheDocument();
    expect(screen.getByText('Build errors appear here after a build.')).toBeInTheDocument();
    expect(screen.queryByText('No problems in open files')).toBeNull();
    // No success-green tick: an empty list here is not a clean bill of health.
    expect(document.querySelector('.text-emerald-500\\/50')).toBeNull();
  });
});
