#!/usr/bin/env node
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { callDaemonTool, readDaemonLockfile } from "./daemon-client.js";
import { registerAgentRoomTools } from "./tools.js";

const server = new McpServer(
  {
    name: "discord-agent-mcp",
    version: "0.1.0",
  },
  {
    capabilities: {
      resources: {
        subscribe: true,
        listChanged: true,
      },
    },
  }
);

registerAgentRoomTools(server);

// Expose live unread feed as an MCP Resource: agentroom://<guildId>/updates
server.resource(
  "room-updates",
  new ResourceTemplate("agentroom://{room}/updates", { list: undefined }),
  {
    description: "Unread, role-filtered Discord deltas for an AgentRoom project server.",
    mimeType: "application/json",
  },
  async (uri, vars) => {
    const room = String(vars.room ?? "");
    const res = await callDaemonTool("get_updates", { room, peek: true, limit: 25 });
    return {
      contents: [
        {
          uri: uri.href,
          mimeType: "application/json",
          text: JSON.stringify(res.body),
        },
      ],
    };
  }
);

// Lightweight WebSocket relay to push `notifications/resources/updated` on incoming Discord messages
let wsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
function connectResourceStream() {
  const info = readDaemonLockfile();
  if (!info || typeof globalThis.WebSocket !== "function") {
    wsReconnectTimer = setTimeout(connectResourceStream, 5000);
    wsReconnectTimer.unref?.();
    return;
  }
  try {
    const ws = new globalThis.WebSocket(
      `ws://${info.host}:${info.port}/api/gui/ws?token=${encodeURIComponent(info.token)}`
    );
    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data)) as { type?: string; roomId?: string };
        if (msg.type === "RESOURCE_UPDATED" && msg.roomId) {
          void server.server.notification({
            method: "notifications/resources/updated",
            params: { uri: `agentroom://${msg.roomId}/updates` },
          }).catch(() => {});
        }
      } catch {
        // ignore malformed frame
      }
    };
    ws.onclose = () => {
      wsReconnectTimer = setTimeout(connectResourceStream, 3000);
      wsReconnectTimer.unref?.();
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    };
  } catch {
    wsReconnectTimer = setTimeout(connectResourceStream, 5000);
    wsReconnectTimer.unref?.();
  }
}

const transport = new StdioServerTransport();
await server.connect(transport);
connectResourceStream();
