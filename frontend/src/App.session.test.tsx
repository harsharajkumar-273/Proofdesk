import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

vi.mock('./components/LandingPage', () => ({ default: () => <div>landing page</div> }));
vi.mock('./components/RepoInputPage', () => ({ default: () => <div>workspace page</div> }));
vi.mock('./components/EditorPage', () => ({ default: () => <div>editor page</div> }));
vi.mock('./components/TermsPage', () => ({ default: () => <div>terms</div> }));
vi.mock('./components/PrivacyPage', () => ({ default: () => <div>privacy</div> }));
vi.mock('./components/ReviewPage', () => ({ default: () => <div>review</div> }));

import App from './App';

/**
 * The session check used to swallow a failed request: an outage looked exactly
 * like being signed out, so the app blamed the professor for a server problem.
 * These tests keep the two outcomes apart.
 */

const renderApp = () =>
  render(
    <MemoryRouter initialEntries={['/']}>
      <App />
    </MemoryRouter>,
  );

beforeEach(() => {
  sessionStorage.clear();
  // Reduced motion keeps the intro splash out of the way.
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App session check', () => {
  it('shows a connection problem with a retry instead of a signed-out page', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderApp();

    expect(await screen.findByText(/Could not reach Proofdesk/)).toBeInTheDocument();
    expect(screen.getByText(/Check your connection and try again/)).toBeInTheDocument();
    expect(screen.queryByText('landing page')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /Retry/ }));

    expect(await screen.findByText('landing page')).toBeInTheDocument();
    expect(screen.queryByText(/Could not reach Proofdesk/)).toBeNull();
    consoleError.mockRestore();
  });

  it('treats a 401 as signed out and shows the landing page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401 })));

    renderApp();

    expect(await screen.findByText('landing page')).toBeInTheDocument();
    expect(screen.queryByText(/Could not reach Proofdesk/)).toBeNull();
  });
});
