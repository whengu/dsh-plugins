/**
 * Turning what the model passed as `path` into bytes or a URL.
 *
 * Accepted forms: absolute path, path relative to the session working
 * directory, `file://` URL, `http(s)://` URL.
 */

import { open } from "node:fs/promises";
import { extname, isAbsolute, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";

/** Pixel-count ceiling for one accepted image, independent of its byte size. */
const MAX_PIXELS = 100_000_000;

/** Per-axis dimension ceiling for one accepted image. */
const MAX_DIMENSION = 32_768;

/** Media types we can infer from a file extension. */
const MIME_BY_EXT = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".bmp", "image/bmp"],
]);

const HTTP_URL = /^https?:\/\//i;
const FILE_URL = /^file:\/\//i;

/**
 * Sniff a media type from leading bytes, for paths without a usable extension
 * (screenshots written as `shot` or `.bin` are common).
 * @param {Buffer} bytes
 * @returns {string | undefined}
 */
export function sniffMime(bytes) {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 6 && bytes.subarray(0, 3).toString("latin1") === "GIF") return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return "image/bmp";
  // SVG deliberately has no sniff arm: it is text, and the deployed endpoint
  // cannot decode it anyway (verified live 2026-12-12: HTTP 400 from the
  // image loader). Rejecting it locally beats an opaque endpoint error.
  return undefined;
}

/**
 * Resolve the media type of a local image: extension first, magic bytes as the
 * fallback, `image/png` only as the last resort (the endpoint sniffs again).
 * @param {string} filePath
 * @param {Buffer} bytes
 * @returns {string}
 */
export function mimeOf(filePath, bytes) {
  // Magic bytes first: a `.png` that actually holds JPEG or WebP is common
  // (screenshot tools rewrite extensions), and the endpoint rejects a wrong
  // media type. The extension is the fallback, `image/png` the last resort.
  return sniffMime(bytes) ?? MIME_BY_EXT.get(extname(filePath).toLowerCase()) ?? "image/png";
}

/**
 * Classify the model-supplied target.
 * @param {unknown} value
 * @param {string} cwd - session working directory for relative paths.
 * @returns {{ kind: "url", url: string } | { kind: "file", path: string }}
 * @throws {Error} when the value is empty or not a string.
 */
export function toTarget(value, cwd) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error("read_img: path is required");
  }
  const raw = value.trim();
  if (HTTP_URL.test(raw)) return { kind: "url", url: raw };
  if (FILE_URL.test(raw)) return fileTarget(raw);
  return { kind: "file", path: isAbsolute(raw) ? raw : resolvePath(cwd, raw) };
}

/**
 * Turn a `file:` URL into a local filesystem path.
 *
 * The host rule is enforced here, not borrowed from `fileURLToPath`, because
 * that function is platform-dependent: on Windows it maps a non-empty host to a
 * UNC path (`file://server/share/x` → `\\server\share\x`) and on POSIX it
 * throws. One rule everywhere is easier to reason about and to document: the
 * host must be empty, which the URL parser also produces for `localhost` (the
 * file-URL host is normalised to empty, checked on node 18/20/24). A real
 * Windows share stays reachable by passing the UNC path itself, which
 * `toTarget` already treats as absolute.
 * @param {string} raw
 * @returns {{ kind: "file", path: string }}
 */
function fileTarget(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw unsupportedFileUrl(raw, "不是合法的 URL");
  }
  if (url.hostname.length > 0) {
    throw unsupportedFileUrl(
      raw,
      `主机名 "${url.hostname}" 不是本机；file URL 的主机名必须留空（file:///C:/shots/a.png）。Windows 网络共享请直接传 UNC 路径 \\\\server\\share\\x.png`,
    );
  }
  try {
    return { kind: "file", path: fileURLToPath(url) };
  } catch {
    throw unsupportedFileUrl(raw, "无法转换成这台机器上的路径；Windows 下需要盘符，例如 file:///C:/shots/a.png");
  }
}

/** @param {string} raw @param {string} detail */
function unsupportedFileUrl(raw, detail) {
  return new Error(`read_img: 不支持的 file URL：${raw}（${detail}）`);
}

/**
 * Pixel dimensions from the format header, for the size guard in
 * `readImageFile`. Best-effort by design: an unparseable header returns
 * `undefined` (no guard), never a guess — the guard exists to stop absurd
 * dimensions, not to adjudicate borderline ones.
 * @param {Buffer} bytes
 * @param {string} mime
 * @returns {{ width: number, height: number } | undefined}
 */
export function imagePixelSize(bytes, mime) {
  try {
    if (mime === "image/png" && bytes.length >= 24) {
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    }
    if (mime === "image/gif" && bytes.length >= 10) {
      return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
    }
    if (mime === "image/bmp" && bytes.length >= 26) {
      return { width: bytes.readInt32LE(18), height: Math.abs(bytes.readInt32LE(22)) };
    }
    if (
      mime === "image/webp" &&
      bytes.length >= 30 &&
      bytes.subarray(12, 16).toString("latin1") === "VP8X"
    ) {
      return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
    }
    if (mime === "image/jpeg") {
      let off = 2;
      while (off + 4 <= bytes.length) {
        if (bytes[off] !== 0xff) return undefined;
        const marker = bytes[off + 1];
        if (marker === 0xd9 || marker === 0xda) return undefined; // EOI / SOS before any SOF
        const len = bytes.readUInt16BE(off + 2);
        if (len < 2) return undefined;
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          if (off + 9 > bytes.length) return undefined;
          return { height: bytes.readUInt16BE(off + 5), width: bytes.readUInt16BE(off + 7) };
        }
        off += 2 + len;
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** @param {AbortSignal | undefined} signal */
function throwIfAborted(signal) {
  if (signal?.aborted === true) throw signal.reason ?? new Error("read_img: 已取消");
}

/**
 * Read one local image, enforcing the size budget while reading.
 *
 * The budget is enforced on the bytes actually read (at most `maxBytes + 1`
 * are ever pulled), not on a preceding `stat`: between the two calls a writer
 * (the screenshot tool this plugin exists for, typically) can grow or replace
 * the file, and a stat-first check would then wave through more than the
 * budget — or a truncated half-image.
 * @param {string} filePath
 * @param {number} maxBytes
 * @param {AbortSignal | undefined} [signal]
 * @returns {Promise<{ bytes: Buffer, mime: string, size: number }>}
 */
export async function readImageFile(filePath, maxBytes, signal) {
  throwIfAborted(signal);
  let handle;
  try {
    handle = await open(filePath, "r");
  } catch {
    throw new Error(`read_img: 文件不存在或不可读：${filePath}`);
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error(`read_img: 不是普通文件：${filePath}`);
    if (info.size > maxBytes) {
      throw new Error(`read_img: 图片 ${info.size} 字节，超过上限 ${maxBytes}；请先缩小或裁剪。`);
    }
    const chunks = [];
    let total = 0;
    let pos = 0;
    const scratch = Buffer.alloc(256 * 1024);
    for (;;) {
      throwIfAborted(signal);
      const want = Math.min(scratch.length, maxBytes + 1 - total);
      if (want <= 0) throw new Error(`read_img: 图片超过上限 ${maxBytes} 字节；请先缩小或裁剪。`);
      const { bytesRead } = await handle.read(scratch, 0, want, pos);
      if (bytesRead === 0) break;
      chunks.push(Buffer.from(scratch.subarray(0, bytesRead)));
      total += bytesRead;
      pos += bytesRead;
      if (total > maxBytes) throw new Error(`read_img: 图片超过上限 ${maxBytes} 字节；请先缩小或裁剪。`);
    }
    const bytes = Buffer.concat(chunks, total);
    // Image gate: only bytes that sniff as one of the supported formats are
    // ever sent to the endpoint. Without this, any readable file — a key, a
    // config, an env file — would be base64-shipped as "image/png" whenever
    // the model (or text inside an image) asked for it by path.
    const mime = sniffMime(bytes);
    if (mime === undefined) {
      throw new Error(`read_img: 不是图片文件（魔数不匹配 png/jpeg/gif/webp/bmp），拒绝发送：${filePath}`);
    }
    const dims = imagePixelSize(bytes, mime);
    if (
      dims !== undefined &&
      (dims.width * dims.height > MAX_PIXELS || dims.width > MAX_DIMENSION || dims.height > MAX_DIMENSION)
    ) {
      throw new Error(
        `read_img: 图片尺寸 ${dims.width}×${dims.height} 超过上限（${MAX_PIXELS} 像素 / 单边 ${MAX_DIMENSION}）；请先缩小或裁剪。`,
      );
    }
    return { bytes, mime, size: bytes.length };
  } finally {
    await handle.close().catch(() => {});
  }
}
