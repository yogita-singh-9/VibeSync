import { useState } from "react";
import { CheckCircle2, Copy, ExternalLink, KeyRound, ShieldCheck, XCircle } from "lucide-react";
import { apiFetch, type PreflightReport, type SetupStatus } from "../lib/api";

interface Props {
  status: SetupStatus | null;
  onRefresh: () => void;
}

export function SetupWizard({ status, onRefresh }: Props) {
  const [tokenInput, setTokenInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [clientId, setClientId] = useState("");
  const [guildId, setGuildId] = useState("");
  const [preset, setPreset] = useState<"lead" | "no_manage_roles" | "worker">("lead");
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [checking, setChecking] = useState(false);
  const [mcpTab, setMcpTab] = useState<"claude" | "cursor" | "zed">("claude");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const saveToken = async () => {
    setError(null);
    setSaving(true);
    try {
      await apiFetch("/api/gui/setup/token", {
        method: "POST",
        body: JSON.stringify({ token: tokenInput.trim() }),
      });
      setTokenInput("");
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to store token");
    } finally {
      setSaving(false);
    }
  };

  const generateInvite = async () => {
    setError(null);
    try {
      const qs = new URLSearchParams({ clientId: clientId.trim(), preset });
      if (guildId.trim()) qs.set("guildId", guildId.trim());
      const res = await apiFetch<{ url: string }>(`/api/setup/oauth?${qs.toString()}`);
      setInviteUrl(res.url);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid Application ID");
    }
  };

  const runPreflight = async () => {
    setError(null);
    setChecking(true);
    try {
      const res = await apiFetch<{ report: PreflightReport }>("/api/setup/preflight", {
        method: "POST",
        body: JSON.stringify(guildId.trim() ? { guildId: guildId.trim() } : {}),
      });
      setPreflight(res.report);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Preflight failed");
    } finally {
      setChecking(false);
    }
  };

  const mcpJson = status ? JSON.stringify(status.mcpConfigs[mcpTab], null, 2) : "{}";

  const copyConfig = async () => {
    await navigator.clipboard.writeText(mcpJson);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">Guided Bot Setup</h1>
        <p className="text-sm text-slate-400 mt-1">
          Configure your reusable Discord bot once. Secrets stay in your local OS keychain or encrypted file outside any Git repo.
        </p>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-5 py-3.5 text-sm text-rose-200">
          {error}
        </div>
      )}

      {/* Step 1: Bot Token */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-5 w-5 text-indigo-400" />
            <h2 className="text-lg font-semibold text-white">1. Store Discord Bot Token</h2>
          </div>
          <span
            className={`text-xs px-3 py-1 rounded-full font-medium ${
              status?.tokenConfigured
                ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
            }`}
          >
            {status?.tokenConfigured ? `Stored (${status.secretBackend})` : "Not configured"}
          </span>
        </div>
        <div className="flex flex-col sm:flex-row gap-3">
          <input
            type="password"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            placeholder="Paste Discord Bot Token (never sent to any cloud server)"
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
          />
          <button
            onClick={saveToken}
            disabled={!tokenInput.trim() || saving}
            className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-40 cursor-pointer shrink-0"
          >
            {saving ? "Saving..." : "Save Secret"}
          </button>
        </div>
        <p className="text-sm text-slate-400">
          In the Discord Developer Portal → Bot → enable <strong className="text-slate-200">MESSAGE_CONTENT</strong> privileged gateway intent.
        </p>
      </section>

      {/* Step 2: OAuth2 Invite Generator */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
        <div className="flex items-center gap-2.5">
          <ExternalLink className="h-5 w-5 text-indigo-400" />
          <h2 className="text-lg font-semibold text-white">2. 1-Click Discord OAuth2 Invite Link Generator</h2>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Application / Client ID</label>
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="Discord App ID"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Server (Guild) ID <span className="text-slate-500 font-normal">(optional)</span></label>
            <input
              value={guildId}
              onChange={(e) => setGuildId(e.target.value)}
              placeholder="Target Server ID"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Permission Preset</label>
            <select
              value={preset}
              onChange={(e) => setPreset(e.target.value as "lead" | "no_manage_roles" | "worker")}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-slate-100 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="lead">Lead / Auto-Provision (309506206800)</option>
              <option value="no_manage_roles">Provision w/o Manage Roles (309237771344)</option>
              <option value="worker">Minimal Worker Bot (274878008384)</option>
            </select>
          </div>
        </div>
        <div className="flex items-center gap-3 flex-wrap pt-1">
          <button
            onClick={generateInvite}
            disabled={!clientId.trim()}
            className="rounded-lg bg-slate-800 border border-slate-700 px-4 py-2.5 text-sm font-medium text-slate-100 transition hover:bg-slate-700 disabled:opacity-40 cursor-pointer"
          >
            Generate Invite Link
          </button>
          {inviteUrl && (
            <a
              href={inviteUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-600/20 border border-emerald-500/40 px-4 py-2.5 text-sm font-medium text-emerald-200 transition hover:bg-emerald-600/30"
            >
              Open Discord Invite <ExternalLink className="h-4 w-4" />
            </a>
          )}
        </div>
        {inviteUrl && (
          <code className="block break-all rounded-lg bg-slate-950 p-3.5 text-xs text-slate-300 border border-slate-800">
            {inviteUrl}
          </code>
        )}
      </section>

      {/* Step 3: Preflight Health Check */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-indigo-400" />
            <h2 className="text-lg font-semibold text-white">3. Automated Preflight Health Check</h2>
          </div>
          <button
            onClick={runPreflight}
            disabled={checking || !status?.tokenConfigured}
            className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 disabled:opacity-40 cursor-pointer"
          >
            {checking ? "Checking..." : "Run Preflight"}
          </button>
        </div>

        {preflight && (
          <div className="rounded-lg border border-slate-800 bg-slate-950 p-5 space-y-3 text-sm">
            <CheckRow label="Bot Token Valid" ok={preflight.tokenValid} detail={preflight.botTag} />
            <CheckRow label="MESSAGE_CONTENT Intent" ok={preflight.messageContentIntent} />
            {preflight.guildAccessible !== undefined && (
              <CheckRow
                label="Discord Server Reachable"
                ok={preflight.guildAccessible}
                detail={preflight.guildName}
              />
            )}
            {preflight.notes.length > 0 && (
              <ul className="mt-2 list-disc list-inside text-sm text-amber-300 space-y-1">
                {preflight.notes.map((n, i) => (
                  <li key={i}>{n}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {/* Step 4: MCP Client Config */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <h2 className="text-lg font-semibold text-white">4. Auto-Generated MCP Client Config</h2>
          <div className="flex items-center gap-1.5 rounded-lg bg-slate-950 p-1 border border-slate-800">
            {(["claude", "cursor", "zed"] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setMcpTab(tab)}
                className={`px-4 py-1.5 text-sm font-medium rounded-md capitalize transition cursor-pointer ${
                  mcpTab === tab ? "bg-indigo-600 text-white" : "text-slate-400 hover:text-white"
                }`}
              >
                {tab}
              </button>
            ))}
          </div>
        </div>
        <div className="relative">
          <pre className="overflow-x-auto rounded-lg bg-slate-950 border border-slate-800 p-5 text-sm text-emerald-300 font-mono leading-relaxed">
            {mcpJson}
          </pre>
          <button
            onClick={copyConfig}
            className="absolute top-3 right-3 inline-flex items-center gap-1.5 rounded-lg bg-slate-800 border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-100 transition hover:bg-slate-700 cursor-pointer"
          >
            <Copy className="h-4 w-4" />
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </section>
    </div>
  );
}

function CheckRow({ label, ok, detail }: { label: string; ok: boolean; detail?: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-slate-200">{label}</span>
      <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${ok ? "text-emerald-400" : "text-rose-400"}`}>
        {ok ? <CheckCircle2 className="h-4 w-4" /> : <XCircle className="h-4 w-4" />}
        {ok ? detail ?? "PASS" : "FAIL"}
      </span>
    </div>
  );
}
