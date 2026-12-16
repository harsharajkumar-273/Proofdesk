import crypto from 'crypto';
import { Octokit } from '@octokit/rest';
import localTestRepoService from './localTestRepoService.js';

export const getFrontendUrl = (): string => process.env.FRONTEND_URL || 'http://localhost:3000';

/**
 * S256 transform from RFC 7636 §4.2: BASE64URL(SHA256(ASCII(verifier))).
 *
 * Only the challenge travels over the network; the verifier stays with us, so
 * an intercepted authorization code cannot be redeemed without it.
 */
export const deriveCodeChallenge = (codeVerifier: string): string =>
  crypto.createHash('sha256').update(codeVerifier).digest('base64url');

// Least-privilege defaults, in three tiers.
//
// A Proofdesk workspace is a server-side clone: opening a repository, editing,
// building, the accessibility audit, saving, committing and draft snapshots all
// happen in that clone. Only *pushing* changes to GitHub needs write access. So
// sign-in asks for nothing at all — read-only public access — and write access
// is requested at the moment the author first pushes.
//
// No `user` scope anywhere: GET /user needs none.
export const GITHUB_SCOPE_READ_ONLY = '';
export const GITHUB_SCOPE_PUBLIC = 'public_repo';
export const GITHUB_SCOPE_PRIVATE = 'repo';

/** Scopes GitHub reports as granted, from either `scope` or `x-oauth-scopes`. */
export const parseGrantedScopes = (raw: string | undefined | null): string[] =>
  (raw || '')
    .split(/[ ,]+/)
    .map((scope) => scope.trim().toLowerCase())
    .filter(Boolean);

/** Whether the grant allows writing to a repository (pushing a branch). */
export const canWriteToRepositories = (scopes: string[]): boolean =>
  scopes.some((scope) => scope === 'repo' || scope === 'public_repo');

export const buildGitHubAuthUrl = ({
  clientId,
  redirectUri,
  state,
  codeChallenge,
  scope = GITHUB_SCOPE_READ_ONLY,
}: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope?: string;
}): string => {
  // `scope` is omitted rather than sent empty when read-only: GitHub then grants
  // read-only public access, which is exactly what browsing needs.
  const scopeParam = scope ? `&scope=${encodeURIComponent(scope)}` : '';
  return (
    `https://github.com/login/oauth/authorize?client_id=${clientId}&redirect_uri=${redirectUri}&state=${state}` +
    `${scopeParam}&code_challenge=${codeChallenge}&code_challenge_method=S256`
  );
};

/**
 * A same-origin path to return to after sign-in, or null.
 *
 * Authorisation can happen mid-edit (the write-access upgrade), and losing the
 * open repository to a landing-page redirect is its own bug. Only a single
 * leading slash is accepted, so `//evil.example` cannot be smuggled through.
 */
export const safeReturnPath = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  if (value.length > 300) return null;
  // No whitespace or control characters: that blocks header injection through
  // the Set-Cookie and Location headers this value ends up in. Backslashes are
  // rejected because browsers read `/\evil.example` as protocol-relative.
  // eslint-disable-next-line no-control-regex
  if (/[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
  return /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/?\#-]*$/.test(value) ? value : null;
};

export const getAuthenticatedGitHubUser = async (token: string, existingSession: any = null): Promise<any> => {
  if (localTestRepoService.isLocalTestToken(token)) {
    return localTestRepoService.getUser();
  }

  if (existingSession?.user?.login) {
    return existingSession.user;
  }

  const octokit = new Octokit({ auth: token });
  const { data } = await octokit.users.getAuthenticated();
  return data;
};
