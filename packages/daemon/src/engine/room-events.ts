import { EventEmitter } from "node:events";
import type { ChannelKey } from "@agentroom/schemas";

export interface RoomUpdateSignal {
  roomId: string;
  channelKey: ChannelKey;
  msgId: string;
  op: string;
}

/**
 * In-memory event bus fired whenever a relevant Discord message is ingested.
 * Powers zero-token `wait_for_updates` long-polling and MCP resource notifications.
 */
export class RoomEventBus extends EventEmitter {
  emitUpdate(signal: RoomUpdateSignal): void {
    this.emit("update", signal);
  }

  waitForUpdate(params: {
    roomId: string;
    channels: ChannelKey[];
    timeoutMs: number;
    signal?: AbortSignal;
  }): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const cleanup = (matched: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.off("update", onUpdate);
        params.signal?.removeEventListener("abort", onAbort);
        resolve(matched);
      };
      const onUpdate = (ev: RoomUpdateSignal) => {
        if (ev.roomId === params.roomId && params.channels.includes(ev.channelKey)) {
          cleanup(true);
        }
      };
      const onAbort = () => cleanup(false);
      const timer = setTimeout(() => cleanup(false), params.timeoutMs);
      this.on("update", onUpdate);
      params.signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}
