import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronRight, FolderGit2, Plus, Server, Sparkles } from "lucide-react";
import {
  apiFetch,
  type BotGuildSummary,
  type RoleTemplate,
  type RoomRecord,
  type SetupStatus,
} from "../lib/api";
import { avatarInitials, friendlyRole, friendlyRoomPhase } from "../lib/format";
import { RoleTemplates } from "./RoleTemplates";

interface Props {
  rooms: RoomRecord[];
  guilds: BotGuildSummary[];
  activeRoomId: string | null;
  setupStatus: SetupStatus | null;
  templates: RoleTemplate[];
  onSelectRoom: (roomId: string) => void;
  onOpenSetup: () => void;
  onRefresh: () => void;
}

export function Settings({
  rooms,
  guilds,
  activeRoomId,
  setupStatus,
  templates,
  onSelectRoom,
  onOpenSetup,
  onRefresh,
}: Props) {
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const activeRoom = rooms.find((r) => r.roomId === activeRoomId) ?? rooms[0] ?? null;
  const [roomName, setRoomName] = useState(activeRoom?.name ?? "");
  const [repoPath, setRepoPath] = useState(activeRoom?.repoPath ?? "");
  const [repoUrl, setRepoUrl] = useState(activeRoom?.repoUrl ?? "");
  const [syncRepoUrl, setSyncRepoUrl] = useState(activeRoom?.syncRepoUrl ?? "");
  const [syncBranch, setSyncBranch] = useState(activeRoom?.syncBranch ?? "agent-room-artifacts");
  const [allowBots, setAllowBots] = useState((activeRoom?.allowlistBots ?? []).join(", "));
  const [allowUsers, setAllowUsers] = useState((activeRoom?.allowlistUsers ?? []).join(", "));
  const [savingRoom, setSavingRoom] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setRoomName(activeRoom?.name ?? "");
    setRepoPath(activeRoom?.repoPath ?? "");
    setRepoUrl(activeRoom?.repoUrl ?? "");
    setSyncRepoUrl(activeRoom?.syncRepoUrl ?? "");
    setSyncBranch(activeRoom?.syncBranch ?? "agent-room-artifacts");
    setAllowBots((activeRoom?.allowlistBots ?? []).join(", "));
    setAllowUsers((activeRoom?.allowlistUsers ?? []).join(", "));
    setSavedNotice(null);
    setSaveError(null);
  }, [activeRoom?.roomId, activeRoom?.updatedAt]);

  const saveRoomSettings = async () => {
    if (!activeRoom) return;
    setSavingRoom(true);
    setSavedNotice(null);
    setSaveError(null);
    try {
      await apiFetch(`/api/gui/rooms/${activeRoom.roomId}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: roomName.trim() || activeRoom.name,
          repoPath: repoPath.trim() || null,
          repoUrl: repoUrl.trim() || null,
          syncRepoUrl: syncRepoUrl.trim() || null,
          syncBranch: syncBranch.trim() || null,
          allowlistBots: allowBots.split(",").map((s) => s.trim()).filter(Boolean),
          allowlistUsers: allowUsers.split(",").map((s) => s.trim()).filter(Boolean),
        }),
      });
      setSavedNotice(
        repoPath.trim()
          ? "Saved! Agent rules (.cursorrules, CLAUDE.md, GEMINI.md, AGENTS.md) were synced to that folder."
          : "Room settings saved."
      );
      onRefresh();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Could not save room settings.");
    } finally {
      setSavingRoom(false);
    }
  };

  const botName =
    setupStatus?.botName ?? (setupStatus?.tokenConfigured ? "Your Discord Bot" : "No bot connected");
  const avatarUrl = setupStatus?.botAvatarUrl ?? null;

  return (
    <div className="space-y-8 max-w-3xl">
      <header className="pb-5 border-b border-zinc-800/80">
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-50">Settings</h1>
        <p className="text-sm text-zinc-400 mt-0.5">
          Manage your connected bot, project folder, rooms, and optional power-user controls.
        </p>
      </header>

      {/* Bot & Onboarding */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          {avatarUrl ? (
            <img
              src={avatarUrl}
              alt={botName}
              className="h-11 w-11 rounded-full object-cover ring-1 ring-zinc-700"
            />
          ) : (
            <div className="h-11 w-11 rounded-full bg-zinc-800 flex items-center justify-center text-sm font-semibold text-zinc-200">
              {avatarInitials(botName)}
            </div>
          )}
          <div>
            <div className="text-sm font-medium text-zinc-100">{botName}</div>
            <div className="text-xs text-zinc-400 mt-0.5">
              {setupStatus?.tokenConfigured
                ? "Bot token saved securely on this device"
                : "Finish guided setup to connect Discord"}
            </div>
          </div>
        </div>

        <button
          onClick={onOpenSetup}
          className="inline-flex items-center gap-2 rounded-lg bg-zinc-100 px-4 py-2 text-xs font-medium text-zinc-950 transition hover:bg-white cursor-pointer"
        >
          <Sparkles className="h-3.5 w-3.5" />
          Open Setup Wizard
        </button>
      </section>

      {/* Project Folder for Active Room */}
      {activeRoom && (
        <section className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-5 space-y-4">
          <div className="flex items-center gap-2.5">
            <FolderGit2 className="h-4 w-4 text-zinc-300" />
            <div>
              <h2 className="text-sm font-medium text-zinc-100">
                Project Folder — {activeRoom.name}
              </h2>
              <p className="text-xs text-zinc-500">
                Point this room to your local Git repository. Saving also syncs agent rules into that folder.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="sm:col-span-2 space-y-1">
              <label className="text-zinc-400">Local Git Repo Path</label>
              <input
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
                placeholder="e.g. C:\Users\you\projects\my-app"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-zinc-400">Project Display Name</label>
              <input
                value={roomName}
                onChange={(e) => setRoomName(e.target.value)}
                placeholder="My App"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-zinc-100 focus:border-zinc-500 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="text-zinc-400">GitHub Repo URL <span className="text-zinc-600">(optional)</span></label>
              <input
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
                placeholder="https://github.com/you/my-app"
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
              />
            </div>
          </div>

          {saveError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {saveError}
            </div>
          )}
          {savedNotice && (
            <div className="inline-flex items-center gap-1.5 text-xs text-emerald-300">
              <Check className="h-3.5 w-3.5" /> {savedNotice}
            </div>
          )}

          <div>
            <button
              onClick={saveRoomSettings}
              disabled={savingRoom}
              className="rounded-lg bg-zinc-100 px-4 py-2 text-xs font-medium text-zinc-950 transition hover:bg-white disabled:opacity-40 cursor-pointer"
            >
              {savingRoom ? "Saving..." : "Save Room Settings"}
            </button>
          </div>
        </section>
      )}

      {/* Project Rooms */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
            Your Project Rooms
          </h2>
          <button
            onClick={onOpenSetup}
            className="inline-flex items-center gap-1 text-xs font-medium text-zinc-300 hover:text-white cursor-pointer"
          >
            <Plus className="h-3.5 w-3.5" /> New Room
          </button>
        </div>

        {rooms.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-800 bg-zinc-900/30 p-8 text-center text-sm text-zinc-400">
            No project rooms yet. Use the Setup Wizard to pick a Discord server and start one.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {rooms.map((r) => {
              const guild = guilds.find((g) => g.id === r.roomId);
              const badge = friendlyRoomPhase(r);
              return (
                <button
                  key={r.roomId}
                  onClick={() => onSelectRoom(r.roomId)}
                  className={`rounded-xl border p-4 text-left transition cursor-pointer ${
                    r.roomId === activeRoomId
                      ? "border-zinc-500 bg-zinc-800/60"
                      : "border-zinc-800 bg-zinc-900/40 hover:border-zinc-700"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      {guild?.iconUrl ? (
                        <img src={guild.iconUrl} alt={guild.name} className="h-7 w-7 rounded-lg shrink-0" />
                      ) : (
                        <div className="h-7 w-7 rounded-lg bg-zinc-800 flex items-center justify-center text-zinc-400 shrink-0">
                          <Server className="h-4 w-4" />
                        </div>
                      )}
                      <span className="text-sm font-medium text-zinc-100 truncate">{r.name}</span>
                    </div>
                    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium shrink-0 ${badge.tone}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="mt-2.5 text-xs text-zinc-500 truncate">
                    {guild?.name ? `${guild.name} · ` : ""}Your role: {friendlyRole(r.selfRole)}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Advanced Accordion (Sync Repo, Allowlists & Custom Roles) */}
      <section className="rounded-2xl border border-zinc-800 bg-zinc-900/40 overflow-hidden">
        <button
          onClick={() => setAdvancedOpen((v) => !v)}
          className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-zinc-800/30 transition cursor-pointer"
        >
          <div>
            <div className="text-sm font-medium text-zinc-100">Advanced</div>
            <div className="text-xs text-zinc-500 mt-0.5">
              Room sync repo, allowlists, custom roles, and tool permissions
            </div>
          </div>
          {advancedOpen ? (
            <ChevronDown className="h-4 w-4 text-zinc-400" />
          ) : (
            <ChevronRight className="h-4 w-4 text-zinc-400" />
          )}
        </button>

        {advancedOpen && (
          <div className="px-5 pb-6 pt-4 border-t border-zinc-800/80 space-y-6">
            {activeRoom && (
              <div className="space-y-3 pb-6 border-b border-zinc-800/80">
                <h3 className="text-sm font-medium text-zinc-100">
                  Sync &amp; Access — {activeRoom.name}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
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
                <button
                  onClick={saveRoomSettings}
                  disabled={savingRoom}
                  className="rounded-lg bg-zinc-100 px-4 py-2 text-xs font-medium text-zinc-950 hover:bg-white disabled:opacity-40 cursor-pointer"
                >
                  {savingRoom ? "Saving..." : "Save Advanced Settings"}
                </button>
              </div>
            )}

            <div>
              <h3 className="text-sm font-medium text-zinc-100 mb-3">Custom Roles</h3>
              <RoleTemplates templates={templates} onRefresh={onRefresh} />
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
