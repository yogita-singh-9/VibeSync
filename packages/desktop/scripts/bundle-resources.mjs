import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const resourcesDir = path.join(root, "resources");
const guiSrc = path.resolve(root, "..", "gui", "dist");
const guiDst = path.join(resourcesDir, "gui");
const mcpEntry = path.resolve(root, "..", "mcp", "dist", "index.js");
const mcpDstDir = path.join(resourcesDir, "mcp");
const mcpOut = path.join(mcpDstDir, "discord-agent-mcp.mjs");
const iconOut = path.join(resourcesDir, "icon.png");

// 1. Copy built React GUI static assets
fs.rmSync(guiDst, { recursive: true, force: true });
if (!fs.existsSync(path.join(guiSrc, "index.html"))) {
  throw new Error(`GUI build missing at ${guiSrc}. Run \`npm run build -w @agentroom/gui\` first.`);
}
fs.cpSync(guiSrc, guiDst, { recursive: true });

// 2. Bundle discord-agent-mcp into a standalone zero-dep CJS script for extraResources
fs.mkdirSync(mcpDstDir, { recursive: true });
const require = createRequire(import.meta.url);
const esbuild = require("esbuild");
await esbuild.build({
  entryPoints: [mcpEntry],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: mcpOut,
  banner: {
    js: "import { createRequire as __agentroomCreateRequire } from 'node:module'; const require = __agentroomCreateRequire(import.meta.url);",
  },
});

// 3. Generate a crisp 256x256 branded VibeSync icon.png (pure Node, zero extra deps)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function generateIconPng(size = 256) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2;
  const cy = size / 2;
  const outerR = size * 0.46;
  const ringOuter = size * 0.28;
  const ringInner = size * 0.20;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < size; x++) {
      const px = rowStart + 1 + x * 4;
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);

      if (dist <= outerR) {
        // Rounded badge background (indigo gradient)
        const t = (x + y) / (size * 2);
        let r = Math.round(67 * (1 - t) + 79 * t);
        let g = Math.round(56 * (1 - t) + 70 * t);
        let b = Math.round(202 * (1 - t) + 229 * t);
        let a = 255;

        // Crisp white sync ring with two diagonal gaps + center node dots
        const inRing = dist >= ringInner && dist <= ringOuter;
        const angle = Math.atan2(dy, dx);
        const inGap =
          (angle > 0.2 && angle < 0.7) || (angle < -2.44 && angle > -2.94);
        const dot1 = Math.hypot(x - (cx - size * 0.24), y - cy) < size * 0.055;
        const dot2 = Math.hypot(x - (cx + size * 0.24), y - cy) < size * 0.055;
        const centerDot = dist < size * 0.075;

        if ((inRing && !inGap) || dot1 || dot2 || centerDot) {
          r = 255;
          g = 255;
          b = 255;
        }
        // Subtle anti-alias on outer edge
        if (dist > outerR - 1.5) {
          a = Math.max(0, Math.min(255, Math.round((outerR - dist) / 1.5 * 255)));
        }
        raw[px] = r;
        raw[px + 1] = g;
        raw[px + 2] = b;
        raw[px + 3] = a;
      } else {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

fs.writeFileSync(iconOut, generateIconPng(256));
console.log(`[desktop] Bundled GUI -> ${guiDst}`);
console.log(`[desktop] Bundled MCP -> ${mcpOut}`);
console.log(`[desktop] Generated icon -> ${iconOut}`);
