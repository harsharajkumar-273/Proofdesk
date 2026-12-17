import { useCallback, useEffect, useRef, useState } from 'react';

const PDF_POLL_INTERVAL_MS = 5000;
/** Give up on a PDF that never reports ready, instead of polling for ever. */
const PDF_POLL_TIMEOUT_MS = 15 * 60 * 1000;

interface UsePdfExportOptions {
  /** Returns the current build session id, or null if there is no build yet. */
  getSessionId: () => string | null;
  /** Authenticated API call, relative to the backend root. */
  request: <T>(pathname: string, init?: RequestInit) => Promise<T>;
  apiUrl: string;
  /** File name offered to the browser when the PDF downloads. */
  filename: string;
}

/**
 * Why an export produced nothing. Every case used to end silently: the button
 * stopped spinning and no file appeared, so the author could not tell a long
 * build from a failed one.
 */
export type PdfExportError =
  | { reason: 'start-failed'; message: string }
  | { reason: 'status-failed'; message: string }
  | { reason: 'no-pdf'; message: string }
  | { reason: 'timeout'; message: string };

const triggerDownload = (href: string, filename: string) => {
  const anchor = document.createElement('a');
  anchor.href = href;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
};

const describe = (error: unknown, fallback: string): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return fallback;
};

/**
 * Starts a server-side PDF build for the current build session, polls until it
 * is ready, then downloads it. Polling stops when the component unmounts, when
 * the PDF arrives, or when the wait times out; every failure is reported back
 * to the caller instead of being swallowed.
 */
export function usePdfExport({ getSessionId, request, apiUrl, filename }: UsePdfExportOptions) {
  const [pdfBuilding, setPdfBuilding] = useState(false);
  const [exportError, setExportError] = useState<PdfExportError | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const busyRef = useRef(false);
  const deadlineRef = useRef<number>(0);
  const latest = useRef({ getSessionId, request, apiUrl, filename });
  latest.current = { getSessionId, request, apiUrl, filename };

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => stopPolling, [stopPolling]);

  const clearError = useCallback(() => setExportError(null), []);

  const exportPdf = useCallback(async () => {
    const sessionId = latest.current.getSessionId();
    if (!sessionId || busyRef.current) return;

    busyRef.current = true;
    setPdfBuilding(true);
    setExportError(null);

    try {
      await latest.current.request(`/build/pdf/${sessionId}`, { method: 'POST' });
    } catch (error) {
      busyRef.current = false;
      setPdfBuilding(false);
      setExportError({
        reason: 'start-failed',
        message: describe(error, 'The server did not accept the PDF build.'),
      });
      return;
    }

    const finish = () => {
      stopPolling();
      busyRef.current = false;
      setPdfBuilding(false);
    };

    deadlineRef.current = Date.now() + PDF_POLL_TIMEOUT_MS;

    stopPolling();
    pollRef.current = setInterval(async () => {
      const { getSessionId: currentSessionId, request: send, apiUrl: base, filename: name } = latest.current;
      const sid = currentSessionId();
      if (!sid) {
        finish();
        setExportError({ reason: 'status-failed', message: 'The workspace session ended before the PDF was ready.' });
        return;
      }

      if (Date.now() > deadlineRef.current) {
        finish();
        setExportError({
          reason: 'timeout',
          message: 'The PDF build has been running for 15 minutes. It may still finish on the server; try again later.',
        });
        return;
      }

      try {
        const { status } = await send<{ status: string }>(`/build/pdf-status/${sid}`);
        if (status === 'ready') {
          finish();
          triggerDownload(`${base}/build/pdf-download/${sid}`, name);
        } else if (status === 'idle') {
          // The build ended without producing a file. Usually the repository has
          // no print target, which the author cannot guess from silence.
          finish();
          setExportError({
            reason: 'no-pdf',
            message:
              'The build finished but produced no PDF. This repository probably has no print target configured, so PDF export cannot work for it yet.',
          });
        }
      } catch (error) {
        finish();
        setExportError({
          reason: 'status-failed',
          message: describe(error, 'Lost track of the PDF build. Check your connection and try again.'),
        });
      }
    }, PDF_POLL_INTERVAL_MS);
  }, [stopPolling]);

  return { pdfBuilding, exportPdf, exportError, clearError };
}
