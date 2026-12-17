import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import EditorAccessibilityPane, { groupFindings } from './EditorAccessibilityPane';

const packet = (overrides: Record<string, unknown> = {}) => ({
  pagesAudited: 4,
  pagesSkipped: 0,
  rulesChecked: ['html-lang', 'img-alt'],
  findings: [],
  ...overrides,
});

const finding = (overrides: Record<string, unknown> = {}) => ({
  rule: 'math-image-alt',
  wcag: '1.1.1 Non-text Content',
  severity: 'error' as const,
  message: 'Mathematics rendered as an image has no alt text.',
  hint: 'Prefer MathML, or supply the LaTeX as alt text.',
  page: 'vectors.html',
  ...overrides,
});

const mockFetch = (payload: unknown, ok = true, status = 200) => {
  const fetchMock = vi.fn(async () => ({
    ok,
    status,
    json: async () => payload,
  }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

describe('groupFindings', () => {
  it('groups by source file, files with errors first', () => {
    const groups = groupFindings([
      finding({ source: { path: 'chapters/b.xml', line: 3 }, severity: 'warning', rule: 'link-text' }),
      finding({ source: { path: 'chapters/a.xml', line: 9 } }),
      finding({ source: { path: 'chapters/a.xml', line: 12 } }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups[0].filePath).toBe('chapters/a.xml');
    expect(groups[0].errors).toHaveLength(2);
    expect(groups[0].line).toBe(9);
    expect(groups[1].filePath).toBe('chapters/b.xml');
  });

  it('keeps a finding without a source under its built page', () => {
    const groups = groupFindings([finding({ source: undefined, page: 'index.html' })]);
    expect(groups[0].filePath).toBeNull();
    expect(groups[0].fileName).toBe('index.html');
  });
});

describe('EditorAccessibilityPane', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('asks the author to build before it can check anything', () => {
    render(<EditorAccessibilityPane sessionId={null} apiUrl="http://api.test" onNavigate={vi.fn()} />);
    expect(screen.getByText('Nothing built yet')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('lists findings with their WCAG reference and opens the source line', async () => {
    mockFetch(packet({ findings: [finding({ source: { path: 'chapters/vectors.xml', line: 42 } })] }));
    const onNavigate = vi.fn();

    render(<EditorAccessibilityPane sessionId="0123456789abcdef" apiUrl="http://api.test" onNavigate={onNavigate} />);

    expect(await screen.findByText('chapters/vectors.xml'.split('/').pop()!)).toBeInTheDocument();
    expect(screen.getByText(/has no alt text/)).toBeInTheDocument();
    expect(screen.getByText(/1\.1\.1 Non-text Content/)).toBeInTheDocument();

    await userEvent.click(screen.getByText(/has no alt text/));
    expect(onNavigate).toHaveBeenCalledWith('chapters/vectors.xml', 42);
  });

  it('does not navigate for a finding it could not trace to source', async () => {
    mockFetch(packet({ findings: [finding({ source: undefined })] }));
    const onNavigate = vi.fn();

    render(<EditorAccessibilityPane sessionId="0123456789abcdef" apiUrl="http://api.test" onNavigate={onNavigate} />);

    const row = (await screen.findByText(/has no alt text/)).closest('button')!;
    expect(row).toBeDisabled();
    await userEvent.click(row);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('reports counts to the caller so the rail can badge them', async () => {
    mockFetch(
      packet({
        findings: [
          finding(),
          finding({ severity: 'warning', rule: 'link-text', message: 'Link text "here" says nothing.' }),
        ],
      }),
    );
    const onReport = vi.fn();

    render(
      <EditorAccessibilityPane sessionId="0123456789abcdef" apiUrl="http://api.test" onNavigate={vi.fn()} onReport={onReport} />,
    );

    await screen.findByText(/has no alt text/);
    expect(onReport).toHaveBeenCalledWith({ errors: 1, warnings: 1, pages: 4 });
  });

  it('does not claim a pass when no pages have been compiled', async () => {
    mockFetch(packet({ pagesAudited: 0, findings: [] }));
    render(<EditorAccessibilityPane sessionId="0123456789abcdef" apiUrl="http://api.test" onNavigate={vi.fn()} />);

    expect(await screen.findByText('No compiled pages yet')).toBeInTheDocument();
    expect(screen.queryByText(/No issues in/)).toBeNull();
    expect(screen.queryByText(/checks passed/)).toBeNull();
  });

  it('says what passed when nothing is wrong, without claiming conformance', async () => {
    mockFetch(packet());
    render(<EditorAccessibilityPane sessionId="0123456789abcdef" apiUrl="http://api.test" onNavigate={vi.fn()} />);

    expect(await screen.findByText(/No issues in 4 pages/)).toBeInTheDocument();
    expect(screen.getByText(/does not prove conformance/i)).toBeInTheDocument();
  });

  it('explains that a book has to be built before a report exists', async () => {
    mockFetch({ error: 'Build the book before checking accessibility — there is no compiled output yet.' }, false, 409);
    render(<EditorAccessibilityPane sessionId="0123456789abcdef" apiUrl="http://api.test" onNavigate={vi.fn()} />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText(/Build the book first/i)).toBeInTheDocument();
  });

  it('offers a retry when the check itself fails', async () => {
    mockFetch({ error: 'boom' }, false, 500);
    render(<EditorAccessibilityPane sessionId="0123456789abcdef" apiUrl="http://api.test" onNavigate={vi.fn()} />);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
