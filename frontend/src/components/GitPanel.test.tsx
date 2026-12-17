import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GitPanel from './GitPanel';

// GitPanel talks to the workspace through requestJson; stubbing it keeps the
// test to the question that matters — does Push reach GitHub without write
// access, or does it stop and ask first?
const requestJsonMock = vi.fn();
vi.mock('../utils/editorApi', () => ({
  requestJson: (...args: unknown[]) => requestJsonMock(...args),
}));

const repo = { owner: 'demo', name: 'course', fullName: 'demo/course', defaultBranch: 'main' };
const statusPayload = { currentBranch: 'main', branches: ['main'], remoteName: 'origin', files: [] };

const renderPanel = (props: Record<string, unknown> = {}) =>
  render(
    <GitPanel
      apiUrl="http://api"
      workspaceSessionId="ws-1"
      repo={repo}
      onFileClick={() => {}}
      {...props}
    />,
  );

describe('GitPanel push and GitHub write access', () => {
  beforeEach(() => {
    requestJsonMock.mockReset();
    requestJsonMock.mockImplementation(async (pathname: string) => {
      if (pathname.endsWith('/git/status')) return statusPayload;
      return {};
    });
  });

  it('pushes directly when the grant can write', async () => {
    renderPanel({ canPush: true });
    await waitFor(() => expect(requestJsonMock).toHaveBeenCalled());

    await userEvent.click(screen.getByRole('button', { name: /push to github/i }));

    await waitFor(() =>
      expect(requestJsonMock.mock.calls.some(([pathname]) => String(pathname).endsWith('/git/push'))).toBe(true),
    );
  });

  it('asks for write access instead of pushing when the grant is read-only', async () => {
    const onRequestWriteAccess = vi.fn();
    renderPanel({ canPush: false, onRequestWriteAccess });
    await waitFor(() => expect(requestJsonMock).toHaveBeenCalled());

    const push = screen.getByRole('button', { name: /write access first/i });
    await userEvent.click(push);

    expect(onRequestWriteAccess).toHaveBeenCalledTimes(1);
    // The whole point of read-only-first: no failing request to GitHub.
    expect(requestJsonMock.mock.calls.some(([pathname]) => String(pathname).endsWith('/git/push'))).toBe(false);
  });

  it('still treats Push as available when the access level is unknown', async () => {
    // A failed or slow /auth/session check must not lock the author out of
    // pushing; the server owns that answer.
    renderPanel();
    await waitFor(() => expect(requestJsonMock).toHaveBeenCalled());

    expect(screen.getByRole('button', { name: /^push to github$/i })).toBeInTheDocument();
  });
});
