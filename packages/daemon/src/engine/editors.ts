import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type EditorId = "claude" | "cursor" | "zed" | "antigravity";

export interface EditorInfo {
  id: EditorId;
  name: string;
  configPath: string;
  detected: boolean;
  connected: boolean;
}

function getEditorPaths(): Array<{ id: EditorId; name: string; configPath: string; detectDir: string; format: "mcpServers" | "context_servers" }> {
  const home = os.homedir();
  const appData = process.env.APPDATA ?? path.join(home, "AppData", "Roaming");
  if (process.platform === "win32") {
    return [
      {
        id: "antigravity",
        name: "Antigravity",
        configPath: path.join(home, ".gemini", "config", "mcp_config.json"),
        detectDir: path.join(home, ".gemini"),
        format: "mcpServers",
      },
      {
        id: "claude",
        name: "Claude Code",
        configPath: path.join(home, ".claude.json"),
        detectDir: path.join(home, ".claude"),
        format: "mcpServers",
      },
      {
        id: "cursor",
        name: "Cursor",
        configPath: path.join(home, ".cursor", "mcp.json"),
        detectDir: path.join(home, ".cursor"),
        format: "mcpServers",
      },
      {
        id: "zed",
        name: "Zed",
        configPath: path.join(appData, "Zed", "settings.json"),
        detectDir: path.join(appData, "Zed"),
        format: "context_servers",
      },
    ];
  }
  const xdgConfig = process.env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  return [
    {
      id: "antigravity",
      name: "Antigravity",
      configPath: path.join(home, ".gemini", "config", "mcp_config.json"),
      detectDir: path.join(home, ".gemini"),
      format: "mcpServers",
    },
    {
      id: "claude",
      name: "Claude Code",
      configPath: path.join(home, ".claude.json"),
      detectDir: path.join(home, ".claude"),
      format: "mcpServers",
    },
    {
      id: "cursor",
      name: "Cursor",
      configPath: path.join(home, ".cursor", "mcp.json"),
      detectDir: path.join(home, ".cursor"),
      format: "mcpServers",
    },
    {
      id: "zed",
      name: "Zed",
      configPath: path.join(xdgConfig, "zed", "settings.json"),
      detectDir: path.join(xdgConfig, "zed"),
      format: "context_servers",
    },
  ];
}

function readJsonSafe(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

export function detectEditors(): EditorInfo[] {
  return getEditorPaths().map((e) => {
    const detected = fs.existsSync(e.configPath) || fs.existsSync(e.detectDir);
    let connected = false;
    try {
      const json = readJsonSafe(e.configPath);
      const container = (e.format === "context_servers" ? json.context_servers : json.mcpServers) as Record<string, unknown> | undefined;
      connected = Boolean(container && "discord-agent-mcp" in container);
    } catch {
      connected = false;
    }
    return {
      id: e.id,
      name: e.name,
      configPath: e.configPath,
      detected,
      connected,
    };
  });
}

export function connectEditorMcp(editorId: EditorId, mcpEntry: string): { path: string; backupPath: string | null } {
  const target = getEditorPaths().find((e) => e.id === editorId);
  if (!target) {
    throw new Error(`Unknown editor: ${editorId}`);
  }
  fs.mkdirSync(path.dirname(target.configPath), { recursive: true });

  let backupPath: string | null = null;
  let existing: Record<string, unknown> = {};
  if (fs.existsSync(target.configPath)) {
    const raw = fs.readFileSync(target.configPath, "utf8").trim();
    backupPath = `${target.configPath}.${Date.now()}.bak`;
    fs.copyFileSync(target.configPath, backupPath);
    if (raw) {
      existing = JSON.parse(raw) as Record<string, unknown>;
    }
  }

  if (target.format === "context_servers") {
    const prev = (existing.context_servers as Record<string, unknown> | undefined) ?? {};
    existing.context_servers = {
      ...prev,
      "discord-agent-mcp": {
        command: { path: "node", args: [mcpEntry] },
      },
    };
  } else {
    const prev = (existing.mcpServers as Record<string, unknown> | undefined) ?? {};
    existing.mcpServers = {
      ...prev,
      "discord-agent-mcp": {
        command: "node",
        args: [mcpEntry],
      },
    };
  }

  fs.writeFileSync(target.configPath, JSON.stringify(existing, null, 2) + "\n", "utf8");
  return { path: target.configPath, backupPath };
}
