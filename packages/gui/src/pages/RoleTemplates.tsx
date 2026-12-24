import { useState } from "react";
import { ChevronDown, ChevronRight, Copy, Plus, Trash2 } from "lucide-react";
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
  "push_artifact",
  "pull_artifact",
] as const;

const PRESETS = [
  {
    code: "FRONTEND",
    label: "Frontend",
    desc: "UI components, styling, and accessibility",
    subscriptions: ["manifest", "contracts", "tasks"],
    allowedTools: ["bootstrap_room", "get_updates", "update_task_status", "submit_ready_for_qa", "heartbeat_lock", "post_teacher_note"],
    promptTemplate: "Build clean, accessible UI components matching #contracts-and-schemas and project design tokens.",
  },
  {
    code: "BACKEND",
    label: "Backend",
    desc: "APIs, databases, and business logic",
    subscriptions: ["manifest", "contracts", "tasks"],
    allowedTools: ["bootstrap_room", "get_updates", "update_task_status", "request_dependency", "submit_ready_for_qa", "heartbeat_lock"],
    promptTemplate: "Implement validated API routes and data layers matching the locked contracts in #contracts-and-schemas.",
  },
  {
    code: "SECURITY",
    label: "Security",
    desc: "Audits branches for vulnerabilities & secrets",
    subscriptions: ["manifest", "contracts", "tasks", "qa"],
    allowedTools: ["bootstrap_room", "get_updates", "report_bug"],
    promptTemplate: "Review pushed task branches for injection, auth bypass, and secret leakage. File P0/P1 findings concisely.",
  },
];

export function RoleTemplates({
  templates,
  onRefresh,
}: {
  templates: RoleTemplate[];
  onRefresh: () => void;
}) {
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [subs, setSubs] = useState<string[]>(["manifest", "contracts", "tasks"]);
  const [tools, setTools] = useState<string[]>(["bootstrap_room", "get_updates", "update_task_status", "submit_ready_for_qa"]);
  const [prompt, setPrompt] = useState("");
  const [showPowerOptions, setShowPowerOptions] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggleSub = (ch: string) => {
    setSubs((prev) => (prev.includes(ch) ? prev.filter((c) => c !== ch) : [...prev, ch]));
  };

  const toggleTool = (tool: string) => {
    setTools((prev) => (prev.includes(tool) ? prev.filter((t) => t !== tool) : [...prev, tool]));
  };

  const saveTemplate = async (payload: {
    code: string;
    label: string;
    subscriptions: string[];
    allowedTools: string[];
    promptTemplate: string;
  }) => {
    setError(null);
    const id = `CUSTOM:${payload.code.toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 20)}`;
    try {
      await apiFetch("/api/gui/role-templates", {
        method: "POST",
        body: JSON.stringify({
          id,
          label: payload.label.trim(),
          subscriptions: payload.subscriptions,
          allowedTools: payload.allowedTools,
          promptTemplate: payload.promptTemplate,
        }),
      });
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save role.");
    }
  };

  const remove = async (id: string) => {
    await apiFetch(`/api/gui/role-templates/${encodeURIComponent(id)}`, { method: "DELETE" });
    onRefresh();
  };

  const copyPrompt = async (tpl: RoleTemplate) => {
    const snippet = `Role: ${tpl.label}\n\n${tpl.promptTemplate}`;
    await navigator.clipboard.writeText(snippet);
    setCopiedId(tpl.id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <div className="space-y-5">
      {/* Ready-made presets */}
      <div className="space-y-2.5">
        <div className="text-xs font-medium text-zinc-400">Quick-add ready-made roles</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          {PRESETS.map((p) => {
            const exists = templates.some((t) => t.id === `CUSTOM:${p.code}`);
            return (
              <button
                key={p.code}
                onClick={() =>
                  saveTemplate({
                    code: p.code,
                    label: p.label,
                    subscriptions: p.subscriptions,
                    allowedTools: p.allowedTools,
                    promptTemplate: p.promptTemplate,
                  })
                }
                disabled={exists}
                className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3.5 text-left transition hover:border-zinc-700 disabled:opacity-50 cursor-pointer"
              >
                <div className="flex items-center justify-between text-sm font-medium text-zinc-100">
                  <span>{p.label}</span>
                  {exists ? (
                    <span className="text-[11px] text-emerald-400">Added</span>
                  ) : (
                    <Plus className="h-3.5 w-3.5 text-zinc-400" />
                  )}
                </div>
                <div className="text-xs text-zinc-500 mt-1">{p.desc}</div>
              </button>
            );
          })}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Saved custom roles */}
      {templates.length > 0 && (
        <div className="space-y-2">
          {templates.map((t) => (
            <div
              key={t.id}
              className="rounded-xl border border-zinc-800 bg-zinc-950/60 px-4 py-3 flex items-center justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-sm font-medium text-zinc-100">{t.label}</div>
                <div className="text-xs text-zinc-500 truncate">{t.promptTemplate}</div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  onClick={() => copyPrompt(t)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800 cursor-pointer"
                >
                  <Copy className="h-3 w-3" /> {copiedId === t.id ? "Copied" : "Copy Prompt"}
                </button>
                <button
                  onClick={() => remove(t.id)}
                  className="rounded-md p-1.5 text-zinc-500 hover:text-rose-300 hover:bg-rose-500/10 cursor-pointer"
                  aria-label={`Delete ${t.label}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Collapsible custom creator */}
      <div className="border-t border-zinc-800 pt-3">
        <button
          onClick={() => setShowPowerOptions((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
        >
          {showPowerOptions ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          Create custom role (channel &amp; tool rules)
        </button>

        {showPowerOptions && (
          <div className="mt-4 space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Role code (e.g. DEVOPS)"
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-zinc-100"
              />
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Display name (e.g. DevOps)"
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-zinc-100"
              />
            </div>

            <div className="space-y-1.5">
              <div className="text-zinc-400">Channels</div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_CHANNELS.map((ch) => (
                  <button
                    key={ch}
                    onClick={() => toggleSub(ch)}
                    className={`rounded-full px-2.5 py-1 border cursor-pointer ${
                      subs.includes(ch)
                        ? "border-zinc-300 bg-zinc-100 text-zinc-950"
                        : "border-zinc-800 bg-zinc-950 text-zinc-400"
                    }`}
                  >
                    #{ch}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-zinc-400">Allowed MCP tools</div>
              <div className="flex flex-wrap gap-1.5">
                {ALL_TOOLS.map((tool) => (
                  <button
                    key={tool}
                    onClick={() => toggleTool(tool)}
                    className={`rounded-md px-2 py-0.5 font-mono border cursor-pointer ${
                      tools.includes(tool)
                        ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                        : "border-zinc-800 bg-zinc-950 text-zinc-500"
                    }`}
                  >
                    {tool}
                  </button>
                ))}
              </div>
            </div>

            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Instructions for this role..."
              className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-zinc-100"
            />

            <button
              onClick={() =>
                saveTemplate({
                  code: name || "CUSTOM",
                  label: label || name || "Custom Role",
                  subscriptions: subs,
                  allowedTools: tools,
                  promptTemplate: prompt || "Follow project guidelines.",
                })
              }
              disabled={!label.trim() && !name.trim()}
              className="rounded-lg bg-zinc-100 px-4 py-2 font-medium text-zinc-950 hover:bg-white disabled:opacity-40 cursor-pointer"
            >
              Save Role
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
