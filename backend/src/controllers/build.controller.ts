import { Request, Response } from 'express';
import { Octokit } from '@octokit/rest';
import fs from 'fs/promises';
import { createReadStream } from 'fs';
import path from 'path';
import buildExecutor from '../services/buildExecutor.js';
import { getWorkspaceSession, prepareWorkspace } from '../services/workspaceService.js';
import { createShareToken, getShareToken } from '../services/shareTokenStore.js';
import { listPreviewSnapshots, readPreviewSnapshotHtml } from '../services/previewHistoryService.js';
import { injectLatestPreTeXtLayoutFix } from '../services/previewTransformService.js';
import { auditBuiltOutput } from '../services/accessibilityAuditService.js';
import { buildBookIndex, findSection } from '../services/bookIndexService.js';
import { BuildScheduler } from '../services/buildScheduler.js';
import { buildFailurePayload } from '../utils/buildDiagnostics.js';
import { createRateLimiter } from '../utils/rateLimiter.js';
import { canAccessBuildSession } from '../middleware/auth.js';
import { getMonitoringContextFromRequest, recordMonitoringEvent } from '../services/monitoringService.js';

const buildInitRateAllowed = createRateLimiter({ windowMs: 10 * 60_000, maxRequests: 3 });

export const getSharedPreviewRoot = async (req: Request, res: Response): Promise<any> => {
  const entry = await getShareToken(req.params.token as string);
  if (!entry) return res.status(404).send('Share link not found or expired.');
  res.redirect(`/shared/${req.params.token}/${entry.entryFile}`);
};

export const getSharedPreviewFile = async (req: Request, res: Response): Promise<any> => {
  const entry = await getShareToken(req.params.token as string);
  if (!entry) return res.status(404).send('Share link not found or expired.');

  const filePath = req.params[0] || entry.entryFile;
  const outputBase = path.resolve(entry.outputPath);
  const fullPath   = path.resolve(outputBase, filePath);

  if (!fullPath.startsWith(outputBase + path.sep) && fullPath !== outputBase) {
    return res.status(403).send('Access denied');
  }

  try {
    const content = await fs.readFile(fullPath);
    const ext = path.extname(filePath).toLowerCase();
    const mime: Record<string, string> = {
      '.html': 'text/html; charset=utf-8',
      '.css':  'text/css',
      '.js':   'application/javascript',
      '.svg':  'image/svg+xml',
      '.png':  'image/png',
      '.jpg':  'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif':  'image/gif',
      '.woff': 'font/woff',
      '.woff2':'font/woff2',
      '.ttf':  'font/ttf',
      '.ico':  'image/x-icon',
    };
    const contentType = mime[ext] || 'application/octet-stream';

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', ['.html', '.htm'].includes(ext) ? 'no-store' : 'public, max-age=300');
    res.setHeader('X-Proofdesk-Shared', '1');

    if (['.html', '.htm'].includes(ext)) {
      const html = content.toString('utf-8');
      return res.send(injectLatestPreTeXtLayoutFix(html));
    }
    res.send(content);
  } catch {
    res.status(404).send('File not found');
  }
};

export const streamBuildLogs = (req: Request, res: Response): any => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  res.write(': connected\n\n');

  const unsub = buildExecutor.subscribeToLogs(sessionId, (event: any) => {
    if (event.type === 'line') {
      res.write(`data: ${JSON.stringify({ line: event.line, stream: event.stream })}\n\n`);
    } else if (event.type === 'done') {
      res.write(`event: done\ndata: ${JSON.stringify(event.result)}\n\n`);
      res.end();
    }
  });

  const pingTimer = setInterval(() => res.write(': ping\n\n'), 15000);

  req.on('close', () => {
    clearInterval(pingTimer);
    unsub();
  });
};

export const initBuild = async (req: Request, res: Response): Promise<any> => {
  const token = req.accessToken;
  const { owner, repo, preferSeed, defaultBranch, sessionId, xmlId } = req.body;

  // req.ip can be undefined on an unusual transport, and an empty key would
  // merge every such caller into one bucket. Falling back to a constant is
  // still a shared bucket, but a named one rather than an accidental collision
  // with the token-keyed entries.
  const rateLimitKey = token || req.ip || 'unknown-ip';
  if (!buildInitRateAllowed(rateLimitKey)) {
    return res.status(429).json({
      error: 'Build rate limit exceeded. Please wait a few minutes before starting another build.',
      retryAfter: 600,
    });
  }

  if (sessionId) {
    const existingSession = buildExecutor.getSession(sessionId);
    if (existingSession && !canAccessBuildSession(existingSession, req)) {
      return res.status(403).json({ error: 'Access denied' });
    }
    try {
      getWorkspaceSession(sessionId);
      const result = await buildExecutor.startBuild(sessionId, { xmlId: xmlId || null, traceParent: res.locals.traceParent });
      if (result === null) {
        return res.json({ sessionId, building: true });
      }
      return res.json({ ...result, sessionId });
    } catch (error: any) {
      return res.status(404).json({ error: error.message || 'Workspace session not found' });
    }
  }

  if (!owner || !repo) {
    return res.status(400).json({ error: 'owner and repo are required' });
  }

  const safeNameRe = /^[a-zA-Z0-9_.-]+$/;
  if (!safeNameRe.test(owner) || !safeNameRe.test(repo)) {
    return res.status(400).json({ error: 'Invalid owner or repository name' });
  }

  try {
    console.log(`Initializing build for ${owner}/${repo}`);
    const workspace = await prepareWorkspace(owner, repo, token, {
      preferSeed,
      defaultBranch: defaultBranch || 'main',
      creatorLogin: req.authSession?.user?.login || null,
    });
    const result = await buildExecutor.startBuild(workspace.sessionId, { xmlId: xmlId || null, traceParent: res.locals.traceParent });
    if (result === null) {
      return res.json({ sessionId: workspace.sessionId, building: true });
    }
    res.json({ ...result, sessionId: workspace.sessionId });
  } catch (error: any) {
    console.error('Build initialization error:', error);
    await recordMonitoringEvent({
      source: 'backend',
      level: 'error',
      category: 'build_init_failure',
      message: error.message || 'Build initialization failed.',
      ...getMonitoringContextFromRequest(req),
      metadata: {
        owner,
        repo,
        sessionId: sessionId || '',
        stack: process.env.NODE_ENV !== 'production' ? error.stack : '',
      },
    });
    res.status(500).json(
      buildFailurePayload(
        error.message,
        process.env.NODE_ENV !== 'production' ? error.stack : ''
      )
    );
  }
};

export const updateBuildFile = async (req: Request, res: Response): Promise<any> => {
  const { sessionId, filePath, content, sectionXmlId } = req.body;
  const updateSession = buildExecutor.getSession(sessionId);
  if (updateSession && !canAccessBuildSession(updateSession, req)) {
    return res.status(403).json({ error: 'Access denied' });
  }

  try {
    const xmlId = sectionXmlId && /^[a-zA-Z0-9_-]+$/.test(sectionXmlId) ? sectionXmlId : null;
    console.log(`Updating file ${filePath} and rebuilding${xmlId ? ` (section: ${xmlId})` : ''}`);
    buildScheduler.markStale(sessionId);
    const result = await buildExecutor.updateFile(sessionId, filePath, content, xmlId, res.locals.traceParent);
    res.json(result);
  } catch (error: any) {
    console.error('Build update error:', error);
    await recordMonitoringEvent({
      source: 'backend',
      level: 'error',
      category: 'build_update_failure',
      message: error.message || 'Build update failed.',
      ...getMonitoringContextFromRequest(req),
      metadata: {
        sessionId,
        filePath,
        stack: process.env.NODE_ENV !== 'production' ? error.stack : '',
      },
    });
    res.status(500).json(
      buildFailurePayload(
        error.message,
        process.env.NODE_ENV !== 'production' ? error.stack : ''
      )
    );
  }
};

export const serveArtifact = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  const artifactPath = req.params[0];

  try {
    console.log(`Serving artifact: ${artifactPath}`);
    const content = await buildExecutor.serveArtifact(sessionId, artifactPath);
    
    const ext = path.extname(artifactPath).toLowerCase();
    const contentTypes: Record<string, string> = {
      '.html': 'text/html',
      '.pdf': 'application/pdf',
      '.js': 'application/javascript',
      '.css': 'text/css',
      '.json': 'application/json',
      '.txt': 'text/plain',
      '.xml': 'application/xml',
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
      '.map': 'application/json',
    };
    
    res.set('Content-Type', contentTypes[ext] || 'application/octet-stream');
    res.send(content);
  } catch (error) {
    console.error('Artifact serve error:', error);
    res.status(404).json({ error: 'Artifact not found' });
  }
};

export const exportZip = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;

  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="proofdesk-output-${sessionId.slice(0, 8)}.zip"`);

  try {
    await buildExecutor.exportZip(sessionId, res);
  } catch (error: any) {
    console.error('Export error:', error.message);
    if (!res.headersSent) {
      res.status(404).json({ error: error.message });
    }
  }
};

export const startPdfBuild = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  try {
    buildExecutor.buildPdf(sessionId).catch(() => {});
    res.json({ pdfBuilding: true });
  } catch (error: any) {
    res.status(404).json({ error: error.message });
  }
};

export const getPdfBuildStatus = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const session = buildExecutor.getSession(sessionId);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  if (buildExecutor.hasPdfBuild(sessionId)) {
    return res.json({ status: 'building' });
  }

  if (session.pdfReady) {
    return res.json({ status: 'ready' });
  }

  res.json({ status: 'idle' });
};

export const downloadPdf = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const session = buildExecutor.getSession(sessionId);
  if (!session || !session.pdfReady) {
    return res.status(503).json({ error: 'PDF not ready — start a PDF build first' });
  }

  const pdfPath = path.join(session.outputPath, 'textbook.pdf');
  try {
    await fs.access(pdfPath);
  } catch {
    return res.status(404).json({ error: 'PDF file not found' });
  }

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="proofdesk-${sessionId.slice(0, 8)}.pdf"`);
  createReadStream(pdfPath).pipe(res);
};

export const getPreviewHistory = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  try {
    const snapshots = await listPreviewSnapshots(sessionId);
    res.json({ snapshots });
  } catch (error: any) {
    console.error('Preview history error:', error.message);
    res.status(500).json({ error: 'Failed to load preview history' });
  }
};

export const getPreviewHistorySnapshot = async (req: Request, res: Response): Promise<any> => {
  const { sessionId, snapshotId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }
  if (!/^[0-9a-f]{12}$/.test(snapshotId)) {
    return res.status(400).json({ error: 'Invalid snapshot ID' });
  }

  try {
    const session = buildExecutor.getSession(sessionId);
    const entryFile = String(req.query.entryFile || 'overview.html');
    const baseHref = `/preview/${sessionId}/${path.dirname(entryFile) === '.' ? '' : `${path.dirname(entryFile)}/`}`;
    let html = await readPreviewSnapshotHtml(sessionId, snapshotId);

    if (!/<base\s/i.test(html)) {
      html = html.replace(/<head([^>]*)>/i, `<head$1><base href="${baseHref}">`);
    }

    if (session?.previewPath) {
      html = injectLatestPreTeXtLayoutFix(html);
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(html);
  } catch (error: any) {
    console.error('Preview snapshot error:', error.message);
    res.status(404).json({ error: 'Snapshot not found' });
  }
};

export const shareBuild = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;

  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const session = buildExecutor.getSession(sessionId);
  if (!session) {
    return res.status(404).json({ error: 'Build session not found — run a build first' });
  }

  try {
    const token = await createShareToken({
      sessionId,
      outputPath: session.outputPath,
      repoPath:   session.repoPath,
      entryFile:  req.body?.entryFile || 'overview.html',
    });

    const frontendUrl = process.env.FRONTEND_URL || `http://localhost:${process.env.PORT || 4000}`;
    const shareUrl    = `${frontendUrl}/shared/${token}`;
    res.json({ token, url: shareUrl, expiresInDays: 7 });
  } catch (error: any) {
    console.error('Share token error:', error.message);
    res.status(500).json({ error: 'Failed to create share link' });
  }
};

/**
 * Accessibility audit of the session's built book.
 *
 * pretext-tools validates the source; this looks at the compiled pages, where
 * WCAG failures actually appear (generated navigation, figure alt text, table
 * headers, mathematics baked into images). Each finding carries the source
 * file and line of the section it came from, so the editor can open it.
 */
export const getAccessibilityReport = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const session = buildExecutor.getSession(sessionId);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  if (!session.outputPath) {
    return res.status(409).json({ error: 'Build the book before checking accessibility — there is no compiled output yet.' });
  }

  try {
    const report = await auditBuiltOutput({
      outputPath: session.outputPath,
      repoPath: session.repoPath,
    });
    res.json({ ...report, sessionId });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

/** Runs a build to completion, whether it finishes at once or streams in the background. */
const runBuildToCompletion = async (sessionId: string, xmlId: string | null): Promise<boolean> => {
  const immediate = await buildExecutor.startBuild(sessionId, { xmlId });
  if (immediate) return immediate.success !== false;
  const pending = buildExecutor.buildPromises.get(sessionId);
  const result = pending ? await pending : null;
  return Boolean(result?.success);
};

/**
 * Builds what the author is looking at first, then the rest of the book. See
 * buildScheduler.ts for why the two cannot run side by side.
 */
export const buildScheduler = new BuildScheduler({
  runSection: (sessionId, xmlId) => runBuildToCompletion(sessionId, xmlId),
  runBook: (sessionId) => runBuildToCompletion(sessionId, null),
  cancel: async (sessionId) => {
    await buildExecutor.cancelBuild(sessionId);
  },
});

/**
 * The book's structure, read without building anything, with each section's
 * build state. The editor uses it for the section list and to show which pages
 * are current.
 */
export const getBookIndex = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }
  const session = buildExecutor.getSession(sessionId);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  try {
    const index = await buildBookIndex(session.repoPath);
    const status = buildScheduler.status(sessionId);
    const fresh = new Set(status.freshSections);
    const sections = index.sections.map((section) => ({
      id: section.id,
      kind: section.kind,
      number: section.number,
      title: section.title,
      file: section.file,
      line: section.line,
      parentId: section.parentId,
      state:
        status.phase === 'section' && status.xmlId === section.id
          ? 'building'
          : status.bookFresh || (section.id && fresh.has(section.id))
            ? 'fresh'
            : 'stale',
    }));
    res.json({
      root: index.root,
      sections,
      duplicateIds: index.duplicateIds,
      unresolvedRefs: index.unresolvedRefs,
      build: { phase: status.phase, bookFresh: status.bookFresh },
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * The author moved to another section. Starts building it, then the whole book,
 * in the background; the answer is immediate and the editor follows progress
 * through the usual build log stream.
 */
export const focusSection = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }
  const session = buildExecutor.getSession(sessionId);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  const xmlId = typeof req.body?.xmlId === 'string' ? req.body.xmlId : null;
  if (xmlId !== null && !/^[a-zA-Z0-9_-]+$/.test(xmlId)) {
    return res.status(400).json({ error: 'Invalid section id' });
  }

  try {
    // Only a section that exists in the book is built: the id is not passed to
    // the build container unchecked.
    if (xmlId !== null) {
      const index = await buildBookIndex(session.repoPath);
      if (!findSection(index, xmlId)) {
        return res.status(404).json({ error: `No section with xml:id "${xmlId}"` });
      }
    }
    void buildScheduler.focus(sessionId, xmlId).catch((error: any) => {
      console.error(`Focus build failed for ${sessionId}:`, error.message);
    });
    res.status(202).json(buildScheduler.status(sessionId));
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Stops a running build at the author's request. Without this the log panel
 * could only be closed, and a mistaken or doomed build held the workspace's
 * container until it finished or timed out.
 */
export const cancelBuild = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.params as any;
  if (!/^[0-9a-f]{16}$/.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID' });
  }

  const session = buildExecutor.getSession(sessionId);
  if (!session) return res.status(404).json({ error: 'Session not found' });

  try {
    const result = await buildExecutor.cancelBuild(sessionId);
    res.json(result);
  } catch (error: any) {
    res.status(500).json({ error: error.message });
  }
};

export const cleanupBuild = async (req: Request, res: Response): Promise<any> => {
  const { sessionId } = req.body;
  const cleanupSession = buildExecutor.getSession(sessionId);
  if (cleanupSession && !canAccessBuildSession(cleanupSession, req)) {
    return res.status(403).json({ error: 'Access denied' });
  }

  try {
    await buildExecutor.cleanup(sessionId);
    res.json({ success: true });
  } catch (error: any) {
    console.error('Cleanup error:', error);
    res.status(500).json({ error: error.message });
  }
};

export const prewarmBuild = async (req: Request, res: Response): Promise<any> => {
  const { owner, repo } = req.body;
  const safeNameRe = /^[a-zA-Z0-9_.-]+$/;
  if (!owner || !repo || !safeNameRe.test(owner) || !safeNameRe.test(repo)) {
    return res.status(400).json({ error: 'owner and repo are required and must be valid GitHub names' });
  }

  const token = req.headers.authorization?.split(' ')[1] || null;
  if (!token) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  try {
    const octokit = new Octokit({ auth: token });
    await octokit.repos.get({ owner, repo });
  } catch (err: any) {
    return res.status(err.status === 404 ? 404 : 403).json({ error: 'Repository not found or access denied' });
  }

  res.json({ status: 'prewarm started', owner, repo });

  buildExecutor.prewarm(owner, repo, token as any).catch((err: any) => {
    console.error(`Prewarm failed for ${owner}/${repo}:`, err.message);
  });
};

export const getBuildCacheStatus = (req: Request, res: Response): any => {
  const entries = [];
  for (const [repoKey, entry] of buildExecutor.getBuildCacheEntries()) {
    entries.push({
      repo:        repoKey,
      commitHash:  entry.commitHash?.slice(0, 7),
      builtAt:     new Date(entry.builtAt).toISOString(),
      outputPath:  entry.outputPath,
    });
  }
  res.json({ cached: entries.length, entries });
};

export const legacyCompileFile = async (req: Request, res: Response): Promise<any> => {
  const { filename, content } = req.body;

  try {
    console.log(`Compiling file: ${filename}`);
    
    let preview = content;
    const ext = filename?.split('.').pop()?.toLowerCase();
    
    switch (ext) {
      case 'html':
        preview = content;
        break;
      
      case 'js':
      case 'jsx':
        preview = `
          <!DOCTYPE html>
          <html>
          <head>
            <title>JavaScript Preview</title>
          </head>
          <body>
            <div id="root"></div>
            <script>${content}</script>
          </body>
          </html>
        `;
        break;
      
      case 'css':
        preview = `
          <!DOCTYPE html>
          <html>
          <head>
            <title>CSS Preview</title>
            <style>${content}</style>
          </head>
          <body>
            <h1>CSS Preview</h1>
            <p>Your styles have been applied to this page.</p>
            <div class="test">Test div with class="test"</div>
            <button>Button</button>
            <input type="text" placeholder="Input field">
          </body>
          </html>
        `;
        break;
        
      default:
        preview = `<pre>${content}</pre>`;
    }

    res.json({
      success: true,
      output: content,
      preview: preview
    });
  } catch (error: any) {
    console.error('Legacy compilation error:', error.message);
    res.status(500).json({ 
      success: false,
      error: 'Compilation failed',
      message: error.message
    });
  }
};
