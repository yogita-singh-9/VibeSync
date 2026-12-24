import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const DEFAULT_SYNC_BRANCH = "agent-room-artifacts";

function isSubPath(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function listFilesRelative(baseDir: string, currentDir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      listFilesRelative(baseDir, full, out);
    } else if (entry.isFile()) {
      out.push(path.relative(baseDir, full).replace(/\\/g, "/"));
    }
  }
  return out;
}

function copyEntry(src: string, dst: string): void {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyEntry(path.join(src, entry), path.join(dst, entry));
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

async function resolveRemoteUrl(repoPath: string, syncRepoUrl?: string | null): Promise<string> {
  if (syncRepoUrl && syncRepoUrl.trim()) {
    return syncRepoUrl.trim();
  }
  const { stdout } = await execFileAsync("git", ["remote", "get-url", "origin"], {
    cwd: repoPath,
    timeout: 10000,
  });
  const url = stdout.trim();
  if (!url) throw new Error("No origin remote configured and no syncRepoUrl provided.");
  return url;
}

async function gitRun(args: string[], cwd: string, timeout = 30000): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd, timeout });
  return stdout.trim();
}

export interface PushArtifactParams {
  repoPath: string;
  syncRepoUrl?: string | null;
  branch?: string;
  botHandle: string;
  topic: string;
  sourcePaths: string[];
  summary?: string;
}

export interface PushArtifactResult {
  repo: string;
  branch: string;
  path: string;
  sha: string;
  files: string[];
}

/**
 * Pushes multi-file bundles into `artifacts/<botHandle>/<topic>/` on either
 * a dedicated Room Sync Repo or an isolated `agent-room-artifacts` orphan branch.
 * Operates inside a temporary directory so the caller's working tree is never modified.
 */
export async function pushArtifactsToSyncRepo(params: PushArtifactParams): Promise<PushArtifactResult> {
  const resolvedRepo = path.resolve(params.repoPath);
  const remoteUrl = await resolveRemoteUrl(resolvedRepo, params.syncRepoUrl);
  const branch = (params.branch?.trim() || DEFAULT_SYNC_BRANCH).replace(/[^a-zA-Z0-9._/-]/g, "-");
  const safeHandle = params.botHandle.replace(/[^a-z0-9._-]/gi, "-");
  const relTarget = `artifacts/${safeHandle}/${params.topic}`;

  // Validate source paths strictly stay inside repoPath
  const sources: Array<{ rel: string; abs: string }> = [];
  for (const raw of params.sourcePaths) {
    const clean = raw.replace(/\\/g, "/").replace(/^\.\//, "");
    const abs = path.resolve(resolvedRepo, clean);
    if (!isSubPath(resolvedRepo, abs) && abs !== resolvedRepo) {
      throw new Error(`Path escapes repository root: ${raw}`);
    }
    if (!fs.existsSync(abs)) {
      throw new Error(`Artifact source path not found: ${raw}`);
    }
    sources.push({ rel: clean, abs });
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentroom-art-push-"));
  try {
    await gitRun(["init"], tmpDir);
    await gitRun(["remote", "add", "origin", remoteUrl], tmpDir);
    await gitRun(["config", "user.name", params.botHandle], tmpDir);
    await gitRun(["config", "user.email", `${params.botHandle}@agentroom.local`], tmpDir);

    // Check if remote sync branch already exists
    let branchExists = false;
    try {
      const ls = await gitRun(["ls-remote", "--heads", "origin", branch], tmpDir, 15000);
      branchExists = Boolean(ls);
    } catch {
      branchExists = false;
    }

    if (branchExists) {
      await gitRun(["fetch", "--depth=1", "origin", branch], tmpDir, 30000);
      await gitRun(["checkout", "-B", branch, "FETCH_HEAD"], tmpDir);
    } else {
      await gitRun(["checkout", "--orphan", branch], tmpDir);
    }

    const targetDir = path.join(tmpDir, relTarget);
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.mkdirSync(targetDir, { recursive: true });

    for (const s of sources) {
      const dst = path.join(targetDir, s.rel);
      copyEntry(s.abs, dst);
    }

    const copiedFiles = listFilesRelative(tmpDir, targetDir).sort();
    if (copiedFiles.length === 0) {
      throw new Error("No files found to push in source_paths.");
    }

    await gitRun(["add", relTarget], tmpDir);
    const status = await gitRun(["status", "--porcelain", "--", relTarget], tmpDir);
    if (status) {
      const msg = params.summary
        ? `artifact(${params.topic}): ${params.summary}`
        : `artifact(${params.topic}): update from ${params.botHandle}`;
      await gitRun(["commit", "-m", msg], tmpDir);
    }
    const sha = await gitRun(["rev-parse", "HEAD"], tmpDir);
    await gitRun(["push", "origin", `HEAD:refs/heads/${branch}`], tmpDir, 30000);

    return {
      repo: remoteUrl,
      branch,
      path: relTarget,
      sha,
      files: copiedFiles,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export interface PullArtifactParams {
  repoPath: string;
  repo: string;
  branch?: string;
  artifactPath: string;
  sha?: string;
  destDir?: string;
}

export interface PullArtifactResult {
  repo: string;
  branch: string;
  sha: string;
  path: string;
  destDir: string;
  files: string[];
}

/**
 * Fetches an artifact folder from a Room Sync Repo / orphan branch and copies
 * only the requested folder into `destDir` (inside `repoPath`).
 */
export async function pullArtifactFromSyncRepo(params: PullArtifactParams): Promise<PullArtifactResult> {
  const resolvedRepo = path.resolve(params.repoPath);
  const branch = (params.branch?.trim() || DEFAULT_SYNC_BRANCH).replace(/[^a-zA-Z0-9._/-]/g, "-");
  const cleanRelPath = params.artifactPath.replace(/\\/g, "/").replace(/^\.\//, "");
  const cleanDest = (params.destDir ?? cleanRelPath).replace(/\\/g, "/").replace(/^\.\//, "");
  const absDest = path.resolve(resolvedRepo, cleanDest);
  if (!isSubPath(resolvedRepo, absDest)) {
    throw new Error(`Destination path escapes repository root: ${cleanDest}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentroom-art-pull-"));
  try {
    await gitRun(["init"], tmpDir);
    await gitRun(["remote", "add", "origin", params.repo], tmpDir);
    await gitRun(["fetch", "--depth=1", "origin", params.sha ?? branch], tmpDir, 30000);
    await gitRun(["checkout", "--detach", "FETCH_HEAD"], tmpDir);
    const resolvedSha = await gitRun(["rev-parse", "HEAD"], tmpDir);

    const srcDir = path.resolve(tmpDir, cleanRelPath);
    if (!isSubPath(tmpDir, srcDir) || !fs.existsSync(srcDir)) {
      throw new Error(`Artifact path not found in ${params.repo}@${branch}: ${cleanRelPath}`);
    }

    fs.rmSync(absDest, { recursive: true, force: true });
    copyEntry(srcDir, absDest);
    const files = listFilesRelative(absDest, absDest).sort();

    return {
      repo: params.repo,
      branch,
      sha: resolvedSha,
      path: cleanRelPath,
      destDir: cleanDest,
      files,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
