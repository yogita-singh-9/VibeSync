import { useState } from "react";
import { BookOpen, Copy } from "lucide-react";
import type { RoomDashboard } from "../lib/api";

export function TeacherFeed({ snapshot }: { snapshot: RoomDashboard | null }) {
  const [conceptFilter, setConceptFilter] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  if (!snapshot) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">Teacher Corner</h1>
          <p className="text-sm text-slate-400 mt-1">
            Human-friendly explanations of what each agent built and the core engineering concepts behind it.
          </p>
        </div>
        <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-12 text-center text-base text-slate-400">
          Select a room to view the Teacher feed.
        </div>
      </div>
    );
  }

  const teacherPrompt = snapshot.workflowPrompts.find((p) => p.role === "TEACHER");
  const allConcepts = Array.from(
    new Set(snapshot.teacherNotes.flatMap((n) => n.concepts))
  ).sort();
  const visibleNotes = conceptFilter
    ? snapshot.teacherNotes.filter((n) => n.concepts.includes(conceptFilter))
    : snapshot.teacherNotes;

  const copyPrompt = async () => {
    if (!teacherPrompt) return;
    await navigator.clipboard.writeText(teacherPrompt.prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">Teacher Corner</h1>
        <p className="text-sm text-slate-400 mt-1">
          Human-friendly explanations of what each agent built and the core engineering concepts behind it.
        </p>
      </div>

      {teacherPrompt && (
        <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <h2 className="text-lg font-semibold text-white">{teacherPrompt.title}</h2>
              <p className="text-xs text-slate-400 mt-0.5">{teacherPrompt.summary}</p>
            </div>
            <button
              onClick={copyPrompt}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 border border-slate-700 px-3.5 py-2 text-xs font-medium text-slate-100 transition hover:bg-slate-700 cursor-pointer"
            >
              <Copy className="h-4 w-4" />
              {copied ? "Copied" : "Copy Teacher Prompt"}
            </button>
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg bg-slate-950 border border-slate-800 p-4 text-xs leading-relaxed text-emerald-200 font-mono">
            {teacherPrompt.prompt}
          </pre>
        </section>
      )}

      {allConcepts.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setConceptFilter(null)}
            className={`rounded-full px-3.5 py-1.5 text-xs font-medium border transition cursor-pointer ${
              conceptFilter === null
                ? "border-emerald-500 bg-emerald-500/20 text-emerald-200"
                : "border-slate-700 bg-slate-900 text-slate-400 hover:text-white"
            }`}
          >
            All ({snapshot.teacherNotes.length})
          </button>
          {allConcepts.map((c) => (
            <button
              key={c}
              onClick={() => setConceptFilter(c === conceptFilter ? null : c)}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium border transition cursor-pointer ${
                conceptFilter === c
                  ? "border-emerald-500 bg-emerald-500/20 text-emerald-200"
                  : "border-slate-700 bg-slate-900 text-slate-400 hover:text-white"
              }`}
            >
              {c}
            </button>
          ))}
        </div>
      )}

      {visibleNotes.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-12 text-center text-base text-slate-400">
          No notes published in <code className="text-slate-200">#teacher-corner</code> yet.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {visibleNotes.map((n) => (
            <article key={n.id} className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <h2 className="text-lg font-semibold text-white flex items-center gap-2.5">
                  <BookOpen className="h-5 w-5 text-emerald-400 shrink-0" />
                  {n.title}
                </h2>
                <span className="text-xs text-slate-400 whitespace-nowrap">
                  {new Date(n.ts * 1000).toLocaleTimeString()}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {n.refIds.map((r) => (
                  <span key={r} className="rounded-md bg-indigo-500/15 border border-indigo-500/30 px-2.5 py-0.5 text-xs font-mono text-indigo-300">
                    {r}
                  </span>
                ))}
                {n.concepts.map((c) => (
                  <span key={c} className="rounded-md bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-xs text-emerald-300">
                    {c}
                  </span>
                ))}
              </div>
              <div className="whitespace-pre-wrap text-sm leading-relaxed text-slate-200">
                {n.markdown}
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
