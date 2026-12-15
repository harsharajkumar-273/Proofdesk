import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGitHubAuthUrl,
  GITHUB_SCOPE_PRIVATE,
  GITHUB_SCOPE_PUBLIC,
} from '../src/services/githubIdentity.ts';

const base = { clientId: 'cid', redirectUri: 'http://x/cb', state: 's', codeChallenge: 'c' };
const scopeOf = (url) => new URL(url).searchParams.get('scope');

test('default sign-in requests public repositories only', () => {
  assert.equal(scopeOf(buildGitHubAuthUrl(base)), GITHUB_SCOPE_PUBLIC);
  assert.equal(GITHUB_SCOPE_PUBLIC, 'public_repo');
});

test('sign-in never requests the broad user scope', () => {
  for (const scope of [undefined, GITHUB_SCOPE_PUBLIC, GITHUB_SCOPE_PRIVATE]) {
    const requested = scopeOf(buildGitHubAuthUrl({ ...base, scope })).split(/[ ,]/);
    assert.ok(!requested.includes('user'));
  }
});

test('private access is an explicit opt-in', () => {
  assert.equal(scopeOf(buildGitHubAuthUrl({ ...base, scope: GITHUB_SCOPE_PRIVATE })), 'repo');
});
