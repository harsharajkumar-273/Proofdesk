import { Router, Request, Response } from 'express';
import fs from 'fs/promises';
import path from 'path';
import buildExecutor from '../services/buildExecutor.js';
import { canAccessBuildSession } from '../middleware/auth.js';
import { ensurePreviewBundle } from '../services/previewBundleService.js';
import { injectLatestPreTeXtLayoutFix } from '../services/previewTransformService.js';
import { getProofdeskDataPath } from '../utils/dataPaths.js';
import authSessionStore from '../services/authSessionStore.js';

const getPreviewMimeType = (ext: string): string => {
  const mimeTypes: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.eot': 'application/vnd.ms-fontobject',
    '.xml': 'application/xml',
    '.txt': 'text/plain',
  };
  return mimeTypes[ext] || 'application/octet-stream';
};

const getPreviewCacheHeader = (ext: string): string =>
  ['.html', '.htm', '.css', '.js'].includes(ext)
    ? 'no-store'
    : 'public, max-age=60';

const LIVE_PREVIEW_ASSET_ATTR_PATTERN = /\b(src|href)=(["'])([^"']+)\2/gi;
const LIVE_PREVIEW_ASSET_PATTERN = /\.(?:css|js)(?:$|[?#])/i;
const SKIP_LIVE_PREVIEW_VERSION_PATTERN = /^(?:[a-zA-Z][a-zA-Z\d+.-]*:|\/\/|data:|mailto:|tel:|#|\?)/;

const appendQueryParam = (url: string, key: string, value: string): string => {
  const hashIndex = url.indexOf('#');
  const hash = hashIndex === -1 ? '' : url.slice(hashIndex);
  const withoutHash = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const queryIndex = withoutHash.indexOf('?');
  const pathname = queryIndex === -1 ? withoutHash : withoutHash.slice(0, queryIndex);
  const query = queryIndex === -1 ? '' : withoutHash.slice(queryIndex + 1);
  const params = new URLSearchParams(query);
  params.set(key, value);
  return `${pathname}?${params.toString()}${hash}`;
};

const versionLivePreviewAssets = (html: string, version?: string): string => {
  if (!version) {
    return html;
  }

  const safeVersion = String(version).slice(0, 80);

  return html.replace(
    LIVE_PREVIEW_ASSET_ATTR_PATTERN,
    (match, attr, quote, url) => {
      if (
        SKIP_LIVE_PREVIEW_VERSION_PATTERN.test(url)
        || !LIVE_PREVIEW_ASSET_PATTERN.test(url)
      ) {
        return match;
      }

      return `${attr}=${quote}${appendQueryParam(url, 'proofdeskLive', safeVersion)}${quote}`;
    }
  );
};

export const createPreviewRouter = (): Router => {
  const router = Router();

  /**
   * Gate preview access on an authenticated session (issue #51).
   *
   * Applied on the route rather than at the `app.use('/preview', ...)` mount, which matters:
   * `req.params` is empty at mount level because `:sessionId` belongs to this route, so a check
   * placed there reads `sessionId` as undefined and waves everything through.
   *
   * Authentication comes from the session cookie, which is also the only mechanism available to
   * the caller that matters: a browser cannot attach an Authorization header to an iframe
   * navigation, and the preview is loaded in an iframe. The
   * cookie is `SameSite=Lax`, and since cookies are scoped by host rather than origin, it is still
   * sent when the app and the API differ only by port or subdomain.
   *
   * On ownership: when a build session is on record and names a creator, only that user may read
   * its preview. When no record exists the request is allowed through for any authenticated user,
   * and that is a deliberate compromise rather than an oversight. Build sessions live in memory, so
   * every preview on disk becomes an unowned orphan after a restart; failing closed there would
   * break previews on every deploy. The reported hole — anyone on the internet reading a preview
   * without logging in — is closed either way, and an orphan still requires guessing a 16-hex
   * identifier.
   */
  const requirePreviewAccess = async (
    req: Request<any>,
    res: Response,
    next: () => void
  ): Promise<any> => {
    const { sessionId } = req.params;

    if (!/^[0-9a-f]{16}$/.test(sessionId)) {
      return res.status(400).send('Invalid session ID');
    }

    // Only a real session cookie counts here, and a bearer token deliberately does not.
    //
    // `extractAccessToken` returns any bearer value it finds without checking it, setting
    // `req.authSession` to null. On routes like /user that is harmless, because the token is
    // forwarded to GitHub and a forged one fails there. This route never uses the token for
    // anything, so presence would be the entire gate and `Authorization: Bearer anything` would
    // walk straight through. Resolving the cookie directly means a request either carries a session
    // this server issued or it does not.
    const session = await authSessionStore.getSessionFromRequest(req);
    const login = session?.user?.login;

    // The demo build is the published, public textbook that the landing page
    // offers before anyone signs in. It is prewarmed by the operator (see
    // BuildExecutor.prewarm), contains no user data, and is read-only here.
    const demoSession = buildExecutor.getSession(sessionId);
    if (demoSession?.isDemo) {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return res.status(403).send('The demo is read-only');
      }
      return next();
    }

    if (!login) {
      return res.status(401).send('Authentication required');
    }

    const buildSession = demoSession;

    // An unresolvable session is refused rather than waved through.
    //
    // The previous form read `getSession(sessionId)?.creatorLogin` and guarded
    // on `owner &&`, so a falsy owner never reached the comparison and fell
    // through to next(). That is not an exotic state: buildExecutor holds
    // sessions in an in-memory Map behind a TTL cleanup timer, so every expiry
    // and every process restart empties it, after which no session ID resolves.
    //
    // It leaked rather than merely failing open, because the handler below does
    // not need the in-memory session to serve files -- it falls back to reading
    // from disk. The documents were still there; this check was the only thing
    // standing between them and any other authenticated user.
    //
    // 404 rather than 403, matching checkWorkspaceOwner in middleware/auth.ts:
    // it does not reveal whether the ID ever existed.
    if (!buildSession) {
      return res.status(404).send('Session not found');
    }

    // Same rule as every other session route: the creator's login, or the very
    // token that started the session. A session with no recorded owner and no
    // matching token used to be open to every signed-in user, which meant one
    // account could read another's compiled output by knowing the id.
    if (!canAccessBuildSession(buildSession, { authSession: session, accessToken: session?.accessToken })) {
      return res.status(403).send('Access denied');
    }

    return next();
  };

  router.get('/:sessionId/*', requirePreviewAccess, async (req: Request<any>, res: Response): Promise<any> => {
    const { sessionId } = req.params;
    const filePath = req.params[0] || 'overview.html';

    const activeSession = buildExecutor.getSession(sessionId);
    const outputPath = activeSession
      ? path.resolve(activeSession.outputPath)
      : path.resolve(getProofdeskDataPath(sessionId, 'output'));
    const repoPath = activeSession
      ? path.resolve(activeSession.repoPath)
      : path.resolve(getProofdeskDataPath(sessionId, 'repo'));

    let previewRoot = activeSession?.previewPath
      ? path.resolve(activeSession.previewPath)
      : '';

    if (!previewRoot) {
      previewRoot = await ensurePreviewBundle({
        sessionId,
        outputPath,
        repoPath,
      });
    }

    const fullPath = path.resolve(previewRoot, filePath);
    if (!fullPath.startsWith(previewRoot + path.sep) && fullPath !== previewRoot) {
      return res.status(403).send('Access denied');
    }

    try {
      await fs.access(fullPath);
    } catch {
      if (!activeSession?.previewPath) {
        try {
          await ensurePreviewBundle({ sessionId, outputPath, repoPath });
        } catch (bundleError: any) {
          console.error(`[preview] Bundle rebuild failed for ${sessionId}:`, bundleError.message);
          return res.status(503).send('Preview bundle could not be built');
        }
      }
      try {
        await fs.access(fullPath);
      } catch {
        return res.status(404).send('Preview file not found');
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const content = await fs.readFile(fullPath);
    const previewVersion = Array.isArray(req.query.t) ? (req.query.t[0] as string) : (req.query.t as string);

    let responseContent: string | Buffer;
    if (ext === '.html' || ext === '.htm') {
      const html = versionLivePreviewAssets(content.toString('utf-8'), previewVersion);
      responseContent = injectLatestPreTeXtLayoutFix(html);
    } else {
      responseContent = content;
    }

    res.removeHeader('X-Frame-Options');
    res.setHeader('Content-Type', getPreviewMimeType(ext));
    res.setHeader('Cache-Control', getPreviewCacheHeader(ext));
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.send(responseContent);
  });

  return router;
};

export default createPreviewRouter;
