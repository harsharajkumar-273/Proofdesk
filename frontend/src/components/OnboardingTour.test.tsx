import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import OnboardingTour, { reopenOnboardingTour } from './OnboardingTour';

/**
 * The tour is the first thing a professor sees, so it has to behave like a real
 * dialog (focus, Escape) and must not promise anything the editor does not do.
 */

const openTour = async () => {
  const result = render(<OnboardingTour />);
  await act(async () => {
    vi.advanceTimersByTime(1300);
  });
  return result;
};

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

describe('OnboardingTour', () => {
  it('is a labelled, modal dialog that takes focus when it opens', async () => {
    await openTour();

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAttribute('aria-labelledby', 'onboarding-tour-title');
    expect(document.activeElement).toBe(dialog);
  });

  it('closes on Escape and remembers that it has been seen', async () => {
    await openTour();

    fireEvent.keyDown(document, { key: 'Escape' });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(localStorage.getItem('proofdesk_tour_v1')).toBe('1');
  });

  it('describes the editor honestly: Save All, no automatic saving, .xml files', async () => {
    await openTour();

    // Step 2 talks about the files the workspace actually contains.
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getByText(/\.xml \(or \.ptx\)/)).toBeInTheDocument();
    expect(screen.queryByText(/saved automatically/i)).toBeNull();

    // Step 3 explains that edits stay in the tab until Save All.
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(screen.getByText(/until you press Save All/)).toBeInTheDocument();
    expect(screen.getByText(/background copy on the server/)).toBeInTheDocument();
  });

  it('offers a replay on the last step and can be reopened after being dismissed', async () => {
    await openTour();

    for (let i = 0; i < 4; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    }
    expect(screen.getByText('Git Built-in')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Show tour again/ }));
    expect(screen.getByText('Welcome to Proofdesk')).toBeInTheDocument();

    // Dismissed and reopened from elsewhere in the app.
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    act(() => {
      reopenOnboardingTour();
    });

    expect(localStorage.getItem('proofdesk_tour_v1')).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText('Welcome to Proofdesk')).toBeInTheDocument();
  });
});
