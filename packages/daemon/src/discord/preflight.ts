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

export interface BotGuildSummary {
  id: string;
  name: string;
  iconUrl: string | null;
}

export async function fetchBotGuilds(botToken: string): Promise<BotGuildSummary[]> {
  const res = await fetch("https://discord.com/api/v10/users/@me/guilds", {
    headers: { Authorization: `Bot ${botToken}` },
  });
  if (!res.ok) {
    throw new Error(`Discord returned HTTP ${res.status} while listing servers.`);
  }
  const guilds = (await res.json()) as Array<{ id: string; name: string; icon?: string | null }>;
  return guilds.map((g) => ({
    id: g.id,
    name: g.name,
    iconUrl: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=128` : null,
  }));
}

const APP_FLAG_GATEWAY_MESSAGE_CONTENT = 1 << 18;
const APP_FLAG_GATEWAY_MESSAGE_CONTENT_LIMITED = 1 << 19;

// Discord permission bitflags (BigInt)
const PERM_ADMINISTRATOR = 1n << 3n;
const PERM_MANAGE_CHANNELS = 1n << 4n;
const PERM_VIEW_CHANNEL = 1n << 10n;
const PERM_SEND_MESSAGES = 1n << 11n;
const PERM_MANAGE_MESSAGES = 1n << 13n;
const PERM_ATTACH_FILES = 1n << 15n;
const PERM_READ_MESSAGE_HISTORY = 1n << 16n;

const AGENTROOM_CHANNEL_NAMES = [
  "project-manifest",
  "role-negotiation",
  "contracts-and-schemas",
  "task-board",
  "qa-and-bugs",
  "teacher-corner",
];

interface DiscordRole {
  id: string;
  permissions: string;
}

interface DiscordOverwrite {
  id: string;
  type: number; // 0 = role, 1 = member
  allow: string;
  deny: string;
}

interface DiscordChannel {
  id: string;
  name: string;
  type: number;
  permission_overwrites?: DiscordOverwrite[];
}

function computeBasePermissions(guildId: string, memberRoles: string[], roles: DiscordRole[]): bigint {
  let perms = 0n;
  const roleMap = new Map(roles.map((r) => [r.id, BigInt(r.permissions)]));
  perms |= roleMap.get(guildId) ?? 0n; // @everyone
  for (const rId of memberRoles) {
    perms |= roleMap.get(rId) ?? 0n;
  }
  return perms;
}

function computeChannelPermissions(
  basePerms: bigint,
  guildId: string,
  botId: string,
  memberRoles: string[],
  overwrites: DiscordOverwrite[]
): bigint {
  if ((basePerms & PERM_ADMINISTRATOR) === PERM_ADMINISTRATOR) return basePerms;
  let perms = basePerms;
  const everyone = overwrites.find((o) => o.id === guildId);
  if (everyone) {
    perms &= ~BigInt(everyone.deny);
    perms |= BigInt(everyone.allow);
  }
  let roleAllow = 0n;
  let roleDeny = 0n;
  for (const o of overwrites) {
    if (o.type === 0 && memberRoles.includes(o.id)) {
      roleAllow |= BigInt(o.allow);
      roleDeny |= BigInt(o.deny);
    }
  }
  perms &= ~roleDeny;
  perms |= roleAllow;
  const memberOw = overwrites.find((o) => o.type === 1 && o.id === botId);
  if (memberOw) {
    perms &= ~BigInt(memberOw.deny);
    perms |= BigInt(memberOw.allow);
  }
  return perms;
}

function hasPerm(perms: bigint, bit: bigint): boolean {
  return (perms & PERM_ADMINISTRATOR) === PERM_ADMINISTRATOR || (perms & bit) === bit;
}

/**
 * Verifies bot token validity, MESSAGE_CONTENT intent enablement, and optional guild reachability
 * directly against Discord REST API v10 without opening a persistent Gateway session.
 */
export async function runPreflightCheck(
  botToken: string,
  guildId?: string
): Promise<PreflightReport> {
  const notes: string[] = [];
  const missingPermissions: string[] = [];
  const headers = { Authorization: `Bot ${botToken}` };

  // 1. Check token validity via /users/@me
  const meRes = await fetch("https://discord.com/api/v10/users/@me", { headers });
  if (!meRes.ok) {
    return {
      ok: false,
      tokenValid: false,
      messageContentIntent: false,
      missingPermissions: [],
      notes: [`Discord rejected bot token (HTTP ${meRes.status}).`],
    };
  }
  const me = (await meRes.json()) as {
    id: string;
    username: string;
    global_name?: string | null;
    discriminator?: string;
    avatar?: string | null;
  };
  const botAvatarUrl = me.avatar
    ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=128`
    : `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(me.id) % 5n)}.png`;

  // 2. Check MESSAGE_CONTENT intent flag via /applications/@me
  let messageContentIntent = false;
  let clientId = me.id;
  const appRes = await fetch("https://discord.com/api/v10/applications/@me", { headers });
  if (appRes.ok) {
    const app = (await appRes.json()) as { id?: string; flags?: number };
    if (app.id) clientId = app.id;
    const flags = app.flags ?? 0;
    messageContentIntent =
      (flags & APP_FLAG_GATEWAY_MESSAGE_CONTENT) !== 0 ||
      (flags & APP_FLAG_GATEWAY_MESSAGE_CONTENT_LIMITED) !== 0;
    if (!messageContentIntent) {
      notes.push(
        "Turn on 'Message Content Intent' in Discord Developer Portal → Bot → Privileged Gateway Intents, then save changes."
      );
    }
  } else {
    notes.push(`Could not inspect application flags (HTTP ${appRes.status}).`);
  }

  // 3. Optional guild check
  let guildAccessible: boolean | undefined;
  let guildName: string | undefined;
  if (guildId) {
    const guildRes = await fetch(`https://discord.com/api/v10/guilds/${guildId}`, { headers });
    if (guildRes.ok) {
      guildAccessible = true;
      const g = (await guildRes.json()) as { name: string };
      guildName = g.name;

      // Verify guild-level and per-channel permissions when accessible
      const [rolesRes, memberRes, channelsRes] = await Promise.all([
        fetch(`https://discord.com/api/v10/guilds/${guildId}/roles`, { headers }).catch(() => null),
        fetch(`https://discord.com/api/v10/guilds/${guildId}/members/${me.id}`, { headers }).catch(() => null),
        fetch(`https://discord.com/api/v10/guilds/${guildId}/channels`, { headers }).catch(() => null),
      ]);
      if (rolesRes?.ok && memberRes?.ok && channelsRes?.ok) {
        const roles = (await rolesRes.json()) as DiscordRole[];
        const member = (await memberRes.json()) as { roles?: string[] };
        const channels = (await channelsRes.json()) as DiscordChannel[];
        const memberRoles = member.roles ?? [];
        const basePerms = computeBasePermissions(guildId, memberRoles, roles);

        if (!hasPerm(basePerms, PERM_MANAGE_CHANNELS)) {
          notes.push("MANAGE_CHANNELS not granted at guild level (only needed to auto-create channels).");
        }

        const missingSet = new Set<string>();
        const required: Array<[bigint, string]> = [
          [PERM_VIEW_CHANNEL, "VIEW_CHANNEL"],
          [PERM_SEND_MESSAGES, "SEND_MESSAGES"],
          [PERM_READ_MESSAGE_HISTORY, "READ_MESSAGE_HISTORY"],
          [PERM_ATTACH_FILES, "ATTACH_FILES"],
        ];

        for (const ch of channels) {
          if (ch.type !== 0 || !AGENTROOM_CHANNEL_NAMES.includes(ch.name)) continue;
          const eff = computeChannelPermissions(
            basePerms,
            guildId,
            me.id,
            memberRoles,
            ch.permission_overwrites ?? []
          );
          for (const [bit, label] of required) {
            // Allow #project-manifest to be read-only if bot lacks SendMessages? No, Lead pins it.
            if (!hasPerm(eff, bit)) {
              missingSet.add(`${ch.name}:${label}`);
            }
          }
          if (ch.name === "project-manifest" && !hasPerm(eff, PERM_MANAGE_MESSAGES)) {
            notes.push(`#${ch.name} lacks MANAGE_MESSAGES (needed to pin snapshots).`);
          }
        }
        missingPermissions.push(...missingSet);
      } else {
        notes.push("Could not inspect full channel permission overwrites (HTTP error on roles/member/channels).");
      }
    } else {
      guildAccessible = false;
      missingPermissions.push("BOT_NOT_IN_GUILD");
      notes.push(`Bot cannot access guild ${guildId} (HTTP ${guildRes.status}). Use the OAuth2 invite URL.`);
    }
  }

  const ok =
    true &&
    messageContentIntent &&
    (guildAccessible === undefined || guildAccessible) &&
    missingPermissions.length === 0;

  return {
    ok,
    tokenValid: true,
    botId: me.id,
    clientId,
    botName: me.global_name ?? me.username,
    botTag: me.discriminator && me.discriminator !== "0" ? `${me.username}#${me.discriminator}` : me.username,
    botAvatarUrl,
    messageContentIntent,
    guildAccessible,
    guildName,
    missingPermissions,
    notes,
  };
}
