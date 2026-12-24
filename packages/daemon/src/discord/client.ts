import {
  AttachmentBuilder,
  Client,
  GatewayIntentBits,
  Partials,
  type GuildMember,
  type Message,
  type TextChannel,
} from "discord.js";
import {
  encodeMarkdownNote,
  encodeWirePayload,
  parseRawWireContent,
  type ChannelKey,
  type WireMessage,
} from "@agentroom/schemas";
import type { DaemonDatabase, RoomRecord } from "../db/client.js";
import { evaluateInboundMessage } from "../engine/anti-loop.js";
import { downloadAndVerifyJsonAttachment } from "./attachments.js";
import { OutboundRateLimitQueue } from "./queue.js";
import { provisionRoomChannels } from "./provisioner.js";

export interface SendResult {
  msgId: string;
  attached: boolean;
}

export interface LiveBotMember {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string;
  online: boolean;
  presence: "online" | "idle" | "dnd" | "offline";
}

export interface TransportCallbacks {
  onReady?: (botId: string | null) => void;
  onStatusChange?: (connected: boolean) => void;
  onMembersChanged?: (roomId: string, bots: LiveBotMember[]) => void;
  onMessageIngested?: (ev: { roomId: string; channelKey: ChannelKey; msgId: string; op: string }) => void;
}

export interface RoomTransport {
  readonly connected: boolean;
  readonly botId: string | null;
  readonly isMock?: boolean;
  sendWire(room: RoomRecord, channelKey: ChannelKey, payload: WireMessage, pin?: boolean): Promise<SendResult>;
  sendMarkdown(
    room: RoomRecord,
    channelKey: ChannelKey,
    note: { title: string; markdown: string; refIds: string[]; concepts: string[] }
  ): Promise<SendResult>;
  provision(guildId: string, keys?: ChannelKey[]): Promise<{ channels: Record<ChannelKey, string>; created: ChannelKey[] }>;
  backfillRoom(room: RoomRecord): Promise<number>;
  getLiveBots(roomId: string): LiveBotMember[];
  syncGuildMembers(roomId: string): Promise<LiveBotMember[]>;
  setCallbacks(callbacks: TransportCallbacks): void;
  close(): Promise<void>;
}

/**
 * Local in-memory/loopback transport used for automated tests and offline dry runs.
 * Writes outbound messages straight into SQLite as if echoed by a Discord room.
 */
export class LocalMockTransport implements RoomTransport {
  public connected = true;
  public readonly isMock = true;
  public botId: string | null;
  private nextId = 1320000000000000000n;
  public readonly sent: Array<{
    roomId: string;
    channelKey: ChannelKey;
    content: string;
    attachment?: { filename: string; content: string; sha256: string };
  }> = [];

  constructor(private readonly db: DaemonDatabase, botId = "999000000000000001") {
    this.botId = botId;
  }

  async sendWire(
    room: RoomRecord,
    channelKey: ChannelKey,
    payload: WireMessage,
    pin = false
  ): Promise<SendResult> {
    const encoded = encodeWirePayload(payload as unknown as Record<string, unknown> & { op: string; id?: string });
    const msgId = (this.nextId++).toString();
    this.sent.push({
      roomId: room.roomId,
      channelKey,
      content: encoded.content,
      attachment: encoded.attachment,
    });
    const ts = payload.ts ?? Math.floor(Date.now() / 1000);
    const threadKey = "id" in payload && typeof payload.id === "string" ? payload.id : payload.corr ?? null;
    this.db.recordMessage({
      roomId: room.roomId,
      msgId,
      channelKey,
      authorBotId: this.botId ?? "mock-bot",
      authorHandle: payload.from ?? room.selfBotHandle,
      op: payload.op,
      threadKey,
      ts,
      suppressed: payload.op === "ACK",
      payloadJson: JSON.stringify({ ...payload, ts, from: payload.from ?? room.selfBotHandle }),
      pinned: pin,
    });
    return { msgId, attached: Boolean(encoded.attachment) };
  }

  async sendMarkdown(
    room: RoomRecord,
    channelKey: ChannelKey,
    note: { title: string; markdown: string; refIds: string[]; concepts: string[] }
  ): Promise<SendResult> {
    const encoded = encodeMarkdownNote(note.title, note.markdown, note.refIds, note.concepts);
    const msgId = (this.nextId++).toString();
    this.sent.push({
      roomId: room.roomId,
      channelKey,
      content: encoded.content,
      attachment: encoded.attachment,
    });
    return { msgId, attached: Boolean(encoded.attachment) };
  }

  async provision(_guildId: string, keys: ChannelKey[] = ["manifest", "roleNeg", "contracts", "tasks", "qa", "teacher"]) {
    const channels = {} as Record<ChannelKey, string>;
    for (const k of keys) {
      channels[k] = (this.nextId++).toString();
    }
    return { channels, created: keys };
  }

  async backfillRoom(_room: RoomRecord): Promise<number> {
    return 0;
  }

  getLiveBots(_roomId: string): LiveBotMember[] {
    return [];
  }

  async syncGuildMembers(_roomId: string): Promise<LiveBotMember[]> {
    return [];
  }

  setCallbacks(_callbacks: TransportCallbacks): void {
    // No-op in mock transport
  }

  async close(): Promise<void> {
    this.connected = false;
  }
}

function memberToLiveBot(member: GuildMember): LiveBotMember {
  const status = member.presence?.status;
  const presence: LiveBotMember["presence"] =
    status === "online" || status === "idle" || status === "dnd" ? status : "offline";
  return {
    id: member.id,
    username: member.user.username,
    displayName: member.displayName || member.user.globalName || member.user.username,
    avatarUrl: member.user.displayAvatarURL({ extension: "png", size: 128 }),
    online: presence !== "offline",
    presence,
  };
}

/**
 * Production Discord Gateway transport backed by discord.js + rate-limit queue.
 */
export class DiscordRoomTransport implements RoomTransport {
  private client: Client;
  private readonly queue = new OutboundRateLimitQueue();
  private readonly liveBots = new Map<string, Map<string, LiveBotMember>>();
  private callbacks: TransportCallbacks = {};
  public connected = false;
  public botId: string | null = null;

  constructor(private readonly db: DaemonDatabase) {
    this.client = this.buildClient(true, process.env.AGENTROOM_DISABLE_PRESENCES !== "1");
    this.attachListeners(this.client);
  }

  setCallbacks(callbacks: TransportCallbacks): void {
    this.callbacks = callbacks;
  }

  private buildClient(includeMembers: boolean, includePresences: boolean): Client {
    const intents = [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildMessageReactions,
      GatewayIntentBits.MessageContent,
    ];
    if (includeMembers) intents.push(GatewayIntentBits.GuildMembers);
    if (includePresences) intents.push(GatewayIntentBits.GuildPresences);
    return new Client({
      intents,
      partials: [Partials.Message, Partials.Channel, Partials.Reaction],
    });
  }

  private attachListeners(client: Client): void {
    client.once("ready", () => {
      this.connected = true;
      this.botId = client.user?.id ?? null;
      this.callbacks.onReady?.(this.botId);
      this.callbacks.onStatusChange?.(true);
      // Hydrate all registered rooms immediately on connect
      for (const room of this.db.listRooms()) {
        void this.syncGuildMembers(room.roomId).catch(() => {});
        void this.backfillRoom(room).catch(() => {});
      }
    });

    client.on("shardDisconnect", () => {
      this.connected = false;
      this.callbacks.onStatusChange?.(false);
    });

    client.on("shardResume", () => {
      this.connected = true;
      this.callbacks.onStatusChange?.(true);
    });

    client.on("messageCreate", (msg) => {
      void this.handleInbound(msg);
    });

    client.on("guildMemberAdd", (member) => {
      if (!member.user.bot) return;
      void this.syncGuildMembers(member.guild.id).catch(() => {});
    });

    client.on("guildMemberRemove", (member) => {
      if (!member.user?.bot) return;
      void this.syncGuildMembers(member.guild.id).catch(() => {});
    });

    client.on("presenceUpdate", (_oldP, newP) => {
      const guildId = newP.guild?.id;
      const member = newP.member;
      if (!guildId || !member?.user?.bot) return;
      const map = this.liveBots.get(guildId) ?? new Map<string, LiveBotMember>();
      map.set(member.id, memberToLiveBot(member));
      this.liveBots.set(guildId, map);
      this.callbacks.onMembersChanged?.(guildId, [...map.values()]);
    });

    client.on("messageReactionAdd", async (reaction, user) => {
      try {
        if (user.bot || reaction.emoji.name !== "✅") return;
        const fullReaction = reaction.partial ? await reaction.fetch() : reaction;
        const msg = fullReaction.message.partial
          ? await fullReaction.message.fetch()
          : fullReaction.message;
        if (!msg.guildId) return;
        const room = this.db.getRoom(msg.guildId);
        if (!room || !room.allowlistUsers.includes(user.id)) return;
        const chKey = this.findChannelKey(room, msg.channelId);
        if (!chKey || (chKey !== "manifest" && chKey !== "contracts")) return;

        // Record human HITL approval gate event locally and broadcast to peers
        const now = Math.floor(Date.now() / 1000);
        const gatePayload: WireMessage = {
          v: 1,
          op: "GATE_EVENT",
          gate_id: msg.id.slice(-12),
          target: chKey === "manifest" ? "MANIFEST" : "CONTRACT",
          st: "APPROVED",
          by_user: user.id,
          ts: now,
        };
        this.db.recordMessage({
          roomId: room.roomId,
          msgId: `hitl-${msg.id}-${user.id}`,
          channelKey: chKey,
          authorBotId: user.id,
          authorHandle: `human:${user.id.slice(-4)}`,
          op: "GATE_EVENT",
          threadKey: msg.id,
          ts: now,
          suppressed: false,
          payloadJson: JSON.stringify(gatePayload),
          pinned: false,
        });
        if (chKey === "manifest") {
          this.db.setPhase(room.roomId, "LOCKED");
        }
        this.callbacks.onMessageIngested?.({
          roomId: room.roomId,
          channelKey: chKey,
          msgId: `hitl-${msg.id}-${user.id}`,
          op: "GATE_EVENT",
        });
        try {
          await this.sendWire(room, chKey, gatePayload);
        } catch {
          // Non-fatal if reaction broadcast fails
        }
      } catch {
        // Ignore transient reaction fetch failures
      }
    });
  }

  private async attemptLogin(client: Client, botToken: string): Promise<void> {
    await client.login(botToken);
    if (!this.connected) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Discord Gateway ready timeout")), 15000);
        client.once("ready", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async login(botToken: string): Promise<void> {
    // Graceful intent fallback: try Members+Presences -> Members only -> Base intents
    const attempts: Array<[boolean, boolean]> = [
      [true, process.env.AGENTROOM_DISABLE_PRESENCES !== "1"],
      [true, false],
      [false, false],
    ];
    let lastErr: unknown;
    for (let i = 0; i < attempts.length; i++) {
      const [incMembers, incPresences] = attempts[i]!;
      if (i > 0) {
        try {
          await this.client.destroy();
        } catch {
          // ignore
        }
        this.client = this.buildClient(incMembers, incPresences);
        this.attachListeners(this.client);
      }
      try {
        await this.attemptLogin(this.client, botToken);
        return;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (!/disallowed intent/i.test(msg)) {
          throw err;
        }
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error("Discord login failed");
  }

  getLiveBots(roomId: string): LiveBotMember[] {
    const map = this.liveBots.get(roomId);
    return map ? [...map.values()] : [];
  }

  async syncGuildMembers(roomId: string): Promise<LiveBotMember[]> {
    try {
      const guild = await this.client.guilds.fetch(roomId);
      const members = await guild.members.fetch();
      const map = new Map<string, LiveBotMember>();
      for (const member of members.values()) {
        if (!member.user.bot) continue;
        map.set(member.id, memberToLiveBot(member));
      }
      this.liveBots.set(roomId, map);
      const list = [...map.values()];
      this.callbacks.onMembersChanged?.(roomId, list);
      return list;
    } catch {
      return this.getLiveBots(roomId);
    }
  }

  private findChannelKey(room: RoomRecord, channelId: string): ChannelKey | null {
    for (const [key, id] of Object.entries(room.channels)) {
      if (id === channelId) return key as ChannelKey;
    }
    return null;
  }

  private async handleInbound(msg: Message, allowSelf = false): Promise<boolean> {
    if (!msg.guildId) return false;
    const room = this.db.getRoom(msg.guildId);
    if (!room) return false;
    const channelKey = this.findChannelKey(room, msg.channelId);
    if (!channelKey || channelKey === "teacher") return false;

    const parsed = parseRawWireContent(msg.content);
    let rawValue: unknown;
    if (parsed.kind === "inline") {
      rawValue = parsed.value;
    } else if (parsed.kind === "pointer") {
      const att = msg.attachments.find((a) => a.name === parsed.pointer.att);
      if (!att) return false;
      const dl = await downloadAndVerifyJsonAttachment(att.url, parsed.pointer.sha256);
      if (!dl.ok) return false;
      rawValue = dl.value;
    } else {
      return false;
    }

    const decision = evaluateInboundMessage({
      room,
      authorId: msg.author.id,
      authorIsBot: msg.author.bot,
      rawValue,
      allowSelf,
    });
    if (!decision.accept) return false;

    const payload = decision.parsed;
    const ts = payload.ts ?? Math.floor(msg.createdTimestamp / 1000);
    const authorHandle = payload.from ?? msg.author.username.toLowerCase().replace(/[^a-z0-9._-]/g, "-").slice(0, 32);
    const threadKey = "id" in payload && typeof payload.id === "string" ? payload.id : payload.corr ?? null;

    const inserted = this.db.recordMessage({
      roomId: room.roomId,
      msgId: msg.id,
      channelKey,
      authorBotId: msg.author.id,
      authorHandle,
      op: payload.op,
      threadKey,
      ts,
      suppressed: decision.suppressed,
      payloadJson: JSON.stringify({ ...payload, ts, from: authorHandle }),
      pinned: msg.pinned,
    });
    if (payload.op === "GATE_EVENT" && payload.st === "APPROVED" && payload.target === "MANIFEST") {
      this.db.setPhase(room.roomId, "LOCKED");
    }
    if (inserted && !decision.suppressed && !allowSelf) {
      this.callbacks.onMessageIngested?.({
        roomId: room.roomId,
        channelKey,
        msgId: msg.id,
        op: payload.op,
      });
    }
    return inserted;
  }

  private async resolveChannel(room: RoomRecord, channelKey: ChannelKey): Promise<TextChannel> {
    const channelId = room.channels[channelKey];
    if (!channelId) {
      throw new Error(`Channel ${channelKey} not configured for room ${room.roomId}`);
    }
    const ch = await this.client.channels.fetch(channelId);
    if (!ch || !ch.isTextBased() || !("send" in ch)) {
      throw new Error(`Channel ${channelId} is not sendable`);
    }
    return ch as TextChannel;
  }

  async sendWire(
    room: RoomRecord,
    channelKey: ChannelKey,
    payload: WireMessage,
    pin = false
  ): Promise<SendResult> {
    const encoded = encodeWirePayload(payload as unknown as Record<string, unknown> & { op: string; id?: string });
    const channel = await this.resolveChannel(room, channelKey);
    return this.queue.enqueue(`${room.roomId}:${channelKey}`, async () => {
      const files = encoded.attachment
        ? [new AttachmentBuilder(Buffer.from(encoded.attachment.content, "utf8"), { name: encoded.attachment.filename })]
        : [];
      const sent = await channel.send({ content: encoded.content, files });
      if (pin) {
        try {
          await sent.pin();
        } catch {
          // Non-fatal if bot lacks MANAGE_MESSAGES
        }
      }
      return { msgId: sent.id, attached: files.length > 0 };
    });
  }

  async sendMarkdown(
    room: RoomRecord,
    channelKey: ChannelKey,
    note: { title: string; markdown: string; refIds: string[]; concepts: string[] }
  ): Promise<SendResult> {
    const encoded = encodeMarkdownNote(note.title, note.markdown, note.refIds, note.concepts);
    const channel = await this.resolveChannel(room, channelKey);
    return this.queue.enqueue(`${room.roomId}:${channelKey}`, async () => {
      const files = encoded.attachment
        ? [new AttachmentBuilder(Buffer.from(encoded.attachment.content, "utf8"), { name: encoded.attachment.filename })]
        : [];
      const sent = await channel.send({ content: encoded.content, files });
      return { msgId: sent.id, attached: files.length > 0 };
    });
  }

  async provision(guildId: string, keys?: ChannelKey[]) {
    const guild = await this.client.guilds.fetch(guildId);
    return provisionRoomChannels(guild, keys);
  }

  /**
   * Late-joiner / restart backfill: fetches pinned snapshots and recent history
   * across machine channels so bootstrap_room recovers prior room state from Discord.
   */
  async backfillRoom(room: RoomRecord): Promise<number> {
    let imported = 0;
    const keys: ChannelKey[] = ["manifest", "roleNeg", "contracts", "tasks", "qa"];
    for (const key of keys) {
      if (!room.channels[key]) continue;
      try {
        const ch = await this.resolveChannel(room, key);
        const [pins, recent] = await Promise.all([
          ch.messages.fetchPinned().catch(() => null),
          ch.messages.fetch({ limit: 50 }).catch(() => null),
        ]);
        const seen = new Map<string, Message>();
        if (pins) for (const [id, m] of pins) seen.set(id, m);
        if (recent) for (const [id, m] of recent) seen.set(id, m);
        const ordered = [...seen.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        for (const msg of ordered) {
          if (await this.handleInbound(msg, true)) {
            imported += 1;
          }
        }
      } catch {
        // Non-fatal: continue backfilling remaining channels
      }
    }
    return imported;
  }

  async close(): Promise<void> {
    this.connected = false;
    await this.client.destroy();
  }
}
