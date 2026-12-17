import { Router } from 'express';
import { requireAccessToken, checkWorkspaceOwner } from '../middleware/auth.js';
import {
  explainBuildErrorHandler,
  explanationFeedbackHandler,
  requireExplainerConfigured,
} from '../controllers/aiAssist.controller.js';
import {
  getSharedPreviewRoot,
  getSharedPreviewFile,
  streamBuildLogs,
  initBuild,
  updateBuildFile,
  serveArtifact,
  exportZip,
  startPdfBuild,
  getPdfBuildStatus,
  downloadPdf,
  getPreviewHistory,
  getPreviewHistorySnapshot,
  shareBuild,
  cleanupBuild,
  cancelBuild,
  getBookIndex,
  focusSection,
  getAccessibilityReport,
  prewarmBuild,
  getBuildCacheStatus,
  legacyCompileFile,
} from '../controllers/build.controller.js';

export default function createBuildRouter(): Router {
  const router = Router();

  // Public shared preview routes (no auth)
  router.get('/shared/:token', getSharedPreviewRoot);
  router.get('/shared/:token/*', getSharedPreviewFile);

  // Build logs streaming
  router.get('/build/logs/:sessionId', requireAccessToken, checkWorkspaceOwner, streamBuildLogs);

  // Build initialization and updates
  router.post('/build/init', requireAccessToken, initBuild);
  router.post('/build/update', requireAccessToken, updateBuildFile);

  // Artifact serving, exporting zip, PDF building
  router.get('/build/artifact/:sessionId/*', requireAccessToken, checkWorkspaceOwner, serveArtifact);
  router.get('/build/export/:sessionId', requireAccessToken, checkWorkspaceOwner, exportZip);
  router.post('/build/pdf/:sessionId', requireAccessToken, checkWorkspaceOwner, startPdfBuild);
  router.get('/build/pdf-status/:sessionId', requireAccessToken, checkWorkspaceOwner, getPdfBuildStatus);
  router.get('/build/pdf-download/:sessionId', requireAccessToken, checkWorkspaceOwner, downloadPdf);

  // Preview history snapshots
  router.get('/build/preview-history/:sessionId', requireAccessToken, checkWorkspaceOwner, getPreviewHistory);
  router.get('/build/preview-history/:sessionId/:snapshotId', requireAccessToken, checkWorkspaceOwner, getPreviewHistorySnapshot);

  // Sharing, cleanup, prewarming, caching
  router.post('/build/share/:sessionId', requireAccessToken, checkWorkspaceOwner, shareBuild);
  router.post('/build/cleanup', requireAccessToken, cleanupBuild);
  router.get('/build/index/:sessionId', requireAccessToken, checkWorkspaceOwner, getBookIndex);
  router.post('/build/focus/:sessionId', requireAccessToken, checkWorkspaceOwner, focusSection);
  router.post('/build/cancel/:sessionId', requireAccessToken, checkWorkspaceOwner, cancelBuild);
  // The built book, checked against WCAG 2.1 AA and traced back to source lines.
  router.get('/build/a11y/:sessionId', requireAccessToken, checkWorkspaceOwner, getAccessibilityReport);
  router.post('/build/prewarm', requireAccessToken, prewarmBuild);
  router.get('/build/cache-status', requireAccessToken, getBuildCacheStatus);

  // AI: plain-English explanation of the session's last failed build (opt-in via ANTHROPIC_API_KEY)
  router.post(
    '/build/explain-error/:sessionId',
    requireAccessToken,
    requireExplainerConfigured,
    checkWorkspaceOwner,
    explainBuildErrorHandler,
  );
  router.post(
    '/build/explain-error/:sessionId/feedback',
    requireAccessToken,
    requireExplainerConfigured,
    checkWorkspaceOwner,
    explanationFeedbackHandler,
  );

  // Legacy compile route
  router.post('/compile', requireAccessToken, legacyCompileFile);

  return router;
}
