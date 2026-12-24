import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Lock,
  PauseCircle,
  PlayCircle,
  ShieldAlert,
  Sparkles,
  Unlock,
  Users,
} from "lucide-react";
import { apiFetch, type RoleTemplate, type RoomDashboard } from "../lib/api";

interface Props {
  snapshot: RoomDashboard | null;
  templates: RoleTemplate[];
  mockMode: boolean;
  onRefresh: () => void;
}

const STATUS_STYLE: Record<string, string> = {
  ASSIGNED: "bg-slate-700/60 text-slate-100 border border-slate-600/40",
  IN_PROGRESS: "bg-sky-500/20 text-sky-200 border border-sky-500/30",
  BLOCKED: "bg-rose-500/20 text-rose-200 border border-rose-500/30",
  READY_FOR_QA: "bg-amber-500/20 text-amber-200 border border-amber-500/30",
  QA_ACTIVE: "bg-purple-500/20 text-purple-200 border border-purple-500/30",
  CHANGES_REQ: "bg-orange-500/20 text-orange-200 border border-orange-500/30",
  MERGED: "bg-emerald-500/20 text-emerald-200 border border-emerald-500/30",
};

export function Dashboard({ snapshot, templates, mockMode, onRefresh }: Props) {
  const [, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [overrideOwn, setOverrideOwn] = useState("");
  const [overrideSt, setOverrideSt] = useState("IN_PROGRESS");
  const [overrideEta, setOverrideEta] = useState("");
  const [overrideReleaseLocks, setOverrideReleaseLocks] = useState(false);

  // Local 1s tick to update lock TTL countdown smoothly
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(id);
  }, []);

  if (!snapshot) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">Dashboard</h1>
          <p className="text-sm text-slate-400 mt-1">
            Monitor connected agents, task assignments, file-ownership locks, and HITL gates.
          </p>
        </div>
        <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-12 text-center text-base text-slate-300">
          Select or initialize a Project Room in the <strong className="text-white">Rooms</strong> tab to inspect live agents, tasks, and locks.
        </div>
      </div>
    );
  }

  const { room, agents, tasks, locks, totalEtaM, depRequests, gates, negotiation, mergeSummary } = snapshot;

  const applyNegotiation = async () => {
    await apiFetch(`/api/gui/rooms/${room.roomId}/negotiation/apply`, { method: "POST" });
    onRefresh();
  };

  const togglePause = async () => {
    setBusy(true);
    try {
      await apiFetch(`/api/rooms/${room.roomId}/pause`, {
        method: "POST",
        body: JSON.stringify({ paused: !room.paused }),
      });
      onRefresh();
    } finally {
      setBusy(false);
    }
  };

  const overrideRole = async (newRole: string) => {
    await apiFetch(`/api/gui/rooms/${room.roomId}`, {
      method: "PATCH",
      body: JSON.stringify({ selfRole: newRole }),
    });
    onRefresh();
  };

  const transferLead = async (botId: string) => {
    await apiFetch(`/api/gui/rooms/${room.roomId}`, {
      method: "PATCH",
      body: JSON.stringify({ leadBotId: botId }),
    });
    onRefresh();
  };

  const approveGate = async (target: "MANIFEST" | "CONTRACT") => {
    await apiFetch(`/api/gui/rooms/${room.roomId}/approve-gate`, {
      method: "POST",
      body: JSON.stringify({ target }),
    });
    onRefresh();
  };

  const revokeLock = async (taskId: string) => {
    await apiFetch(`/api/gui/rooms/${room.roomId}/locks/${encodeURIComponent(taskId)}/revoke`, {
      method: "POST",
    });
    onRefresh();
  };

  const openTaskOverride = (t: RoomDashboard["tasks"][number]) => {
    if (editingTaskId === t.id) {
      setEditingTaskId(null);
      return;
    }
    setEditingTaskId(t.id);
    setOverrideOwn(t.own);
    setOverrideSt(t.st === "ASSIGNED" ? "IN_PROGRESS" : t.st);
    setOverrideEta(String(t.etaM));
    setOverrideReleaseLocks(false);
  };

  const saveTaskOverride = async (taskId: string) => {
    await apiFetch(`/api/gui/rooms/${room.roomId}/tasks/${encodeURIComponent(taskId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        own: overrideOwn.trim() || undefined,
        st: overrideSt,
        etaM: overrideEta.trim() ? Number(overrideEta) : undefined,
        releaseLocks: overrideReleaseLocks,
      }),
    });
    setEditingTaskId(null);
    onRefresh();
  };

  const runDemoSimulation = async () => {
    setSimError(null);
    setSimulating(true);
    try {
      await apiFetch(`/api/gui/rooms/${room.roomId}/demo-simulate`, {
        method: "POST",
      });
      onRefresh();
    } catch (e) {
      setSimError(e instanceof Error ? e.message : "Failed to run demo simulation");
    } finally {
      setSimulating(false);
    }
  };

  const now = Math.floor(Date.now() / 1000);

  return (
    <div className="space-y-6">
      {/* Header + Kill Switch */}
      {simError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-950/50 px-5 py-3.5 text-sm text-rose-200">
          {simError}
        </div>
      )}
      <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3 flex-wrap">
            <h1 className="text-2xl font-semibold tracking-tight text-white">{room.name}</h1>
            <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs font-mono font-medium text-indigo-300">
              {room.phase}
            </span>
          </div>
          <p className="text-sm text-slate-400 mt-1.5 font-mono">
            Guild {room.roomId} · Self: {room.selfBotHandle} ({room.selfRole})
          </p>
        </div>

        <div className="flex items-center flex-wrap gap-2.5">
          {mockMode && (
            <button
              onClick={runDemoSimulation}
              disabled={simulating}
              className="inline-flex items-center gap-2 rounded-lg border border-indigo-400/50 bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 cursor-pointer disabled:opacity-50"
            >
              <Sparkles className="h-4 w-4" />
              {simulating ? "Simulating..." : "Run Demo Simulation"}
            </button>
          )}
          <button
            onClick={() => approveGate("MANIFEST")}
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2.5 text-sm font-medium text-emerald-200 transition hover:bg-emerald-500/25 cursor-pointer"
          >
            <CheckCircle2 className="h-4 w-4" /> Approve Manifest
          </button>
          <button
            onClick={() => approveGate("CONTRACT")}
            className="inline-flex items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/15 px-4 py-2.5 text-sm font-medium text-sky-200 transition hover:bg-sky-500/25 cursor-pointer"
          >
            <CheckCircle2 className="h-4 w-4" /> Approve Contracts
          </button>
          <button
            onClick={togglePause}
            disabled={busy}
            className={`inline-flex items-center gap-2 rounded-lg px-4 py-2.5 text-sm font-semibold transition cursor-pointer disabled:opacity-50 ${
              room.paused
                ? "bg-emerald-600 text-white hover:bg-emerald-500"
                : "bg-rose-600 text-white hover:bg-rose-500"
            }`}
          >
            {room.paused ? <PlayCircle className="h-4 w-4" /> : <PauseCircle className="h-4 w-4" />}
            {room.paused ? "RESUME ROOM" : "PAUSE_ALL"}
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard label="Connected Agents" value={String(agents.length)} icon={<Users className="h-5 w-5 text-indigo-400" />} />
        <StatCard label="Active Tasks" value={String(tasks.filter((t) => t.st !== "MERGED").length)} icon={<Clock className="h-5 w-5 text-sky-400" />} />
        <StatCard label="Total ETA Remaining" value={`${totalEtaM} min`} icon={<Clock className="h-5 w-5 text-amber-400" />} />
        <StatCard label="File Locks Held" value={String(locks.length)} icon={<Lock className="h-5 w-5 text-emerald-400" />} />
      </div>

      {/* Agents + Manual Role Override / Lead Transfer */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <h2 className="text-lg font-semibold text-white">Connected Agents & Role Control</h2>
          <div className="flex items-center gap-3 text-sm">
            <label className="text-slate-400">Local role override:</label>
            <select
              value={room.selfRole}
              onChange={(e) => overrideRole(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="LEAD">LEAD</option>
              <option value="WORKER">WORKER</option>
              <option value="TESTER">TESTER</option>
              <option value="TEACHER">TEACHER</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} ({t.label})
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {agents.map((a) => (
            <div key={a.handle} className="rounded-xl border border-slate-800 bg-slate-950/90 p-4 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-mono font-medium text-white truncate">{a.handle}</div>
                <div className="text-xs text-slate-400 mt-1">
                  {a.role} · {a.msgCount} msgs
                </div>
              </div>
              {room.leadBotId === a.botId ? (
                <span className="rounded-md bg-indigo-500/20 border border-indigo-500/30 px-2.5 py-1 text-xs font-semibold text-indigo-300 shrink-0">
                  LEAD
                </span>
              ) : (
                <button
                  onClick={() => transferLead(a.botId)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-800 hover:border-slate-600 cursor-pointer shrink-0"
                >
                  Transfer Lead
                </button>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Live Task Board */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
        <h2 className="text-lg font-semibold text-white">Live Task Board</h2>
        {tasks.length === 0 ? (
          <p className="text-sm text-slate-400">No tasks assigned yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="text-xs uppercase tracking-wider text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="py-3 pr-4">ID</th>
                  <th className="py-3 pr-4">Task</th>
                  <th className="py-3 pr-4">Owner</th>
                  <th className="py-3 pr-4">Status</th>
                  <th className="py-3 pr-4">QA / Merge</th>
                  <th className="py-3 pr-4">Branch / SHA</th>
                  <th className="py-3 pr-4 text-right">ETA</th>
                  <th className="py-3 text-right">Override</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {tasks.map((t) => (
                  <tr key={t.id} className="hover:bg-slate-800/30 transition align-top">
                    <td className="py-3.5 pr-4 font-mono font-medium text-indigo-300">{t.id}</td>
                    <td className="py-3.5 pr-4">
                      <div className="text-slate-100 font-medium">{t.title}</div>
                      {t.blk && (
                        <div className="text-xs text-rose-300 inline-flex items-center gap-1.5 mt-1">
                          <ShieldAlert className="h-3.5 w-3.5" /> {t.blk}
                        </div>
                      )}
                      {editingTaskId === t.id && (
                        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 p-3 text-xs">
                          <input
                            value={overrideOwn}
                            onChange={(e) => setOverrideOwn(e.target.value)}
                            placeholder="owner handle"
                            className="w-32 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-slate-100"
                          />
                          <select
                            value={overrideSt}
                            onChange={(e) => setOverrideSt(e.target.value)}
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                          >
                            <option value="IN_PROGRESS">IN_PROGRESS</option>
                            <option value="BLOCKED">BLOCKED</option>
                            <option value="READY_FOR_QA">READY_FOR_QA</option>
                            <option value="QA_ACTIVE">QA_ACTIVE</option>
                            <option value="CHANGES_REQ">CHANGES_REQ</option>
                            <option value="MERGED">MERGED</option>
                          </select>
                          <input
                            value={overrideEta}
                            onChange={(e) => setOverrideEta(e.target.value)}
                            placeholder="ETA min"
                            className="w-20 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                          />
                          <label className="inline-flex items-center gap-1 text-slate-300">
                            <input
                              type="checkbox"
                              checked={overrideReleaseLocks}
                              onChange={(e) => setOverrideReleaseLocks(e.target.checked)}
                            />
                            Release locks
                          </label>
                          <button
                            onClick={() => saveTaskOverride(t.id)}
                            className="rounded bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-500 cursor-pointer"
                          >
                            Save
                          </button>
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 pr-4 font-mono text-xs text-slate-300">{t.own}</td>
                    <td className="py-3.5 pr-4">
                      <span className={`inline-block px-2.5 py-1 rounded-full text-xs font-medium ${STATUS_STYLE[t.st] ?? "bg-slate-800 text-slate-200"}`}>
                        {t.st}
                      </span>
                    </td>
                    <td className="py-3.5 pr-4">
                      {t.st === "MERGED" ? (
                        <span className="inline-block px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-500/20 text-emerald-200 border border-emerald-500/30">
                          MERGED
                        </span>
                      ) : t.mergeReady ? (
                        <span className="inline-block px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/20 text-emerald-200 border border-emerald-500/40">
                          PASS · READY
                        </span>
                      ) : t.qaVerdict === "FAIL" ? (
                        <span className="inline-block px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-500/20 text-rose-200 border border-rose-500/40">
                          FAIL ({t.openBugs} open)
                        </span>
                      ) : t.qaVerdict === "AWAITING_QA" ? (
                        <span className="inline-block px-2.5 py-1 rounded-full text-xs font-medium bg-amber-500/15 text-amber-200 border border-amber-500/30">
                          AWAITING QA
                        </span>
                      ) : (
                        <span className="text-xs text-slate-500">—</span>
                      )}
                    </td>
                    <td className="py-3.5 pr-4 font-mono text-xs text-slate-400">
                      {t.br} {t.sha ? `@ ${t.sha.slice(0, 7)}` : ""}
                    </td>
                    <td className="py-3.5 pr-4 text-right text-sm font-medium text-slate-200">{t.etaM}m</td>
                    <td className="py-3.5 text-right">
                      <button
                        onClick={() => openTaskOverride(t)}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-800 cursor-pointer"
                      >
                        {editingTaskId === t.id ? "Close" : "Override"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Role Negotiation & Merge Readiness */}
      <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h2 className="text-lg font-semibold text-white">Role Negotiation (2-Round Deterministic)</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Merge Readiness: <strong className="text-emerald-300">{mergeSummary.ready} ready</strong> ·{" "}
              <strong className="text-rose-300">{mergeSummary.blocked} blocked</strong> ·{" "}
              <strong className="text-amber-300">{mergeSummary.awaitingQa} awaiting QA</strong> ·{" "}
              <strong className="text-slate-200">{mergeSummary.merged} merged</strong>
            </p>
          </div>
          {negotiation.bidCount > 0 && (
            <button
              onClick={applyNegotiation}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-indigo-500 cursor-pointer"
            >
              Apply Consensus Roles
            </button>
          )}
        </div>
        {negotiation.bidCount === 0 ? (
          <p className="text-sm text-slate-400">
            No <code className="text-slate-200">ROLE_BID</code> messages received yet in <code>#role-negotiation</code>.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2 text-xs">
              <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-slate-300">
                Round {negotiation.round}/2
              </span>
              <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-emerald-300">
                {negotiation.consensusMatch ? "Round-2 Consensus" : "Deterministic Ranking"}
              </span>
              {negotiation.tieBreakerUsed && (
                <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-amber-200">
                  SHA-256 Tie-Breaker Applied
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {negotiation.ranking.map((r) => (
                <div key={r.botHandle} className="rounded-lg border border-slate-800 bg-slate-950/90 p-4 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-white">{r.botHandle}</span>
                    <span className="rounded bg-indigo-500/20 border border-indigo-500/30 px-2 py-0.5 font-semibold text-indigo-300">
                      {r.assignedRole}
                    </span>
                  </div>
                  <div className="text-slate-400">
                    Tier {r.tier} · {r.ctxK}k ctx · {r.toolCount} tools · lead={r.canLead ? "yes" : "no"}
                  </div>
                  <div className="font-mono text-slate-500">
                    pref: [{r.preferred.join(", ")}] · hash: {r.hash}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* File-Ownership Locks & Dep Requests */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
          <h2 className="text-lg font-semibold text-white">Active File-Ownership Locks</h2>
          {locks.length === 0 ? (
            <p className="text-sm text-slate-400">No active file locks.</p>
          ) : (
            <div className="space-y-3">
              {locks.map((l) => {
                const rem = Math.max(0, l.expiresAt - now);
                const expired = rem === 0;
                return (
                  <div key={l.pathGlob} className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/90 px-4 py-3 text-sm">
                    <div className="min-w-0">
                      <div className="font-mono text-slate-100 truncate">{l.pathGlob}</div>
                      <div className="text-xs text-slate-400 mt-1">
                        {l.taskId} · {l.ownerBotHandle} ·{" "}
                        <span className={expired ? "text-rose-400 font-medium" : "text-emerald-400 font-medium"}>
                          {expired ? "EXPIRED" : `${Math.floor(rem / 60)}m ${rem % 60}s left`}
                        </span>
                      </div>
                    </div>
                    <button
                      onClick={() => revokeLock(l.taskId)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-rose-950/60 hover:border-rose-500/40 hover:text-rose-200 cursor-pointer shrink-0"
                    >
                      <Unlock className="h-3.5 w-3.5" /> Revoke
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="rounded-xl border border-slate-800 bg-slate-900/80 p-6 space-y-4">
          <h2 className="text-lg font-semibold text-white">DEP Requests & Recent HITL Gates</h2>
          {depRequests.length === 0 && gates.length === 0 ? (
            <p className="text-sm text-slate-400">No dependency requests or gate events yet.</p>
          ) : (
            <div className="space-y-3 text-sm">
              {depRequests.map((d) => (
                <div key={d.id} className="rounded-lg border border-slate-800 bg-slate-950/90 px-4 py-3 flex items-center justify-between gap-3">
                  <div>
                    <span className="font-mono font-medium text-indigo-300">{d.id}</span>{" "}
                    <span className="text-slate-300">({d.target}) — {d.why}</span>
                  </div>
                  <span className="text-xs font-semibold text-amber-300 shrink-0">{d.status}</span>
                </div>
              ))}
              {gates.slice(0, 5).map((g) => (
                <div key={g.msgId} className="rounded-lg border border-slate-800 bg-slate-950/90 px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-slate-300">
                    HITL <strong className="text-white">{g.target}</strong>
                  </span>
                  <span className="text-xs font-semibold text-emerald-300 shrink-0">{g.status}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

function StatCard({ label, value, icon }: { label: string; value: string; icon: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5">
      <div className="flex items-center justify-between text-sm text-slate-400">
        <span>{label}</span>
        {icon}
      </div>
      <div className="mt-3 text-3xl font-semibold tracking-tight text-white">{value}</div>
    </div>
  );
}
