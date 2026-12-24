import { useState } from "react";
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
} from "lucide-react";
import type { RoomDashboard, SetupStatus } from "../lib/api";
import { friendlyAgentName } from "../lib/format";

export function ActivityLearning({
  snapshot,
  setupStatus,
}: {
  snapshot: RoomDashboard | null;
  setupStatus: SetupStatus | null;
}) {
  const [subTab, setSubTab] = useState<"qa" | "teacher">("qa");
  const [conceptFilter, setConceptFilter] = useState<string | null>(null);
  const [expandedBug, setExpandedBug] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!snapshot) {
    return (
      <div className="max-w-xl mx-auto py-20 text-center space-y-2">
        <h1 className="text-xl font-semibold text-zinc-100">Activity & Learning</h1>
        <p className="text-sm text-zinc-400">
          Open or create a project workspace to see test results and plain-English explanations.
        </p>
      </div>
    );
  }

  const promptObj = snapshot.workflowPrompts.find(
    (p) => p.role === (subTab === "qa" ? "TESTER" : "TEACHER")
  );

  const copyPrompt = async () => {
    if (!promptObj) return;
    await navigator.clipboard.writeText(promptObj.prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const taskTitles = new Map(snapshot.tasks.map((t) => [t.id, t.title]));
  const allConcepts = Array.from(new Set(snapshot.teacherNotes.flatMap((n) => n.concepts))).sort();
  const visibleNotes = conceptFilter
    ? snapshot.teacherNotes.filter((n) => n.concepts.includes(conceptFilter))
    : snapshot.teacherNotes;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-zinc-800/80">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
            Activity & Learning
          </h1>
          <p className="text-sm text-zinc-400 mt-0.5">
            {subTab === "qa"
              ? "Automated checks and issues found on your team's work."
              : "Plain-English walkthroughs of what your AI team built and how it works."}
          </p>
        </div>

        <div className="flex items-center gap-3">
          {promptObj && (
            <button
              onClick={copyPrompt}
              title={`Copy ${subTab === "qa" ? "Tester" : "Teacher"} setup prompt`}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-800 hover:text-zinc-100 cursor-pointer"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? "Copied" : "Copy Setup Prompt"}
            </button>
          )}

          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-900 p-0.5">
            <button
              onClick={() => setSubTab("qa")}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                subTab === "qa" ? "bg-zinc-100 text-zinc-950" : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              QA & Tests
            </button>
            <button
              onClick={() => setSubTab("teacher")}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                subTab === "teacher" ? "bg-zinc-100 text-zinc-950" : "text-zinc-400 hover:text-zinc-100"
              }`}
            >
              Teacher
            </button>
          </div>
        </div>
      </header>

      {subTab === "qa" ? (
        snapshot.bugs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 p-12 text-center space-y-1.5">
            <p className="text-sm font-medium text-zinc-300">No test reports yet</p>
            <p className="text-xs text-zinc-500">
              Once a Tester AI checks finished tasks, readable pass/fail cards will show up here.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {snapshot.bugs.map((b) => {
              const d = b.data;
              const taskId = String(d.t ?? "");
              const title = taskTitles.get(taskId) ?? `Task ${taskId}`;
              const verdict = String(d.verdict ?? "FAIL");
              const items = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
              const passed = verdict === "PASS";
              const isExpanded = expandedBug === b.msgId;
              const owner = friendlyAgentName(
                String(d.own ?? ""),
                snapshot.room.selfBotHandle,
                setupStatus?.botName
              );

              return (
                <div
                  key={b.msgId}
                  className="rounded-xl border border-zinc-800 bg-zinc-900/50 overflow-hidden"
                >
                  <button
                    onClick={() => setExpandedBug(isExpanded ? null : b.msgId)}
                    className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left hover:bg-zinc-800/40 transition cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {passed ? (
                        <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
                      ) : (
                        <AlertCircle className="h-5 w-5 text-rose-400 shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-zinc-100 truncate">
                          {title} —{" "}
                          <span className={passed ? "text-emerald-300" : "text-rose-300"}>
                            {passed
                              ? "Passed"
                              : items.length === 1
                              ? "1 issue found"
                              : `${items.length || 1} issues found`}
                          </span>
                        </div>
                        <div className="text-xs text-zinc-500 mt-0.5">
                          Assigned to {owner}
                          {typeof d.cov === "number" ? ` · ${d.cov}% covered` : ""}
                          {" · "}
                          {new Date(b.ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        </div>
                      </div>
                    </div>

                    {items.length > 0 &&
                      (isExpanded ? (
                        <ChevronDown className="h-4 w-4 text-zinc-500 shrink-0" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-zinc-500 shrink-0" />
                      ))}
                  </button>

                  {isExpanded && items.length > 0 && (
                    <div className="px-5 pb-4 pt-2 border-t border-zinc-800/70 bg-zinc-950/60 space-y-2.5">
                      {items.map((it, idx) => (
                        <div
                          key={idx}
                          className="rounded-lg border border-zinc-800 bg-zinc-900/70 p-3.5 text-sm space-y-1"
                        >
                          <div className="text-zinc-100 font-medium">{String(it.got ?? "Unexpected behavior")}</div>
                          <div className="text-xs text-zinc-400">
                            Expected: {String(it.exp ?? "—")}
                          </div>
                          {it.loc ? (
                            <div className="text-[11px] font-mono text-zinc-500 pt-0.5">{String(it.loc)}</div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-5">
          {allConcepts.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setConceptFilter(null)}
                className={`rounded-full px-3 py-1 text-xs font-medium border transition cursor-pointer ${
                  conceptFilter === null
                    ? "border-zinc-100 bg-zinc-100 text-zinc-950"
                    : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                }`}
              >
                All topics
              </button>
              {allConcepts.map((c) => (
                <button
                  key={c}
                  onClick={() => setConceptFilter(c === conceptFilter ? null : c)}
                  className={`rounded-full px-3 py-1 text-xs font-medium border transition cursor-pointer ${
                    conceptFilter === c
                      ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                      : "border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>
          )}

          {visibleNotes.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 p-12 text-center space-y-1.5">
              <p className="text-sm font-medium text-zinc-300">No explanations yet</p>
              <p className="text-xs text-zinc-500">
                As your team builds features, jargon-free notes explaining how everything works will appear here.
              </p>
            </div>
          ) : (
            <div className="max-w-3xl space-y-6">
              {visibleNotes.map((n) => (
                <article
                  key={n.id}
                  className="rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-6 space-y-3"
                >
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-center gap-2.5">
                      <BookOpen className="h-4 w-4 text-emerald-400 shrink-0" />
                      <h2 className="text-lg font-semibold tracking-tight text-zinc-50">
                        {n.title}
                      </h2>
                    </div>
                    <time className="text-xs text-zinc-500 whitespace-nowrap pt-1">
                      {new Date(n.ts * 1000).toLocaleDateString([], {
                        month: "short",
                        day: "numeric",
                      })}{" "}
                      ·{" "}
                      {new Date(n.ts * 1000).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                  </div>

                  {n.concepts.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {n.concepts.map((c) => (
                        <span
                          key={c}
                          className="rounded-full bg-emerald-500/10 border border-emerald-500/20 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300"
                        >
                          {c}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="whitespace-pre-wrap text-[15px] leading-relaxed text-zinc-300 pt-1">
                    {n.markdown}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
