/**
 * Zero-dependency Amiga SoundTracker / ProTracker .MOD binary parser.
 * Supports 31-sample formats (M.K., M!K!, 4CHN, FLT4, 6CHN, 8CHN, FLT8, OCTA, CD81)
 * and legacy 15-sample SoundTracker modules.
 */

export const AMIGA_PAL_CLOCK = 7093789.2;
export const MAX_MOD_BYTES = 4 * 1024 * 1024;
export const MAX_DECOMPRESSED_MOD_BYTES = 8 * 1024 * 1024;

function normalizeBytesInput(input) {
  if (input instanceof Uint8Array) {
    return input;
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  return null;
}

/**
 * Check whether a buffer begins with the RFC 1952 GZIP magic header (0x1f 0x8b).
 */
export function isGzipBuffer(input) {
  const bytes = normalizeBytesInput(input);
  return Boolean(bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b);
}

/**
 * Decode either a raw .mod buffer or a gzipped .mod.gz buffer while enforcing a byte cap.
 */
export async function decodeMaybeGzipModBuffer(input, options = {}) {
  const maxBytes =
    Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? options.maxBytes
      : MAX_DECOMPRESSED_MOD_BYTES;
  const bytes = normalizeBytesInput(input);
  if (!bytes) {
    throw new Error("Invalid .mod buffer: expected binary array.");
  }
  if (!isGzipBuffer(bytes)) {
    if (bytes.length > maxBytes) {
      throw new Error(`MOD file size (${bytes.length} bytes) exceeds ${maxBytes} byte limit.`);
    }
    return bytes;
  }

  const DecompCtor = options.DecompressionStreamCtor || globalThis.DecompressionStream;
  if (typeof DecompCtor !== "function") {
    throw new Error("GZIP decompression (.mod.gz) requires a browser supporting DecompressionStream.");
  }

  const stream = new Blob([bytes]).stream().pipeThrough(new DecompCtor("gzip"));
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Exceeded decompressed MOD size limit").catch(() => null);
        throw new Error(`Decompressed MOD exceeds ${maxBytes} byte limit.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const NOTE_PERIODS = [
  ["C-1", 856], ["C#1", 808], ["D-1", 762], ["D#1", 720],
  ["E-1", 678], ["F-1", 640], ["F#1", 604], ["G-1", 570],
  ["G#1", 538], ["A-1", 508], ["A#1", 480], ["B-1", 453],
  ["C-2", 428], ["C#2", 404], ["D-2", 381], ["D#2", 360],
  ["E-2", 339], ["F-2", 320], ["F#2", 302], ["G-2", 285],
  ["G#2", 269], ["A-2", 254], ["A#2", 240], ["B-2", 226],
  ["C-3", 214], ["C#3", 202], ["D-3", 190], ["D#3", 180],
  ["E-3", 170], ["F-3", 160], ["F#3", 151], ["G-3", 143],
  ["G#3", 135], ["A-3", 127], ["A#3", 120], ["B-3", 113],
];

const SIGNATURE_CHANNELS = {
  "M.K.": 4,
  "M!K!": 4,
  "FLT4": 4,
  "4CHN": 4,
  "6CHN": 6,
  "8CHN": 8,
  "FLT8": 8,
  "OCTA": 8,
  "CD81": 8,
};

function readAscii(bytes, offset, length) {
  let out = "";
  for (let i = 0; i < length && offset + i < bytes.length; i += 1) {
    const ch = bytes[offset + i];
    if (ch === 0) {
      break;
    }
    out += ch >= 32 && ch <= 126 ? String.fromCharCode(ch) : " ";
  }
  return out.trim();
}

function readBe16(bytes, offset) {
  if (offset + 1 >= bytes.length) {
    return 0;
  }
  return (bytes[offset] << 8) | bytes[offset + 1];
}

export function periodToFrequency(period, finetune = 0) {
  if (!Number.isFinite(period) || period <= 0) {
    return 0;
  }
  const base = AMIGA_PAL_CLOCK / (2 * period);
  if (!finetune) {
    return base;
  }
  return base * Math.pow(2, finetune / 96);
}

export function periodToNoteName(period) {
  if (!Number.isFinite(period) || period <= 0) {
    return "---";
  }
  let best = "---";
  let bestDiff = Infinity;
  for (const [name, p] of NOTE_PERIODS) {
    const diff = Math.abs(period - p);
    if (diff < bestDiff) {
      bestDiff = diff;
      best = name;
    }
  }
  return best;
}

export function parseModBuffer(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : ArrayBuffer.isView(input)
          ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
          : null;

  if (!bytes || bytes.length < 600) {
    throw new Error("Invalid .mod buffer: file is too small.");
  }

  let tag = "";
  if (bytes.length >= 1084) {
    tag = readAscii(bytes, 1080, 4);
  }
  const hasKnownTag = Object.prototype.hasOwnProperty.call(SIGNATURE_CHANNELS, tag);
  const sampleCount = hasKnownTag ? 31 : 15;
  const channels = hasKnownTag ? SIGNATURE_CHANNELS[tag] : 4;
  const headerPrefix = hasKnownTag ? 1084 : 600;

  if (bytes.length < headerPrefix) {
    throw new Error("Truncated .mod header.");
  }

  const title = readAscii(bytes, 0, 20) || "Untitled .MOD";
  const samples = [];
  for (let i = 0; i < sampleCount; i += 1) {
    const off = 20 + i * 30;
    const name = readAscii(bytes, off, 22);
    const lengthBytes = readBe16(bytes, off + 22) * 2;
    const rawFinetune = bytes[off + 24] & 0x0f;
    const finetune = rawFinetune > 7 ? rawFinetune - 16 : rawFinetune;
    const volume = Math.min(64, bytes[off + 25] & 0x7f);
    const repeatOffset = readBe16(bytes, off + 26) * 2;
    const repeatLength = readBe16(bytes, off + 28) * 2;
    samples.push({
      index: i + 1,
      name,
      lengthBytes,
      finetune,
      volume,
      repeatOffset,
      repeatLength,
      pcm: null,
    });
  }

  const songOrderOffset = 20 + sampleCount * 30;
  const rawLength = bytes[songOrderOffset] || 1;
  const songLength = Math.max(1, Math.min(128, rawLength));
  const restartPos = bytes[songOrderOffset + 1] ?? 127;
  const orders = [];
  let maxPattern = 0;
  for (let i = 0; i < 128; i += 1) {
    const pat = bytes[songOrderOffset + 2 + i] ?? 0;
    if (i < songLength) {
      orders.push(pat);
      if (pat > maxPattern) {
        maxPattern = pat;
      }
    } else if (pat > maxPattern && pat < 128) {
      maxPattern = pat;
    }
  }

  const patternBytesPerRow = channels * 4;
  const patternBytesSize = 64 * patternBytesPerRow;
  const patternCount = maxPattern + 1;
  const patternsEnd = headerPrefix + patternCount * patternBytesSize;

  if (bytes.length < headerPrefix + patternBytesSize) {
    throw new Error("Truncated .mod pattern table.");
  }

  const patterns = [];
  for (let p = 0; p < patternCount; p += 1) {
    const pBase = headerPrefix + p * patternBytesSize;
    const rows = [];
    for (let r = 0; r < 64; r += 1) {
      const rBase = pBase + r * patternBytesPerRow;
      const rowCells = [];
      for (let ch = 0; ch < channels; ch += 1) {
        const cBase = rBase + ch * 4;
        if (cBase + 3 >= bytes.length) {
          rowCells.push({
            sample: 0,
            period: 0,
            note: "---",
            effect: 0,
            param: 0,
          });
          continue;
        }
        const b0 = bytes[cBase];
        const b1 = bytes[cBase + 1];
        const b2 = bytes[cBase + 2];
        const b3 = bytes[cBase + 3];
        const sample = (b0 & 0xf0) | ((b2 >> 4) & 0x0f);
        const period = ((b0 & 0x0f) << 8) | b1;
        const effect = b2 & 0x0f;
        const param = b3;
        rowCells.push({
          sample,
          period,
          note: periodToNoteName(period),
          effect,
          param,
        });
      }
      rows.push(rowCells);
    }
    patterns.push(rows);
  }

  let sampleCursor = patternsEnd;
  for (const smp of samples) {
    if (smp.lengthBytes <= 0 || sampleCursor >= bytes.length) {
      smp.pcm = new Float32Array(0);
      continue;
    }
    const available = Math.min(smp.lengthBytes, bytes.length - sampleCursor);
    const pcm = new Float32Array(available);
    for (let i = 0; i < available; i += 1) {
      const unsigned = bytes[sampleCursor + i];
      const signed = unsigned > 127 ? unsigned - 256 : unsigned;
      pcm[i] = signed / 128;
    }
    smp.pcm = pcm;
    sampleCursor += available;
  }

  return {
    title,
    signature: hasKnownTag ? tag : "ST15",
    channels,
    sampleCount,
    songLength,
    restartPos,
    orders,
    patterns,
    samples,
  };
}
