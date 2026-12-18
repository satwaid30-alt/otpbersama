/**
 * Pure TypeScript RFC 6238 TOTP Generator using Web Crypto API
 * Works completely offline in the browser without external dependencies.
 */

// Decode Base32 string to Uint8Array
export function base32ToBytes(base32: string): Uint8Array {
  const cleaned = base32.replace(/[\s=-]/g, "").toUpperCase();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const output: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const char = cleaned[i];
    const index = alphabet.indexOf(char);
    if (index === -1) {
      continue; // Skip invalid characters
    }
    value = (value << 5) | index;
    bits += 5;

    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }

  return new Uint8Array(output);
}

// Convert bytes to Base32 string
export function bytesToBase32(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let output = "";

  for (let i = 0; i < bytes.length; i++) {
    value = (value << 8) | bytes[i];
    bits += 8;

    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }

  if (bits > 0) {
    output += alphabet[(value << (5 - bits)) & 31];
  }

  return output;
}

// Generate random Base32 secret key (16 characters / 80 bits, standard TOTP key)
export function generateRandomSecret(length = 16): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const array = new Uint8Array(length);
  if (typeof window !== "undefined" && window.crypto) {
    window.crypto.getRandomValues(array);
  } else {
    for (let i = 0; i < length; i++) {
      array[i] = Math.floor(Math.random() * 256);
    }
  }
  let secret = "";
  for (let i = 0; i < length; i++) {
    secret += alphabet[array[i] % alphabet.length];
  }
  return secret;
}

function rotl(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits));
}

function sha1(message: Uint8Array): Uint8Array {
  const msgLen = message.length;
  const totalLen = Math.ceil((msgLen + 9) / 64) * 64;
  const padded = new Uint8Array(totalLen);
  padded.set(message);
  padded[msgLen] = 0x80;

  const bitLenHi = Math.floor((msgLen * 8) / 0x100000000);
  const bitLenLo = (msgLen * 8) >>> 0;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, bitLenHi, false);
  view.setUint32(totalLen - 4, bitLenLo, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Int32Array(80);

  for (let offset = 0; offset < totalLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getInt32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f = 0;
      let k = 0;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }

      const temp = (rotl(a, 5) + f + e + k + w[i]) | 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
  }

  const digest = new Uint8Array(20);
  const digestView = new DataView(digest.buffer);
  digestView.setInt32(0, h0, false);
  digestView.setInt32(4, h1, false);
  digestView.setInt32(8, h2, false);
  digestView.setInt32(12, h3, false);
  digestView.setInt32(16, h4, false);
  return digest;
}

function hmacSha1Fallback(key: Uint8Array, data: Uint8Array): Uint8Array {
  const blockSize = 64;
  const normalizedKey = key.length > blockSize ? sha1(key) : key;
  const ipad = new Uint8Array(blockSize);
  const opad = new Uint8Array(blockSize);

  for (let i = 0; i < blockSize; i++) {
    const k = i < normalizedKey.length ? normalizedKey[i] : 0;
    ipad[i] = k ^ 0x36;
    opad[i] = k ^ 0x5c;
  }

  const innerInput = new Uint8Array(blockSize + data.length);
  innerInput.set(ipad, 0);
  innerInput.set(data, blockSize);
  const innerHash = sha1(innerInput);

  const outerInput = new Uint8Array(blockSize + innerHash.length);
  outerInput.set(opad, 0);
  outerInput.set(innerHash, blockSize);
  return sha1(outerInput);
}

/**
 * Generate 6-digit TOTP code for a given base32 secret and timestamp
 */
export async function generateTOTP(
  secretBase32: string,
  timestampMs: number = Date.now(),
  stepSeconds: number = 30,
  digits: number = 6
): Promise<string> {
  try {
    const keyBytes = base32ToBytes(secretBase32);
    if (keyBytes.length === 0) {
      return "000000";
    }

    const epochSeconds = Math.floor(timestampMs / 1000);
    const counter = Math.floor(epochSeconds / stepSeconds);

    // Prepare 8-byte big-endian buffer for counter
    const buffer = new ArrayBuffer(8);
    const view = new DataView(buffer);
    view.setUint32(0, Math.floor(counter / 0x100000000), false);
    view.setUint32(4, counter >>> 0, false);

    let hmacResult: Uint8Array;
    const cryptoSubtle =
      typeof globalThis !== "undefined" ? globalThis.crypto?.subtle : undefined;

    if (cryptoSubtle) {
      const cryptoKey = await cryptoSubtle.importKey(
        "raw",
        keyBytes as unknown as BufferSource,
        { name: "HMAC", hash: { name: "SHA-1" } },
        false,
        ["sign"]
      );
      const signature = await cryptoSubtle.sign("HMAC", cryptoKey, buffer);
      hmacResult = new Uint8Array(signature);
    } else {
      // Fallback for non-HTTPS LAN access (e.g. http://10.10.10.138:3000) where crypto.subtle is undefined
      hmacResult = hmacSha1Fallback(keyBytes, new Uint8Array(buffer));
    }

    // Dynamic truncation (RFC 4226)
    const offset = hmacResult[hmacResult.length - 1] & 0x0f;
    const binary =
      ((hmacResult[offset] & 0x7f) << 24) |
      ((hmacResult[offset + 1] & 0xff) << 16) |
      ((hmacResult[offset + 2] & 0xff) << 8) |
      (hmacResult[offset + 3] & 0xff);

    const otp = binary % Math.pow(10, digits);
    return otp.toString().padStart(digits, "0");
  } catch (error) {
    console.error("Error generating TOTP:", error);
    return "000000";
  }
}

/**
 * Calculate remaining seconds and progress percentage (0 to 1) in the current 30-second window
 */
export function getTimerState(stepSeconds = 30): {
  remainingSeconds: number;
  progress: number;
} {
  const now = Date.now();
  const currentSecond = Math.floor(now / 1000) % stepSeconds;
  const remainingSeconds = stepSeconds - currentSecond;
  // progress from 1.0 (start) down to 0.0 (end)
  const progress = remainingSeconds / stepSeconds;
  return { remainingSeconds, progress };
}

/**
 * Parse otpauth://totp/ URI format
 * Example: otpauth://totp/Kemdikbud:operator@sekolah.id?secret=JBSWY3DPEHPK3PXP&issuer=Kemdikbud
 */
export function parseOtpAuthUri(uri: string): {
  issuer?: string;
  account?: string;
  secret?: string;
  digits?: number;
  period?: number;
} | null {
  try {
    if (!uri.startsWith("otpauth://")) return null;
    const url = new URL(uri);
    if (url.hostname !== "totp") return null;

    const label = decodeURIComponent(url.pathname.replace(/^\//, ""));
    let issuer = url.searchParams.get("issuer") || "";
    let account = label;

    if (label.includes(":")) {
      const parts = label.split(":");
      issuer = issuer || parts[0].trim();
      account = parts.slice(1).join(":").trim();
    }

    const secret = url.searchParams.get("secret")?.replace(/\s+/g, "") || "";
    const digits = parseInt(url.searchParams.get("digits") || "6", 10);
    const period = parseInt(url.searchParams.get("period") || "30", 10);

    return {
      issuer: issuer || "Google",
      account: account || "User",
      secret,
      digits: isNaN(digits) ? 6 : digits,
      period: isNaN(period) ? 30 : period,
    };
  } catch {
    return null;
  }
}

/**
 * Build otpauth://totp/ URI for QR Code or Export
 */
export function buildOtpAuthUri(
  account: string,
  secret: string,
  issuer: string,
  period = 30,
  digits = 6
): string {
  const cleanSecret = secret.replace(/\s+/g, "").toUpperCase();
  const cleanIssuer = encodeURIComponent(issuer.trim());
  const cleanAccount = encodeURIComponent(account.trim());
  return `otpauth://totp/${cleanIssuer}:${cleanAccount}?secret=${cleanSecret}&issuer=${cleanIssuer}&algorithm=SHA1&digits=${digits}&period=${period}`;
}
