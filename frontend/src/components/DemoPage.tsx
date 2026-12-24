import React, { useEffect, useRef, useState } from 'react';
import { BookOpenText, Github, Loader2, RefreshCw, X } from 'lucide-react';
import { PRODUCT_NAME } from '../utils/brand';
import { DEMO_SAMPLE_XML } from '../utils/demoSample';
import { demoEntryFile } from '../utils/demoEntryFile';

const API_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:4000';

type Status = 'loading' | 'ready' | 'building' | 'error';

const DemoPage: React.FC = () => {
  const [status, setStatus] = useState<Status>('loading');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  // A sample chapter drawn in the browser, shown while the full book is not available.
  const [sampleHtml, setSampleHtml] = useState<string | null>(null);
  const sampleRequested = useRef(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const loadSample = async () => {
    if (sampleRequested.current) return;
    sampleRequested.current = true;
    try {
      const { compilePretextXmlWasm } = await import('../utils/wasmCompiler');
      setSampleHtml(await compilePretextXmlWasm(DEMO_SAMPLE_XML));
    } catch (error) {
      // No sample (e.g. the in-browser runtime could not be fetched): the page
      // falls back to its plain status message.
      console.error('[Demo] Could not render the sample chapter:', error);
    }
  };

  const fetchDemo = async () => {
    try {
      const res = await fetch(`${API_URL}/api/demo`, { credentials: 'include' });
      const data = await res.json() as { sessionId?: string; entryFile?: string; building?: boolean; error?: string };
      if (res.status === 503 && data.building) {
        setStatus('building');
        void loadSample();
        return false;
      }
      if (!res.ok || !data.sessionId) {
        setStatus('error');
        void loadSample();
        return true;
      }
      setPreviewUrl(`${API_URL}/preview/${data.sessionId}/${demoEntryFile(data.entryFile)}`);
      setStatus('ready');
      return true;
    } catch {
      setStatus('error');
      void loadSample();
      return true;
    }
  };

  useEffect(() => {
    fetchDemo().then((done) => {
      if (!done) {
        pollRef.current = setInterval(async () => {
          const finished = await fetchDemo();
          if (finished && pollRef.current) {
            clearInterval(pollRef.current);
            pollRef.current = null;
          }
        }, 10000);
      }
    });
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
    // Runs once on mount; fetchDemo only sets state and refs, so a stale closure is harmless.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex flex-col h-screen bg-zinc-950 overflow-hidden">

      {/* Header bar */}
      <div className="flex-shrink-0 h-11 bg-zinc-900 border-b border-zinc-800 flex items-center px-4 gap-3 z-10">
        <div className="flex items-center gap-2 flex-shrink-0">
          <div className="w-6 h-6 bg-indigo-600 rounded-md flex items-center justify-center">
            <BookOpenText className="w-3.5 h-3.5 text-white" />
          </div>
          <span className="font-bold text-sm text-white">{PRODUCT_NAME}</span>
        </div>

        <div className="h-4 w-px bg-zinc-700 flex-shrink-0" />

        <span className="text-xs text-zinc-400 truncate">
          Demo · prebuilt textbook, read-only · no account, no GitHub access
        </span>

        <div className="ml-auto flex items-center gap-2 flex-shrink-0">
          <a
            href={`${API_URL}/auth/github`}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors"
          >
            <Github className="w-3.5 h-3.5" />
            Sign in to edit
          </a>
        </div>
      </div>

      {/* Sign-in nudge banner */}
      {!bannerDismissed && status === 'ready' && (
        <div className="flex-shrink-0 bg-indigo-600 px-4 py-2 flex items-center gap-3 text-white text-xs z-10">
          <span className="flex-1">
            <strong>You're in demo mode.</strong> Browse the live textbook below.
            Sign in with GitHub to open the full editor, edit source files, and rebuild.
          </span>
          <a
            href={`${API_URL}/auth/github`}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-white/20 hover:bg-white/30 font-semibold transition-colors whitespace-nowrap"
          >
            <Github className="w-3 h-3" /> Sign in free
          </a>
          <button
            onClick={() => setBannerDismissed(true)}
            className="p-1 rounded hover:bg-white/20 transition-colors"
            aria-label="Dismiss"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main content */}
      <div className="flex-1 overflow-hidden relative">
        {status === 'loading' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-zinc-950">
            <Loader2 className="w-8 h-8 text-indigo-400 animate-spin" />
            <p className="text-zinc-400 text-sm">Loading demo…</p>
          </div>
        )}

        {status !== 'ready' && status !== 'loading' && sampleHtml && (
          <div className="absolute inset-0 flex flex-col bg-zinc-950" data-testid="demo-sample">
            <div role="status" className="flex-shrink-0 bg-amber-500/15 border-b border-amber-500/30 px-4 py-2 text-xs text-amber-100 flex items-center gap-3">
              <span className="flex-1">
                {status === 'building'
                  ? 'The full textbook is still building on the server. Here is a sample chapter drawn in your browser; the full book replaces it automatically when ready.'
                  : 'The full demo textbook is unavailable right now. Here is a sample chapter drawn in your browser.'}
              </span>
              {status === 'error' && (
                <button
                  onClick={() => {
                    setStatus('loading');
                    void fetchDemo();
                  }}
                  className="flex items-center gap-1 rounded bg-white/15 px-2.5 py-1 font-semibold hover:bg-white/25"
                >
                  <RefreshCw className="w-3 h-3" /> Try the full demo again
                </button>
              )}
            </div>
            <iframe
              srcDoc={sampleHtml}
              className="w-full flex-1 border-none"
              title="Proofdesk demo sample chapter"
              sandbox="allow-scripts allow-same-origin"
            />
          </div>
        )}

        {status === 'building' && !sampleHtml && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-zinc-950 px-6 text-center">
            <RefreshCw className="w-8 h-8 text-indigo-400 animate-spin" />
            <div>
              <p className="text-white font-semibold mb-1">The demo is still building</p>
              <p className="text-zinc-400 text-sm max-w-sm">
                A full PreTeXt build of the textbook is running on the server. This
                page checks again every 10 seconds and shows the book as soon as it
                is ready — you do not need to reload.
              </p>
            </div>
            <a
              href={`${API_URL}/auth/github`}
              className="mt-4 flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
            >
              <Github className="w-4 h-4" /> Sign in and build your own repo
            </a>
          </div>
        )}

        {status === 'error' && !sampleHtml && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-zinc-950 px-6 text-center">
            <p className="text-white font-semibold mb-1">Demo unavailable</p>
            <p className="text-zinc-400 text-sm max-w-sm">
              The demo could not be loaded right now. Nothing is wrong with your
              account — this page does not use one.
            </p>
            <button
              onClick={() => {
                setStatus('loading');
                void fetchDemo();
              }}
              className="mt-2 flex items-center gap-2 px-5 py-2.5 rounded-xl bg-zinc-800 hover:bg-zinc-700 text-white text-sm font-semibold transition-colors"
            >
              <RefreshCw className="w-4 h-4" /> Try again
            </button>
            <a
              href={`${API_URL}/auth/github`}
              className="mt-2 flex items-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
            >
              <Github className="w-4 h-4" /> Sign in with GitHub
            </a>
          </div>
        )}

        {status === 'ready' && previewUrl && (
          <iframe
            src={previewUrl}
            className="w-full h-full border-none"
            title="Proofdesk demo textbook"
          />
        )}
      </div>
    </div>
  );
};

export default DemoPage;
