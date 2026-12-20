import { useState } from "react";
import { Copy, Plus, Trash2 } from "lucide-react";
import { apiFetch, type RoleTemplate } from "../lib/api";

const ALL_CHANNELS = ["manifest", "roleNeg", "contracts", "tasks", "qa", "teacher"] as const;
const ALL_TOOLS = [
  "bootstrap_room",
  "get_updates",
  "submit_role_bid",
  "upsert_manifest",
  "publish_contract",
  "assign_task",
  "update_task_status",
  "request_dependency",
  "resolve_dep_request",
  "submit_ready_for_qa",
  "report_bug",
  "heartbeat_lock",
  "post_teacher_note",
] as const;

export function RoleTemplates({
  templates,
  onRefresh,
}: {
  templates: RoleTemplate[];
  onRefresh: () => void;
}) {
  const [name, setName] = useState("SECURITY_AUDITOR");
  const [label, setLabel] = useState("Security Auditor");
  const [subs, setSubs] = useState<string[]>(["manifest", "contracts", "tasks", "qa"]);
  const [tools, setTools] = useState<string[]>(["bootstrap_room", "get_updates", "report_bug"]);
  const [prompt, setPrompt] = useState(
    "Review pushed task branches against #contracts-and-schemas for injection, auth bypass, and secret leakage. File P0/P1 issues concisely."
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleSub = (ch: string) => {
    setSubs((prev) => (prev.includes(ch) ? prev.filter((c) => c !== ch) : [...prev, ch]));
  };

  const toggleTool = (tool: string) => {
    setTools((prev) => (prev.includes(tool) ? prev.filter((t) => t !== tool) : [...prev, tool]));
  };

  const save = async () => {
    setError(null);
    const id = `CUSTOM:${name.toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 20)}`;
    try {
      await apiFetch("/api/gui/role-templates", {
        method: "POST",
        body: JSON.stringify({
          id,
          label: label.trim(),
          subscriptions: subs,
          allowedTools: tools,
          promptTemplate: prompt,
        }),
      });
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save template");
    }
  };

  const remove = async (id: string) => {
    await apiFetch(`/api/gui/role-templates/${encodeURIComponent(id)}`, { method: "DELETE" });
    onRefresh();
  };

  const copyPrompt = async (tpl: RoleTemplate) => {
    const toolLine = tpl.allowedTools?.length
      ? `\nAllowed MCP tools: ${tpl.allowedTools.join(", ")}`
      : "";
    const snippet = `Role: ${tpl.id} (${tpl.label})\nChannels: ${tpl.subscriptions.map((c) => `#${c}`).join(", ")}${toolLine}\n\n${tpl.promptTemplate}`;
    await navigator.clipboard.writeText(snippet);
    setCopiedId(tpl.id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">Custom Role Templates</h1>
        <p className="text-sm text-slate-400 mt-1">
          Define extensible roles (DevOps, Security Auditor, UI/UX Reviewer) with tailored channel subscriptions, MCP tool subsets, and copyable system prompts.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-5 py-3.5 text-sm text-rose-200">
          {error}
        </div>
      )}

      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-5">
        <div className="flex items-center gap-2.5">
          <Plus className="h-5 w-5 text-indigo-400" />
          <h2 className="text-lg font-semibold text-white">Add / Update Custom Role</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Role Code</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. DEVOPS"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Display Label</label>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. DevOps Engineer"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
        </div>

        <div className="space-y-2">
          <label className="block text-sm font-medium text-slate-300">Channel Subscriptions</label>
          <div className="flex flex-wrap gap-2.5">
            {ALL_CHANNELS.map((ch) => (
              <button
                key={ch}
                onClick={() => toggleSub(ch)}
                className={`rounded-full px-3.5 py-1.5 text-xs font-medium border transition cursor-pointer ${
                  subs.includes(ch)
                    ? "border-indigo-500 bg-indigo-500/20 text-indigo-200"
                    : "border-slate-700 bg-slate-950 text-slate-400 hover:border-slate-500 hover:text-slate-200"
                }`}
              >
                #{ch}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <label className="block text-sm font-medium text-slate-300">
            Allowed MCP Tool Subset <span className="text-slate-500 font-normal">(for least-privilege prompt guidance)</span>
          </label>
          <div className="flex flex-wrap gap-2">
            {ALL_TOOLS.map((tool) => (
              <button
                key={tool}
                onClick={() => toggleTool(tool)}
                className={`rounded-lg px-2.5 py-1 text-xs font-mono border transition cursor-pointer ${
                  tools.includes(tool)
                    ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200"
                    : "border-slate-700 bg-slate-950 text-slate-400 hover:border-slate-500 hover:text-slate-200"
                }`}
              >
                {tool}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="block text-sm font-medium text-slate-300">System Prompt Template</label>
          <textarea
            rows={4}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-3 text-sm leading-relaxed text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
        </div>

        <button
          onClick={save}
          className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 cursor-pointer"
        >
          Save Role Template
        </button>
      </section>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {templates.map((t) => (
          <div key={t.id} className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-mono text-sm font-semibold text-indigo-300">{t.id}</span>
                <span className="ml-2 text-sm text-white">{t.label}</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => copyPrompt(t)}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 transition hover:bg-slate-800 cursor-pointer"
                  title="Copy prompt snippet"
                >
                  <Copy className="h-3.5 w-3.5" />
                  {copiedId === t.id ? "Copied" : "Copy"}
                </button>
                <button
                  onClick={() => remove(t.id)}
                  className="rounded-md p-1.5 text-slate-400 transition hover:bg-rose-950/60 hover:text-rose-300 cursor-pointer"
                  title="Delete template"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="text-xs text-slate-400">
              Subscriptions: <span className="text-slate-200">{t.subscriptions.join(", ")}</span>
            </div>
            {t.allowedTools && t.allowedTools.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {t.allowedTools.map((tool) => (
                  <span key={tool} className="rounded bg-emerald-500/10 border border-emerald-500/25 px-2 py-0.5 text-[11px] font-mono text-emerald-300">
                    {tool}
                  </span>
                ))}
              </div>
            )}
            <p className="text-xs leading-relaxed text-slate-300 bg-slate-950 rounded-lg p-3.5 border border-slate-800">
              {t.promptTemplate}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
