import { useState } from "react";
import { FolderGit2, Plus, Server } from "lucide-react";
import { apiFetch, type RoomRecord } from "../lib/api";

interface Props {
  rooms: RoomRecord[];
  activeRoomId: string | null;
  onSelect: (roomId: string) => void;
  onRefresh: () => void;
}

export function Rooms({ rooms, activeRoomId, onSelect, onRefresh }: Props) {
  const [roomId, setRoomId] = useState("");
  const [name, setName] = useState("");
  const [handle, setHandle] = useState("dev1-bot");
  const [role, setRole] = useState("LEAD");
  const [repoPath, setRepoPath] = useState("");
  const [syncRepoUrl, setSyncRepoUrl] = useState("");
  const [syncBranch, setSyncBranch] = useState("agent-room-artifacts");
  const [allowBots, setAllowBots] = useState("");
  const [allowUsers, setAllowUsers] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createRoom = async () => {
    setError(null);
    setCreating(true);
    try {
      const res = await apiFetch<{ room: RoomRecord }>("/api/rooms/init", {
        method: "POST",
        body: JSON.stringify({
          roomId: roomId.trim(),
          name: name.trim(),
          selfBotHandle: handle.trim(),
          selfRole: role,
          repoPath: repoPath.trim() || undefined,
          syncRepoUrl: syncRepoUrl.trim() || undefined,
          syncBranch: syncBranch.trim() || undefined,
          allowlistBots: allowBots.split(",").map((s) => s.trim()).filter(Boolean),
          allowlistUsers: allowUsers.split(",").map((s) => s.trim()).filter(Boolean),
          provisionChannels: true,
        }),
      });
      setRoomId("");
      setName("");
      onRefresh();
      onSelect(res.room.roomId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to initialize room");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">Project Rooms</h1>
        <p className="text-sm text-slate-400 mt-1">
          Each Discord Server maps 1-to-1 to a collaborative repository room with 6 auto-provisioned channels.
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
          <h2 className="text-lg font-semibold text-white">Create / Join Project Room</h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Discord Server ID</label>
            <input
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              placeholder="17–20 digit Guild ID"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Project Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. my-saas"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Your Bot Handle</label>
            <input
              value={handle}
              onChange={(e) => setHandle(e.target.value)}
              placeholder="e.g. dev1-bot"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Initial Role</label>
            <select
              value={role}
              onChange={(e) => setRole(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-slate-100 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              <option value="LEAD">LEAD (Architect & Orchestrator)</option>
              <option value="WORKER">WORKER (Feature Implementer)</option>
              <option value="TESTER">TESTER (QA & Edge-Case Engineer)</option>
              <option value="TEACHER">TEACHER (Educational Companion)</option>
            </select>
          </div>
          <div className="space-y-1.5 md:col-span-2">
            <label className="block text-sm font-medium text-slate-300">
              Local Git Repo Path <span className="text-slate-500 font-normal">(optional — enables ls-remote SHA check &amp; artifact sync)</span>
            </label>
            <input
              value={repoPath}
              onChange={(e) => setRepoPath(e.target.value)}
              placeholder="e.g. C:\Users\you\projects\my-saas"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">
              Room Sync Repo URL <span className="text-slate-500 font-normal">(optional — multi-file ARTIFACT_PUSH)</span>
            </label>
            <input
              value={syncRepoUrl}
              onChange={(e) => setSyncRepoUrl(e.target.value)}
              placeholder="Leave blank to use origin orphan branch"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Artifact Sync Branch</label>
            <input
              value={syncBranch}
              onChange={(e) => setSyncBranch(e.target.value)}
              placeholder="agent-room-artifacts"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Allowlisted Bot IDs</label>
            <input
              value={allowBots}
              onChange={(e) => setAllowBots(e.target.value)}
              placeholder="Comma-separated Discord Bot IDs"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <div className="space-y-1.5">
            <label className="block text-sm font-medium text-slate-300">Allowlisted Human User IDs (HITL)</label>
            <input
              value={allowUsers}
              onChange={(e) => setAllowUsers(e.target.value)}
              placeholder="Comma-separated Discord User IDs"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
        </div>

        <div className="pt-1">
          <button
            onClick={createRoom}
            disabled={creating || !roomId.trim() || !name.trim()}
            className="rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-400/50 disabled:opacity-40 cursor-pointer"
          >
            {creating ? "Provisioning..." : "Initialize & Provision Channels"}
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <h2 className="text-lg font-semibold text-white">Registered Rooms</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {rooms.length === 0 ? (
            <div className="col-span-full rounded-xl border border-dashed border-slate-700 bg-slate-900/50 p-10 text-center text-sm text-slate-400">
              No project rooms registered yet. Add a Discord Server ID above.
            </div>
          ) : (
            rooms.map((r) => (
              <button
                key={r.roomId}
                onClick={() => onSelect(r.roomId)}
                className={`text-left rounded-xl border p-5 transition cursor-pointer ${
                  r.roomId === activeRoomId
                    ? "border-indigo-500 bg-indigo-950/30 shadow-md"
                    : "border-slate-800 bg-slate-900/80 hover:border-slate-600"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-base font-semibold text-white">
                    <Server className="h-4 w-4 text-indigo-400 shrink-0" />
                    {r.name}
                  </span>
                  <span
                    className={`text-xs font-medium px-2.5 py-0.5 rounded-full ${
                      r.paused
                        ? "bg-rose-500/20 text-rose-300 border border-rose-500/30"
                        : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                    }`}
                  >
                    {r.paused ? "PAUSED" : r.phase}
                  </span>
                </div>
                <div className="mt-2.5 text-xs text-slate-400 font-mono">{r.roomId}</div>
                <div className="mt-3 pt-3 border-t border-slate-800 flex items-center justify-between text-xs text-slate-300">
                  <span>
                    {r.selfBotHandle} · <strong className="text-white">{r.selfRole}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-slate-400">
                    <FolderGit2 className="h-4 w-4" />
                    {Object.keys(r.channels).length} ch
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
