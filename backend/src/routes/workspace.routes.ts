import { Router } from 'express';
import { requireAccessToken, checkWorkspaceOwner } from '../middleware/auth.js';
import {
  getDemoWorkspace,
  initWorkspace,
  getWorkspaceMeta,
  getWorkspaceFileTree,
  getWorkspaceFile,
  updateWorkspaceFile,
  getReviewMarkers,
  saveReviewMarkers,
  searchWorkspace,
  getGitStatus,
  getGitDiff,
  stageFile,
  unstageFile,
  stageAll,
  unstageAll,
  commitChanges,
  saveDraft,
  pullChanges,
  pushChanges,
  switchBranch,
  createPullRequest,
  getGitCommits,
  getGitCommitFileDiff,
  rollbackFileToCommit,
} from '../controllers/workspace.controller.js';

export default function createWorkspaceRouter(): Router {
  const router = Router();

  // Public demo metadata. It lives under /api so that /demo itself stays the
  // React demo page: nginx used to send every path starting with /demo to the
  // backend, so visitors got this JSON instead of the page.
  router.get('/api/demo', getDemoWorkspace);

  // Workspace initialization
  router.post('/workspace/init', requireAccessToken, initWorkspace);

  // Session metadata
  //
  // requireAccessToken only, deliberately. The endpoint returns the repository
  // owner and name for any session ID that resolves, so leaving it open let an
  // unauthenticated caller probe 16-hex IDs and read private repository names.
  //
  // checkWorkspaceOwner is not applied: it answers 403 unless the caller is
  // session.creatorLogin, and the sole consumer is ReviewPage, which reads this
  // only to show a repository name in its header. Restricting to the creator
  // would deny review to everyone the share flow exists to serve. The residual
  // exposure is a repository name to an authenticated caller who already holds
  // the session ID.
  router.get('/workspace/:sessionId/meta', requireAccessToken, getWorkspaceMeta);

  // File tree and file management
  router.get('/workspace/:sessionId/tree', requireAccessToken, checkWorkspaceOwner, getWorkspaceFileTree);
  router.get('/workspace/:sessionId/contents/*', requireAccessToken, checkWorkspaceOwner, getWorkspaceFile);
  router.put('/workspace/:sessionId/contents/*', requireAccessToken, checkWorkspaceOwner, updateWorkspaceFile);

  // Review markers
  router.get('/workspace/:sessionId/review-markers', requireAccessToken, checkWorkspaceOwner, getReviewMarkers);
  router.put('/workspace/:sessionId/review-markers', requireAccessToken, checkWorkspaceOwner, saveReviewMarkers);

  // Workspace search
  router.get('/workspace/:sessionId/search', requireAccessToken, checkWorkspaceOwner, searchWorkspace);

  // Git operations
  router.get('/workspace/:sessionId/git/status', requireAccessToken, checkWorkspaceOwner, getGitStatus);
  router.get('/workspace/:sessionId/git/diff', requireAccessToken, checkWorkspaceOwner, getGitDiff);
  router.post('/workspace/:sessionId/git/stage', requireAccessToken, checkWorkspaceOwner, stageFile);
  router.post('/workspace/:sessionId/git/unstage', requireAccessToken, checkWorkspaceOwner, unstageFile);
  router.post('/workspace/:sessionId/git/stage-all', requireAccessToken, checkWorkspaceOwner, stageAll);
  router.post('/workspace/:sessionId/git/unstage-all', requireAccessToken, checkWorkspaceOwner, unstageAll);
  router.post('/workspace/:sessionId/git/commit', requireAccessToken, checkWorkspaceOwner, commitChanges);
  router.post('/workspace/:sessionId/git/draft', requireAccessToken, checkWorkspaceOwner, saveDraft);
  router.post('/workspace/:sessionId/git/pull', requireAccessToken, checkWorkspaceOwner, pullChanges);
  router.post('/workspace/:sessionId/git/push', requireAccessToken, checkWorkspaceOwner, pushChanges);
  router.post('/workspace/:sessionId/git/branch', requireAccessToken, checkWorkspaceOwner, switchBranch);
  router.post('/workspace/:sessionId/git/pull-request', requireAccessToken, checkWorkspaceOwner, createPullRequest);
  router.get('/workspace/:sessionId/git/commits', requireAccessToken, checkWorkspaceOwner, getGitCommits);
  router.get('/workspace/:sessionId/git/commits/:commitSha/diff', requireAccessToken, checkWorkspaceOwner, getGitCommitFileDiff);
  router.post('/workspace/:sessionId/git/commits/:commitSha/rollback', requireAccessToken, checkWorkspaceOwner, rollbackFileToCommit);

  return router;
}
