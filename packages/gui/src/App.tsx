import { useCallback, useEffect, useState } from "react";
import { Activity, Layers, Settings as SettingsIcon } from "lucide-react";
import {
  apiFetch,
  captureTokenFromUrl,
  connectGuiWs,
  normalizeDaemonToken,
  setStoredToken,
  type BotGuildSummary,
  type RoleTemplate,
  type RoomDashboard,
  type RoomRecord,
  type SetupStatus,
} from "./lib/api";
import { ActivityLearning } from "./pages/ActivityLearning";
import { Settings } from "./pages/Settings";
import { SetupWizard } from "./pages/SetupWizard";
import { Workspace } from "./pages/Workspace";

type Tab = "workspace" | "activity" | "settings";

export function App() {
  const [token, setToken] = useState<string | null>(() => captureTokenFromUrl());
  const [tokenDraft, setTokenDraft] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [tab, setTab] = useState<Tab>("workspace");
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardDismissed, setWizardDismissed] = useState(false);

  const [rooms, setRooms] = useState<RoomRecord[]>([]);
  const [guilds, setGuilds] = useState<BotGuildSummary[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<RoomDashboard | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [templates, setTemplates] = useState<RoleTemplate[]>([]);
  const [wsOnline, setWsOnline] = useState(false);
  const [liveDiscordConnected, setLiveDiscordConnected] = useState<boolean | null>(null);

  const loadGlobal = useCallback(async () => {
    if (!token) return;
    const [rRes, sRes, tRes, gRes] = await Promise.all([
      apiFetch<{ rooms: RoomRecord[] }>("/api/rooms"),
      apiFetch<SetupStatus>("/api/gui/setup/status"),
      apiFetch<{ templates: RoleTemplate[] }>("/api/gui/role-templates"),
      apiFetch<{ guilds: BotGuildSummary[] }>("/api/setup/guilds").catch(() => ({ guilds: [] })),
    ]);
    setRooms(rRes.rooms);
    setSetupStatus(sRes);
    setLiveDiscordConnected(sRes.discordConnected);
    setTemplates(tRes.templates);
    setGuilds(gRes.guilds);
    setActiveRoomId((prev) => prev ?? rRes.rooms[0]?.roomId ?? null);
  }, [token]);

  const loadSnapshot = useCallback(
    async (rid: string | null) => {
      if (!token || !rid) {
        setSnapshot(null);
        return;
      }
      try {
        const res = await apiFetch<{ snapshot: RoomDashboard }>(`/api/gui/rooms/${rid}/snapshot`);
        setSnapshot(res.snapshot);
      } catch {
        setSnapshot(null);
      }
    },
    [token]
  );

  useEffect(() => {
    if (!token) return;
    setConnecting(true);
    setAuthError(null);
    void loadGlobal()
      .catch((err) => {
        const msg = err instanceof Error ? err.message : "Could not reach local AgentRoom service.";
        setAuthError(msg);
        setStoredToken(null);
        setToken(null);
      })
      .finally(() => {
        setConnecting(false);
      });
  }, [token, loadGlobal]);

  useEffect(() => {
    void loadSnapshot(activeRoomId);
  }, [activeRoomId, loadSnapshot]);

  useEffect(() => {
    if (!token) return;
    return connectGuiWs((ev) => {
      if (ev.type === "DISCORD_STATUS" && typeof ev.discordConnected === "boolean") {
        setLiveDiscordConnected(ev.discordConnected);
      } else if (
        ev.type === "ROOM_UPDATED" ||
        ev.type === "ROOM_STATE_SYNC" ||
        ev.type === "MEMBER_UPDATE" ||
        ev.type === "TASK_UPDATE" ||
        ev.type === "TEACHER_NOTE"
      ) {
        void loadGlobal();
        if (!ev.roomId || ev.roomId === activeRoomId) {
          void loadSnapshot(activeRoomId);
        }
      } else if (ev.type === "ROLE_TEMPLATES_UPDATED" || ev.type === "SETUP_UPDATED") {
        void loadGlobal();
      }
    }, setWsOnline);
  }, [token, activeRoomId, loadGlobal, loadSnapshot]);

  // First-launch onboarding: automatically show the 4-step wizard until bot + room exist
  const needsOnboarding =
    setupStatus !== null && !wizardDismissed && (!setupStatus.tokenConfigured || rooms.length === 0);
  const showWizard = wizardOpen || needsOnboarding;

  if (!token) {
    const submitToken = () => {
      const t = normalizeDaemonToken(tokenDraft);
      if (!t) {
        setAuthError("Please paste your access key to open AgentRoom.");
        return;
      }
      setAuthError(null);
      setStoredToken(t);
      setToken(t);
    };

    return (
      <div className="min-h-screen w-full flex items-center justify-center bg-zinc-950 p-6">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitToken();
          }}
          className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900/80 p-8 shadow-2xl space-y-5"
        >
          <div className="space-y-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-white">Welcome to VibeSync</h1>
            <p className="text-sm text-zinc-400">
              Open the desktop app or paste your local access key to continue.
            </p>
          </div>
          {authError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-sm text-rose-200">
              {authError}
            </div>
          )}
          <input
            type="password"
            value={tokenDraft}
            onChange={(e) => setTokenDraft(e.target.value)}
            placeholder="Local access key"
            className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-zinc-500 focus:outline-none"
          />
          <button
            type="submit"
            disabled={connecting}
            className="w-full rounded-lg bg-zinc-100 px-4 py-2.5 text-sm font-medium text-zinc-950 transition hover:bg-white disabled:opacity-50 cursor-pointer"
          >
            {connecting ? "Opening..." : "Continue"}
          </button>
        </form>
      </div>
    );
  }

  const navItems: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: "workspace", label: "Workspace", icon: <Layers className="h-4 w-4 shrink-0" /> },
    { id: "activity", label: "Activity & Learning", icon: <Activity className="h-4 w-4 shrink-0" /> },
    { id: "settings", label: "Settings", icon: <SettingsIcon className="h-4 w-4 shrink-0" /> },
  ];

  // Single accurate connection pill bound directly to live discord.js ready state + WS health
  const discordReady = liveDiscordConnected ?? Boolean(setupStatus?.discordConnected);
  const isConnected = wsOnline && (discordReady || Boolean(setupStatus?.mockMode));

  return (
    <div className="min-h-screen w-full flex bg-zinc-950 text-zinc-100">
      <aside className="w-60 shrink-0 border-r border-zinc-800/80 bg-zinc-950 flex flex-col sticky top-0 h-screen">
        <div className="px-5 py-5 flex items-center gap-2.5">
          <div className="h-6 w-6 rounded-md bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-[11px] font-bold text-white shrink-0">
            V
          </div>
          <span className="text-[15px] font-semibold tracking-tight text-white">VibeSync</span>
        </div>

        {rooms.length > 0 && (
          <div className="px-3 pb-4">
            <select
              value={activeRoomId ?? ""}
              onChange={(e) => {
                setActiveRoomId(e.target.value);
                setWizardOpen(false);
              }}
              aria-label="Active project"
              className="w-full rounded-lg border border-zinc-800 bg-zinc-900/90 px-3 py-2 text-sm font-medium text-zinc-100 transition hover:border-zinc-700 focus:border-zinc-600 focus:outline-none cursor-pointer"
            >
              {rooms.map((r) => (
                <option key={r.roomId} value={r.roomId}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <nav className="px-3 space-y-1 flex-1 overflow-y-auto">
          {navItems.map((item) => {
            const active = !showWizard && tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  setWizardOpen(false);
                  if (needsOnboarding) setWizardDismissed(true);
                  setTab(item.id);
                }}
                className={`w-full flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition cursor-pointer ${
                  active
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-400 hover:text-zinc-100 hover:bg-zinc-900/50"
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Single accurate connection pill in footer */}
        <div className="px-4 py-4 border-t border-zinc-800/80">
          <div className="inline-flex items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/80 px-3 py-1 text-xs font-medium">
            <span
              className={`h-2 w-2 rounded-full ${
                isConnected ? "bg-emerald-400" : "bg-zinc-500"
              }`}
            />
            <span className={isConnected ? "text-zinc-200" : "text-zinc-400"}>
              {isConnected ? "Connected" : "Offline"}
            </span>
          </div>
        </div>
      </aside>

      <main className="flex-1 min-w-0 w-full overflow-y-auto px-6 py-8 lg:px-10 lg:py-10">
        <div className="w-full max-w-5xl mx-auto">
          {showWizard ? (
            <SetupWizard
              status={setupStatus}
              guilds={guilds}
              onRefresh={loadGlobal}
              onDone={(roomId) => {
                if (roomId) setActiveRoomId(roomId);
                setWizardOpen(false);
                setWizardDismissed(true);
                setTab("workspace");
                void loadGlobal();
              }}
              onCancel={
                rooms.length > 0
                  ? () => {
                      setWizardOpen(false);
                      setWizardDismissed(true);
                    }
                  : undefined
              }
            />
          ) : tab === "workspace" ? (
            <Workspace
              snapshot={snapshot}
              templates={templates}
              guilds={guilds}
              setupStatus={setupStatus}
              onRefresh={() => {
                void loadGlobal();
                void loadSnapshot(activeRoomId);
              }}
              onOpenSetup={() => setWizardOpen(true)}
            />
          ) : tab === "activity" ? (
            <ActivityLearning snapshot={snapshot} setupStatus={setupStatus} />
          ) : (
            <Settings
              rooms={rooms}
              guilds={guilds}
              activeRoomId={activeRoomId}
              setupStatus={setupStatus}
              templates={templates}
              onSelectRoom={(id) => {
                setActiveRoomId(id);
                setTab("workspace");
              }}
              onOpenSetup={() => setWizardOpen(true)}
              onRefresh={() => void loadGlobal()}
            />
          )}
        </div>
      </main>
    </div>
  );
}
