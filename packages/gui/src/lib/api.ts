export interface RoomRecord {
  roomId: string;
  name: string;
  repoUrl: string | null;
  repoPath: string | null;
  syncRepoUrl?: string | null;
  syncBranch?: string | null;
  paused: boolean;
  phase: string;
  leadBotId: string | null;
  selfBotId: string | null;
  selfBotHandle: string;
  selfRole: string;
  channels: Record<string, string>;
  allowlistBots: string[];
  allowlistUsers: string[];
  updatedAt: number;
}

export interface RoomDashboard {
  room: RoomRecord;
  agents: Array<{
    botId: string;
    handle: string;
    displayName?: string;
    avatarUrl?: string | null;
    role: string;
    online?: boolean;
    presence?: "online" | "idle" | "dnd" | "offline";
    lastSeen: number;
    msgCount: number;
  }>;
  manifest: { msgId: string; ts: number; data: Record<string, unknown> } | null;
  contracts: Array<{ msgId: string; ts: number; data: Record<string, unknown> }>;
  tasks: Array<{
    id: string;
    title: string;
    own: string;
    br: string;
    st: string;
    pct: number;
    etaM: number;
    locks: string[];
    sha?: string;
    qaSha?: string;
    qaVerdict: "NONE" | "AWAITING_QA" | "FAIL" | "PASS_WITH_WARN" | "PASS";
    qaReportSha?: string;
    openBugs: number;
    mergeReady: boolean;
    blk?: string;
    ac: string[];
    updatedAt: number;
  }>;
  mergeSummary: {
    ready: number;
    blocked: number;
    awaitingQa: number;
    merged: number;
  };
  negotiation: {
    round: 0 | 1 | 2;
    finalized: boolean;
    consensusMatch: boolean;
    tieBreakerUsed: boolean;
    leadBotId: string | null;
    leadBotHandle: string | null;
    assignments: Record<string, string>;
    ranking: Array<{
      botId: string;
      botHandle: string;
      round: 1 | 2;
      preferred: string[];
      canLead: boolean;
      tier: string;
      ctxK: number;
      toolCount: number;
      hash: string;
      score: number;
      assignedRole: string;
    }>;
    bidCount: number;
  };
  workflowPrompts: Array<{
    role: "LEAD" | "WORKER" | "TESTER" | "TEACHER";
    title: string;
    summary: string;
    prompt: string;
  }>;
  totalEtaM: number;
  locks: Array<{
    pathGlob: string;
    taskId: string;
    ownerBotHandle: string;
    expiresAt: number;
    expired: boolean;
    remainingS: number;
  }>;
  bugs: Array<{ msgId: string; ts: number; data: Record<string, unknown> }>;
  gates: Array<{ msgId: string; target: string; status: string; ts: number; by?: string }>;
  depRequests: Array<{ id: string; task: string; target: string; why: string; status: string; pkgs: string[] }>;
  teacherNotes: Array<{
    id: string;
    title: string;
    markdown: string;
    refIds: string[];
    concepts: string[];
    authorHandle: string;
    ts: number;
  }>;
  cursors: Record<string, string>;
}

export interface SetupStatus {
  ok: boolean;
  version: string;
  tokenConfigured: boolean;
  secretBackend: string;
  discordConnected: boolean;
  mockMode?: boolean;
  botId: string | null;
  clientId?: string | null;
  botName?: string | null;
  botAvatarUrl?: string | null;
  messageContentIntent?: boolean | null;
  mcpConfigs: {
    claude: unknown;
    cursor: unknown;
    zed: unknown;
    antigravity?: unknown;
  };
}

export interface BotGuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
}

export interface EditorInfo {
  id: "claude" | "cursor" | "zed" | "antigravity";
  name: string;
  configPath: string;
  detected: boolean;
  connected: boolean;
}

export interface PreflightReport {
  ok: boolean;
  tokenValid: boolean;
  botId?: string;
  clientId?: string;
  botName?: string;
  botTag?: string;
  botAvatarUrl?: string;
  messageContentIntent: boolean;
  guildAccessible?: boolean;
  guildName?: string;
  missingPermissions: string[];
  notes: string[];
}

export interface RoleTemplate {
  id: string;
  label: string;
  subscriptions: string[];
  allowedTools?: string[];
  promptTemplate: string;
  updatedAt: number;
}

const TOKEN_STORAGE_KEY = "agentroom_daemon_token";

export function normalizeDaemonToken(raw: string): string {
  let t = raw.trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    t = t.slice(1, -1).trim();
  }
  if (/^bearer\s+/i.test(t)) {
    t = t.replace(/^bearer\s+/i, "").trim();
  }
  return t;
}

export function captureTokenFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const fromUrl = params.get("token");
  if (fromUrl) {
    const cleanToken = normalizeDaemonToken(fromUrl);
    localStorage.setItem(TOKEN_STORAGE_KEY, cleanToken);
    sessionStorage.setItem(TOKEN_STORAGE_KEY, cleanToken);
    params.delete("token");
    const clean = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}${window.location.hash}`;
    window.history.replaceState({}, "", clean);
    return cleanToken;
  }
  return localStorage.getItem(TOKEN_STORAGE_KEY) ?? sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    const cleanToken = normalizeDaemonToken(token);
    localStorage.setItem(TOKEN_STORAGE_KEY, cleanToken);
    sessionStorage.setItem(TOKEN_STORAGE_KEY, cleanToken);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY) ?? sessionStorage.getItem(TOKEN_STORAGE_KEY);
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getStoredToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json().catch(() => ({ ok: false, msg: `HTTP ${res.status}` }))) as T & {
    ok?: boolean;
    msg?: string;
  };
  if (!res.ok) {
    throw new Error(body.msg ?? `Request failed (${res.status})`);
  }
  return body;
}

export interface GuiWsMessage {
  type: string;
  roomId?: string;
  channelKey?: string;
  discordConnected?: boolean;
}

export function connectGuiWs(
  onEvent: (ev: GuiWsMessage) => void,
  onStatus: (connected: boolean) => void
): () => void {
  const token = getStoredToken();
  if (!token) {
    onStatus(false);
    return () => {};
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  let ws: WebSocket | null = null;
  let closedByCaller = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const connect = () => {
    if (closedByCaller) return;
    ws = new WebSocket(`${proto}//${window.location.host}/api/gui/ws?token=${encodeURIComponent(token)}`);
    ws.onopen = () => {
      attempt = 0;
      onStatus(true);
    };
    ws.onclose = () => {
      onStatus(false);
      if (closedByCaller) return;
      const delay = Math.min(10_000, 600 * 2 ** attempt);
      attempt += 1;
      timer = setTimeout(connect, delay);
    };
    ws.onerror = () => {
      try {
        ws?.close();
      } catch {
        // ignore
      }
    };
    ws.onmessage = (evt) => {
      try {
        const data = JSON.parse(String(evt.data)) as GuiWsMessage;
        onEvent(data);
      } catch {
        // ignore malformed frames
      }
    };
  };

  connect();
  return () => {
    closedByCaller = true;
    if (timer) clearTimeout(timer);
    ws?.close();
  };
}
