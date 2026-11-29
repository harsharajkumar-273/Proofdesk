// The browser app is not compiled against Node's types (they would change what
// setTimeout returns everywhere). One test runs the system Python through
// spawnSync, so only that function is declared, and only for it.
declare module 'node:child_process' {
  export function spawnSync(
    command: string,
    args?: readonly string[],
    options?: { input?: string; encoding?: 'utf8' },
  ): { status: number | null; stdout: string; stderr: string };
}
