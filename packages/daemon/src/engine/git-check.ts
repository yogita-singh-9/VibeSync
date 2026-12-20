import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type GitVerifyResult =
  | { ok: true; remoteSha: string }
  | { ok: false; code: "BRANCH_NOT_PUSHED" | "SHA_MISMATCH"; msg: string };

/**
 * Verifies via `git ls-remote` that the specified branch is pushed to `origin`
 * and its HEAD commit SHA matches the reported SHA prefix.
 * Uses `execFile` with explicit argv to prevent shell injection.
 */
export async function verifyRemoteBranchSha(params: {
  repoPath: string;
  branch: string;
  expectedSha: string;
  remote?: string;
}): Promise<GitVerifyResult> {
  const remote = params.remote ?? "origin";
  // Allow explicit skip only in unit tests / offline mock environments
  if (process.env.AGENTROOM_SKIP_GIT_VERIFY === "1") {
    return { ok: true, remoteSha: params.expectedSha };
  }
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-remote", "--heads", remote, params.branch],
      { cwd: params.repoPath, timeout: 10000 }
    );
    const line = stdout.trim().split(/\r?\n/).find(Boolean);
    if (!line) {
      return {
        ok: false,
        code: "BRANCH_NOT_PUSHED",
        msg: `Branch ${params.branch} not found on ${remote}. Push before READY_FOR_QA.`,
      };
    }
    const remoteSha = line.split(/\s+/)[0] ?? "";
    const exp = params.expectedSha.toLowerCase();
    if (!remoteSha.toLowerCase().startsWith(exp) && !exp.startsWith(remoteSha.toLowerCase())) {
      return {
        ok: false,
        code: "SHA_MISMATCH",
        msg: `Remote ${params.branch} is at ${remoteSha.slice(0, 7)}, expected ${exp.slice(0, 7)}.`,
      };
    }
    return { ok: true, remoteSha };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "git ls-remote failed";
    return {
      ok: false,
      code: "BRANCH_NOT_PUSHED",
      msg: `Failed to verify ${params.branch}: ${msg.slice(0, 120)}`,
    };
  }
}
