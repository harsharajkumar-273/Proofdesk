import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LandingPage from './LandingPage';

// The editor is a large, separately loaded chunk (Monaco is most of it), so the
// real prefetch has no business running in a unit test.
vi.mock('../utils/prefetchEditor', () => ({
  prefetchEditor: vi.fn(),
  loadEditorPage: vi.fn(),
}));

const assignMock = vi.fn();
const originalLocation = window.location;

const renderLanding = () =>
  render(
    <MemoryRouter>
      <LandingPage hasWorkspaceAccess={false} />
    </MemoryRouter>,
  );

describe('LandingPage demo buttons', () => {
  beforeEach(() => {
    sessionStorage.clear();
    assignMock.mockReset();
    // jsdom's location.assign cannot be spied on, but the property itself can be
    // replaced, which is enough to see the full page load the demo starts.
    vi.stubGlobal('location', { ...originalLocation, assign: assignMock });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
  });

  it('opens the read-only demo from the closing call to action', async () => {
    renderLanding();

    await userEvent.click(screen.getByTestId('footer-demo-cta'));

    // The demo is a prebuilt textbook at /demo, not the editor: the editor
    // needs a workspace session a signed-out visitor does not have, which is
    // why this button used to look like it did nothing.
    expect(assignMock).toHaveBeenCalledWith('/demo');
    // Nothing about a phantom "demo" repository is written to storage any more.
    expect(sessionStorage.getItem('standaloneDemo')).toBeNull();
    expect(sessionStorage.getItem('selectedRepo')).toBeNull();
  });

  it('opens the same demo from the hero button', async () => {
    renderLanding();

    // Document order: nav, hero, closing call to action.
    const demoButtons = screen.getAllByRole('button', { name: /try demo/i });
    expect(demoButtons).toHaveLength(3);

    await userEvent.click(demoButtons[1]);

    expect(assignMock).toHaveBeenCalledWith('/demo');
  });
});

describe('LandingPage permission copy', () => {
  it('promises read-only access up front and names the upgrade path', () => {
    renderLanding();

    // The review that prompted this change read GitHub's own OAuth wording as
    // "read and write all your repositories". The page has to say what is
    // actually asked for, in the same breath as the sign-in button.
    expect(screen.getByText(/read-only/i)).toBeInTheDocument();
    expect(screen.queryByText(/read and write access/i)).not.toBeInTheDocument();

    const silentUpgrade = screen.getByRole('link', { name: /allow saving to github now/i });
    expect(silentUpgrade).toHaveAttribute('href', expect.stringContaining('access=public'));

    const privateRepos = screen.getByRole('link', { name: /need private repositories/i });
    expect(privateRepos).toHaveAttribute('href', expect.stringContaining('access=private'));
  });
});
