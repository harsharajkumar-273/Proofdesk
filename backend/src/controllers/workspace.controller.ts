import { Request, Response } from 'express';
import buildExecutor from '../services/buildExecutor.js';
import { InvalidRepoIdentifierError, assertValidRepoIdentifier } from '../utils/repoIdentifier.js';
import { resolveDemoRepo } from '../utils/demoRepo.js';
import {
  prepareWorkspace,
  getWorkspaceTree,
  getWorkspaceFileContent,
  updateWorkspaceFileContent,
  getWorkspaceReviewMarkers,
  saveWorkspaceReviewMarkers,
  searchWorkspaceFiles,
  getWorkspaceSession,
} from '../services/workspaceService.js';
import {
  ensureWorkspaceGitReady,
  getWorkspaceGitStatus,
  getWorkspaceDiff,
  stageWorkspaceFile,
  unstageWorkspaceFile,
  stageAllWorkspaceFiles,
  unstageAllWorkspaceFiles,
  commitWorkspaceChanges,
  saveWorkspaceDraft,
  pullWorkspaceBranch,
  pushWorkspaceBranch,
  switchWorkspaceBranch,
  createWorkspacePullRequest,
  getWorkspaceCommitHistory,
  getWorkspaceFileDiffAtCommit,
  rollbackWorkspaceFileToCommit,
} from '../services/gitWorkspaceService.js';

export const getDemoWorkspace = async (req: Request, res: Response): Promise<any> => {
  const notReady = () =>
    res.status(503).json({ error: 'Demo build not ready yet — try again in a few minutes.', building: true });

  // PROOFDESK_DEMO_REPO is operator-supplied and the result
  // is echoed back on this route, which carries no authentication — so
  // anything that is not a plain owner/repo pair is refused rather than
  // reflected (resolveDemoRepo returns null for it).
  //
  // The rejected value is deliberately not logged. If it contains a credential,
  // writing it to the log would move the problem rather than fix it.
  const demoRepo = resolveDemoRepo();
  if (!demoRepo) {
    console.error(
      '[Demo] PROOFDESK_DEMO_REPO does not name a valid owner/repo pair; refusing to serve demo metadata'
    );
    return notReady();
  }
  const { owner, repo } = demoRepo;

  // Hand out only a session that can actually be served. The build cache keeps
  // the id of whichever session first built the book; after a restart, or when a
  // later prewarm opened a fresh session over the cached output, that id may
  // name nothing, and the demo page would load an empty preview.
  const cached = buildExecutor.getBuildCacheEntry(`${owner}/${repo}`);
  if (!cached) return notReady();

  const sessionId =
    buildExecutor.getDemoSessionId() ??
    (buildExecutor.getSession(cached.sessionId) ? cached.sessionId : null);
  if (!sessionId) return notReady();

  // The operator chose this repository as the demo, so its build is the public
  // demo; no request input decides what becomes public here.
  buildExecutor.markAsDemoSession(sessionId);

  // A modern PreTeXt build starts at index.html, the legacy ILA build at
  // overview.html. Tell the page which one to open instead of letting it guess.
  const session = buildExecutor.getSession(sessionId);
  const entryFile = (session?.outputPath && (await buildExecutor.findEntry(session.outputPath))) || 'index.html';

  res.json({ sessionId, owner, repo, entryFile });
};

export const initWorkspace = async (req: Request, res: Response): Promise<any> => {
  const token = req.accessToken!;
  const { owner, repo, defaultBranch, preferSeed } = req.body || {};

  if (!owner || !repo) {
    return res.status(400).json({ error: 'owner and repo are required' });
  }

  // build.controller.ts already screens these before its own call to prepareWorkspace; this route
  // did not, which left a path from request body to `git` with nothing in between (issue #100).
  // Rejected here rather than deeper down so the caller gets a 400 describing the input instead of
  // a 500 describing a subprocess.
  try {
    assertValidRepoIdentifier(owner, repo);
  } catch (error: any) {
    if (error instanceof InvalidRepoIdentifierError) {
      return res.status(400).json({ error: error.message });
    }
    throw error;
  }

  try {
    const workspace = await prepareWorkspace(owner, repo, token, {
      preferSeed: Boolean(preferSeed),
      defaultBranch: defaultBranch || 'main',
      creatorLogin: req.authSession?.user?.login || null,
    });
    await ensureWorkspaceGitReady(workspace.sessionId);
    const tree = await getWorkspaceTree(workspace.sessionId);
    res.json({
      ...workspace,
      tree,
    });
  } catch (error: any) {
    console.error('Workspace initialization error:', error.message);
    res.status(500).json({ error: error.message || 'Failed to prepare workspace' });
  }
};

export const getWorkspaceMeta = async (req: Request<any>, res: Response): Promise<any> => {
  const { sessionId } = req.params;
  const session = buildExecutor.getSession(sessionId);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  res.json({ repo: `${session.owner}/${session.repo}`, owner: session.owner });
};

export const getWorkspaceFileTree = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const tree = await getWorkspaceTree(req.params.sessionId, String(req.query.path || ''));
    res.json(tree);
  } catch (error: any) {
    console.error('Workspace tree error:', error.message);
    res.status(error.message === 'Workspace session not found' ? 404 : 400).json({ error: error.message });
  }
};

export const getWorkspaceFile = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const file = await getWorkspaceFileContent(req.params.sessionId, req.params[0]);
    res.json(file);
  } catch (error: any) {
    console.error('Workspace file read error:', error.message);
    res.status(error.message === 'Workspace session not found' ? 404 : 400).json({ error: error.message });
  }
};

export const updateWorkspaceFile = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const result = await updateWorkspaceFileContent(
      req.params.sessionId,
      req.params[0],
      req.body?.content || ''
    );
    res.json(result);
  } catch (error: any) {
    console.error('Workspace file write error:', error.message);
    res.status(error.message === 'Workspace session not found' ? 404 : 400).json({ error: error.message });
  }
};

export const getReviewMarkers = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const markers = await getWorkspaceReviewMarkers(req.params.sessionId);
    res.json(markers);
  } catch (error: any) {
    console.error('Review markers read error:', error.message);
    res.status(error.message === 'Workspace session not found' ? 404 : 400).json({ error: error.message });
  }
};

export const saveReviewMarkers = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    await saveWorkspaceReviewMarkers(req.params.sessionId, req.body ?? {});
    res.json({ success: true });
  } catch (error: any) {
    console.error('Review markers write error:', error.message);
    res.status(error.message === 'Workspace session not found' ? 404 : 400).json({ error: error.message });
  }
};

export const searchWorkspace = async (req: Request<any>, res: Response): Promise<any> => {
  const query = String(req.query.q || '').trim();
  if (query.length < 2) {
    return res.json({ results: [] });
  }
  try {
    const results = await searchWorkspaceFiles(req.params.sessionId, query);
    res.json({ results });
  } catch (error: any) {
    console.error('Workspace search error:', error.message);
    res.status(error.message === 'Workspace session not found' ? 404 : 400).json({ error: error.message });
  }
};

// ── Git Operations ──

export const getGitStatus = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const status = await getWorkspaceGitStatus(req.params.sessionId);
    res.json(status);
  } catch (error: any) {
    console.error('Workspace git status error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const getGitDiff = async (req: Request<any>, res: Response): Promise<any> => {
  const filePath = String(req.query.path || '').trim();
  if (!filePath) {
    return res.status(400).json({ error: 'path is required' });
  }

  try {
    const diff = await getWorkspaceDiff(req.params.sessionId, filePath);
    res.json(diff);
  } catch (error: any) {
    console.error('Workspace git diff error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const stageFile = async (req: Request<any>, res: Response): Promise<any> => {
  const filePath = String(req.body?.path || '').trim();
  if (!filePath) {
    return res.status(400).json({ error: 'path is required' });
  }

  try {
    const status = await stageWorkspaceFile(req.params.sessionId, filePath);
    res.json(status);
  } catch (error: any) {
    console.error('Workspace git stage error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const unstageFile = async (req: Request<any>, res: Response): Promise<any> => {
  const filePath = String(req.body?.path || '').trim();
  if (!filePath) {
    return res.status(400).json({ error: 'path is required' });
  }

  try {
    const status = await unstageWorkspaceFile(req.params.sessionId, filePath);
    res.json(status);
  } catch (error: any) {
    console.error('Workspace git unstage error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const stageAll = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const status = await stageAllWorkspaceFiles(req.params.sessionId);
    res.json(status);
  } catch (error: any) {
    console.error('Workspace git stage-all error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const unstageAll = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const status = await unstageAllWorkspaceFiles(req.params.sessionId);
    res.json(status);
  } catch (error: any) {
    console.error('Workspace git unstage-all error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const commitChanges = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const result = await commitWorkspaceChanges(req.params.sessionId, req.body?.message || '');
    res.json(result);
  } catch (error: any) {
    console.error('Workspace git commit error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const saveDraft = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    // Prefer the authenticated session's login; fall back to the body only
    // when there is no session user, so a client cannot write to another
    // author's draft branch just by asking.
    const username = req.authSession?.user?.login || req.body?.username;
    if (!username) {
      return res.status(400).json({ error: 'Unable to determine username for draft branch' });
    }
    const result = await saveWorkspaceDraft(req.params.sessionId, username);
    res.json(result);
  } catch (error: any) {
    console.error('Workspace draft save error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const pullChanges = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const result = await pullWorkspaceBranch(req.params.sessionId, req.accessToken!);
    res.json(result);
  } catch (error: any) {
    console.error('Workspace git pull error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const pushChanges = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const result = await pushWorkspaceBranch(req.params.sessionId, req.accessToken!);
    res.json(result);
  } catch (error: any) {
    console.error('Workspace git push error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const switchBranch = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const status = await switchWorkspaceBranch(req.params.sessionId, req.body?.branchName || '', req.accessToken!);
    res.json(status);
  } catch (error: any) {
    console.error('Workspace git branch switch error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const createPullRequest = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const result = await createWorkspacePullRequest(req.params.sessionId, req.body || {}, req.accessToken!);
    res.json(result);
  } catch (error: any) {
    console.error('Workspace PR error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const getGitCommits = async (req: Request<any>, res: Response): Promise<any> => {
  try {
    const commits = await getWorkspaceCommitHistory(req.params.sessionId);
    res.json({ success: true, commits });
  } catch (error: any) {
    console.error('Workspace git commits error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const getGitCommitFileDiff = async (req: Request<any>, res: Response): Promise<any> => {
  const { commitSha } = req.params;
  const filePath = String(req.query.path || '').trim();
  if (!filePath) {
    return res.status(400).json({ error: 'path is required' });
  }

  try {
    const diff = await getWorkspaceFileDiffAtCommit(req.params.sessionId, commitSha, filePath);
    res.json({ success: true, ...diff });
  } catch (error: any) {
    console.error('Workspace git commit file diff error:', error.message);
    res.status(400).json({ error: error.message });
  }
};

export const rollbackFileToCommit = async (req: Request<any>, res: Response): Promise<any> => {
  const { commitSha } = req.params;
  const filePath = String(req.body?.path || '').trim();
  if (!filePath) {
    return res.status(400).json({ error: 'path is required' });
  }

  try {
    const status = await rollbackWorkspaceFileToCommit(req.params.sessionId, commitSha, filePath);
    res.json({ success: true, status });
  } catch (error: any) {
    console.error('Workspace rollback error:', error.message);
    res.status(400).json({ error: error.message });
  }
};
