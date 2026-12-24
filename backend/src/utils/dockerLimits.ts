/**
 * Resource limits for the Docker containers that build repositories.
 */

// Sandbox resource limits for containers that execute untrusted repository content.
// Without these flags the containers ran with unrestricted host resources, so a runaway build
// could exhaust the host's memory or fork bomb it. Kept as one value so every build execution
// stays in step.
//
// The old fixed "512m / 64 PIDs" was too small for a real PreTeXt book: a full HTML build of
// ILA-UE (hunterlehmann/ILA-UE, target master-web) peaked at about 1.1 GB across its processes
// and 86 threads on a 4-core machine, and Docker counts threads against --pids-limit. So the
// defaults are now 2 GB and 512 PIDs, and both can be set per deployment.
const DEFAULT_BUILD_MEMORY = '2048m';
const DEFAULT_BUILD_PIDS_LIMIT = 512;

export const resolveDockerResourceLimits = (env: Record<string, string | undefined> = process.env): string => {
  const memoryRaw = (env.PROOFDESK_BUILD_MEMORY || '').trim();
  // A Docker size such as 1536m or 2g. Anything else is ignored, so the value
  // never reaches the shell command as free text.
  const memory = /^[1-9][0-9]{0,6}[mg]$/i.test(memoryRaw) ? memoryRaw.toLowerCase() : DEFAULT_BUILD_MEMORY;
  const pidsRaw = (env.PROOFDESK_BUILD_PIDS_LIMIT || '').trim();
  const pids = /^[1-9][0-9]{1,4}$/.test(pidsRaw) ? Number(pidsRaw) : DEFAULT_BUILD_PIDS_LIMIT;
  return `--memory ${memory} --pids-limit ${pids}`;
};

