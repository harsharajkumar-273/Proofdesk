import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import PreviewPane from './PreviewPane';

const MonacoStub = () => <div data-testid="monaco" />;

type Props = ComponentProps<typeof PreviewPane>;

const baseProps: Props = {
  compilationMode: 'repository',
  activeTab: { language: 'xml', content: '<p/>' },
  editorWidth: 50,
  onEditorResizeStart: vi.fn(),
  onEditorDidMount: vi.fn(),
  onEditorChange: vi.fn(),
  MonacoEditor: MonacoStub,
  srcDocContent: null,
  compiling: false,
  collaborationEnabled: false,
  collaborators: [],
  collaborationStatus: '',
  getParticipantName: () => 'someone',
  getParticipantInitials: () => 'S',
  compileRepository: vi.fn(),
  jumpToRelatedPreview: vi.fn(async () => undefined),
  setEditorWidth: vi.fn(),
  previewUrl: null,
  previewFrameKey: 0,
  compiledOutput: '',
  sessionId: null,
  apiUrl: 'http://api.test',
  previewHistory: [],
  previewDiffEnabled: false,
  previewBaseSnapshotId: null,
  onTogglePreviewDiff: vi.fn(),
  onSelectPreviewBaseSnapshot: vi.fn(),
  splitView: true,
  compilerRuntime: 'wasm',
  onChangeCompilerRuntime: vi.fn(),
};

const renderPane = (props: Partial<Props> = {}) => render(<PreviewPane {...baseProps} {...props} />);

describe('PreviewPane layout', () => {
  it('shows the editor beside the preview in repository mode', () => {
    renderPane();
    expect(screen.getByTestId('monaco')).toBeInTheDocument();
    expect(screen.getByText('Preview')).toBeInTheDocument();
  });

  it('keeps the draft preview beside the editor after a file is opened (file mode)', () => {
    renderPane({ compilationMode: 'file', srcDocContent: '<html><body>Hello</body></html>' });
    expect(screen.getByTestId('monaco')).toBeInTheDocument();
    expect(screen.getByTitle('Build Preview')).toBeInTheDocument();
    expect(screen.getByText('Draft preview (in browser, partial)')).toBeInTheDocument();
  });

  it('gives the editor the whole width in file mode when there is no draft to show', () => {
    renderPane({ compilationMode: 'file', srcDocContent: null, activeTab: { language: 'javascript', content: '' } });
    expect(screen.getByTestId('monaco')).toBeInTheDocument();
    expect(screen.queryByText('Preview')).toBeNull();
  });

  it('gives the editor the whole width when split view is switched off', () => {
    renderPane({ splitView: false, srcDocContent: '<p>draft</p>' });
    expect(screen.queryByText('Preview')).toBeNull();
  });
});

describe('PreviewPane empty state', () => {
  it('invites the author to open a file when none is open, keeping the editor mounted', () => {
    renderPane({ activeTab: null });
    expect(screen.getByTestId('editor-empty-state')).toHaveTextContent('No file open');
    expect(screen.getByTestId('monaco')).toBeInTheDocument();
  });

  it('shows no empty state once a file is open', () => {
    renderPane();
    expect(screen.queryByTestId('editor-empty-state')).toBeNull();
  });
});

describe('PreviewPane toolbar', () => {
  const history = [
    { snapshotId: 'a', entryFile: 'index.html', label: 'Latest', createdAt: '2026-01-01T00:00:00Z', excerpt: '', textLength: 10 },
    { snapshotId: 'b', entryFile: 'index.html', label: 'Earlier', createdAt: '2025-12-31T00:00:00Z', excerpt: '', textLength: 9 },
  ];
  const builtProps = { sessionId: '0123456789abcdef', previewUrl: '/preview/x/index.html', previewHistory: history };

  it('keeps the bar short: three controls and a More menu, every one named', () => {
    renderPane(builtProps);
    const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'));
    expect(names).toEqual(expect.arrayContaining([
      'Open the preview page for this file',
      'Rebuild preview',
      'More preview actions',
    ]));
    expect(screen.getByRole('combobox', { name: 'Preview engine' })).toBeInTheDocument();
    for (const button of screen.getAllByRole('button')) {
      expect(button.getAttribute('aria-label') || button.textContent, 'every button has a name').toBeTruthy();
    }
    // The secondary actions live in the menu, which starts closed.
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('lists the secondary actions, with readable labels, in the More menu', async () => {
    renderPane(builtProps);
    const more = screen.getByRole('button', { name: 'More preview actions' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);

    expect(more).toHaveAttribute('aria-expanded', 'true');
    const labels = screen.getAllByRole('menuitem').map((item) => item.textContent);
    expect(labels).toEqual([
      'Compare with an earlier build',
      'Copy review link (read-only, no login)',
      'Copy share link (valid 7 days)',
      'Download the built site as a ZIP',
      'Reset the split to 50/50',
    ]);
  });

  it('offers only what applies: no build yet means no links, ZIP or comparison', async () => {
    renderPane();
    await userEvent.click(screen.getByRole('button', { name: 'More preview actions' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Reset the split to 50/50']);
  });

  it('runs a menu action and closes the menu', async () => {
    const setEditorWidth = vi.fn();
    const onTogglePreviewDiff = vi.fn();
    renderPane({ ...builtProps, setEditorWidth, onTogglePreviewDiff });

    await userEvent.click(screen.getByRole('button', { name: 'More preview actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reset the split to 50/50' }));
    expect(setEditorWidth).toHaveBeenCalledWith(50);
    expect(screen.queryByRole('menu')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'More preview actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Compare with an earlier build' }));
    expect(onTogglePreviewDiff).toHaveBeenCalled();
  });

  it('closes the menu on Escape and on a click elsewhere', async () => {
    renderPane(builtProps);
    await userEvent.click(screen.getByRole('button', { name: 'More preview actions' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'More preview actions' }));
    await userEvent.click(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('switches the engine and rebuilds from the toolbar', async () => {
    const onChangeCompilerRuntime = vi.fn();
    const compileRepository = vi.fn();
    renderPane({ onChangeCompilerRuntime, compileRepository });

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Preview engine' }), 'docker');
    expect(onChangeCompilerRuntime).toHaveBeenCalledWith('docker');

    await userEvent.click(screen.getByRole('button', { name: 'Rebuild preview' }));
    expect(compileRepository).toHaveBeenCalled();
  });

  it('keeps the e2e hook: the engine select title still names the WASM sandbox', () => {
    renderPane();
    expect(document.querySelector('select[title*="WASM Sandbox"]')).not.toBeNull();
  });
});

describe('PreviewPane provenance', () => {
  it('labels a server build as a server build', () => {
    renderPane({ previewUrl: '/preview/x/index.html', previewSource: 'server' });
    const badge = screen.getByTestId('preview-source-badge');
    expect(badge).toHaveTextContent('Server build');
    expect(badge.getAttribute('title')).toMatch(/full PreTeXt/i);
  });

  it('says a draft preview is drawn in the browser and only covers common elements', () => {
    renderPane({ srcDocContent: '<p>draft</p>', previewSource: 'in-browser' });
    const badge = screen.getByTestId('preview-source-badge');
    expect(badge).toHaveTextContent('Draft preview (in browser, partial)');
    expect(badge.getAttribute('title')).toMatch(/common PreTeXt elements only/i);
  });

  it('warns that an older build is on screen when the latest build failed', () => {
    renderPane({ previewUrl: '/preview/x/index.html', stale: true });
    expect(screen.getByTestId('stale-preview-badge')).toHaveTextContent(
      'Showing the last successful build — your latest changes are not in it',
    );
  });

  it('does not claim the current build is live', () => {
    renderPane({ previewUrl: '/preview/x/index.html' });
    expect(screen.queryByText('Live')).toBeNull();
  });

  it('names the stale pane honestly in the comparison view', () => {
    const history = [
      { snapshotId: 'a', entryFile: 'index.html', label: 'Latest', createdAt: '2026-01-01T00:00:00Z', excerpt: '', textLength: 10 },
      { snapshotId: 'b', entryFile: 'index.html', label: 'Earlier', createdAt: '2025-12-31T00:00:00Z', excerpt: '', textLength: 9 },
    ];
    renderPane({
      sessionId: '0123456789abcdef',
      previewUrl: '/preview/x/index.html',
      previewHistory: history,
      previewDiffEnabled: true,
      previewBaseSnapshotId: 'b',
      stale: true,
    });
    expect(screen.queryByText('Live')).toBeNull();
    expect(screen.getByText('Last successful build')).toBeInTheDocument();
  });

  it('names the newest build in the comparison view when nothing is stale', () => {
    const history = [
      { snapshotId: 'a', entryFile: 'index.html', label: 'Latest', createdAt: '2026-01-01T00:00:00Z', excerpt: '', textLength: 10 },
      { snapshotId: 'b', entryFile: 'index.html', label: 'Earlier', createdAt: '2025-12-31T00:00:00Z', excerpt: '', textLength: 9 },
    ];
    renderPane({
      sessionId: '0123456789abcdef',
      previewUrl: '/preview/x/index.html',
      previewHistory: history,
      previewDiffEnabled: true,
      previewBaseSnapshotId: 'b',
    });
    expect(screen.getByText('Latest build')).toBeInTheDocument();
  });
});

describe('PreviewPane after a failed build', () => {
  it('shows the failure and offers to build again instead of inviting a first build', () => {
    renderPane({ buildFailure: { title: 'A tag in ch1.xml is not closed.', advice: 'Close the tag and build again.' } });
    const failure = screen.getByTestId('build-failure-state');
    expect(failure).toHaveTextContent('A tag in ch1.xml is not closed.');
    expect(failure).toHaveTextContent('Close the tag and build again.');
    expect(screen.getByRole('button', { name: 'Try building again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Build Repository' })).toBeNull();
    expect(screen.queryByText(/Open an HTML file or build the repository/i)).toBeNull();
  });

  it('retries the build from the failure state', async () => {
    const compileRepository = vi.fn();
    renderPane({ buildFailure: { title: 'The build stopped.' }, compileRepository });
    await userEvent.click(screen.getByRole('button', { name: 'Try building again' }));
    expect(compileRepository).toHaveBeenCalled();
  });

  it('keeps the first-build invitation when nothing failed', () => {
    renderPane({ buildFailure: null });
    expect(screen.getByRole('button', { name: 'Build Repository' })).toBeInTheDocument();
    expect(screen.queryByTestId('build-failure-state')).toBeNull();
  });
});

describe('PreviewPane copying a link', () => {
  const builtProps = { sessionId: '0123456789abcdef', previewUrl: '/preview/x/index.html' };

  it('shows the review link in a selected, read-only field when copying is blocked', async () => {
    renderPane(builtProps);
    await userEvent.click(screen.getByRole('button', { name: 'More preview actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Copy review link (read-only, no login)' }));

    const field = await screen.findByRole('textbox', { name: 'Review link to copy' });
    expect(field).toHaveValue(`${window.location.origin}/review/0123456789abcdef`);
    expect(field).toHaveAttribute('readonly');
    expect(field).toHaveFocus();
    expect(screen.getByText(/Copying to the clipboard is not available/i)).toBeInTheDocument();
  });

  it('lets the author dismiss the manual copy field', async () => {
    renderPane(builtProps);
    await userEvent.click(screen.getByRole('button', { name: 'More preview actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Copy review link (read-only, no login)' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('copy-fallback')).toBeNull();
  });

  it('explains when no share link could be created instead of failing silently', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('', { status: 500 }));
    renderPane(builtProps);
    await userEvent.click(screen.getByRole('button', { name: 'More preview actions' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Copy share link (valid 7 days)' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/could not create a share link/i);
    fetchSpy.mockRestore();
  });
});
