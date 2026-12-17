import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import { ServerResponse } from 'http';
import { PassThrough, Readable } from 'stream';

process.env.NODE_ENV = 'test';
process.env.ENABLE_LOCAL_TEST_MODE = 'true';
process.env.LOCAL_TEST_TOKEN = 'local-test';
process.env.LOCAL_TEST_REPO_OWNER = 'demo';
process.env.LOCAL_TEST_REPO_NAME = 'course-demo';
process.env.LOCAL_TEST_REPO_PATH = './test-repo/course-demo';
process.env.FRONTEND_URL = 'http://localhost:3000';
process.env.PROOFDESK_SESSION_SECRET = 'proofdesk-test-session-secret';
process.env.PROOFDESK_DATA_DIR = path.resolve(process.cwd(), '../.tmp/proofdesk-backend-tests');

const authSessionStore = (await import('../src/services/authSessionStore.js')).default;
const buildExecutor = (await import('../src/services/buildExecutor.js')).default;
const { getProofdeskDataPath } = await import('../src/utils/dataPaths.js');
const { getReadinessPayload } = await import('../src/utils/runtimeConfig.js');
const { app } = await import('../src/server.js');

const demoFilePath = path.resolve(process.cwd(), '../test-repo/course-demo/interactive.js');
const previewSessionId = 'aaaaaaaaaaaaaaaa';
const previewOutputDir = path.resolve(getProofdeskDataPath(previewSessionId, 'output'));
const dataRootDir = path.resolve(process.env.PROOFDESK_DATA_DIR);
let originalInteractiveJs = '';

class MockRequest extends Readable {
  constructor({ method, url, headers, body }) {
    super();
    this.method = method;
    this.url = url;
    this.headers = headers;
    this.bodyBuffer = body ? Buffer.from(body) : null;
    this.started = false;
    this.pushBody = () => {
      if (this.started) return;
      this.started = true;
      if (this.bodyBuffer) {
        this.push(this.bodyBuffer);
        this.bodyBuffer = null;
      }
      this.push(null);
    };
    this._read = this.pushBody;
    this.socket = new PassThrough();
    this.connection = this.socket;
    this.httpVersion = '1.1';
    this.httpVersionMajor = 1;
    this.httpVersionMinor = 1;

    process.nextTick(() => {
      this.pushBody();
    });
  }

  _read() {
    this.pushBody();
  }

  pushBody() {
    if (this.started) return;
    this.started = true;
    if (this.bodyBuffer) {
      this.push(this.bodyBuffer);
      this.bodyBuffer = null;
    }
    this.push(null);
  }
}

class InProcessRequest {
  constructor(app, method, url) {
    this.app = app;
    this.method = method;
    this.url = url;
    this.headers = {};
    this.payload = undefined;
  }

  set(name, value) {
    this.headers[name.toLowerCase()] = value;
    return this;
  }

  send(payload) {
    this.payload = payload;
    return this;
  }

  execute() {
    const body = this.payload === undefined
      ? ''
      : typeof this.payload === 'string'
        ? this.payload
        : JSON.stringify(this.payload);
    const headers = {
      ...this.headers,
    };
    if (body) {
      headers['content-type'] = headers['content-type'] || 'application/json';
      headers['content-length'] = String(Buffer.byteLength(body));
    }

    return new Promise((resolve, reject) => {
      const req = new MockRequest({
        method: this.method,
        url: this.url,
        headers,
        body,
      });
      const res = new ServerResponse(req);
      const chunks = [];

      res.write = (chunk, encoding, callback) => {
        if (chunk) {
          const bufferEncoding = typeof encoding === 'string' ? encoding : undefined;
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, bufferEncoding));
        }
        if (typeof encoding === 'function') encoding();
        if (typeof callback === 'function') callback();
        return true;
      };

      res.end = (chunk, encoding, callback) => {
        if (chunk) {
          const bufferEncoding = typeof encoding === 'string' ? encoding : undefined;
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, bufferEncoding));
        }
        const headers = Object.fromEntries(
          Object.entries(res.getHeaders()).map(([name, value]) => [name.toLowerCase(), value])
        );
        if (headers['set-cookie'] && !Array.isArray(headers['set-cookie'])) {
          headers['set-cookie'] = [headers['set-cookie']];
        }
        const text = Buffer.concat(chunks).toString('utf-8');
        const contentType = String(headers['content-type'] || '');
        let body = {};
        if (text && contentType.includes('application/json')) {
          body = JSON.parse(text);
        }
        resolve({
          status: res.statusCode,
          headers,
          text,
          body,
        });
        if (typeof encoding === 'function') encoding();
        if (typeof callback === 'function') callback();
        return res;
      };

      this.app.handle(req, res, reject);
      req.resume();
    });
  }

  then(resolve, reject) {
    return this.execute().then(resolve, reject);
  }

  catch(reject) {
    return this.execute().catch(reject);
  }
}

const request = (appInstance) => ({
  get: (url) => new InProcessRequest(appInstance, 'GET', url),
  post: (url) => new InProcessRequest(appInstance, 'POST', url),
  put: (url) => new InProcessRequest(appInstance, 'PUT', url),
});

before(async () => {
  originalInteractiveJs = await fs.readFile(demoFilePath, 'utf-8');
  await fs.rm(dataRootDir, { recursive: true, force: true });
  await fs.mkdir(path.join(previewOutputDir, 'knowl'), { recursive: true });
  await fs.mkdir(path.join(previewOutputDir, 'css'), { recursive: true });

  await fs.writeFile(
    path.join(previewOutputDir, 'knowl', 'sample.html'),
    '<!DOCTYPE html><html><head><title>Knowl</title></head><body><img src="images/important.svg"><svg><image href="figure-images/sample.png"></image></svg><a href="dimension.html#dimension-defn-basis">in-context</a></body></html>',
    'utf-8'
  );
  await fs.writeFile(
    path.join(previewOutputDir, 'demo.html'),
    '<!DOCTYPE html><html><head><title>Demo</title><link rel="stylesheet" href="styles.css"></head><body><div class="mathbox-wrapper"><div id="mathbox1"></div></div><script src="js/demo.js"></script></body></html>',
    'utf-8'
  );
  await fs.writeFile(
    path.join(previewOutputDir, 'css', 'ila.css'),
    '@font-face { src: url("fonts/CharterBT-Roman.woff") format("woff"); }',
    'utf-8'
  );
  await fs.writeFile(
    path.join(previewOutputDir, 'styles.css'),
    '.lesson-section h2 {\n  margin-top: 0;\n  color: #1d4ed8;\n}\n',
    'utf-8'
  );
  // requirePreviewAccess (preview.routes.ts) now 404s any session id that
  // buildExecutor doesn't recognize, closing a real access-control hole
  // (issue #51) where an unresolvable id used to fall through and serve the
  // file anyway. previewSessionId is a synthetic id used only to exercise
  // the file-serving/rewriting logic, so it needs a matching in-memory
  // session registered for these preview requests to reach the handler at
  // all. It belongs to the local demo user, the login the cookie tests use.
  buildExecutor.setSession(previewSessionId, {
    owner: 'demo',
    repo: 'course-demo',
    repoPath: path.resolve(getProofdeskDataPath(previewSessionId, 'repo')),
    outputPath: previewOutputDir,
    creatorLogin: 'local-tester',
  });

  await fs.writeFile(
    path.join(previewOutputDir, 'interactive.js'),
    "badge.textContent = 'Local preview ready';\n",
    'utf-8'
  );
});

after(async () => {
  await fs.writeFile(demoFilePath, originalInteractiveJs, 'utf-8');
  await fs.rm(dataRootDir, { recursive: true, force: true });
});

describe('active backend routes', () => {
  it('creates a cookie-backed local demo auth session', async () => {
    const response = await request(app).get('/auth/local-test');
    assert.equal(response.status, 302);
    assert.match(response.headers.location, /http:\/\/localhost:3000/);
    assert.ok(response.headers['set-cookie'].some((cookie) => cookie.startsWith('proofdesk_session=')));

    if (authSessionStore.persistPromise) {
      await authSessionStore.persistPromise;
    }

    const persistedSessions = await fs.readFile(getProofdeskDataPath('.auth-sessions.json'), 'utf-8');
    assert.ok(!persistedSessions.includes('"accessToken"'));
    assert.ok(!persistedSessions.includes('"accessToken":"local-test"'));
    assert.ok(!persistedSessions.includes('"accessToken": "local-test"'));
    assert.match(persistedSessions, /"encryptedAccessToken":\s*"/);
  });

  it('redirects back with a setup error when GitHub OAuth is still using placeholder values', async () => {
    const originalClientId = process.env.GITHUB_CLIENT_ID;
    const originalClientSecret = process.env.GITHUB_CLIENT_SECRET;
    const originalRedirectUri = process.env.GITHUB_REDIRECT_URI;

    process.env.GITHUB_CLIENT_ID = 'replace_me';
    process.env.GITHUB_CLIENT_SECRET = 'replace_me';
    process.env.GITHUB_REDIRECT_URI = 'replace_me';

    const response = await request(app).get('/auth/github');

    process.env.GITHUB_CLIENT_ID = originalClientId;
    process.env.GITHUB_CLIENT_SECRET = originalClientSecret;
    process.env.GITHUB_REDIRECT_URI = originalRedirectUri;

    assert.equal(response.status, 302);
    assert.equal(response.headers.location, 'http://localhost:3000?error=github_not_configured');
  });

  it('returns health status', async () => {
    const readiness = getReadinessPayload(process.env);
    const response = await request(app).get('/health');
    assert.equal(response.status, 200);
    assert.equal(response.body.status, 'OK');
    assert.equal(response.body.ready, readiness.ready);
  });

  it('returns readiness details for deployment checks', async () => {
    const readiness = getReadinessPayload(process.env, {
      strict: process.env.NODE_ENV === 'production',
    });
    const response = await request(app).get('/health/ready');
    assert.equal(response.status, readiness.ready ? 200 : 503);
    assert.equal(response.body.status, readiness.status);
    assert.equal(response.body.ready, readiness.ready);
    assert.equal(response.body.config.localTestModeEnabled, true);
    assert.equal(response.body.config.sessionSecretConfigured, true);
    assert.equal(response.body.config.proofdeskDataRoot, dataRootDir);
  });

  it('accepts frontend monitoring events and exposes recent event history', async () => {
    const uniqueMessage = `Synthetic frontend crash ${Date.now()}`;

    const postResponse = await request(app)
      .post('/monitoring/client-error')
      .send({
        category: 'frontend_route_crash',
        message: uniqueMessage,
        pathname: '/editor',
        metadata: {
          accessToken: 'secret-token',
          nested: {
            clientSecret: 'keep-hidden',
          },
        },
      });

    assert.equal(postResponse.status, 202);
    assert.ok(postResponse.body.requestId);

    // /monitoring/events is admin-gated (requireAdmin): a bearer token alone
    // carries no verified identity (req.authSession stays null on that path),
    // so it needs a real cookie-backed session, and that session's login
    // needs to be on the allow-list.
    const originalAdminLogins = process.env.PROOFDESK_ADMIN_LOGINS;
    process.env.PROOFDESK_ADMIN_LOGINS = 'local-tester';
    try {
      const cookie = await previewCookie();
      const getResponse = await request(app).get('/monitoring/events?limit=5').set('Cookie', cookie);

      assert.equal(getResponse.status, 200);
      const matchingEvent = getResponse.body.events.find((entry) => entry.message === uniqueMessage);
      assert.ok(matchingEvent);
      assert.equal(matchingEvent.source, 'frontend');
      assert.equal(matchingEvent.metadata.metadata.accessToken, '[redacted]');
      assert.equal(matchingEvent.metadata.metadata.nested.clientSecret, '[redacted]');
    } finally {
      process.env.PROOFDESK_ADMIN_LOGINS = originalAdminLogins;
    }
  });

  it('allows the backend preview origin for local demo assets', async () => {
    const response = await request(app)
      .get('/health')
      .set('Origin', 'http://localhost:4000');
    assert.equal(response.status, 200);
    assert.equal(response.headers['access-control-allow-origin'], 'http://localhost:4000');
  });

  it('serves the local MathJax runtime from backend assets', async () => {
    const response = await request(app).get('/assets/mathjax/tex-svg.js');
    assert.equal(response.status, 200);
    assert.match(response.text, /MathJax/);
  });

  it('rejects protected routes without a bearer token', async () => {
    const response = await request(app).get('/user');
    assert.equal(response.status, 401);
    assert.equal(response.body.error, 'No token provided');
  });

  it('serves the seeded local-test user and repository list', async () => {
    const userResponse = await request(app)
      .get('/user')
      .set('Authorization', 'Bearer local-test');
    assert.equal(userResponse.status, 200);
    assert.equal(userResponse.body.login, 'local-tester');

    const repoResponse = await request(app)
      .get('/repos')
      .set('Authorization', 'Bearer local-test');
    assert.equal(repoResponse.status, 200);
    assert.equal(repoResponse.body[0].full_name, 'demo/course-demo');
  });

  it('prepares a local-test workspace and serves its tree and file contents', async () => {
    const initResponse = await request(app)
      .post('/workspace/init')
      .set('Authorization', 'Bearer local-test')
      .send({
        owner: 'demo',
        repo: 'course-demo',
        defaultBranch: 'main',
      });
    assert.equal(initResponse.status, 200);
    assert.ok(initResponse.body.sessionId);

    const treeResponse = await request(app)
      .get(`/workspace/${initResponse.body.sessionId}/tree`)
      .set('Authorization', 'Bearer local-test');
    assert.equal(treeResponse.status, 200);
    assert.ok(treeResponse.body.some((item) => item.path === 'course.xml'));

    const fileResponse = await request(app)
      .get(`/workspace/${initResponse.body.sessionId}/contents/course.xml`)
      .set('Authorization', 'Bearer local-test');
    assert.equal(fileResponse.status, 200);
    assert.match(fileResponse.body.decoded_content, /Linear Algebra Demo/);
  });

  it('updates workspace files and commits them through the real git routes', async () => {
    const initResponse = await request(app)
      .post('/workspace/init')
      .set('Authorization', 'Bearer local-test')
      .send({
        owner: 'demo',
        repo: 'course-demo',
        defaultBranch: 'main',
      });
    assert.equal(initResponse.status, 200);
    const sessionId = initResponse.body.sessionId;

    const nextContent = `${originalInteractiveJs}\nconsole.log('supertest update');\n`;
    const updateResponse = await request(app)
      .put(`/workspace/${sessionId}/contents/interactive.js`)
      .set('Authorization', 'Bearer local-test')
      .send({
        content: nextContent,
      });

    assert.equal(updateResponse.status, 200);
    assert.ok(updateResponse.body.content.sha);

    const fileResponse = await request(app)
      .get(`/workspace/${sessionId}/contents/interactive.js`)
      .set('Authorization', 'Bearer local-test');
    assert.equal(fileResponse.status, 200);
    assert.match(fileResponse.body.decoded_content, /supertest update/);

    const statusResponse = await request(app)
      .get(`/workspace/${sessionId}/git/status`)
      .set('Authorization', 'Bearer local-test');
    assert.equal(statusResponse.status, 200);
    assert.ok(statusResponse.body.files.some((file) => file.path === 'interactive.js'));

    const stageResponse = await request(app)
      .post(`/workspace/${sessionId}/git/stage`)
      .set('Authorization', 'Bearer local-test')
      .send({ path: 'interactive.js' });
    assert.equal(stageResponse.status, 200);
    assert.ok(stageResponse.body.files.some((file) => file.path === 'interactive.js' && file.staged === true));

    const commitResponse = await request(app)
      .post(`/workspace/${sessionId}/git/commit`)
      .set('Authorization', 'Bearer local-test')
      .send({ message: 'Test commit from supertest' });
    assert.equal(commitResponse.status, 200);
    assert.match(commitResponse.body.commitSha, /^[0-9a-f]{40}$/);
  });

  it('builds the local demo repository without GitHub', async () => {
    const response = await request(app)
      .post('/build/init')
      .set('Authorization', 'Bearer local-test')
      .send({
        owner: 'demo',
        repo: 'course-demo',
      });

    assert.equal(response.status, 200);
    assert.equal(response.body.success, true);
    assert.equal(response.body.buildType, 'local-demo');
    assert.equal(response.body.entryFile, 'index.html');
    assert.ok(response.body.sessionId);
  });

  it('serves the book index and validates the section a build is focused on', async () => {
    const init = await request(app)
      .post('/build/init')
      .set('Authorization', 'Bearer local-test')
      .send({ owner: 'demo', repo: 'course-demo' });
    const sessionId = init.body.sessionId;

    const unauthenticated = await request(app).get(`/build/index/${sessionId}`);
    assert.equal(unauthenticated.status, 401);

    const index = await request(app)
      .get(`/build/index/${sessionId}`)
      .set('Authorization', 'Bearer local-test');
    assert.equal(index.status, 200);
    assert.ok(Array.isArray(index.body.sections));
    assert.ok(Array.isArray(index.body.unresolvedRefs));
    assert.equal(typeof index.body.build.bookFresh, 'boolean');

    const missing = await request(app).get('/build/index/not-a-session').set('Authorization', 'Bearer local-test');
    assert.ok([400, 404].includes(missing.status), 'an unknown session is refused');

    const malformed = await request(app)
      .post(`/build/focus/${sessionId}`)
      .set('Authorization', 'Bearer local-test')
      .send({ xmlId: 'x; rm -rf /' });
    assert.equal(malformed.status, 400, 'a section id is never passed on unchecked');

    const unknown = await request(app)
      .post(`/build/focus/${sessionId}`)
      .set('Authorization', 'Bearer local-test')
      .send({ xmlId: 'no-such-section' });
    assert.equal(unknown.status, 404);
  });

  it('audits the built book and returns findings with source locations', async () => {
    const response = await request(app)
      .get(`/preview/${previewSessionId}/demo.html`);
    assert.equal(response.status, 401, 'anonymous callers cannot trigger a report');

    const authed = await request(app)
      .get(`/build/a11y/${previewSessionId}`)
      .set('Cookie', await previewCookie());

    assert.equal(authed.status, 200);
    assert.ok(Array.isArray(authed.body.findings));
    assert.ok(authed.body.pagesAudited >= 1);
    assert.deepEqual(authed.body.rulesChecked.includes('math-image-alt'), true);
    for (const finding of authed.body.findings) {
      assert.ok(finding.rule && finding.wcag && finding.message && finding.page);
    }
  });

  it('rewrites nested preview asset paths for knowls and shared CSS', async () => {
    const knowlResponse = await request(app)
      .get(`/preview/${previewSessionId}/knowl/sample.html`)
      .set('Cookie', await previewCookie());
    assert.equal(knowlResponse.status, 200);
    assert.match(knowlResponse.text, /src="\/preview\/aaaaaaaaaaaaaaaa\/images\/important\.svg"/);
    assert.match(knowlResponse.text, /href="\/preview\/aaaaaaaaaaaaaaaa\/figure-images\/sample\.png"/);
    assert.match(knowlResponse.text, /href="\/preview\/aaaaaaaaaaaaaaaa\/dimension\.html#dimension-defn-basis"/);
    assert.ok(knowlResponse.text.includes("replaceDelimitedCommands(tex, ['syseq','spalignsys'], convertSpAlign)"));
    assert.match(knowlResponse.text, /inlineMath:\[\[/);

    const cssResponse = await request(app)
      .get(`/preview/${previewSessionId}/css/ila.css`)
      .set('Cookie', await previewCookie());
    assert.equal(cssResponse.status, 200);
    assert.match(cssResponse.text, /url\("\/preview\/aaaaaaaaaaaaaaaa\/fonts\/CharterBT-Roman\.woff"\)/);
  });

  it('injects the MathBox loader cleanup into preview HTML', async () => {
    const response = await request(app)
      .get(`/preview/${previewSessionId}/demo.html`)
      .set('Cookie', await previewCookie());
    assert.equal(response.status, 200);
    assert.match(response.text, /id="mathbox-loader-preview-fix"/);
    assert.match(response.text, /proofdesk-loader-hidden/);
    assert.match(response.text, /hideMathBoxLoaders/);
  });

  it('cache-busts local live preview JavaScript and CSS references', async () => {
    const response = await request(app)
      .get(`/preview/${previewSessionId}/demo.html?t=live-123`)
      .set('Cookie', await previewCookie());
    assert.equal(response.status, 200);
    assert.match(response.text, /href="styles\.css\?proofdeskLive=live-123"/);
    assert.match(response.text, /src="js\/demo\.js\?proofdeskLive=live-123"/);
  });

  /** A session cookie from the local demo login — the only credential previews accept. */
  const previewCookie = async () => {
    const auth = await request(app).get('/auth/local-test');
    return auth.headers['set-cookie'];
  };

  it('refuses a preview request carrying an unverified bearer token', async () => {
    // A bearer value is never validated on this path, so accepting one would make the header
    // itself the credential. Only a session this server issued may pass.
    const response = await request(app)
      .get(`/preview/${previewSessionId}/demo.html`)
      .set('Authorization', 'Bearer not-a-real-token');
    assert.equal(response.status, 401);
  });

  it('serves the operator-served demo build to a visitor who has not signed in', async () => {
    // The landing page offers a demo before anyone signs in. It is the
    // prewarmed, public textbook build, marked on the server by prewarm(); an
    // anonymous visitor may read it, which is the whole point of the button.
    const demoSessionId = 'bbbbbbbbbbbbbbbb';
    buildExecutor.setSession(demoSessionId, {
      owner: 'demo',
      repo: 'course-demo',
      repoPath: path.resolve(getProofdeskDataPath(demoSessionId, 'repo')),
      outputPath: previewOutputDir,
      isDemo: true,
    });

    const response = await request(app).get(`/preview/${demoSessionId}/demo.html`);

    assert.equal(response.status, 200);
    assert.match(response.text, /Local preview ready|demo/i);
  });

  it('still refuses an anonymous preview of an ordinary session', async () => {
    const privateSessionId = 'cccccccccccccccc';
    buildExecutor.setSession(privateSessionId, {
      owner: 'demo',
      repo: 'course-demo',
      repoPath: path.resolve(getProofdeskDataPath(privateSessionId, 'repo')),
      outputPath: previewOutputDir,
      creatorLogin: 'someone-else',
    });

    const response = await request(app).get(`/preview/${privateSessionId}/demo.html`);

    assert.equal(response.status, 401);
  });

  it('refuses a preview request with no credentials (issue #51)', async () => {
    // The reported hole: anyone who knew a session id could read the compiled output.
    const response = await request(app).get(`/preview/${previewSessionId}/demo.html`);
    assert.equal(response.status, 401);
  });

  it('still rejects a malformed session id before asking for credentials', async () => {
    const response = await request(app).get('/preview/not-a-session/demo.html');
    assert.equal(response.status, 400);
  });

  it('accepts a preview request carrying the session cookie', async () => {
    // A browser cannot put an Authorization header on an iframe navigation, so the cookie path is
    // the one that actually matters in the product.
    const auth = await request(app).get('/auth/local-test');
    const cookie = auth.headers['set-cookie'];
    assert.ok(cookie, 'the local demo login did not set a session cookie');

    const response = await request(app)
      .get(`/preview/${previewSessionId}/demo.html`)
      .set('Cookie', cookie);
    assert.equal(response.status, 200);
  });

  describe('preview ownership', () => {
    const otherSessionId = 'bbbbbbbbbbbbbbbb';
    const session = (extra) => ({
      owner: 'demo',
      repo: 'course-demo',
      repoPath: path.resolve(getProofdeskDataPath(otherSessionId, 'repo')),
      outputPath: previewOutputDir,
      ...extra,
    });
    const get = async () =>
      request(app)
        .get(`/preview/${otherSessionId}/demo.html`)
        .set('Cookie', (await request(app).get('/auth/local-test')).headers['set-cookie']);

    it('refuses a signed-in user who is not the creator', async () => {
      buildExecutor.setSession(otherSessionId, session({ creatorLogin: 'someone-else' }));
      assert.equal((await get()).status, 403);
    });

    it('refuses a session with no recorded owner to every signed-in user', async () => {
      buildExecutor.setSession(otherSessionId, session({ creatorLogin: null }));
      assert.equal((await get()).status, 403);
    });

    it('lets in the account whose token started an ownerless session', async () => {
      // The local demo login holds the token 'local-test'.
      buildExecutor.setSession(otherSessionId, session({ creatorLogin: null, token: 'local-test' }));
      assert.equal((await get()).status, 200);
    });

    it('answers 404 for a session the server no longer holds', async () => {
      buildExecutor.sessions.delete(otherSessionId);
      assert.equal((await get()).status, 404);
    });
  });

  it('requires authentication to explain a build error', async () => {
    const response = await request(app).post('/build/explain-error/0123456789abcdef').send({});
    assert.equal(response.status, 401);
  });

  it('reports the AI explainer as unavailable when no API key is configured', async () => {
    const previousKey = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const response = await request(app)
        .post('/build/explain-error/0123456789abcdef')
        .set('Authorization', 'Bearer local-test')
        .send({});
      assert.equal(response.status, 503);
      assert.equal(response.body.code, 'ai_not_configured');
    } finally {
      if (previousKey !== undefined) process.env.ANTHROPIC_API_KEY = previousKey;
    }
  });

  it('serves the Prometheus metrics data', async () => {
    // /metrics now requires an authenticated request (requireAccessToken)
    // rather than being world-readable.
    const response = await request(app).get('/metrics').set('Authorization', 'Bearer local-test');
    assert.equal(response.status, 200);
    assert.match(response.text, /http_request_duration_seconds/);
    assert.match(response.text, /websocket_active_connections/);
  });
});
