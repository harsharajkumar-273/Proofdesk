import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { loadEditorPage } from './utils/prefetchEditor';
import './App.css';
import { PRODUCT_NAME } from './utils/brand';
import { clearSessionStorage } from './utils/workspaceStorage';

const LandingPage = lazy(() => import('./components/LandingPage'));
const RepoInputPage = lazy(() => import('./components/RepoInputPage'));
const EditorPage = lazy(loadEditorPage);
const TermsPage = lazy(() => import('./components/TermsPage'));
const PrivacyPage = lazy(() => import('./components/PrivacyPage'));
const ReviewPage = lazy(() => import('./components/ReviewPage'));
// The guest demo is its own small page: a prebuilt textbook, read-only, no account.
const DemoPage = lazy(() => import('./components/DemoPage'));

const RouteLoading = () => (
  <div className="simple-shell">
    <div className="simple-page">
      <div className="simple-panel simple-panel-tight text-center">
        <div className="mx-auto simple-loading" />
        <p className="simple-eyebrow mt-4">Loading</p>
        <h1 className="simple-title">Preparing your workspace</h1>
        <p className="simple-subtitle">The editor and repository tools are loading now.</p>
      </div>
    </div>
  </div>
);

const INTRO_SPLASH_DURATION_MS = 1200;
const INTRO_SEEN_KEY = 'proofdesk_intro_seen';

/** The intro plays once per browser session, and never for people who ask for reduced motion. */
const shouldPlayIntro = (): boolean => {
  try {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
    return sessionStorage.getItem(INTRO_SEEN_KEY) !== '1';
  } catch {
    return true;
  }
};

const markIntroSeen = () => {
  try {
    sessionStorage.setItem(INTRO_SEEN_KEY, '1');
  } catch {
    // Private mode: the intro may play again on reload, which is harmless.
  }
};

const IntroSplash = () => (
  <div className="intro-splash">
    <div className="intro-splash-orb intro-splash-orb-left" />
    <div className="intro-splash-orb intro-splash-orb-right" />
    <div className="intro-splash-panel">
      <h1 className="intro-splash-name">{PRODUCT_NAME}</h1>
      <p className="intro-splash-quote">“Review carefully. Teach confidently.”</p>
    </div>
  </div>
);

type EntryNotice = {
  tone: 'error' | 'info';
  title: string;
  detail: string;
};

const getEntryNotice = (errorCode: string | null): EntryNotice | null => {
  switch (errorCode) {
    case 'auth_failed':
      return {
        tone: 'error',
        title: 'Sign-in did not finish.',
        detail: `Sign-in is not set up correctly on this server. Try again, and if it still fails, contact whoever runs this ${PRODUCT_NAME} instance.`,
      };
    case 'github_not_configured':
      return {
        tone: 'info',
        title: 'GitHub sign-in is not set up on this server.',
        detail: 'You can still use "Local Demo Mode" to look around the workspace without a GitHub account.',
      };
    case 'no_code':
      return {
        tone: 'error',
        title: 'GitHub did not finish the sign-in.',
        detail: 'Nothing was changed. Press "Sign in with GitHub" on the home page and try again.',
      };
    case 'no_token':
      return {
        tone: 'error',
        title: 'GitHub did not give Proofdesk access.',
        detail: `Sign-in is not set up correctly on this server. Contact whoever runs this ${PRODUCT_NAME} instance, then try again.`,
      };
    case 'auth_state_mismatch':
      return {
        tone: 'error',
        title: 'The sign-in could not be confirmed.',
        detail: 'For your safety it was stopped. Press "Sign in with GitHub" on the home page and try again.',
      };
    case 'session_expired':
      return {
        tone: 'info',
        title: 'Your GitHub sign-in expired.',
        detail: 'Sign in again to reopen the repository workspace and keep saving your edits.',
      };
    default:
      return null;
  }
};

function App() {
  const location = useLocation();
  const API_URL = import.meta.env.VITE_BACKEND_URL || 'http://localhost:4000';
  const [hasWorkspaceAccess, setHasWorkspaceAccess] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [entryNotice, setEntryNotice] = useState<EntryNotice | null>(null);
  const [showIntroSplash, setShowIntroSplash] = useState(false);
  /**
   * True when the session check never got an answer (offline, server down,
   * wrong address). That is not the same as being signed out, and showing the
   * signed-out landing page for it would blame the professor for a server
   * problem, so it gets its own screen with a Retry button.
   */
  const [connectionFailed, setConnectionFailed] = useState(false);
  /** Bumped by Retry to run the session check again. */
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const introPlayedRef = useRef(false);

  useEffect(() => {
    const loadSession = async () => {
      const urlParams = new URLSearchParams(window.location.search);
      
      // /editor?demo=true used to grant a session-less workspace pointing at a
      // demo repository that does not exist on the server, so every request
      // inside it failed. Old links and bookmarks land on the read-only demo,
      // which needs no account, instead.
      if (urlParams.get('demo') === 'true' || sessionStorage.getItem('standaloneDemo') === 'true') {
        sessionStorage.removeItem('standaloneDemo');
        window.location.replace('/demo');
        return;
      }

      const errorFromUrl = urlParams.get('error');
      if (errorFromUrl) {
        setEntryNotice(getEntryNotice(errorFromUrl));
        window.history.replaceState({}, document.title, window.location.pathname);
      }

      setConnectionFailed(false);

      try {
        const response = await fetch(`${API_URL}/auth/session`, {
          credentials: 'include',
        });

        if (response.ok) {
          setHasWorkspaceAccess(true);
          setEntryNotice(errorFromUrl ? getEntryNotice(errorFromUrl) : null);
        } else if (response.status >= 500) {
          // The server answered, but it cannot check the session right now.
          setHasWorkspaceAccess(false);
          setConnectionFailed(true);
        } else {
          // A real "you are not signed in" answer (401 and friends).
          setHasWorkspaceAccess(false);
        }
      } catch (error) {
        console.error('Failed to restore session:', error);
        setHasWorkspaceAccess(false);
        setConnectionFailed(true);
      } finally {
        setIsLoading(false);
      }
    };

    void loadSession();
  }, [API_URL, sessionAttempt]);

  const retrySession = () => {
    setIsLoading(true);
    setConnectionFailed(false);
    setSessionAttempt(attempt => attempt + 1);
  };

  useEffect(() => {
    if (isLoading || connectionFailed) return;
    if (location.pathname !== '/' || introPlayedRef.current) return;
    if (!shouldPlayIntro()) {
      introPlayedRef.current = true;
      return;
    }

    setShowIntroSplash(true);
    const finish = () => {
      introPlayedRef.current = true;
      markIntroSeen();
      setShowIntroSplash(false);
    };
    const timer = window.setTimeout(finish, INTRO_SPLASH_DURATION_MS);
    // Any key press or click skips it.
    window.addEventListener('keydown', finish);
    window.addEventListener('pointerdown', finish);

    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', finish);
      window.removeEventListener('pointerdown', finish);
    };
  }, [isLoading, connectionFailed, location.pathname]);

  const handleLogout = () => {
    fetch(`${API_URL}/auth/logout`, {
      method: 'POST',
      credentials: 'include',
    })
      .catch(() => {})
      .finally(() => {
        clearSessionStorage();
        setHasWorkspaceAccess(false);
        window.location.href = '/';
      });
  };

  if (isLoading) {
    return (
      <div className="simple-shell">
        <div className="simple-page">
          <div className="simple-panel simple-panel-tight text-center">
            <div className="mx-auto simple-loading" />
            <p className="simple-eyebrow mt-4">Loading</p>
            <h1 className="simple-title">Preparing your dashboard</h1>
            <p className="simple-subtitle">Please wait while the app restores your saved workspace access.</p>
          </div>
        </div>
      </div>
    );
  }

  if (connectionFailed) {
    return (
      <div className="simple-shell">
        <div className="simple-page">
          <div className="simple-panel simple-panel-tight text-center" role="alert">
            <AlertTriangle className="mx-auto h-8 w-8 text-amber-500" aria-hidden="true" />
            <p className="simple-eyebrow mt-4">Connection problem</p>
            <h1 className="simple-title">Could not reach {PRODUCT_NAME}</h1>
            <p className="simple-subtitle">Check your connection and try again.</p>
            <button type="button" onClick={retrySession} className="btn-primary mx-auto mt-5 h-9 px-4">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="text-xs font-bold">Retry</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (showIntroSplash) {
    return <IntroSplash />;
  }

  return (
    <Suspense fallback={<RouteLoading />}>
      <Routes>
        <Route
          path="/"
          element={<LandingPage hasWorkspaceAccess={hasWorkspaceAccess} entryNotice={entryNotice} />}
        />
        {/*
          The demo is a read-only view of a prebuilt textbook, not the editor.
          It used to redirect to /editor?demo=true, which needs a workspace
          session the visitor does not have, so the button appeared to do
          nothing. This page needs no account and asks GitHub for nothing.
        */}
        <Route path="/demo" element={<DemoPage />} />
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="/workspace" element={hasWorkspaceAccess ? <RepoInputPage /> : <Navigate to="/" replace />} />
        <Route path="/repo-input" element={<Navigate to="/workspace" replace />} />
        <Route
          path="/editor"
          element={hasWorkspaceAccess ? <EditorPage onLogout={handleLogout} /> : <Navigate to="/" replace />}
        />
        <Route path="/review/:sessionId" element={<ReviewPage />} />
        <Route path="/terms" element={<TermsPage />} />
        <Route path="/privacy" element={<PrivacyPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}

export default App;
