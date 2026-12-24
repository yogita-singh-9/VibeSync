import { useEffect, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  Server,
  Sparkles,
} from "lucide-react";
import {
  apiFetch,
  type BotGuildSummary,
  type EditorInfo,
  type PreflightReport,
  type RoomRecord,
  type SetupStatus,
} from "../lib/api";
import { avatarInitials } from "../lib/format";

interface Props {
  status: SetupStatus | null;
  guilds: BotGuildSummary[];
  onRefresh: () => Promise<void>;
  onDone: (roomId?: string) => void;
  onCancel?: () => void;
}

const STEPS = [
  { id: 1, label: "Connect Bot" },
  { id: 2, label: "Pick Server" },
  { id: 3, label: "Create Room" },
  { id: 4, label: "Connect Editor" },
] as const;

export function SetupWizard({ status, guilds: initialGuilds, onRefresh, onDone, onCancel }: Props) {
  const [step, setStep] = useState<number>(() => (status?.tokenConfigured ? 2 : 1));

  // Step 1: Bot token auto-validation
  const [tokenInput, setTokenInput] = useState("");
  const [validating, setValidating] = useState(false);
  const [botReport, setBotReport] = useState<PreflightReport | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);

  // Step 2: Servers & 1-click invite
  const [guilds, setGuilds] = useState<BotGuildSummary[]>(initialGuilds);
  const [loadingGuilds, setLoadingGuilds] = useState(false);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [selectedGuild, setSelectedGuild] = useState<BotGuildSummary | null>(
    initialGuilds[0] ?? null
  );

  // Step 3: Create / join room
  const [projectName, setProjectName] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [repoPath, setRepoPath] = useState("");
  const [syncRepoUrl, setSyncRepoUrl] = useState("");
  const [syncBranch, setSyncBranch] = useState("agent-room-artifacts");
  const [allowBots, setAllowBots] = useState("");
  const [allowUsers, setAllowUsers] = useState("");
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [createdRoomId, setCreatedRoomId] = useState<string | null>(null);
  const [roomError, setRoomError] = useState<string | null>(null);

  // Step 4: Editor auto-detect & 1-click connect
  const [editors, setEditors] = useState<EditorInfo[]>([]);
  const [connectingEditor, setConnectingEditor] = useState<string | null>(null);
  const [editorMessage, setEditorMessage] = useState<string | null>(null);
  const [autoSyncRules, setAutoSyncRules] = useState(true);
  const [showManualJson, setShowManualJson] = useState(false);
  const [manualTab, setManualTab] = useState<"claude" | "cursor" | "zed">("claude");
  const [copiedJson, setCopiedJson] = useState(false);

  const effectiveClientId = botReport?.clientId ?? status?.clientId ?? status?.botId ?? "";
  const effectiveBotName = botReport?.botName ?? status?.botName ?? "Your Discord Bot";
  const effectiveAvatar = botReport?.botAvatarUrl ?? status?.botAvatarUrl ?? null;
  const intentOk = botReport ? botReport.messageContentIntent : status?.messageContentIntent !== false;
  const botReady = Boolean(botReport?.tokenValid || status?.tokenConfigured);

  useEffect(() => {
    setGuilds(initialGuilds);
    if (!selectedGuild && initialGuilds.length > 0) {
      setSelectedGuild(initialGuilds[0]!);
    }
  }, [initialGuilds, selectedGuild]);

  // Debounced auto-validate token on paste/edit
  useEffect(() => {
    const trimmed = tokenInput.trim();
    if (!trimmed || trimmed.length < 30) return;
    const timer = setTimeout(() => {
      void (async () => {
        setValidating(true);
        setTokenError(null);
        try {
          const res = await apiFetch<{ report: PreflightReport }>("/api/setup/validate-token", {
            method: "POST",
            body: JSON.stringify({ token: trimmed, save: true }),
          });
          setBotReport(res.report);
          if (!res.report.messageContentIntent) {
            setTokenError(
              "Almost there! Turn on 'Message Content Intent' in the Discord Developer Portal (under Bot → Privileged Gateway Intents), save, then paste again."
            );
          }
          await onRefresh();
        } catch (e) {
          setBotReport(null);
          setTokenError(
            e instanceof Error
              ? e.message
              : "Discord rejected that token. Make sure you copied the Bot Token."
          );
        } finally {
          setValidating(false);
        }
      })();
    }, 450);
    return () => clearTimeout(timer);
  }, [tokenInput, onRefresh]);

  // Auto-generate invite link when entering Step 2
  useEffect(() => {
    if (step !== 2 || !effectiveClientId) return;
    void (async () => {
      try {
        const qs = new URLSearchParams({ clientId: effectiveClientId, preset: "lead" });
        const res = await apiFetch<{ url: string }>(`/api/setup/oauth?${qs.toString()}`);
        setInviteUrl(res.url);
      } catch {
        setInviteUrl(null);
      }
    })();
  }, [step, effectiveClientId]);

  const refreshGuilds = async () => {
    setLoadingGuilds(true);
    try {
      const res = await apiFetch<{ guilds: BotGuildSummary[] }>("/api/setup/guilds");
      setGuilds(res.guilds);
      if (!selectedGuild && res.guilds.length > 0) {
        setSelectedGuild(res.guilds[0]!);
      }
    } finally {
      setLoadingGuilds(false);
    }
  };

  // Auto-refresh servers on Step 2
  useEffect(() => {
    if (step !== 2) return;
    void refreshGuilds();
    const poll = setInterval(() => {
      void refreshGuilds();
    }, 6000);
    return () => clearInterval(poll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  // Auto-detect installed editors on Step 4
  useEffect(() => {
    if (step !== 4) return;
    void apiFetch<{ editors: EditorInfo[] }>("/api/setup/editors")
      .then((res) => setEditors(res.editors))
      .catch(() => setEditors([]));
  }, [step]);

  const handleCreateRoom = async () => {
    if (!selectedGuild || !projectName.trim()) return;
    setCreatingRoom(true);
    setRoomError(null);
    try {
      const safeHandle = (effectiveBotName || "my-bot")
        .toLowerCase()
        .replace(/[^a-z0-9._-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 28) || "my-bot";
      const res = await apiFetch<{ room: RoomRecord }>("/api/rooms/init", {
        method: "POST",
        body: JSON.stringify({
          roomId: selectedGuild.id,
          name: projectName.trim(),
          selfBotHandle: safeHandle,
          selfRole: "LEAD",
          repoPath: repoPath.trim() || undefined,
          syncRepoUrl: syncRepoUrl.trim() || undefined,
          syncBranch: syncBranch.trim() || undefined,
          allowlistBots: allowBots.split(",").map((s) => s.trim()).filter(Boolean),
          allowlistUsers: allowUsers.split(",").map((s) => s.trim()).filter(Boolean),
          provisionChannels: true,
        }),
      });
      setCreatedRoomId(res.room.roomId);
      await onRefresh();
      setStep(4);
    } catch (e) {
      setRoomError(
        e instanceof Error
          ? e.message
          : "Could not create the room. Make sure your bot has permission to add channels in that server."
      );
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleConnectEditor = async (editor: EditorInfo) => {
    setConnectingEditor(editor.id);
    setEditorMessage(null);
    try {
      const res = await apiFetch<{ path: string; backupPath: string | null }>(
        "/api/setup/editors/connect",
        {
          method: "POST",
          body: JSON.stringify({ editor: editor.id }),
        }
      );
      setEditors((prev) =>
        prev.map((e) => (e.id === editor.id ? { ...e, connected: true } : e))
      );
      let ruleNote = "";
      if (autoSyncRules && repoPath.trim()) {
        try {
          await apiFetch("/api/setup/editors/rules", {
            method: "POST",
            body: JSON.stringify({ roomId: createdRoomId ?? undefined, repoPath: repoPath.trim() }),
          });
          ruleNote = " Auto-sync rules were added to .cursorrules & CLAUDE.md.";
        } catch {
          // Non-fatal
        }
      }
      setEditorMessage(
        `${editor.name} is connected!${res.backupPath ? " Previous settings backed up automatically." : ""}${ruleNote}`
      );
    } catch (e) {
      setEditorMessage(
        e instanceof Error ? e.message : `Could not update ${editor.name} settings automatically.`
      );
    } finally {
      setConnectingEditor(null);
    }
  };

  const manualJson = status ? JSON.stringify(status.mcpConfigs[manualTab], null, 2) : "{}";

  return (
    <div className="max-w-2xl mx-auto space-y-8">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">
            Set up VibeSync
          </h1>
          <p className="text-sm text-zinc-400">
            Four quick steps—no IDs, terminal commands, or manual config files needed.
          </p>
        </div>
        {onCancel && (
          <button
            onClick={onCancel}
            className="text-xs text-zinc-400 hover:text-zinc-100 transition cursor-pointer pt-1"
          >
            Skip to Workspace
          </button>
        )}
      </div>

      {/* Stepper */}
      <ol className="flex items-center gap-2">
        {STEPS.map((s, idx) => {
          const active = step === s.id;
          const done = step > s.id;
          return (
            <li key={s.id} className="flex items-center gap-2 flex-1 min-w-0">
              <button
                onClick={() => (s.id <= step || botReady ? setStep(s.id) : undefined)}
                className={`flex items-center gap-2 text-xs font-medium transition cursor-pointer ${
                  active ? "text-zinc-50" : done ? "text-emerald-400" : "text-zinc-500"
                }`}
              >
                <span
                  className={`h-6 w-6 rounded-full flex items-center justify-center text-[11px] font-semibold shrink-0 border ${
                    active
                      ? "bg-zinc-100 text-zinc-950 border-zinc-100"
                      : done
                      ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                      : "bg-zinc-900 text-zinc-500 border-zinc-800"
                  }`}
                >
                  {done ? <Check className="h-3.5 w-3.5" /> : s.id}
                </span>
                <span className="hidden sm:inline truncate">{s.label}</span>
              </button>
              {idx < STEPS.length - 1 && (
                <div className={`h-px flex-1 ${done ? "bg-emerald-500/40" : "bg-zinc-800"}`} />
              )}
            </li>
          );
        })}
      </ol>

      {/* Step Card */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-6 sm:p-8 space-y-6">
        {step === 1 && (
          <>
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-zinc-100">Connect your Discord bot</h2>
              <p className="text-sm text-zinc-400">
                Your bot acts as your AI's voice inside Discord. Your token stays encrypted on this computer.
              </p>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-4 space-y-2.5 text-sm text-zinc-300">
              <a
                href="https://discord.com/developers/applications"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-indigo-300 hover:text-indigo-200 font-medium"
              >
                Open Discord Developer Portal <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <ul className="space-y-1.5 text-xs text-zinc-400 list-disc list-inside">
                <li>Click <strong className="text-zinc-200">New Application</strong> and give it any name</li>
                <li>Open the <strong className="text-zinc-200">Bot</strong> tab and enable both <strong className="text-zinc-200">Message Content Intent</strong> and <strong className="text-zinc-200">Server Members Intent</strong></li>
                <li>Click <strong className="text-zinc-200">Reset Token</strong> and copy the token</li>
                <li>Paste it below—we'll verify and detect everything automatically</li>
              </ul>
            </div>

            <div className="space-y-2">
              <label className="block text-sm font-medium text-zinc-200">Bot Token</label>
              <div className="relative">
                <input
                  type="password"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  placeholder="Paste your Discord bot token here"
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none pr-10"
                />
                {validating && (
                  <Loader2 className="h-4 w-4 animate-spin text-zinc-400 absolute right-3.5 top-3.5" />
                )}
              </div>
            </div>

            {tokenError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
                {tokenError}
              </div>
            )}

            {botReady && !tokenError && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-4 flex items-center gap-3.5">
                {effectiveAvatar ? (
                  <img
                    src={effectiveAvatar}
                    alt={effectiveBotName}
                    className="h-11 w-11 rounded-full object-cover ring-1 ring-emerald-500/40"
                  />
                ) : (
                  <div className="h-11 w-11 rounded-full bg-emerald-500/20 text-emerald-200 flex items-center justify-center font-semibold text-sm">
                    {avatarInitials(effectiveBotName)}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-medium text-emerald-100">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                    <span className="truncate">{effectiveBotName} is ready</span>
                  </div>
                  <div className="text-xs text-emerald-300/80 mt-0.5">
                    {intentOk
                      ? "Message Content Intent is enabled and token is saved securely."
                      : "Token saved — please turn on Message Content Intent in Discord."}
                  </div>
                </div>
              </div>
            )}

            <div className="flex justify-end pt-2">
              <button
                onClick={() => setStep(2)}
                disabled={!botReady}
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-5 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-white disabled:opacity-40 cursor-pointer"
              >
                Continue <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </>
        )}

        {step === 2 && (
          <>
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-zinc-100">Pick a Discord server</h2>
              <p className="text-sm text-zinc-400">
                Invite <strong className="text-zinc-200">{effectiveBotName}</strong> to a server, then click it below. We detect joined servers automatically.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {inviteUrl && (
                <a
                  href={inviteUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-indigo-400"
                >
                  Add Bot to Discord <ExternalLink className="h-4 w-4" />
                </a>
              )}
              <button
                onClick={refreshGuilds}
                disabled={loadingGuilds}
                className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${loadingGuilds ? "animate-spin" : ""}`} />
                Refresh Servers
              </button>
            </div>

            <div className="space-y-2.5">
              {guilds.length === 0 ? (
                <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-950/60 p-8 text-center text-sm text-zinc-400">
                  Waiting for your bot to join a Discord server… click{" "}
                  <strong className="text-zinc-200">Add Bot to Discord</strong> above.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {guilds.map((g) => {
                    const selected = selectedGuild?.id === g.id;
                    return (
                      <button
                        key={g.id}
                        onClick={() => setSelectedGuild(g)}
                        className={`flex items-center gap-3 rounded-xl border p-3.5 text-left transition cursor-pointer ${
                          selected
                            ? "border-zinc-200 bg-zinc-800/80"
                            : "border-zinc-800 bg-zinc-950/60 hover:border-zinc-700"
                        }`}
                      >
                        {g.iconUrl ? (
                          <img
                            src={g.iconUrl}
                            alt={g.name}
                            className="h-10 w-10 rounded-xl object-cover shrink-0"
                          />
                        ) : (
                          <div className="h-10 w-10 rounded-xl bg-zinc-800 flex items-center justify-center text-zinc-300 shrink-0">
                            <Server className="h-5 w-5" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="text-sm font-medium text-zinc-100 truncate">{g.name}</div>
                          <div className="text-xs text-zinc-500">
                            {selected ? "Selected" : "Click to select"}
                          </div>
                        </div>
                        {selected && <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                onClick={() => setStep(1)}
                className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" /> Back
              </button>
              <button
                onClick={() => {
                  if (selectedGuild && !projectName.trim()) {
                    setProjectName(selectedGuild.name);
                  }
                  setStep(3);
                }}
                disabled={!selectedGuild}
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-5 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-white disabled:opacity-40 cursor-pointer"
              >
                Continue <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </>
        )}

        {step === 3 && (
          <>
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-zinc-100">Create your project room</h2>
              <p className="text-sm text-zinc-400">
                We'll automatically set up the channels inside{" "}
                <strong className="text-zinc-200">{selectedGuild?.name ?? "your server"}</strong>.
              </p>
            </div>

            {selectedGuild && (
              <div className="flex items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3">
                {selectedGuild.iconUrl ? (
                  <img src={selectedGuild.iconUrl} alt={selectedGuild.name} className="h-8 w-8 rounded-lg" />
                ) : (
                  <Server className="h-5 w-5 text-zinc-400" />
                )}
                <span className="text-sm font-medium text-zinc-100">{selectedGuild.name}</span>
              </div>
            )}

            <div className="space-y-2">
              <label className="block text-sm font-medium text-zinc-200">Project Name</label>
              <input
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="e.g. My Web App"
                className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
              />
            </div>

            {/* Collapsed Advanced Options */}
            <div className="border-t border-zinc-800/80 pt-3">
              <button
                onClick={() => setShowAdvanced((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                {showAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                Advanced Options
              </button>

              {showAdvanced && (
                <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-zinc-400">Local Git Repo Path</label>
                    <input
                      value={repoPath}
                      onChange={(e) => setRepoPath(e.target.value)}
                      placeholder="C:\Users\you\projects\my-app"
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-400">Room Sync Repo URL</label>
                    <input
                      value={syncRepoUrl}
                      onChange={(e) => setSyncRepoUrl(e.target.value)}
                      placeholder="Optional separate repo"
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-400">Artifact Sync Branch</label>
                    <input
                      value={syncBranch}
                      onChange={(e) => setSyncBranch(e.target.value)}
                      placeholder="agent-room-artifacts"
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-400">Allowlisted Bot IDs</label>
                    <input
                      value={allowBots}
                      onChange={(e) => setAllowBots(e.target.value)}
                      placeholder="Comma-separated"
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-zinc-100"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-zinc-400">Allowlisted User IDs</label>
                    <input
                      value={allowUsers}
                      onChange={(e) => setAllowUsers(e.target.value)}
                      placeholder="Comma-separated"
                      className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-zinc-100"
                    />
                  </div>
                </div>
              )}
            </div>

            {roomError && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
                {roomError}
              </div>
            )}

            <div className="flex items-center justify-between pt-2">
              <button
                onClick={() => setStep(2)}
                className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" /> Back
              </button>
              <button
                onClick={handleCreateRoom}
                disabled={creatingRoom || !selectedGuild || !projectName.trim()}
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-5 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-white disabled:opacity-40 cursor-pointer"
              >
                {creatingRoom && <Loader2 className="h-4 w-4 animate-spin" />}
                {creatingRoom ? "Creating room..." : "Create Room"}
              </button>
            </div>
          </>
        )}

        {step === 4 && (
          <>
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
                <Sparkles className="h-3.5 w-3.5" /> Almost done
              </div>
              <h2 className="text-lg font-semibold text-zinc-100">Connect your AI editor</h2>
              <p className="text-sm text-zinc-400">
                Click <strong className="text-zinc-200">Connect</strong> next to the editor you use. We'll back up your existing config first.
              </p>
            </div>

            <div className="space-y-2.5">
              {editors.map((ed) => (
                <div
                  key={ed.id}
                  className="rounded-xl border border-zinc-800 bg-zinc-950/70 px-4 py-3.5 flex items-center justify-between gap-3"
                >
                  <div>
                    <div className="text-sm font-medium text-zinc-100 flex items-center gap-2">
                      {ed.name}
                      {ed.detected && (
                        <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] text-zinc-400">
                          Detected
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-zinc-500 mt-0.5 truncate max-w-xs sm:max-w-sm">
                      {ed.connected ? "Connected and ready" : "One click to link"}
                    </div>
                  </div>
                  <button
                    onClick={() => handleConnectEditor(ed)}
                    disabled={connectingEditor === ed.id}
                    className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition cursor-pointer shrink-0 ${
                      ed.connected
                        ? "border border-emerald-500/30 bg-emerald-500/15 text-emerald-300"
                        : "bg-zinc-100 text-zinc-950 hover:bg-white"
                    }`}
                  >
                    {connectingEditor === ed.id
                      ? "Connecting..."
                      : ed.connected
                      ? "Connected ✓"
                      : "Connect"}
                  </button>
                </div>
              ))}
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-zinc-800 bg-zinc-950/50 px-4 py-3 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSyncRules}
                onChange={(e) => setAutoSyncRules(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                <strong className="text-zinc-100">Auto-sync agent rules</strong> — append a short note to{" "}
                <code>.cursorrules</code> and <code>CLAUDE.md</code> telling your AI to run{" "}
                <code>get_updates()</code> at turn start and <code>wait_for_updates()</code> when waiting on teammates.
              </span>
            </label>

            {editorMessage && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-200">
                {editorMessage}
              </div>
            )}

            {/* Collapsed Manual JSON fallback */}
            <div className="border-t border-zinc-800/80 pt-3">
              <button
                onClick={() => setShowManualJson((v) => !v)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 cursor-pointer"
              >
                {showManualJson ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                Manual JSON
              </button>

              {showManualJson && (
                <div className="mt-3 space-y-2">
                  <div className="flex gap-1.5">
                    {(["claude", "cursor", "zed"] as const).map((t) => (
                      <button
                        key={t}
                        onClick={() => setManualTab(t)}
                        className={`rounded-md px-2.5 py-1 text-xs capitalize cursor-pointer ${
                          manualTab === t ? "bg-zinc-800 text-zinc-100" : "text-zinc-500 hover:text-zinc-200"
                        }`}
                      >
                        {t}
                      </button>
                    ))}
                  </div>
                  <div className="relative">
                    <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-950 p-4 text-xs text-emerald-300 font-mono">
                      {manualJson}
                    </pre>
                    <button
                      onClick={async () => {
                        await navigator.clipboard.writeText(manualJson);
                        setCopiedJson(true);
                        setTimeout(() => setCopiedJson(false), 1500);
                      }}
                      className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-[11px] text-zinc-200 cursor-pointer"
                    >
                      <Copy className="h-3 w-3" /> {copiedJson ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                onClick={() => setStep(3)}
                className="inline-flex items-center gap-1.5 text-sm text-zinc-400 hover:text-zinc-100 cursor-pointer"
              >
                <ArrowLeft className="h-4 w-4" /> Back
              </button>
              <button
                onClick={() => onDone(createdRoomId ?? undefined)}
                className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-5 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-white cursor-pointer"
              >
                Open Workspace <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
