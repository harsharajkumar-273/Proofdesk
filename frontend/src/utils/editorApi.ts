import { DEMO_FILES, DEMO_MAIN_FILE, DEMO_TREE } from './demoWorkspace';

export class EditorApiError extends Error {
  status: number;
  code?: string;
  advice?: string;
  details?: string;

  constructor(message: string, options: { status?: number; code?: string; advice?: string; details?: string } = {}) {
    super(message);
    this.name = 'EditorApiError';
    this.status = options.status ?? 500;
    this.code = options.code;
    this.advice = options.advice;
    this.details = options.details;
  }
}

const readJsonSafely = async (response: Response) => {
  const text = await response.text();
  if (!text) return null;

  try {
    return JSON.parse(text);
  } catch {
    return { error: text };
  }
};

const generateRandomHex = (length: number): string => {
  let result = '';
  const characters = '0123456789abcdef';
  for (let i = 0; i < length; i++) {
    result += characters.charAt(Math.floor(Math.random() * characters.length));
  }
  return result;
};

const generateTraceParent = (): string => {
  const traceId = generateRandomHex(32);
  const spanId = generateRandomHex(16);
  return `00-${traceId}-${spanId}-01`;
};

// Bumped from _v1 when the demo became a real PreTeXt article, so a returning
// visitor gets it instead of their stored copy of the old sample.
const MOCK_FILES_KEY = 'proofdesk_demo_files_v2';

const getDemoFiles = (): Record<string, string> => {
  try {
    const stored = localStorage.getItem(MOCK_FILES_KEY);
    if (stored) return JSON.parse(stored);
  } catch {
    /* ignore */
  }
  return { ...DEMO_FILES };
};

const saveDemoFiles = (files: Record<string, string>) => {
  try {
    localStorage.setItem(MOCK_FILES_KEY, JSON.stringify(files));
  } catch {
    /* ignore */
  }
};

const MOCK_TREE = DEMO_TREE;

export const requestJson = async <T>(input: RequestInfo | URL, init: RequestInit = {}, fallbackMessage = 'Request failed') => {
  const urlString = typeof input === 'string' ? input : (input instanceof URL ? input.toString() : (input as Request).url || String(input));
  
  if (sessionStorage.getItem('standaloneDemo') === 'true') {
    let pathname = urlString;
    try {
      if (urlString.startsWith('http://') || urlString.startsWith('https://')) {
        pathname = new URL(urlString).pathname;
      } else if (urlString.startsWith('/')) {
        pathname = urlString.split('?')[0];
      }
    } catch {
      /* ignore */
    }
    
    // Simulate short network delay for realism (100ms)
    await new Promise(resolve => setTimeout(resolve, 100));

    if (pathname.endsWith('/auth/session')) {
      return { ok: true } as unknown as T;
    }
    if (pathname.endsWith('/user')) {
      return {
        login: 'demo-user',
        name: 'Playground Guest',
        avatar_url: 'https://avatars.githubusercontent.com/u/10137?v=4'
      } as unknown as T;
    }
    if (pathname.endsWith('/repos')) {
      return [] as unknown as T;
    }
    if (pathname.endsWith('/workspace/init')) {
      return {
        sessionId: 'demo-session-id',
        tree: MOCK_TREE,
        repoFullName: 'demo/pretext-sandbox',
        fromCache: true
      } as unknown as T;
    }
    if (pathname.includes('/tree')) {
      return MOCK_TREE as unknown as T;
    }
    if (pathname.includes('/contents/')) {
      const parts = pathname.split('/contents/');
      const filePath = decodeURIComponent(parts[parts.length - 1]);
      const files = getDemoFiles();
      return {
        decoded_content: files[filePath] || '',
        sha: 'demo-sha-' + filePath
      } as unknown as T;
    }
    if (pathname.endsWith('/build/update')) {
      let body: { filePath?: string; content?: string } = {};
      try {
        if (typeof init.body === 'string') {
          body = JSON.parse(init.body);
        }
      } catch {
        /* ignore */
      }
      if (body.filePath && body.content !== undefined) {
        const files = getDemoFiles();
        files[body.filePath] = body.content;
        saveDemoFiles(files);
      }
      return {
        success: true,
        sessionId: 'demo-session-id'
      } as unknown as T;
    }
    if (pathname.endsWith('/build/init')) {
      return {
        success: true,
        sessionId: 'demo-session-id'
      } as unknown as T;
    }
    if (pathname.includes('/build/pdf/')) {
      return {
        success: true,
        sessionId: 'demo-session-id'
      } as unknown as T;
    }
    if (pathname.includes('/build/pdf-status/')) {
      return {
        status: 'completed'
      } as unknown as T;
    }
    if (pathname.includes('/git/status')) {
      return {
        currentBranch: 'main',
        branches: ['main'],
        files: []
      } as unknown as T;
    }
    if (pathname.includes('/git/diff')) {
      return {
        filePath: DEMO_MAIN_FILE,
        staged: '',
        unstaged: ''
      } as unknown as T;
    }
    if (pathname.includes('/review-markers')) {
      return {} as unknown as T;
    }
    if (pathname.includes('/build/preview-history/')) {
      return { snapshots: [] } as unknown as T;
    }
    if (pathname.endsWith('/import/config')) {
      return {} as unknown as T;
    }
    if (pathname.endsWith('/auth/logout')) {
      sessionStorage.removeItem('standaloneDemo');
      return {} as unknown as T;
    }
  }

  const headersInit = init.headers || {};
  let traceparentExists = false;

  if (headersInit instanceof Headers) {
    traceparentExists = headersInit.has('traceparent');
  } else if (Array.isArray(headersInit)) {
    traceparentExists = headersInit.some(([k]) => k.toLowerCase() === 'traceparent');
  } else {
    traceparentExists = Object.keys(headersInit).some(k => k.toLowerCase() === 'traceparent');
  }

  let finalHeaders: HeadersInit = headersInit;
  if (!traceparentExists) {
    const traceparent = generateTraceParent();
    if (headersInit instanceof Headers) {
      finalHeaders = new Headers(headersInit);
      (finalHeaders as Headers).set('traceparent', traceparent);
    } else if (Array.isArray(headersInit)) {
      finalHeaders = [...headersInit, ['traceparent', traceparent]];
    } else {
      finalHeaders = {
        ...headersInit,
        'traceparent': traceparent,
      };
    }
  }

  const response = await fetch(input, {
    ...init,
    headers: finalHeaders,
  });
  const data = await readJsonSafely(response);

  if (!response.ok) {
    const message = data?.error || data?.message || fallbackMessage;
    throw new EditorApiError(message, {
      status: response.status,
      code: data?.code,
      advice: data?.advice,
      details: data?.details,
    });
  }

  return (data ?? {}) as T;
};

export const isAuthExpiredError = (error: unknown) =>
  error instanceof EditorApiError && error.status === 401;

export const formatEditorError = (error: unknown, fallbackMessage: string) => {
  if (error instanceof EditorApiError) {
    return {
      title: error.message || fallbackMessage,
      advice: error.advice || '',
      details: error.details || '',
    };
  }

  if (error instanceof Error) {
    return {
      title: error.message || fallbackMessage,
      advice: '',
      details: '',
    };
  }

  return {
    title: fallbackMessage,
    advice: '',
    details: '',
  };
};
