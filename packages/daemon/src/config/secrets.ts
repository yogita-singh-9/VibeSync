import fs from "node:fs";
import crypto from "node:crypto";
import {
  ensureAgentroomDir,
  KEY_FALLBACK_PATH,
  SECRETS_FALLBACK_PATH,
} from "./runtime.js";

const SERVICE_NAME = "agentroom-discord-mcp";

interface SecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  backend: "keychain" | "encrypted-file";
}

function getOrCreateLocalKey(): Buffer {
  ensureAgentroomDir();
  if (fs.existsSync(KEY_FALLBACK_PATH)) {
    const hex = fs.readFileSync(KEY_FALLBACK_PATH, "utf8").trim();
    if (/^[0-9a-f]{64}$/.test(hex)) {
      return Buffer.from(hex, "hex");
    }
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FALLBACK_PATH, key.toString("hex"), { mode: 0o600 });
  return key;
}

function readEncryptedMap(): Record<string, string> {
  if (!fs.existsSync(SECRETS_FALLBACK_PATH)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(SECRETS_FALLBACK_PATH, "utf8")) as {
      iv: string;
      tag: string;
      data: string;
    };
    const key = getOrCreateLocalKey();
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(raw.iv, "base64")
    );
    decipher.setAuthTag(Buffer.from(raw.tag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(raw.data, "base64")),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(plaintext) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeEncryptedMap(map: Record<string, string>): void {
  ensureAgentroomDir();
  const key = getOrCreateLocalKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(map), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  fs.writeFileSync(
    SECRETS_FALLBACK_PATH,
    JSON.stringify({
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      data: encrypted.toString("base64"),
    }),
    { mode: 0o600 }
  );
}

function createEncryptedFileStore(): SecretStore {
  return {
    backend: "encrypted-file",
    async get(key) {
      const map = readEncryptedMap();
      return map[key] ?? null;
    },
    async set(key, value) {
      const map = readEncryptedMap();
      map[key] = value;
      writeEncryptedMap(map);
    },
    async delete(key) {
      const map = readEncryptedMap();
      delete map[key];
      writeEncryptedMap(map);
    },
  };
}

let cachedStore: SecretStore | null = null;

/**
 * Uses OS keychain via @napi-rs/keyring when available, falling back cleanly
 * to AES-256-GCM encrypted file storage under ~/.agentroom/ (outside any Git repo).
 */
export async function getSecretStore(): Promise<SecretStore> {
  if (cachedStore) return cachedStore;

  if (process.env.AGENTROOM_DISABLE_KEYCHAIN === "1") {
    cachedStore = createEncryptedFileStore();
    return cachedStore;
  }

  try {
    const keyring = await import("@napi-rs/keyring");
    const Entry = keyring.Entry;
    // Smoke-check constructing an entry
    const probe = new Entry(SERVICE_NAME, "__agentroom_probe__");
    probe.getPassword();
    cachedStore = {
      backend: "keychain",
      async get(key) {
        const entry = new Entry(SERVICE_NAME, key);
        return entry.getPassword() ?? null;
      },
      async set(key, value) {
        const entry = new Entry(SERVICE_NAME, key);
        entry.setPassword(value);
      },
      async delete(key) {
        const entry = new Entry(SERVICE_NAME, key);
        entry.deletePassword();
      },
    };
    return cachedStore;
  } catch {
    cachedStore = createEncryptedFileStore();
    return cachedStore;
  }
}

export const BOT_TOKEN_KEY = "discord_bot_token";
