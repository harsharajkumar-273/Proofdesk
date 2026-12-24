/**
 * Which repository the public demo shows, and which repositories are built in
 * the background when the server starts.
 *
 * Before this module the demo was "the first entry of PREWARM_REPOS, or
 * QBobWatson/ila". Production leaves PREWARM_REPOS empty, so nothing was ever
 * prewarmed and /api/demo answered "not ready" forever. And QBobWatson/ila is
 * the legacy SCons fork of Interactive Linear Algebra, which takes about 30
 * minutes to build and is not what a modern PreTeXt author recognises.
 *
 * Now:
 *   - PROOFDESK_DEMO_REPO picks the demo explicitly;
 *   - otherwise the small modern sample book (samples/demo-book, published as
 *     DEFAULT_DEMO_REPO) is the demo.
 * PREWARM_REPOS no longer decides the demo. Old env files still carry
 * PREWARM_REPOS=QBobWatson/ila, and letting that pick the demo would keep the
 * legacy book public. PREWARM_REPOS entries only warm the build cache.
 * The demo repository is always prewarmed, even when PREWARM_REPOS is empty.
 */

export interface RepoRef {
  owner: string;
  repo: string;
}

/** Public GitHub copy of samples/demo-book in this repository. */
export const DEFAULT_DEMO_REPO = 'harsharajkumar-273/proofdesk-demo-book';

// GitHub owner and repository names: alphanumerics, hyphen, underscore, dot.
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9_.-]+$/;

/**
 * Parses "owner/repo", "owner/repo.git" or "https://github.com/owner/repo".
 * Anything else, including entries with query strings or extra path segments,
 * is refused, because the demo route echoes the result to anonymous callers.
 */
export const parseRepoRef = (entry: string | undefined | null): RepoRef | null => {
  if (!entry) return null;
  let s = entry.trim();
  if (!s) return null;
  s = s.replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  const segments = s.split('/');
  if (segments.length !== 2) return null;
  if (!segments.every((segment) => REPO_SEGMENT_PATTERN.test(segment))) return null;
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;
  return { owner: segments[0], repo: segments[1] };
};

type Env = Record<string, string | undefined>;

/**
 * The demo repository. Returns null only when the operator set a value that
 * does not parse; an explicit bad value is not silently replaced by the default.
 */
export const resolveDemoRepo = (env: Env = process.env): RepoRef | null => {
  const explicit = env.PROOFDESK_DEMO_REPO?.trim();
  if (explicit) return parseRepoRef(explicit);
  return parseRepoRef(DEFAULT_DEMO_REPO);
};

export interface PrewarmEntry extends RepoRef {
  /** True for the one build that is published read-only as the demo. */
  demo: boolean;
}

/**
 * Repositories to build at startup: the demo first, then the rest of
 * PREWARM_REPOS, without duplicates. Entries that do not parse are skipped.
 */
export const resolvePrewarmRepos = (env: Env = process.env): PrewarmEntry[] => {
  const demo = resolveDemoRepo(env);
  const seen = new Set<string>();
  const list: PrewarmEntry[] = [];
  const add = (ref: RepoRef | null, isDemo: boolean) => {
    if (!ref) return;
    const key = `${ref.owner}/${ref.repo}`.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    list.push({ ...ref, demo: isDemo });
  };

  add(demo, true);
  for (const entry of (env.PREWARM_REPOS || '').split(',')) {
    add(parseRepoRef(entry), false);
  }
  return list;
};
