export interface PreflightReport {
  ok: boolean;
  tokenValid: boolean;
  botId?: string;
  botTag?: string;
  messageContentIntent: boolean;
  guildAccessible?: boolean;
  guildName?: string;
  missingPermissions: string[];
  notes: string[];
}

const APP_FLAG_GATEWAY_MESSAGE_CONTENT = 1 << 18;
const APP_FLAG_GATEWAY_MESSAGE_CONTENT_LIMITED = 1 << 19;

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
  const me = (await meRes.json()) as { id: string; username: string; discriminator?: string };

  // 2. Check MESSAGE_CONTENT intent flag via /applications/@me
  let messageContentIntent = false;
  const appRes = await fetch("https://discord.com/api/v10/applications/@me", { headers });
  if (appRes.ok) {
    const app = (await appRes.json()) as { flags?: number };
    const flags = app.flags ?? 0;
    messageContentIntent =
      (flags & APP_FLAG_GATEWAY_MESSAGE_CONTENT) !== 0 ||
      (flags & APP_FLAG_GATEWAY_MESSAGE_CONTENT_LIMITED) !== 0;
    if (!messageContentIntent) {
      notes.push(
        "MESSAGE_CONTENT privileged intent appears disabled. Enable it in Discord Developer Portal -> Bot -> Privileged Gateway Intents."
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
    botTag: me.discriminator && me.discriminator !== "0" ? `${me.username}#${me.discriminator}` : me.username,
    messageContentIntent,
    guildAccessible,
    guildName,
    missingPermissions,
    notes,
  };
}
