import { useState } from "react";
import { Bug, CheckCircle2, Copy } from "lucide-react";
import type { RoomDashboard } from "../lib/api";

const SEV_COLOR: Record<string, string> = {
  P0: "bg-rose-600/30 text-rose-200 border-rose-500/40",
  P1: "bg-orange-600/25 text-orange-200 border-orange-500/40",
  P2: "bg-amber-600/20 text-amber-200 border-amber-500/40",
  P3: "bg-slate-700/60 text-slate-200 border-slate-600/40",
};

export function QaBoard({ snapshot }: { snapshot: RoomDashboard | null }) {
  const [copiedRole, setCopiedRole] = useState<string | null>(null);

  if (!snapshot) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">QA & Bug Reports</h1>
          <p className="text-sm text-slate-400 mt-1">
            Structured tickets filed by the Tester agent from <code className="text-slate-200">#qa-and-bugs</code>.
          </p>
        </div>
        <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-12 text-center text-base text-slate-400">
          Select a room to view QA bug reports and merge readiness.
        </div>
      </div>
    );
  }

  const copyPrompt = async (role: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedRole(role);
    setTimeout(() => setCopiedRole(null), 1600);
  };

  const testerPrompt = snapshot.workflowPrompts.find((p) => p.role === "TESTER");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">QA & Bug Reports</h1>
        <p className="text-sm text-slate-400 mt-1">
          Structured tickets filed by the Tester agent from <code className="text-slate-200">#qa-and-bugs</code> and merge-readiness gating.
        </p>
      </div>

      {/* Merge Readiness Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <SummaryCard label="Merge Ready" value={snapshot.mergeSummary.ready} tone="text-emerald-300" />
        <SummaryCard label="Blocked by QA" value={snapshot.mergeSummary.blocked} tone="text-rose-300" />
        <SummaryCard label="Awaiting QA" value={snapshot.mergeSummary.awaitingQa} tone="text-amber-300" />
        <SummaryCard label="Merged" value={snapshot.mergeSummary.merged} tone="text-indigo-300" />
      </div>

      {/* Tester Workflow Prompt Template */}
      {testerPrompt && (
        <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h2 className="text-lg font-semibold text-white">{testerPrompt.title}</h2>
              <p className="text-xs text-slate-400 mt-0.5">{testerPrompt.summary}</p>
            </div>
            <button
              onClick={() => copyPrompt(testerPrompt.role, testerPrompt.prompt)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-100 transition hover:bg-slate-700 cursor-pointer"
            >
              <Copy className="h-4 w-4" />
              {copiedRole === testerPrompt.role ? "Copied" : "Copy Tester Prompt"}
            </button>
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-slate-950 border border-slate-800 p-4 text-xs leading-relaxed text-emerald-200 font-mono">
            {testerPrompt.prompt}
          </pre>
        </section>
      )}

      {/* Bug Tickets */}
      {snapshot.bugs.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-12 text-center text-base text-slate-400">
          No QA reports filed yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {snapshot.bugs.map((b) => {
            const d = b.data;
            const verdict = String(d.verdict ?? "FAIL");
            const sev = String(d.sev ?? "P2");
            const items = Array.isArray(d.items) ? (d.items as Array<Record<string, unknown>>) : [];
            return (
              <div key={b.msgId} className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    {verdict === "PASS" ? (
                      <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
                    ) : (
                      <Bug className="h-5 w-5 text-rose-400 shrink-0" />
                    )}
                    <span className="font-mono text-base font-semibold text-white">{String(d.id ?? "B-?")}</span>
                    <span className="text-sm text-slate-400">
                      task <strong className="text-indigo-300">{String(d.t ?? "")}</strong> · owner{" "}
                      <span className="font-mono text-slate-200">{String(d.own ?? "")}</span>
                    </span>
                  </div>
                  <div className="flex items-center gap-2.5">
                    <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${SEV_COLOR[sev] ?? SEV_COLOR.P3}`}>
                      {sev}
                    </span>
                    <span className={`text-sm font-semibold ${verdict === "PASS" ? "text-emerald-300" : "text-rose-300"}`}>
                      {verdict}
                    </span>
                  </div>
                </div>
                <div className="text-xs font-mono text-slate-400">
                  {String(d.br ?? "")} @ {String(d.sha ?? "").slice(0, 7)}
                  {typeof d.cov === "number" ? ` · coverage ${d.cov}%` : ""}
                </div>
                {items.length > 0 && (
                  <div className="grid grid-cols-1 gap-2.5">
                    {items.map((it, idx) => (
                      <div key={idx} className="rounded-lg bg-slate-950 border border-slate-800 p-4 text-sm space-y-1.5">
                        <div className="font-mono text-xs font-semibold text-amber-300">
                          [{String(it.kind ?? "EDGE")}] {String(it.loc ?? "")}
                        </div>
                        <div className="text-slate-200">
                          <strong>Expected:</strong> {String(it.exp ?? "")} · <strong>Got:</strong> {String(it.got ?? "")}
                        </div>
                        {it.repro ? (
                          <code className="block text-xs text-slate-400 pt-1">{String(it.repro)}</code>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SummaryCard({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5">
      <div className="text-xs font-medium text-slate-400">{label}</div>
      <div className={`mt-2 text-3xl font-semibold ${tone}`}>{value}</div>
    </div>
  );
}
