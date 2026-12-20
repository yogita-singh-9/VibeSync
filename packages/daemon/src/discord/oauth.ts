import { DISCORD_PERMISSIONS } from "@agentroom/schemas";

export type InvitePreset = "lead" | "no_manage_roles" | "worker";

const PRESET_BITS: Record<InvitePreset, string> = {
  lead: DISCORD_PERMISSIONS.FULL_AUTO_PROVISION,
  no_manage_roles: DISCORD_PERMISSIONS.NO_MANAGE_ROLES,
  worker: DISCORD_PERMISSIONS.MINIMAL_WORKER,
};

/**
 * Generates a 1-click Discord OAuth2 bot invite link with exact verified permission bitfields.
 */
export function buildOAuth2InviteUrl(
  clientId: string,
  preset: InvitePreset = "lead",
  guildId?: string
): string {
  if (!/^\d{17,20}$/.test(clientId)) {
    throw new Error("Invalid Discord Application/Client ID");
  }
  const url = new URL("https://discord.com/api/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("permissions", PRESET_BITS[preset]);
  url.searchParams.set("scope", "bot");
  if (guildId && /^\d{17,20}$/.test(guildId)) {
    url.searchParams.set("guild_id", guildId);
    url.searchParams.set("disable_guild_select", "false");
  }
  return url.toString();
}
