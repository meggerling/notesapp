import { connect, constants, type ClientHttp2Session } from "node:http2";
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { noteTitle } from "@quill/shared";
import type { NotesDB } from "./db.ts";

// ---- sending ------------------------------------------------------------------------------

export interface PushRequest {
  /** "background": silent, wakes the app to sync. "alert": shown to the user. */
  pushType: "background" | "alert";
  payload: Record<string, unknown>;
  /** Later pushes with the same id replace earlier ones still waiting on the device. */
  collapseId?: string;
}

/** "gone": the token is no longer valid and should be forgotten. */
export type PushResult = "ok" | "gone" | "error";

export interface PushSender {
  send(deviceToken: string, req: PushRequest): Promise<PushResult>;
  close?(): void;
}

export interface ApnsConfig {
  keyId: string;
  teamId: string;
  /** Contents of the .p8 key (PEM). */
  key: string;
  bundleId: string;
  production: boolean;
}

/**
 * Reads the APNs settings from the environment. Returns undefined (push turned off) unless the key
 * ID, team ID and the key itself (APNS_KEY_PATH, or the PEM text in APNS_KEY) are all set.
 */
export function apnsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ApnsConfig | undefined {
  const { APNS_KEY_ID, APNS_TEAM_ID, APNS_KEY_PATH, APNS_KEY } = env;
  let key = APNS_KEY?.replace(/\\n/g, "\n");
  if (!key && APNS_KEY_PATH) key = readFileSync(APNS_KEY_PATH, "utf8");
  if (!APNS_KEY_ID || !APNS_TEAM_ID || !key) return undefined;
  return {
    keyId: APNS_KEY_ID,
    teamId: APNS_TEAM_ID,
    key,
    bundleId: env.APNS_BUNDLE_ID || "com.meggerling.notes",
    // TestFlight and App Store builds use production; builds run from Xcode use the sandbox.
    production: (env.APNS_ENV ?? "production").toLowerCase() !== "sandbox",
  };
}

/** Sends to Apple Push Notification service over HTTP/2 with a token-based (.p8) key. */
export class ApnsSender implements PushSender {
  private session?: ClientHttp2Session;
  private jwt?: { token: string; at: number };
  private key: KeyObject;
  private host: string;

  constructor(private config: ApnsConfig) {
    this.key = createPrivateKey(config.key);
    this.host = config.production ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com";
  }

  /** Provider token. Apple wants it refreshed at most every 20 minutes and accepts it for an hour. */
  private providerToken(): string {
    const now = Math.floor(Date.now() / 1000);
    if (this.jwt && now - this.jwt.at < 40 * 60) return this.jwt.token;
    const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const unsigned = `${b64({ alg: "ES256", kid: this.config.keyId })}.${b64({ iss: this.config.teamId, iat: now })}`;
    const sig = sign("sha256", Buffer.from(unsigned), { key: this.key, dsaEncoding: "ieee-p1363" });
    this.jwt = { token: `${unsigned}.${sig.toString("base64url")}`, at: now };
    return this.jwt.token;
  }

  private connection(): ClientHttp2Session {
    if (this.session && !this.session.closed && !this.session.destroyed) return this.session;
    const s = connect(this.host);
    s.on("error", () => s.destroy());
    s.on("goaway", () => s.close());
    // Don't keep the process alive just for an idle push connection.
    s.unref();
    this.session = s;
    return s;
  }

  send(deviceToken: string, req: PushRequest): Promise<PushResult> {
    return new Promise((resolve) => {
      let stream;
      try {
        stream = this.connection().request({
          [constants.HTTP2_HEADER_METHOD]: "POST",
          [constants.HTTP2_HEADER_PATH]: `/3/device/${deviceToken}`,
          authorization: `bearer ${this.providerToken()}`,
          "apns-topic": this.config.bundleId,
          "apns-push-type": req.pushType,
          // Background pushes must use priority 5; Apple drops them otherwise.
          "apns-priority": req.pushType === "background" ? "5" : "10",
          "apns-expiration": String(Math.floor(Date.now() / 1000) + 3600),
          ...(req.collapseId ? { "apns-collapse-id": req.collapseId } : {}),
        });
      } catch {
        this.session?.destroy();
        return resolve("error");
      }
      let status = 0;
      let body = "";
      stream.setEncoding("utf8");
      stream.setTimeout(15_000, () => stream.close(constants.NGHTTP2_CANCEL));
      stream.on("response", (h) => (status = Number(h[constants.HTTP2_HEADER_STATUS])));
      stream.on("data", (c: string) => (body += c));
      stream.on("error", () => resolve("error"));
      stream.on("close", () => {
        if (status === 200) return resolve("ok");
        let reason = "";
        try {
          reason = JSON.parse(body).reason ?? "";
        } catch {
          /* empty body */
        }
        if (reason === "ExpiredProviderToken" || reason === "InvalidProviderToken") this.jwt = undefined;
        if (status === 410 || ["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"].includes(reason)) {
          return resolve("gone");
        }
        if (status) console.warn(`APNs ${status} ${reason}`);
        resolve("error");
      });
      stream.end(JSON.stringify(req.payload));
    });
  }

  close() {
    this.session?.close();
  }
}

// ---- deciding who to tell -----------------------------------------------------------------

interface Pending {
  /** Session hashes of the devices that wrote; null for Claude/ChatGPT. */
  origins: Set<string | null>;
  noteIds: Set<string>;
  firstAt: number;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Turns accepted writes into pushes to the user's other devices. Writes are batched per user: a push
 * goes out once writes pause for `debounceMs` (or after `maxWaitMs` of continuous typing), so a burst
 * of edits sends one push, not dozens. A device is skipped if every write in the batch was its own.
 */
export class Notifier {
  private pending = new Map<string, Pending>();
  private inFlight = new Set<Promise<unknown>>();

  constructor(
    private db: NotesDB,
    private sender: PushSender,
    private opts: { debounceMs?: number; maxWaitMs?: number } = {},
  ) {}

  noteChange(userId: string, origin: string | null, noteIds: string[]) {
    const debounce = this.opts.debounceMs ?? 3_000;
    const maxWait = this.opts.maxWaitMs ?? 15_000;
    let p = this.pending.get(userId);
    if (p) clearTimeout(p.timer);
    else {
      p = { origins: new Set(), noteIds: new Set(), firstAt: Date.now(), timer: undefined as any };
      this.pending.set(userId, p);
    }
    p.origins.add(origin);
    noteIds.forEach((id) => p.noteIds.add(id));
    const wait = Math.max(0, Math.min(debounce, p.firstAt + maxWait - Date.now()));
    p.timer = setTimeout(() => void this.flush(userId), wait);
    p.timer.unref?.();
  }

  /** Sends what's waiting for one user now. */
  async flush(userId: string) {
    const p = this.pending.get(userId);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(userId);
    const work = this.send(userId, p);
    this.inFlight.add(work);
    try {
      await work;
    } finally {
      this.inFlight.delete(work);
    }
  }

  /** Sends everything waiting and waits for it (tests, shutdown). */
  async flushAll() {
    await Promise.all([...this.pending.keys()].map((u) => this.flush(u)));
    await Promise.all(this.inFlight);
  }

  private async send(userId: string, p: Pending) {
    let devices;
    try {
      devices = this.db.devices(userId);
    } catch {
      return; // account deleted meanwhile
    }
    const targets = devices.filter((d) => [...p.origins].some((o) => o !== d.sessionHash));
    if (!targets.length) return;

    const silent: PushRequest = { pushType: "background", payload: { aps: { "content-available": 1 }, quill: "sync" } };
    let alert: PushRequest | undefined;
    if (targets.some((d) => d.alerts) && p.noteIds.size) {
      const ids = [...p.noteIds];
      const live = ids.map((id) => this.db.getNote(userId, id)).filter((n) => n && n.trashedAt === null);
      const title = live.length === 1 ? noteTitle(live[0]!.body) : `${ids.length} notes`;
      if (live.length) {
        alert = {
          pushType: "alert",
          collapseId: "quill-changed",
          payload: {
            aps: {
              alert: { title, body: live.length === 1 ? "Changed on another device" : "Changed on other devices" },
              "content-available": 1,
              "thread-id": "changes",
            },
            quill: "sync",
            ...(live.length === 1 ? { noteId: live[0]!.id } : {}),
          },
        };
      }
    }

    await Promise.all(
      targets.map(async (d) => {
        const result = await this.sender.send(d.token, d.alerts && alert ? alert : silent).catch(() => "error" as const);
        if (result === "gone") this.db.forgetDeviceToken(d.token);
      }),
    );
  }
}
