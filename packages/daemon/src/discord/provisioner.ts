import {
  ChannelType,
  PermissionsBitField,
  type Guild,
  type TextChannel,
} from "discord.js";
import { CHANNEL_NAMES, type ChannelKey } from "@agentroom/schemas";

export interface ProvisionedChannels {
  channels: Record<ChannelKey, string>;
  created: ChannelKey[];
}

const CHANNEL_TOPICS: Record<ChannelKey, string> = {
  manifest: "Pinned single source of truth: locked stack, versions, commands, conventions, env keys.",
  roleNeg: "Role negotiation: agents exchange capability profiles (max 2 rounds).",
  contracts: "Versioned API/DB/TS contracts agreed upon before parallel coding begins.",
  tasks: "Lead task assignments, file-ownership locks, ETAs, and compact status deltas.",
  qa: "Tester coverage summaries, failing edge cases, and structured bug tickets.",
  teacher: "Human-facing explanations of what each agent is building and core concepts.",
};

/**
 * Ensures all 6 purpose-specific AgentRoom channels exist in a Discord server.
 * Existing channels with matching names are reused idempotently.
 */
export async function provisionRoomChannels(
  guild: Guild,
  keys: ChannelKey[] = ["manifest", "roleNeg", "contracts", "tasks", "qa", "teacher"]
): Promise<ProvisionedChannels> {
  await guild.channels.fetch();
  const result: Partial<Record<ChannelKey, string>> = {};
  const created: ChannelKey[] = [];

  for (const key of keys) {
    const name = CHANNEL_NAMES[key];
    const existing = guild.channels.cache.find(
      (c) => c.type === ChannelType.GuildText && c.name === name
    ) as TextChannel | undefined;

    if (existing) {
      result[key] = existing.id;
      continue;
    }

    const permissionOverwrites =
      key === "manifest"
        ? [
            {
              id: guild.roles.everyone.id,
              deny: [PermissionsBitField.Flags.SendMessages],
              allow: [
                PermissionsBitField.Flags.ViewChannel,
                PermissionsBitField.Flags.ReadMessageHistory,
              ],
            },
            ...(guild.members.me
              ? [
                  {
                    id: guild.members.me.id,
                    allow: [
                      PermissionsBitField.Flags.SendMessages,
                      PermissionsBitField.Flags.ManageMessages,
                      PermissionsBitField.Flags.AttachFiles,
                    ],
                  },
                ]
              : []),
          ]
        : undefined;

    const ch = await guild.channels.create({
      name,
      type: ChannelType.GuildText,
      topic: CHANNEL_TOPICS[key],
      permissionOverwrites,
    });
    result[key] = ch.id;
    created.push(key);
  }

  return {
    channels: result as Record<ChannelKey, string>,
    created,
  };
}
