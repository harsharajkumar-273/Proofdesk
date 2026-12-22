import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import DemoPage from './DemoPage';

const compile = vi.hoisted(() => vi.fn());
vi.mock('../utils/wasmCompiler', () => ({ compilePretextXmlWasm: compile }));

const respond = (status: number, body: unknown) =>
  vi.fn().mockResolvedValue({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('DemoPage', () => {
  beforeEach(() => {
    compile.mockReset();
    compile.mockResolvedValue('<html><body>sample chapter</body></html>');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows the prebuilt book when the server has one', async () => {
    vi.stubGlobal('fetch', respond(200, { sessionId: '0123456789abcdef' }));
    render(<DemoPage />);
    const frame = await screen.findByTitle(/interactive linear algebra/i);
    expect(frame.getAttribute('src')).toContain('/preview/0123456789abcdef/overview.html');
    expect(compile).not.toHaveBeenCalled();
  });

  it('shows a sample chapter, not a dead end, while the full book is still building', async () => {
    vi.stubGlobal('fetch', respond(503, { building: true }));
    render(<DemoPage />);
    expect(await screen.findByTitle(/sample chapter/i)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/still building/i);
    expect(compile).toHaveBeenCalledTimes(1);
  });

  it('shows the sample when the server cannot be reached at all', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network')));
    render(<DemoPage />);
    expect(await screen.findByTitle(/sample chapter/i)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(/unavailable/i);
    expect(screen.getByRole('button', { name: /try the full demo again/i })).toBeInTheDocument();
  });

  it('falls back to the plain message only if the sample cannot be drawn either', async () => {
    compile.mockRejectedValue(new Error('runtime unavailable'));
    vi.stubGlobal('fetch', respond(503, { building: true }));
    render(<DemoPage />);
    await waitFor(() => expect(screen.getByText(/the demo is still building/i)).toBeInTheDocument());
    expect(screen.queryByTitle(/sample chapter/i)).toBeNull();
  });
});
