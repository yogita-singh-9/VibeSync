import { useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  MoreVertical,
  Pause,
  Play,
  SlidersHorizontal,
  Sparkles,
  Unlock,
} from "lucide-react";
import {
  apiFetch,
  type BotGuildSummary,
  type RoleTemplate,
  type RoomDashboard,
  type SetupStatus,
} from "../lib/api";
import {
  avatarColor,
  avatarInitials,
  formatMinutes,
  friendlyAgentName,
  friendlyRole,
  friendlyRoomPhase,
  friendlyTaskStatus,
  hasPendingPlanApproval,
  roleBadgeTone,
} from "../lib/format";

interface Props {
  snapshot: RoomDashboard | null;
  templates: RoleTemplate[];
  guilds: BotGuildSummary[];
  setupStatus: SetupStatus | null;
  onRefresh: () => void;
  onOpenSetup: () => void;
}

export function Workspace({
  snapshot,
  templates,
  guilds,
  setupStatus,
  onRefresh,
  onOpenSetup,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [openAgentMenu, setOpenAgentMenu] = useState<string | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [overrideOwn, setOverrideOwn] = useState("");
  const [overrideSt, setOverrideSt] = useState("IN_PROGRESS");
  const [overrideEta, setOverrideEta] = useState("");
  const [overrideReleaseLocks, setOverrideReleaseLocks] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  if (!snapshot) {
    return (
      <div className="max-w-xl mx-auto py-20 text-center space-y-5">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-400">
          <Sparkles className="h-5 w-5" />
        </div>
        <div className="space-y-2">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
            Ready to start your first project
          </h1>
          <p className="text-sm text-zinc-400 leading-relaxed">
            Connect your Discord bot and pick a server—takes about two minutes and requires zero manual config files.
          </p>
        </div>
        <button
          onClick={onOpenSetup}
          className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-5 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-white cursor-pointer"
        >
          Start Guided Setup
        </button>
      </div>
    );
  }

  const { room, agents, tasks, locks, totalEtaM, depRequests } = snapshot;
  const serverName = guilds.find((g) => g.id === room.roomId)?.name;
  const phaseBadge = friendlyRoomPhase(room);
  const pendingApproval = hasPendingPlanApproval(snapshot);
  const now = Math.floor(Date.now() / 1000);

  const togglePause = async () => {
    setBusy(true);
    setBannerError(null);
    try {
      await apiFetch(`/api/rooms/${room.roomId}/pause`, {
        method: "POST",
        body: JSON.stringify({ paused: !room.paused }),
      });
      onRefresh();
    } catch (e) {
      setBannerError(e instanceof Error ? e.message : "Could not update team status.");
    } finally {
      setBusy(false);
    }
  };

  const approvePlan = async () => {
    setBusy(true);
    setBannerError(null);
    try {
      for (const target of pendingApproval.targets) {
        await apiFetch(`/api/gui/rooms/${room.roomId}/approve-gate`, {
          method: "POST",
          body: JSON.stringify({ target }),
        });
      }
      onRefresh();
    } catch (e) {
      setBannerError(e instanceof Error ? e.message : "Could not approve project plan.");
    } finally {
      setBusy(false);
    }
  };

  const changeSelfRole = async (newRole: string) => {
    setOpenAgentMenu(null);
    await apiFetch(`/api/gui/rooms/${room.roomId}`, {
      method: "PATCH",
      body: JSON.stringify({ selfRole: newRole }),
    });
    onRefresh();
  };

  const makeLead = async (botId: string) => {
    setOpenAgentMenu(null);
    await apiFetch(`/api/gui/rooms/${room.roomId}`, {
      method: "PATCH",
      body: JSON.stringify({ leadBotId: botId }),
    });
    onRefresh();
  };

  const revokeLock = async (taskId: string) => {
    await apiFetch(`/api/gui/rooms/${room.roomId}/locks/${encodeURIComponent(taskId)}/revoke`, {
      method: "POST",
    });
    onRefresh();
  };

  const runDemo = async () => {
    setSimulating(true);
    setBannerError(null);
    try {
      await apiFetch(`/api/gui/rooms/${room.roomId}/demo-simulate`, { method: "POST" });
      onRefresh();
    } catch (e) {
      setBannerError(e instanceof Error ? e.message : "Demo simulation failed.");
    } finally {
      setSimulating(false);
    }
  };

  const toggleTask = (t: RoomDashboard["tasks"][number]) => {
    if (expandedTaskId === t.id) {
      setExpandedTaskId(null);
      return;
    }
    setExpandedTaskId(t.id);
    setOverrideOwn(t.own);
    setOverrideSt(t.st === "ASSIGNED" ? "IN_PROGRESS" : t.st);
    setOverrideEta(String(t.etaM));
    setOverrideReleaseLocks(false);
  };

  const saveOverride = async (taskId: string) => {
    await apiFetch(`/api/gui/rooms/${room.roomId}/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        own: overrideOwn.trim() || undefined,
        st: overrideSt,
        etaM: overrideEta.trim() ? Number(overrideEta) : undefined,
        releaseLocks: overrideReleaseLocks,
      }),
    });
    setExpandedTaskId(null);
    onRefresh();
  };

  return (
    <div className="space-y-8" onClick={() => openAgentMenu && setOpenAgentMenu(null)}>
      {bannerError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {bannerError}
        </div>
      )}

      {/* 1. Top Action Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-zinc-800/80">
        <div className="space-y-1">
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">{room.name}</h1>
            <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${phaseBadge.tone}`}>
              {phaseBadge.label}
            </span>
          </div>
          <p className="text-sm text-zinc-400">
            {serverName ? `Discord server: ${serverName}` : "Connected to your Discord workspace"}
            {totalEtaM > 0 ? ` · ~${formatMinutes(totalEtaM)}` : ""}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {setupStatus?.mockMode && tasks.length === 0 && (
            <button
              onClick={runDemo}
              disabled={simulating}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-50 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" />
              {simulating ? "Loading demo..." : "Try Demo Team"}
            </button>
          )}
          <button
            onClick={togglePause}
            disabled={busy}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition cursor-pointer disabled:opacity-50 ${
              room.paused
                ? "bg-emerald-500 text-zinc-950 hover:bg-emerald-400"
                : "border border-zinc-700 bg-zinc-900 text-zinc-100 hover:bg-zinc-800"
            }`}
          >
            {room.paused ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            {room.paused ? "Resume Team" : "Pause Team"}
          </button>
        </div>
      </header>

      {/* Conditional Approval Banner (hidden once approved) */}
      {pendingApproval.pending && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-5 py-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-5 w-5 text-emerald-400 shrink-0" />
            <div>
              <div className="text-sm font-medium text-emerald-100">
                Your AI team drafted a project plan
              </div>
              <div className="text-xs text-emerald-300/80">
                Approve it when you're ready for everyone to start coding.
              </div>
            </div>
          </div>
          <button
            onClick={approvePlan}
            disabled={busy}
            className="rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950 transition hover:bg-emerald-400 cursor-pointer disabled:opacity-50"
          >
            Approve Project Plan
          </button>
        </div>
      )}

      {/* 2. Compact Team Strip */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
            Team · {agents.length}
          </h2>
          <button
            onClick={() => setShowDetails((v) => !v)}
            className="inline-flex items-center gap-1.5 text-xs text-zinc-400 hover:text-zinc-200 transition cursor-pointer"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            {showDetails ? "Hide Details" : "Show Details"}
          </button>
        </div>

        <div className="flex flex-wrap gap-3">
          {agents.length === 0 ? (
            <div className="text-sm text-zinc-500">
              No teammates have joined yet. Invite their bots to your Discord server to get started.
            </div>
          ) : (
            agents.map((a) => {
              const isSelf =
                Boolean(room.selfBotId && a.botId === room.selfBotId) ||
                a.handle === room.selfBotHandle;
              const displayName =
                a.displayName && a.displayName.trim()
                  ? a.displayName
                  : friendlyAgentName(a.handle, room.selfBotHandle, setupStatus?.botName);
              const isLead = room.leadBotId === a.botId || a.role === "LEAD";
              const isOnline =
                typeof a.online === "boolean"
                  ? a.online || (isSelf && Boolean(setupStatus?.discordConnected))
                  : now - a.lastSeen < 600 || (isSelf && Boolean(setupStatus?.discordConnected));
              const avatarUrl = a.avatarUrl ?? (isSelf ? setupStatus?.botAvatarUrl : null);
              const menuOpen = openAgentMenu === a.botId;

              return (
                <div
                  key={a.botId}
                  onClick={(e) => e.stopPropagation()}
                  className="relative flex items-center gap-3 rounded-xl border border-zinc-800/90 bg-zinc-900/70 pl-3 pr-2 py-2.5 min-w-[200px]"
                >
                  <div className="relative shrink-0">
                    {avatarUrl ? (
                      <img
                        src={avatarUrl}
                        alt={displayName}
                        className="h-9 w-9 rounded-full object-cover ring-1 ring-zinc-700"
                      />
                    ) : (
                      <div
                        className={`h-9 w-9 rounded-full flex items-center justify-center text-xs font-semibold ${avatarColor(a.botId)}`}
                      >
                        {avatarInitials(displayName)}
                      </div>
                    )}
                    <span
                      className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-zinc-900 ${
                        isOnline ? "bg-emerald-400" : "bg-zinc-600"
                      }`}
                      title={a.presence ?? (isOnline ? "online" : "offline")}
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-zinc-100 truncate">{displayName}</div>
                    <span
                      className={`inline-block mt-0.5 rounded border px-1.5 py-0.2 text-[11px] font-medium ${roleBadgeTone(a.role)}`}
                    >
                      {friendlyRole(a.role)}
                    </span>
                  </div>

                  <button
                    onClick={() => setOpenAgentMenu(menuOpen ? null : a.botId)}
                    className="rounded-md p-1 text-zinc-500 hover:text-zinc-200 hover:bg-zinc-800 transition cursor-pointer"
                    aria-label={`Manage ${displayName}`}
                  >
                    <MoreVertical className="h-4 w-4" />
                  </button>

                  {menuOpen && (
                    <div className="absolute right-2 top-12 z-20 w-48 rounded-xl border border-zinc-700 bg-zinc-900 p-1.5 shadow-xl text-sm">
                      {!isLead && (
                        <button
                          onClick={() => makeLead(a.botId)}
                          className="w-full text-left rounded-lg px-3 py-1.5 text-zinc-200 hover:bg-zinc-800 cursor-pointer"
                        >
                          Make Lead
                        </button>
                      )}
                      {isSelf && (
                        <>
                          <div className="px-3 pt-2 pb-1 text-[11px] uppercase tracking-wider text-zinc-500">
                            Change Role
                          </div>
                          {(["LEAD", "WORKER", "TESTER", "TEACHER"] as const).map((r) => (
                            <button
                              key={r}
                              onClick={() => changeSelfRole(r)}
                              className={`w-full text-left rounded-lg px-3 py-1.5 text-xs hover:bg-zinc-800 cursor-pointer ${
                                room.selfRole === r ? "text-zinc-50 font-semibold bg-zinc-800/70" : "text-zinc-300"
                              }`}
                            >
                              {friendlyRole(r)}
                            </button>
                          ))}
                          {templates.map((tpl) => (
                            <button
                              key={tpl.id}
                              onClick={() => changeSelfRole(tpl.id)}
                              className={`w-full text-left rounded-lg px-3 py-1.5 text-xs hover:bg-zinc-800 cursor-pointer ${
                                room.selfRole === tpl.id ? "text-zinc-50 font-semibold bg-zinc-800/70" : "text-zinc-300"
                              }`}
                            >
                              {tpl.label}
                            </button>
                          ))}
                        </>
                      )}
                      {!isSelf && isLead && (
                        <div className="px-3 py-1.5 text-xs text-zinc-400">Currently Team Lead</div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Optional Details (hidden by default for calm minimal UI) */}
      {showDetails && (
        <section className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <MiniStat label="Team Size" value={String(agents.length)} />
            <MiniStat label="Active Tasks" value={String(tasks.filter((t) => t.st !== "MERGED").length)} />
            <MiniStat label="ETA Remaining" value={totalEtaM > 0 ? `${totalEtaM}m` : "—"} />
            <MiniStat label="Files Reserved" value={String(locks.length)} />
          </div>

          {(locks.length > 0 || depRequests.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {locks.length > 0 && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-2.5">
                  <div className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                    Reserved Files
                  </div>
                  {locks.map((l) => {
                    const rem = Math.max(0, l.expiresAt - now);
                    return (
                      <div key={l.pathGlob} className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-mono text-zinc-200 truncate block">{l.pathGlob}</span>
                          <span className="text-zinc-500">
                            {friendlyAgentName(l.ownerBotHandle)} · {rem === 0 ? "Expired" : `${Math.floor(rem / 60)}m left`}
                          </span>
                        </div>
                        <button
                          onClick={() => revokeLock(l.taskId)}
                          className="inline-flex items-center gap-1 rounded-md border border-zinc-700 px-2 py-1 text-zinc-300 hover:bg-zinc-800 cursor-pointer shrink-0"
                        >
                          <Unlock className="h-3 w-3" /> Unlock
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {depRequests.length > 0 && (
                <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 space-y-2.5">
                  <div className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                    Config Change Requests
                  </div>
                  {depRequests.map((d) => (
                    <div key={d.id} className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-zinc-300 truncate">{d.why}</span>
                      <span className="text-amber-300 font-medium shrink-0">{d.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* 3. Clean Task List */}
      <section className="space-y-3">
        <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
          Tasks · {tasks.length}
        </h2>

        {tasks.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 p-10 text-center space-y-1.5">
            <p className="text-sm font-medium text-zinc-300">No tasks yet</p>
            <p className="text-xs text-zinc-500">
              Ask your Lead AI in your editor to break down what you want to build—tasks will appear here live.
            </p>
          </div>
        ) : (
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 divide-y divide-zinc-800/80 overflow-hidden">
            {tasks.map((t) => {
              const status = friendlyTaskStatus(t.st, t.qaVerdict);
              const assignee = friendlyAgentName(t.own, room.selfBotHandle, setupStatus?.botName);
              const expanded = expandedTaskId === t.id;

              return (
                <div key={t.id} className="transition">
                  <button
                    onClick={() => toggleTask(t)}
                    className="w-full px-4 py-3.5 flex items-center justify-between gap-4 text-left hover:bg-zinc-800/40 transition cursor-pointer"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <span className={`h-2 w-2 rounded-full shrink-0 ${status.dot}`} />
                      <span className="text-sm font-medium text-zinc-100 truncate">{t.title}</span>
                    </div>

                    <div className="flex items-center gap-4 shrink-0">
                      <span className="hidden sm:inline text-xs text-zinc-400">{assignee}</span>
                      <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${status.tone}`}>
                        {status.label}
                      </span>
                      <span className="hidden md:inline-flex items-center gap-1 text-xs text-zinc-500 w-16 justify-end">
                        <Clock className="h-3 w-3" />
                        {t.st === "MERGED" ? "Done" : formatMinutes(t.etaM).replace(" left", "")}
                      </span>
                      {expanded ? (
                        <ChevronDown className="h-4 w-4 text-zinc-500" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-zinc-500" />
                      )}
                    </div>
                  </button>

                  {expanded && (
                    <div className="px-5 pb-4 pt-1 bg-zinc-950/60 border-t border-zinc-800/60 space-y-4 text-xs">
                      {t.blk && (
                        <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-rose-200">
                          {t.blk}
                        </div>
                      )}

                      {t.ac.length > 0 && (
                        <div className="space-y-1">
                          <div className="text-[11px] uppercase tracking-wider text-zinc-500">Goals</div>
                          <ul className="list-disc list-inside text-zinc-300 space-y-0.5">
                            {t.ac.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {/* Collapsible Technical Details & Manual Override */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-zinc-800/60 text-zinc-400">
                        <div>
                          <span className="text-zinc-500">Branch: </span>
                          <code className="text-zinc-300">{t.br}</code>
                        </div>
                        <div>
                          <span className="text-zinc-500">Commit: </span>
                          <code className="text-zinc-300">{t.sha ? t.sha.slice(0, 7) : "Not pushed yet"}</code>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-zinc-800/60 space-y-2">
                        <div className="text-[11px] uppercase tracking-wider text-zinc-500">
                          Manual Override
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            value={overrideOwn}
                            onChange={(e) => setOverrideOwn(e.target.value)}
                            placeholder="Agent handle"
                            className="w-36 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-zinc-100"
                          />
                          <select
                            value={overrideSt}
                            onChange={(e) => setOverrideSt(e.target.value)}
                            className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-zinc-100"
                          >
                            <option value="IN_PROGRESS">Working</option>
                            <option value="READY_FOR_QA">Testing</option>
                            <option value="BLOCKED">Needs Fix</option>
                            <option value="CHANGES_REQ">Changes Requested</option>
                            <option value="MERGED">Done</option>
                          </select>
                          <input
                            value={overrideEta}
                            onChange={(e) => setOverrideEta(e.target.value)}
                            placeholder="Minutes"
                            className="w-20 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-zinc-100"
                          />
                          <label className="inline-flex items-center gap-1.5 text-zinc-300 px-1">
                            <input
                              type="checkbox"
                              checked={overrideReleaseLocks}
                              onChange={(e) => setOverrideReleaseLocks(e.target.checked)}
                            />
                            Release files
                          </label>
                          <button
                            onClick={() => saveOverride(t.id)}
                            className="rounded-lg bg-zinc-100 px-3 py-1.5 font-medium text-zinc-950 hover:bg-white cursor-pointer"
                          >
                            Save
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 px-4 py-3">
      <div className="text-xs text-zinc-500">{label}</div>
      <div className="mt-1 text-xl font-semibold text-zinc-100">{value}</div>
    </div>
  );
}
