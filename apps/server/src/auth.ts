import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";

// ---- passwords (scrypt, built into Node) ----------------------------------------

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function scryptAsync(password: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number }) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, keylen, { ...opts, maxmem: 64 * 1024 * 1024 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  );
}

/** Format: scrypt$N$r$p$saltB64$hashB64, so parameters can be raised later without breaking old hashes. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.keylen, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, N, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt") return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scryptAsync(password, Buffer.from(salt, "base64"), expected.length, { N: +N, r: +r, p: +p });
  return timingSafeEqual(key, expected);
}

/** Used for unknown usernames so a login takes the same time either way. */
let dummyHash: Promise<string> | undefined;
export function dummyPasswordHash() {
  return (dummyHash ??= hashPassword("not-a-real-password"));
}

// ---- tokens -----------------------------------------------------------------------

/** URL-safe random secret. Only its SHA-256 is stored, so a database leak doesn't leak sessions. */
export function newSecret(prefix: string): string {
  return prefix + randomBytes(32).toString("base64url");
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// ---- validation -------------------------------------------------------------------

export const USERNAME_RULE = "3–32 characters: letters, numbers, dots, dashes or underscores";
export const PASSWORD_MIN = 8;

export function validateUsername(u: unknown): string | null {
  return typeof u === "string" && /^[A-Za-z0-9._-]{3,32}$/.test(u) ? null : `Username must be ${USERNAME_RULE}.`;
}

/** Trimmed and lower-cased, or null if it doesn't look like an email address. */
export function normalizeEmail(e: unknown): string | null {
  if (typeof e !== "string") return null;
  const v = e.trim().toLowerCase();
  return v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/** A 6-digit one-time code, as a string with leading zeros. */
export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export function validatePassword(p: unknown): string | null {
  if (typeof p !== "string" || p.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters.`;
  if (p.length > 256) return "Password is too long.";
  return null;
}

// ---- rate limiting ------------------------------------------------------------------

/**
 * Fixed-window counter per key, in memory. Enough for a single server; a
 * multi-instance deployment would move this to shared storage.
 */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();
  constructor(
    private max: number,
    private windowMs: number,
  ) {}

  /** Returns seconds to wait if the key is over the limit, else 0 (and counts the hit). */
  hit(key: string): number {
    const now = Date.now();
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    }
    const e = this.hits.get(key);
    if (!e || e.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      return 0;
    }
    if (e.count >= this.max) return Math.ceil((e.resetAt - now) / 1000);
    e.count++;
    return 0;
  }

  reset(key: string) {
    this.hits.delete(key);
  }
}
