import { sha256Hex } from "@agentroom/schemas";

const MAX_ATTACHMENT_BYTES = 512 * 1024; // 512 KB cap for JSON payloads

/**
 * Safely downloads an attachment from Discord CDN and verifies its SHA-256 digest.
 */
export async function downloadAndVerifyJsonAttachment(
  url: string,
  expectedSha256: string
): Promise<{ ok: true; value: unknown } | { ok: false; reason: string }> {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { ok: false, reason: "INVALID_URL" };
  }
  if (
    parsedUrl.protocol !== "https:" ||
    !(
      parsedUrl.hostname === "cdn.discordapp.com" ||
      parsedUrl.hostname === "media.discordapp.net"
    )
  ) {
    return { ok: false, reason: "UNTRUSTED_ATTACHMENT_HOST" };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      return { ok: false, reason: `HTTP_${res.status}` };
    }
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > MAX_ATTACHMENT_BYTES) {
      return { ok: false, reason: "ATTACHMENT_TOO_LARGE" };
    }
    if (sha256Hex(text) !== expectedSha256) {
      return { ok: false, reason: "SHA256_MISMATCH" };
    }
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, reason: "DOWNLOAD_FAILED" };
  } finally {
    clearTimeout(timeout);
  }
}
