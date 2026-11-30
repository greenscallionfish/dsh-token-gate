// Media pre-processing: get *text* (or a size rule) out of the formats users actually
// drag in, so the tokenizer can price them.
//
// Honest boundaries:
//   - docx / pptx / xlsx / epub are ZIP + XML → real extraction, exact text, exact tokens.
//   - PDF → FlateDecode streams + Tj/TJ operators. Works for text-layer PDFs; CID/embedded
//     fonts (very common for Chinese) come out garbled, so the caller must flag low confidence.
//   - audio / video → duration only; the token cost of a transcript is an estimate and ASR
//     itself is billed per hour.
//   - Everything else stays binary.

import zlib from "node:zlib";

export function sniff(buf) {
  if (buf.length < 4) return "binary";
  const head = buf.subarray(0, 12).toString("latin1");

  if (head.startsWith("%PDF-")) return "pdf";
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return "zip";
  if (head.startsWith("ID3") || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return "audio";
  if (head.startsWith("RIFF") && buf.subarray(8, 12).toString("latin1") === "WAVE") return "audio";
  if (head.startsWith("RIFF") && buf.subarray(8, 12).toString("latin1") === "AVI ") return "video";
  if (head.startsWith("fLaC")) return "audio";
  if (head.startsWith("OggS")) return "audio";
  if (buf.subarray(4, 8).toString("latin1") === "ftyp") return "video"; // mp4/m4a/mov — refined below
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return "video"; // matroska
  return "text-or-binary";
}

// --- ZIP family -------------------------------------------------------------

function listZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66_000); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const nameLength = buf.readUInt16LE(offset + 28);
    const extraLength = buf.readUInt16LE(offset + 30);
    const commentLength = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const name = buf.subarray(offset + 46, offset + 46 + nameLength).toString("utf8").replace(/\\/g, "/");
    offset += 46 + nameLength + extraLength + commentLength;
    entries.push({ name, method, compressedSize, localOffset });
  }
  return entries;
}

function readZipEntry(buf, entry) {
  if (buf.readUInt32LE(entry.localOffset) !== 0x04034b50) return null;
  const nameLength = buf.readUInt16LE(entry.localOffset + 26);
  const extraLength = buf.readUInt16LE(entry.localOffset + 28);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const body = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return Buffer.from(body);
  if (entry.method === 8) {
    try {
      return zlib.inflateRawSync(body);
    } catch {
      return null;
    }
  }
  return null;
}

const ENTITY = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function xmlToText(xml) {
  return xml
    .replace(/<w:p[^>]*>|<a:p[^>]*>|<p[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(lt|gt|amp|quot|apos);/g, (_, key) => ENTITY[key])
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** @returns {{format: string, text: string, parts: number} | null} */
export function extractZipText(buf) {
  const entries = listZip(buf);
  if (!entries) return null;
  const names = entries.map((entry) => entry.name);
  const pick = (predicate) => entries.filter((entry) => predicate(entry.name));

  let wanted = [];
  let format = "zip";
  if (names.includes("word/document.xml")) {
    format = "docx";
    wanted = pick((name) => name === "word/document.xml");
  } else if (names.some((name) => name.startsWith("ppt/slides/slide"))) {
    format = "pptx";
    wanted = pick((name) => /^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  } else if (names.includes("xl/sharedStrings.xml") || names.some((name) => name.startsWith("xl/worksheets/"))) {
    format = "xlsx";
    wanted = pick((name) => name === "xl/sharedStrings.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  } else if (names.some((name) => /\.(xhtml|html|htm|md|txt)$/i.test(name) && !/META-INF/i.test(name))) {
    format = "epub";
    wanted = pick((name) => /\.(xhtml|html|htm|md|txt)$/i.test(name) && !/META-INF/i.test(name));
  } else {
    return null; // unknown archive: not worth guessing
  }

  const chunks = [];
  for (const entry of wanted) {
    const data = readZipEntry(buf, entry);
    if (!data) continue;
    chunks.push(xmlToText(data.toString("utf8")));
  }
  const text = chunks.filter(Boolean).join("\n\n");
  return text ? { format, text, parts: wanted.length } : null;
}

// --- PDF --------------------------------------------------------------------

export function extractPdfText(buf) {
  const raw = buf.toString("latin1");
  const chunks = [];
  let cursor = 0;

  while ((cursor = raw.indexOf("stream", cursor)) >= 0) {
    let start = cursor + 6;
    if (raw[start] === "\r") start++;
    if (raw[start] === "\n") start++;
    const end = raw.indexOf("endstream", start);
    if (end < 0) break;

    let body = Buffer.from(raw.slice(start, end), "latin1");
    try {
      body = zlib.inflateSync(body);
    } catch {
      /* stored, not deflated */
    }
    const content = body.toString("latin1");

    // Text show operators: (…)Tj and [(…) (…)]TJ
    for (const match of content.matchAll(/\(((?:\\.|[^\\()])*)\)\s*(?:Tj|TJ|')/g)) {
      const piece = match[1].replace(/\\([()\\])/g, "$1").replace(/\\[nrt]/g, " ");
      if (piece.trim()) chunks.push(piece);
    }
    cursor = end + 9;
  }

  const text = chunks.join(" ").replace(/\s+/g, " ").trim();
  return text ? { format: "pdf", text, parts: chunks.length } : null;
}

// --- audio / video ----------------------------------------------------------

/** Duration in seconds, or null when the container is not one we parse. */
export function mediaDuration(buf) {
  const head = buf.subarray(0, 12).toString("latin1");

  if (head.startsWith("RIFF") && buf.subarray(8, 12).toString("latin1") === "WAVE") {
    // fmt chunk: byteRate at offset 28
    let offset = 12;
    while (offset + 8 <= buf.length) {
      const id = buf.subarray(offset, offset + 4).toString("latin1");
      const size = buf.readUInt32LE(offset + 4);
      if (id === "fmt ") {
        const byteRate = buf.readUInt32LE(offset + 16);
        return byteRate > 0 ? { seconds: (buf.length - offset) / byteRate, container: "wav" } : null;
      }
      offset += 8 + size + (size % 2);
    }
    return null;
  }

  if (buf.subarray(4, 8).toString("latin1") === "ftyp") {
    // mvhd box carries timescale + duration
    const index = buf.indexOf("mvhd", 0, "latin1");
    if (index > 0) {
      const version = buf[index + 4];
      if (version === 0) {
        const timescale = buf.readUInt32BE(index + 16);
        const duration = buf.readUInt32BE(index + 20);
        if (timescale > 0) return { seconds: duration / timescale, container: "mp4" };
      } else if (version === 1) {
        const timescale = buf.readUInt32BE(index + 24);
        const duration = Number(buf.readBigUInt64BE(index + 28));
        if (timescale > 0) return { seconds: duration / timescale, container: "mp4" };
      }
    }
    return null;
  }

  if (head.startsWith("ID3") || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) {
    // CBR estimate: find the first frame header after ID3
    let offset = 0;
    if (head.startsWith("ID3")) {
      const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
      offset = 10 + size;
    }
    for (let i = offset; i < Math.min(buf.length - 4, offset + 4096); i++) {
      if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue;
      const bitrateIndex = (buf[i + 2] >> 4) & 0x0f;
      const sampleIndex = (buf[i + 2] >> 2) & 0x03;
      const bitrates = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
      const sampleRates = [44100, 48000, 32000];
      const kbps = bitrates[bitrateIndex];
      if (!kbps) continue;
      return { seconds: (buf.length * 8) / (kbps * 1000), container: "mp3", approximate: true, sample_rate: sampleRates[sampleIndex] ?? null };
    }
    return null;
  }

  return null;
}

/** Frame count for a video, from duration and a nominal frame rate. */
export function estimateVideoFrames(seconds, fps = 1) {
  return Math.max(1, Math.round(seconds * fps));
}
