import { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  Bug,
  LayoutDashboard,
  Layers,
  Server,
  Settings,
  Wifi,
  WifiOff,
} from "lucide-react";
import {
  apiFetch,
  captureTokenFromUrl,
  connectGuiWs,
  normalizeDaemonToken,
  setStoredToken,
  type RoleTemplate,
  type RoomDashboard,
  type RoomRecord,
  type SetupStatus,
} from "./lib/api";
import { Dashboard } from "./pages/Dashboard";
import { QaBoard } from "./pages/QaBoard";
import { RoleTemplates } from "./pages/RoleTemplates";
import { Rooms } from "./pages/Rooms";
import { SetupWizard } from "./pages/SetupWizard";
import { TeacherFeed } from "./pages/TeacherFeed";

type Tab = "dashboard" | "rooms" | "qa" | "teacher" | "roles" | "setup";

export function App() {
  const [token, setToken] = useState<string | null>(() => captureTokenFromUrl());
  const [tokenDraft, setTokenDraft] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [tab, setTab] = useState<Tab>("dashboard");
  const [rooms, setRooms] = useState<RoomRecord[]>([]);
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<RoomDashboard | null>(null);
  const [setupStatus, setSetupStatus] = useState<SetupStatus | null>(null);
  const [templates, setTemplates] = useState<RoleTemplate[]>([]);
  const [wsOnline, setWsOnline] = useState(false);

  const loadGlobal = useCallback(async () => {
    if (!token) return;
    const [rRes, sRes, tRes] = await Promise.all([
      apiFetch<{ rooms: RoomRecord[] }>("/api/rooms"),
      apiFetch<SetupStatus>("/api/gui/setup/status"),
      apiFetch<{ templates: RoleTemplate[] }>("/api/gui/role-templates"),
    ]);
    setRooms(rRes.rooms);
    setSetupStatus(sRes);
    setTemplates(tRes.templates);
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
        const msg = err instanceof Error ? err.message : "Failed to reach local daemon";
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
      if (ev.type === "ROOM_UPDATED" || ev.type === "TEACHER_NOTE") {
        void loadGlobal();
        if (!ev.roomId || ev.roomId === activeRoomId) {
          void loadSnapshot(activeRoomId);
        }
      } else if (ev.type === "ROLE_TEMPLATES_UPDATED" || ev.type === "SETUP_UPDATED") {
        void loadGlobal();
      }
    }, setWsOnline);
  }, [token, activeRoomId, loadGlobal, loadSnapshot]);

  if (!token) {
    const submitToken = () => {
      const t = normalizeDaemonToken(tokenDraft);
      if (!t) {
        setAuthError("Please paste the daemon bearer token from daemon.json.");
        return;
      }
      setAuthError(null);
      setStoredToken(t);
      setToken(t);
    };

    return (
      <div className="min-h-screen w-full flex items-center justify-center bg-slate-950 p-6 lg:p-10">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitToken();
          }}
          className="w-full max-w-lg rounded-2xl border border-slate-800 bg-slate-900/90 p-8 shadow-2xl space-y-5"
        >
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-tight text-white">
              AgentRoom Local Control Plane
            </h1>
            <p className="text-sm leading-relaxed text-slate-400">
              Open the URL printed by{" "}
              <code className="rounded bg-slate-950 px-1.5 py-0.5 text-indigo-300 border border-slate-800">
                agentroom gui
              </code>
              , or paste the loopback bearer token from{" "}
              <code className="rounded bg-slate-950 px-1.5 py-0.5 text-slate-300 border border-slate-800">
                ~/.agentroom/daemon.json
              </code>
              .
            </p>
          </div>
          {authError && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/50 px-4 py-3 text-sm text-rose-200">
              {authError}
            </div>
          )}
          <div className="space-y-2">
            <label className="block text-sm font-medium text-slate-300">
              Daemon Bearer Token
            </label>
            <input
              type="password"
              value={tokenDraft}
              onChange={(e) => setTokenDraft(e.target.value)}
              placeholder="Paste token from daemon.json"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm font-mono text-slate-100 placeholder:text-slate-500 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            />
          </div>
          <button
            type="submit"
            disabled={connecting}
            className="w-full rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-400/50 disabled:opacity-50 cursor-pointer"
          >
            {connecting ? "Connecting..." : "Connect to Local Daemon"}
          </button>
        </form>
      </div>
    );
  }

  const navItems: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: "dashboard", label: "Dashboard", icon: <LayoutDashboard className="h-5 w-5 shrink-0" /> },
    { id: "rooms", label: "Rooms", icon: <Server className="h-5 w-5 shrink-0" /> },
    { id: "qa", label: "QA & Bugs", icon: <Bug className="h-5 w-5 shrink-0" /> },
    { id: "teacher", label: "Teacher Feed", icon: <BookOpen className="h-5 w-5 shrink-0" /> },
    { id: "roles", label: "Role Templates", icon: <Layers className="h-5 w-5 shrink-0" /> },
    { id: "setup", label: "Bot Setup", icon: <Settings className="h-5 w-5 shrink-0" /> },
  ];

  return (
    <div className="min-h-screen w-full flex bg-slate-950 text-slate-100">
      <aside className="w-64 shrink-0 border-r border-slate-800 bg-slate-950/95 flex flex-col sticky top-0 h-screen">
        <div className="px-6 py-5 border-b border-slate-800">
          <div className="text-xl font-semibold tracking-tight text-white">AgentRoom</div>
          <div className="text-xs text-slate-400 mt-1.5 flex items-center gap-2">
            {wsOnline ? (
              <>
                <Wifi className="h-4 w-4 text-emerald-400 shrink-0" />
                <span>Live daemon connected</span>
              </>
            ) : (
              <>
                <WifiOff className="h-4 w-4 text-amber-400 shrink-0" />
                <span>Reconnecting...</span>
              </>
            )}
          </div>
        </div>

        {rooms.length > 0 && (
          <div className="px-4 py-4 border-b border-slate-800">
            <label className="text-xs font-medium uppercase tracking-wider text-slate-400 block mb-2">
              Active Room
            </label>
            <select
              value={activeRoomId ?? ""}
              onChange={(e) => setActiveRoomId(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 transition focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              {rooms.map((r) => (
                <option key={r.roomId} value={r.roomId}>
                  {r.name} ({r.selfRole})
                </option>
              ))}
            </select>
          </div>
        )}

        <nav className="p-3 space-y-1.5 flex-1 overflow-y-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`w-full flex items-center gap-3 rounded-lg px-4 py-2.5 text-sm font-medium transition cursor-pointer ${
                tab === item.id
                  ? "bg-indigo-600/20 text-indigo-200 border border-indigo-500/40 shadow-sm"
                  : "text-slate-300 hover:text-white hover:bg-slate-900 border border-transparent"
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>

        <div className="px-5 py-4 border-t border-slate-800 text-xs text-slate-400 flex items-center justify-between">
          <span>Discord Gateway</span>
          <span
            className={`inline-flex items-center gap-1.5 font-medium ${
              setupStatus?.discordConnected ? "text-emerald-400" : "text-amber-300"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                setupStatus?.discordConnected ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
            {setupStatus?.discordConnected ? "Online" : "Mock / Offline"}
          </span>
        </div>
      </aside>

      <main className="flex-1 min-w-0 w-full overflow-y-auto p-6 lg:p-8">
        <div className="w-full max-w-6xl mx-auto">
          {tab === "dashboard" && (
            <Dashboard
              snapshot={snapshot}
              templates={templates}
              mockMode={Boolean(setupStatus?.mockMode)}
              onRefresh={() => {
                void loadGlobal();
                void loadSnapshot(activeRoomId);
              }}
            />
          )}
          {tab === "rooms" && (
            <Rooms
              rooms={rooms}
              activeRoomId={activeRoomId}
              onSelect={(id) => {
                setActiveRoomId(id);
                setTab("dashboard");
              }}
              onRefresh={() => void loadGlobal()}
            />
          )}
          {tab === "qa" && <QaBoard snapshot={snapshot} />}
          {tab === "teacher" && <TeacherFeed snapshot={snapshot} />}
          {tab === "roles" && (
            <RoleTemplates templates={templates} onRefresh={() => void loadGlobal()} />
          )}
          {tab === "setup" && (
            <SetupWizard status={setupStatus} onRefresh={() => void loadGlobal()} />
          )}
        </div>
      </main>
    </div>
  );
}
