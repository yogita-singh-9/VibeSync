export type QaVerdictState = "NONE" | "AWAITING_QA" | "FAIL" | "PASS_WITH_WARN" | "PASS";

export interface TaskQaInput {
  taskId: string;
  status: string;
  latestQaSha?: string;
}

export interface BugEventInput {
  id: string;
  taskId: string;
  sha: string;
  verdict: "FAIL" | "PASS_WITH_WARN" | "PASS";
  sev: string;
  ts: number;
  itemCount: number;
}

export interface TaskMergeReadiness {
  qaVerdict: QaVerdictState;
  qaSha?: string;
  openBugs: number;
  mergeReady: boolean;
}

function shaMatches(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
}

/**
 * Evaluates merge readiness for a task based on the latest BUG_REPORT
 * matching the latest READY_FOR_QA commit SHA.
 */
export function evaluateTaskMergeReadiness(
  task: TaskQaInput,
  bugEvents: BugEventInput[]
): TaskMergeReadiness {
  const taskBugs = bugEvents
    .filter((b) => b.taskId === task.taskId)
    .sort((a, b) => a.ts - b.ts);

  // Track latest verdict per bug ticket id
  const activeBugs = new Map<string, BugEventInput>();
  for (const b of taskBugs) {
    activeBugs.set(b.id, b);
  }
  const openBugCount = [...activeBugs.values()].filter((b) => b.verdict === "FAIL").length;

  if (task.status === "MERGED") {
    return {
      qaVerdict: "PASS",
      qaSha: task.latestQaSha,
      openBugs: 0,
      mergeReady: false,
    };
  }

  if (!task.latestQaSha) {
    return {
      qaVerdict: "NONE",
      openBugs: openBugCount,
      mergeReady: false,
    };
  }

  // Only reports matching the current READY_FOR_QA SHA count toward merge readiness
  const matching = taskBugs.filter((b) => shaMatches(b.sha, task.latestQaSha!));
  const latest = matching.at(-1);
  if (!latest) {
    return {
      qaVerdict: "AWAITING_QA",
      qaSha: task.latestQaSha,
      openBugs: openBugCount,
      mergeReady: false,
    };
  }

  const mergeReady =
    (latest.verdict === "PASS" || latest.verdict === "PASS_WITH_WARN") && openBugCount === 0;

  return {
    qaVerdict: latest.verdict,
    qaSha: latest.sha,
    openBugs: openBugCount,
    mergeReady,
  };
}
