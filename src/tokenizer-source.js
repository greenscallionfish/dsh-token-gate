// Locate — or fetch and verify — DeepSeek's official tokenizer.json.
//
// The npm package does not redistribute DeepSeek's 6.37MB vocabulary: the first run
// downloads the official zip from DeepSeek's CDN and verifies the extracted file
// against a pinned SHA-256, then caches it under the user data directory.
// Offline use: `--tokenizer <path>`, TOKENGATE_TOKENIZER, or a pre-seeded cache.

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { ensureDir, userPaths } from "./paths.js";

export const TOKENIZER_URL = "https://cdn.deepseek.com/api-docs/deepseek_v4_tokenizer.zip";
export const TOKENIZER_SHA256 = "89085f12ef79460ac5f66d1119325ddfc694b4ab209d80bbd81d35f081dc9614";
export const TOKENIZER_BYTES = 6_367_096;
/** Size of the official ZIP that carries it — used to detect a published update. */
export const TOKENIZER_ZIP_BYTES = 1_911_504;
export const TOKENIZER_LABEL = "deepseek_v4_tokenizer.zip (official, 2026-11)";

const PACKAGED = fileURLToPath(new URL("../data/tokenizer.json", import.meta.url));

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** Verify a tokenizer.json on disk against the pinned digest. */
export function verifyFile(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch (error) {
    return { ok: false, reason: `无法读取: ${error.message}` };
  }
  if (buf.length !== TOKENIZER_BYTES) {
    return { ok: false, reason: `大小 ${buf.length} 与预期 ${TOKENIZER_BYTES} 不符` };
  }
  const digest = sha256(buf);
  if (digest !== TOKENIZER_SHA256) {
    return { ok: false, reason: `sha256 ${digest.slice(0, 12)}… 与固定指纹不符` };
  }
  return { ok: true, bytes: buf.length, sha256: digest };
}

/** Minimal ZIP reader: just enough for the official archive (stored or deflated entries). */
export function extractFromZip(zip, namePattern) {
  let eocd = -1;
  const floor = Math.max(0, zip.length - 66_000);
  for (let i = zip.length - 22; i >= floor; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip: 找不到中央目录结尾标记");

  const entries = zip.readUInt16LE(eocd + 10);
  let offset = zip.readUInt32LE(eocd + 16);
  for (let i = 0; i < entries; i++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) throw new Error("zip: 中央目录项损坏");
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLength = zip.readUInt16LE(offset + 28);
    const extraLength = zip.readUInt16LE(offset + 30);
    const commentLength = zip.readUInt16LE(offset + 32);
    const localOffset = zip.readUInt32LE(offset + 42);
    const name = zip.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
    offset += 46 + nameLength + extraLength + commentLength;
    if (!namePattern.test(name)) continue;

    if (zip.readUInt32LE(localOffset) !== 0x04034b50) throw new Error("zip: 本地文件头损坏");
    const localNameLength = zip.readUInt16LE(localOffset + 26);
    const localExtraLength = zip.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLength + localExtraLength;
    const body = zip.subarray(start, start + compressedSize);
    if (method === 0) return { name, data: Buffer.from(body) };
    if (method === 8) return { name, data: zlib.inflateRawSync(body) };
    throw new Error(`zip: 不支持的压缩方式 ${method}`);
  }
  throw new Error("zip: 压缩包里没有 tokenizer.json");
}

export async function downloadTokenizer(target = userPaths().tokenizer, { onStatus } = {}) {
  const notify = onStatus ?? (() => {});
  notify(`正在下载 DeepSeek 官方 tokenizer（${TOKENIZER_LABEL}）…`);
  const response = await fetch(TOKENIZER_URL, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
  const zip = Buffer.from(await response.arrayBuffer());
  const { data } = extractFromZip(zip, /(^|\/)tokenizer\.json$/);

  const digest = sha256(data);
  if (digest !== TOKENIZER_SHA256) {
    throw new Error(`tokenizer.json 校验失败：得到 ${digest.slice(0, 16)}…，预期 ${TOKENIZER_SHA256.slice(0, 16)}…`);
  }

  ensureDir(path.dirname(target));
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, target);
  notify(`已缓存并校验通过：${target}`);
  return { path: target, source: "download", bytes: data.length, sha256: digest };
}

/** Search order: explicit path → env → user cache → packaged copy. */
export function resolveTokenizer({ explicitPath = null } = {}) {
  const candidates = [];
  if (explicitPath) candidates.push({ path: explicitPath, source: "explicit" });
  if (process.env.TOKENGATE_TOKENIZER) candidates.push({ path: process.env.TOKENGATE_TOKENIZER, source: "env" });
  candidates.push({ path: userPaths().tokenizer, source: "cache" });
  candidates.push({ path: PACKAGED, source: "packaged" });

  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate.path).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** Resolve, downloading on first use unless disabled. */
export async function ensureTokenizer({ explicitPath = null, allowDownload = true, onStatus } = {}) {
  const found = resolveTokenizer({ explicitPath });
  if (found) return found;
  if (!allowDownload) {
    throw new Error("找不到 tokenizer.json：请用 --tokenizer <路径> 指定，或允许首次下载");
  }
  return downloadTokenizer(userPaths().tokenizer, { onStatus });
}

/**
 * Ask DeepSeek's CDN whether the published tokenizer archive changed.
 * We compare sizes rather than trusting a download: the SHA-256 this package pins is
 * what guarantees correctness, so an update needs a package release, not a silent swap.
 */
export async function checkTokenizerUpdate({ timeoutMs = 8000 } = {}) {
  try {
    const response = await fetch(TOKENIZER_URL, {
      method: "HEAD",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const remoteBytes = Number(response.headers.get("content-length") ?? 0);
    return {
      ok: true,
      url: TOKENIZER_URL,
      local_archive_bytes: TOKENIZER_ZIP_BYTES,
      remote_archive_bytes: remoteBytes,
      changed: remoteBytes > 0 && remoteBytes !== TOKENIZER_ZIP_BYTES,
      last_modified: response.headers.get("last-modified") ?? null,
      checked_at: new Date().toISOString(),
    };
  } catch (error) {
    return {
      ok: false,
      url: TOKENIZER_URL,
      error: String(error?.message ?? error),
      checked_at: new Date().toISOString(),
    };
  }
}
