import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGitHubAuthUrl,
  canWriteToRepositories,
  GITHUB_SCOPE_PRIVATE,
  GITHUB_SCOPE_PUBLIC,
  GITHUB_SCOPE_READ_ONLY,
  parseGrantedScopes,
  safeReturnPath,
} from '../src/services/githubIdentity.ts';

const base = { clientId: 'cid', redirectUri: 'http://x/cb', state: 's', codeChallenge: 'c' };
const scopeOf = (url) => new URL(url).searchParams.get('scope');

test('default sign-in is read-only and sends no scope parameter at all', () => {
  const url = buildGitHubAuthUrl(base);
  assert.equal(scopeOf(url), null);
  assert.ok(!url.includes('scope='));
  assert.equal(GITHUB_SCOPE_READ_ONLY, '');
});

test('write access to public repositories is an explicit upgrade', () => {
  assert.equal(scopeOf(buildGitHubAuthUrl({ ...base, scope: GITHUB_SCOPE_PUBLIC })), 'public_repo');
});

test('private access is an explicit opt-in', () => {
  assert.equal(scopeOf(buildGitHubAuthUrl({ ...base, scope: GITHUB_SCOPE_PRIVATE })), 'repo');
});

test('sign-in never requests the broad user scope', () => {
  for (const scope of [undefined, GITHUB_SCOPE_READ_ONLY, GITHUB_SCOPE_PUBLIC, GITHUB_SCOPE_PRIVATE]) {
    const requested = (scopeOf(buildGitHubAuthUrl({ ...base, scope })) || '').split(/[ ,]/);
    assert.ok(!requested.includes('user'));
  }
});

test('PKCE parameters survive every tier', () => {
  for (const scope of [undefined, GITHUB_SCOPE_PUBLIC, GITHUB_SCOPE_PRIVATE]) {
    const params = new URL(buildGitHubAuthUrl({ ...base, scope })).searchParams;
    assert.equal(params.get('code_challenge'), 'c');
    assert.equal(params.get('code_challenge_method'), 'S256');
    assert.equal(params.get('state'), 's');
  }
});

test('granted scopes are read from either GitHub field', () => {
  assert.deepEqual(parseGrantedScopes('public_repo, read:user'), ['public_repo', 'read:user']);
  assert.deepEqual(parseGrantedScopes('repo'), ['repo']);
  assert.deepEqual(parseGrantedScopes(''), []);
  assert.deepEqual(parseGrantedScopes(undefined), []);
  assert.deepEqual(parseGrantedScopes(null), []);
});

test('only a write scope makes pushing possible', () => {
  assert.equal(canWriteToRepositories(['repo']), true);
  assert.equal(canWriteToRepositories(['public_repo']), true);
  assert.equal(canWriteToRepositories(['read:user', 'user:email']), false);
  assert.equal(canWriteToRepositories([]), false);
});

test('the post-authorization return path stays inside the app', () => {
  assert.equal(safeReturnPath('/editor?repo=1'), '/editor?repo=1');
  assert.equal(safeReturnPath('//evil.example'), null);
  assert.equal(safeReturnPath('/\\evil.example'), null);
  assert.equal(safeReturnPath('https://evil.example'), null);
  assert.equal(safeReturnPath('editor'), null);
  assert.equal(safeReturnPath(`/${'a'.repeat(400)}`), null);
  assert.equal(safeReturnPath(null), null);
  assert.equal(safeReturnPath(42), null);
});
