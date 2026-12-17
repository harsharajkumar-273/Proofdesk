import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { EditorApiError } from '../../utils/editorApi';
import BuildLogPanel from './BuildLogPanel';
import { useBuildErrorExplanation } from '../../hooks/useBuildErrorExplanation';

const requestJson = vi.hoisted(() => vi.fn());
vi.mock('../../utils/editorApi', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/editorApi')>()),
  requestJson,
}));

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  listeners: Record<string, (event: MessageEvent) => void> = {};
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners[type] = listener;
  }
  close() {}
}

const finishBuild = (result: Record<string, unknown>, lines: string[] = [], index = 0) => {
  const source = FakeEventSource.instances[index];
  act(() => {
    lines.forEach((line) =>
      source.onmessage?.({ data: JSON.stringify({ line, stream: 'stderr' }) } as MessageEvent),
    );
    source.listeners.done({ data: JSON.stringify(result) } as MessageEvent);
  });
};

const emitLine = (line: string, index = 0) => {
  const source = FakeEventSource.instances[index];
  act(() => {
    source.onmessage?.({ data: JSON.stringify({ line, stream: 'stdout' }) } as MessageEvent);
  });
};

/** jsdom does no layout, so the log's scroll geometry has to be supplied. */
const makeScrollable = (element: HTMLElement, scrollHeight: number, clientHeight: number) => {
  Object.defineProperty(element, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(element, 'clientHeight', { value: clientHeight, configurable: true });
};

const explanation = {
  summary: 'A tag is not closed.',
  likelyCause: 'The <p> on line 40 never closes.',
  fixSteps: ['Add </p>'],
  location: 'source/ch1.xml:40',
  confidence: 'high' as const,
};

describe('BuildLogPanel', () => {
  beforeEach(() => {
    FakeEventSource.instances = [];
    requestJson.mockReset();
    vi.stubGlobal('EventSource', FakeEventSource);
    // jsdom does not implement scrollIntoView, which the panel uses to follow the log.
    Element.prototype.scrollIntoView = vi.fn();
  });
  afterEach(() => vi.unstubAllGlobals());

  type PanelProps = React.ComponentProps<typeof BuildLogPanel>;
  // The explainer lives in EditorPage in the app; this stands in for it.
  const Harness = (props: Partial<PanelProps>) => {
    const explainer = useBuildErrorExplanation('http://api.test', '0123456789abcdef');
    return (
      <BuildLogPanel sessionId="0123456789abcdef" apiUrl="http://api.test" onComplete={vi.fn()} onClose={vi.fn()} explainer={explainer} {...props} />
    );
  };
  const renderPanel = (props: Partial<PanelProps> = {}) => render(<Harness {...props} />);

  it('offers the AI explanation only after a build has failed', () => {
    renderPanel();
    expect(screen.queryByRole('button', { name: /explain this error/i })).toBeNull();

    finishBuild({ success: false, error: 'Build failed' }, ['ch1.xml:42: tag mismatch']);

    expect(screen.getByText('Build failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /explain this error/i })).toBeEnabled();
  });

  it('does not offer it after a successful build', () => {
    renderPanel();
    finishBuild({ success: true });
    expect(screen.getByText('Build complete')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /explain this error/i })).toBeNull();
  });

  it('shows the keyword hint straight away, before any AI request', () => {
    renderPanel();
    finishBuild({ success: false, advice: 'Check the recent XML or PreTeXt edits first.' });
    expect(screen.getByText('Check the recent XML or PreTeXt edits first.')).toBeInTheDocument();
    expect(requestJson).not.toHaveBeenCalled();
  });

  it('puts the explanation in place of the log, with a way back to the log', async () => {
    requestJson.mockResolvedValue({ explanation, id: 'feedfacefeedface' });
    renderPanel();
    finishBuild({ success: false }, ['source/ch1.xml:42: tag mismatch']);

    await userEvent.click(screen.getByRole('button', { name: /explain this error/i }));
    expect(await screen.findByText('A tag is not closed.')).toBeInTheDocument();
    expect(screen.queryByText('source/ch1.xml:42: tag mismatch')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /show build log/i }));
    expect(screen.getByText('source/ch1.xml:42: tag mismatch')).toBeInTheDocument();
    expect(screen.queryByText('A tag is not closed.')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: /show explanation/i }));
    expect(screen.getByText('A tag is not closed.')).toBeInTheDocument();
  });

  it('opens the location in the editor and closes the panel', async () => {
    requestJson.mockResolvedValue({ explanation, id: 'feedfacefeedface' });
    const onOpenLocation = vi.fn();
    const onClose = vi.fn();
    renderPanel({ onOpenLocation, onClose });
    finishBuild({ success: false }, ['boom']);

    await userEvent.click(screen.getByRole('button', { name: /explain this error/i }));
    await userEvent.click(await screen.findByRole('button', { name: 'source/ch1.xml:40' }));

    expect(onOpenLocation).toHaveBeenCalledWith('source/ch1.xml', 40);
    expect(onClose).toHaveBeenCalled();
  });

  it('shows an alert and a retry button when the request fails', async () => {
    requestJson.mockRejectedValueOnce(new EditorApiError('x', { status: 429 }));
    renderPanel();
    finishBuild({ success: false }, ['boom']);
    await userEvent.click(screen.getByRole('button', { name: /explain this error/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/too many/i);
    expect(screen.getByRole('button', { name: /try again/i })).toBeEnabled();
  });

  it('hides the AI button but keeps the hint once the server reports AI is not configured', async () => {
    requestJson.mockRejectedValueOnce(new EditorApiError('off', { status: 503, code: 'ai_not_configured' }));
    renderPanel();
    finishBuild({ success: false, advice: 'A hint.' }, ['boom']);
    await userEvent.click(screen.getByRole('button', { name: /explain this error/i }));
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: /explain this error/i })).toBeNull());
    expect(screen.getByText('A hint.')).toBeInTheDocument();
  });

  it('shows an explanation the editor already has as soon as it reopens over a finished build', async () => {
    requestJson.mockResolvedValue({ explanation, id: 'feedfacefeedface' });
    const ReopenHarness = ({ open }: { open: boolean }) => {
      const explainer = useBuildErrorExplanation('http://api.test', '0123456789abcdef');
      return (
        <>
          <button type="button" onClick={() => void explainer.explain()}>outside explain</button>
          {open && (
            <BuildLogPanel sessionId="0123456789abcdef" apiUrl="http://api.test" onComplete={vi.fn()} onClose={vi.fn()} explainer={explainer} />
          )}
        </>
      );
    };
    const { rerender } = render(<ReopenHarness open={false} />);
    await userEvent.click(screen.getByRole('button', { name: 'outside explain' }));

    rerender(<ReopenHarness open />);
    finishBuild({ success: false }, ['boom']);

    expect(await screen.findByText('A tag is not closed.')).toBeInTheDocument();
    expect(requestJson).toHaveBeenCalledTimes(1);
  });

  it('says the connection was lost when the stream never arrives, and reconnects on request', async () => {
    renderPanel();
    expect(screen.getByText('Building…')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    act(() => {
      FakeEventSource.instances[0].onerror?.();
    });

    expect(screen.getByRole('alert')).toHaveTextContent(/lost the connection to the build/i);
    expect(screen.getByText(/may still be running on the server/i)).toBeInTheDocument();
    // The elapsed timer stays, so a long build is still honest about the wait.
    expect(screen.getByText('0s')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /reconnect/i }));
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(screen.queryByText(/lost the connection to the build/i)).toBeNull();

    emitLine('Building the book', 1);
    expect(screen.getByText('Building the book', { selector: 'div' })).toBeInTheDocument();

    // The new stream can finish the build normally.
    finishBuild({ success: true }, [], 1);
    expect(screen.getByText('Build complete')).toBeInTheDocument();
  });

  it('mentions the stage the build has reached when the log says so', () => {
    renderPanel();
    emitLine('✓ Found SConstruct - running scons...');
    expect(screen.getByText('Building the book')).toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    const onClose = vi.fn();
    renderPanel({ onClose });
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('moves focus into the dialog and hands it back when the panel closes', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Open build log';
    document.body.appendChild(opener);
    opener.focus();

    const { unmount } = renderPanel();

    expect(screen.getByRole('dialog')).toHaveFocus();

    unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it('keeps Tab inside the dialog', async () => {
    renderPanel({ onCancel: vi.fn() });
    const close = screen.getByRole('button', { name: /close build log/i });
    close.focus();

    await userEvent.keyboard('{Tab}');
    expect(screen.getByRole('button', { name: /cancel build/i })).toHaveFocus();

    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    expect(close).toHaveFocus();
  });

  it('offers cancel only while the build runs and only when it can cancel', async () => {
    const first = renderPanel();
    expect(screen.queryByRole('button', { name: /cancel build/i })).toBeNull();
    first.unmount();

    const onCancel = vi.fn();
    renderPanel({ onCancel });
    await userEvent.click(screen.getByRole('button', { name: /cancel build/i }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    finishBuild({ success: true }, [], 1);
    expect(screen.queryByRole('button', { name: /cancel build/i })).toBeNull();
  });

  it('stops following the log when the author scrolls up, until they jump back', () => {
    renderPanel();
    const log = screen.getByTestId('build-log-output');
    makeScrollable(log, 1000, 200);
    const scrollIntoView = vi.mocked(Element.prototype.scrollIntoView);
    expect(screen.queryByRole('button', { name: /jump to latest/i })).toBeNull();

    log.scrollTop = 0;
    fireEvent.scroll(log);
    expect(screen.getByRole('button', { name: /jump to latest/i })).toBeInTheDocument();

    // A new line must not yank the author away from the error they are reading.
    scrollIntoView.mockClear();
    emitLine('source/ch1.xml:42: tag mismatch');
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(screen.getByText('source/ch1.xml:42: tag mismatch')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /jump to latest/i }));
    expect(screen.queryByRole('button', { name: /jump to latest/i })).toBeNull();
    expect(scrollIntoView).toHaveBeenCalled();
  });
});
