import type { WebSocket } from "ws";

export interface GuiWsEvent {
  type:
    | "ROOM_UPDATED"
    | "ROOM_STATE_SYNC"
    | "MEMBER_UPDATE"
    | "TASK_UPDATE"
    | "DISCORD_STATUS"
    | "RESOURCE_UPDATED"
    | "TEACHER_NOTE"
    | "ROLE_TEMPLATES_UPDATED"
    | "SETUP_UPDATED";
  roomId?: string;
  channelKey?: string;
  discordConnected?: boolean;
  ts: number;
}

/**
 * Tracks authenticated localhost GUI & MCP WebSocket clients and broadcasts live state events.
 */
export class GuiEventHub {
  private readonly clients = new Set<WebSocket>();

  add(socket: WebSocket): void {
    this.clients.add(socket);
    socket.on("close", () => {
      this.clients.delete(socket);
    });
    socket.on("error", () => {
      this.clients.delete(socket);
    });
  }

  broadcast(event: Omit<GuiWsEvent, "ts">): void {
    if (this.clients.size === 0) return;
    const msg = JSON.stringify({ ...event, ts: Math.floor(Date.now() / 1000) });
    for (const ws of this.clients) {
      if (ws.readyState === ws.OPEN) {
        try {
          ws.send(msg);
        } catch {
          this.clients.delete(ws);
        }
      }
    }
  }
}
