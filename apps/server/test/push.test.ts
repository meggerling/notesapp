import { test, before, after, beforeEach, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { generateKeyPairSync, verify } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Note, PushNote } from "@quill/shared";
import { NotesDB } from "../src/db.ts";
import { createApp } from "../src/app.ts";
import { ApnsSender, apnsConfigFromEnv, type PushRequest, type PushResult, type PushSender } from "../src/push.ts";

/** Stands in for APNs: records every push, and can pretend a token is no longer valid. */
class MockSender implements PushSender {
  sent: { token: string; req: PushRequest }[] = [];
  gone = new Set<string>();
  async send(token: string, req: PushRequest): Promise<PushResult> {
    this.sent.push({ token, req });
    return this.gone.has(token) ? "gone" : "ok";
  }
}

const DEBOUNCE = 30;
const sender = new MockSender();
const db = new NotesDB(":memory:");
let server: Server;
let base: string;

before(async () => {
  const app = createApp({
    db,
    publicUrl: "http://notes.test",
    rateLimits: { perIp: 10_000, perUsername: 10 },
    pushSender: sender,
    pushTiming: { debounceMs: DEBOUNCE, maxWaitMs: 1000 },
  });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach(() => {
  sender.sent = [];
  sender.gone.clear();
});

const call = (method: string, path: string, body?: unknown, token?: string) =>
  fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const PASSWORD = "correct horse battery";
async function signup(username: string) {
  const r = await call("POST", "/api/auth/signup", { username, password: PASSWORD });
  assert.equal(r.status, 201);
  const j = (await r.json()) as any;
  return { token: j.token as string, userId: j.user.id as string };
}
async function login(username: string) {
  return ((await (await call("POST", "/api/auth/login", { username, password: PASSWORD })).json()) as any).token as string;
}
const hexToken = (c: string) => c.repeat(64);
const register = (session: string, token: string, alerts = false) =>
  call("POST", "/api/devices", { token, platform: "ios", alerts }, session);
const note = (over: Partial<Note> = {}): Note => ({
  id: crypto.randomUUID(),
  folderId: null,
  body: "<h1>Groceries</h1><p>milk</p>",
  pinned: false,
  createdAt: 1000,
  updatedAt: 1000,
  trashedAt: null,
  deleted: false,
  ...over,
});
const push = async (session: string, notes: PushNote[]) =>
  (await call("POST", "/api/sync", { folders: [], notes }, session)).json() as Promise<any>;
const pull = async (session: string) => (await call("GET", "/api/sync?since=0", undefined, session)).json() as Promise<any>;
/** Lets the debounce run out and the pushes go. */
const settle = () => new Promise((r) => setTimeout(r, DEBOUNCE * 4));
const tokensSent = () => sender.sent.map((s) => s.token).sort();

describe("device registration", () => {
  test("registers and removes a token for the signed-in account", async () => {
    const { token, userId } = await signup("push-ann");
    assert.equal((await register(token, hexToken("a"))).status, 204);
    assert.deepEqual(db.devices(userId).map((d) => d.token), [hexToken("a")]);

    // Re-registering updates the same row (e.g. turning alerts on).
    assert.equal((await register(token, hexToken("A"), true)).status, 204, "tokens are case-insensitive");
    assert.deepEqual(db.devices(userId).map((d) => [d.token, d.alerts]), [[hexToken("a"), true]]);

    assert.equal((await call("DELETE", "/api/devices", { token: hexToken("a") }, token)).status, 204);
    assert.equal(db.devices(userId).length, 0);
  });

  test("needs a session and a well-formed token", async () => {
    const { token } = await signup("push-bob");
    assert.equal((await register("qs_nope", hexToken("b"))).status, 401);
    assert.equal((await register(token, "not-hex")).status, 400);
    assert.equal((await call("POST", "/api/devices", { token: hexToken("b"), platform: "android" }, token)).status, 400);
  });

  test("a token moves to whoever registers it last; another account can't delete it", async () => {
    const a = await signup("push-cat");
    const b = await signup("push-dan");
    await register(a.token, hexToken("c"));
    await register(b.token, hexToken("c")); // same phone, now signed in to another account
    assert.equal(db.devices(a.userId).length, 0);
    assert.equal(db.devices(b.userId).length, 1);
    await call("DELETE", "/api/devices", { token: hexToken("c") }, a.token);
    assert.equal(db.devices(b.userId).length, 1, "only the owner can remove it");
  });

  test("signing out removes that device's token", async () => {
    const { token, userId } = await signup("push-eve");
    const other = await login("push-eve");
    await register(token, hexToken("d"));
    await register(other, hexToken("e"));
    assert.equal((await call("POST", "/api/auth/logout", {}, token)).status, 204);
    assert.deepEqual(db.devices(userId).map((d) => d.token), [hexToken("e")]);
  });

  test("changing the password (which signs out other devices) removes their tokens", async () => {
    const { token, userId } = await signup("push-fay");
    const other = await login("push-fay");
    await register(token, hexToken("f"));
    await register(other, hexToken("0"));
    const r = await call("POST", "/api/auth/password", { currentPassword: PASSWORD, newPassword: "another long one" }, token);
    assert.equal(r.status, 200);
    assert.deepEqual(db.devices(userId).map((d) => d.token), [hexToken("f")]);
  });

  test("deleting the account removes every token", async () => {
    const { token, userId } = await signup("push-gus");
    await register(token, hexToken("1"));
    await register(await login("push-gus"), hexToken("2"));
    assert.equal((await call("DELETE", "/api/me", { password: PASSWORD }, token)).status, 204);
    assert.equal(db.devices(userId).length, 0);
  });
});

describe("pushes after a write", () => {
  test("go to the user's other devices only, silently, one per burst of edits", async () => {
    const phone = await signup("push-hal");
    const laptop = await login("push-hal");
    const tablet = await login("push-hal");
    const stranger = await signup("push-ida");
    await register(phone.token, hexToken("3"));
    await register(tablet, hexToken("4"));
    await register(stranger.token, hexToken("5"));

    const n = note();
    await push(laptop, [n]);
    await push(laptop, [{ ...n, body: "<h1>Groceries</h1><p>milk, eggs</p>", updatedAt: 2000 }]);
    await push(laptop, [{ ...n, body: "<h1>Groceries</h1><p>milk, eggs, tea</p>", updatedAt: 3000 }]);
    assert.equal(sender.sent.length, 0, "nothing yet: edits are batched");
    await settle();

    assert.deepEqual(tokensSent(), [hexToken("3"), hexToken("4")], "each other device once; not the stranger");
    for (const { req } of sender.sent) {
      assert.equal(req.pushType, "background");
      assert.deepEqual((req.payload as any).aps, { "content-available": 1 });
    }
  });

  test("the device that made the edit isn't told about it", async () => {
    const { token } = await signup("push-jo");
    const other = await login("push-jo");
    await register(token, hexToken("6"));
    await register(other, hexToken("7"));
    await push(token, [note()]);
    await settle();
    assert.deepEqual(tokensSent(), [hexToken("7")]);
  });

  test("when two devices edit in the same window, each hears about the other", async () => {
    const { token } = await signup("push-kim");
    const other = await login("push-kim");
    await register(token, hexToken("8"));
    await register(other, hexToken("9"));
    await push(token, [note()]);
    await push(other, [note()]);
    await settle();
    assert.deepEqual(tokensSent(), [hexToken("8"), hexToken("9")]);
  });

  test("rejected (stale) writes send nothing", async () => {
    const { token } = await signup("push-lee");
    const other = await login("push-lee");
    const n = note({ updatedAt: 5000 });
    await push(token, [n]);
    await register(other, hexToken("a"));
    await settle();
    sender.sent = [];
    const res = await push(token, [{ ...n, updatedAt: 4000, body: "<p>old</p>" }]);
    assert.equal(res.rejected.notes.length, 1);
    await settle();
    assert.equal(sender.sent.length, 0);
  });

  test("devices that asked for alerts get a visible one naming the note", async () => {
    const { token } = await signup("push-max");
    const other = await login("push-max");
    await register(other, hexToken("b"), true);
    const n = note({ body: "<h1>Packing list</h1><p>socks</p>" });
    await push(token, [n]);
    await settle();
    assert.equal(sender.sent.length, 1);
    const { req } = sender.sent[0];
    assert.equal(req.pushType, "alert");
    const p = req.payload as any;
    assert.equal(p.aps.alert.title, "Packing list");
    assert.equal(p.aps["content-available"], 1, "still syncs in the background too");
    assert.equal(p.noteId, n.id, "tapping it opens the note");
  });

  test("edits from Claude/ChatGPT reach every device", async () => {
    const { token } = await signup("push-ned");
    const other = await login("push-ned");
    await register(token, hexToken("c"));
    await register(other, hexToken("d"));
    const key = ((await (await call("POST", "/api/connector-key", {}, token)).json()) as any).key;
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${key}`)));
    await client.callTool({ name: "create_note", arguments: { title: "From Claude", content: "hi" } });
    await client.close();
    await settle();
    assert.deepEqual(tokensSent(), [hexToken("c"), hexToken("d")]);
  });

  test("tokens APNs reports as gone are forgotten", async () => {
    const { token, userId } = await signup("push-oli");
    const other = await login("push-oli");
    await register(other, hexToken("e"));
    sender.gone.add(hexToken("e"));
    await push(token, [note()]);
    await settle();
    assert.equal(sender.sent.length, 1);
    assert.equal(db.devices(userId).length, 0);
  });
});

describe("reminders", () => {
  test("sync between devices, and clear", async () => {
    const { token } = await signup("remind-pat");
    const other = await login("remind-pat");
    const n = note({ remindAt: 1_900_000_000_000 });
    await push(token, [n]);
    assert.equal((await pull(other)).notes[0].remindAt, 1_900_000_000_000);
    await push(token, [{ ...n, remindAt: null, updatedAt: 2000, baseUpdatedAt: 1000 }]);
    assert.equal((await pull(other)).notes[0].remindAt, null);
  });

  test("an app from before reminders doesn't wipe one when it edits the note", async () => {
    const { token } = await signup("remind-quinn");
    const n = note({ remindAt: 1_900_000_000_000 });
    await push(token, [n]);
    const { remindAt: _, ...old } = n; // an older client doesn't know the field
    await push(token, [{ ...old, body: "<p>edited on an old app</p>", updatedAt: 2000, baseUpdatedAt: 1000 }]);
    const stored = (await pull(token)).notes[0];
    assert.equal(stored.body, "<p>edited on an old app</p>");
    assert.equal(stored.remindAt, 1_900_000_000_000);
  });

  test("deleting a note drops its reminder", async () => {
    const { token } = await signup("remind-ray");
    const n = note({ remindAt: 1_900_000_000_000 });
    await push(token, [n]);
    await push(token, [{ ...n, deleted: true, body: "", updatedAt: 2000, baseUpdatedAt: 1000 }]);
    assert.equal((await pull(token)).notes[0].remindAt, null);
  });

  test("Claude can set one through MCP", async () => {
    const { token } = await signup("remind-sam");
    const key = ((await (await call("POST", "/api/connector-key", {}, token)).json()) as any).key;
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${key}`)));
    await client.callTool({
      name: "create_note",
      arguments: { title: "Call mum", content: "", reminder: "2030-01-02T09:00:00Z" },
    });
    const bad = (await client.callTool({ name: "create_note", arguments: { title: "x", reminder: "soonish" } })) as any;
    assert.equal(bad.isError, true);
    await client.close();
    const notes = (await pull(token)).notes;
    assert.equal(notes.length, 1);
    assert.equal(notes[0].remindAt, Date.parse("2030-01-02T09:00:00Z"));
  });
});

describe("APNs sender", () => {
  test("reads its settings from the environment, and stays off without them", () => {
    assert.equal(apnsConfigFromEnv({}), undefined);
    assert.equal(apnsConfigFromEnv({ APNS_KEY_ID: "K", APNS_TEAM_ID: "T" }), undefined);
    const c = apnsConfigFromEnv({ APNS_KEY_ID: "K", APNS_TEAM_ID: "T", APNS_KEY: "-----BEGIN\\nX", APNS_ENV: "sandbox" })!;
    assert.equal(c.key, "-----BEGIN\nX", "escaped newlines from a one-line env var are restored");
    assert.equal(c.production, false);
    assert.equal(c.bundleId, "com.meggerling.notes");
  });

  test("signs an ES256 provider token Apple can verify", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const s = new ApnsSender({ keyId: "ABC123DEFG", teamId: "VB3R8K9HGL", key: pem, bundleId: "x", production: true });
    const jwt: string = (s as any).providerToken();
    const [h, c, sig] = jwt.split(".");
    assert.deepEqual(JSON.parse(Buffer.from(h, "base64url").toString()), { alg: "ES256", kid: "ABC123DEFG" });
    assert.equal(JSON.parse(Buffer.from(c, "base64url").toString()).iss, "VB3R8K9HGL");
    const ok = verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"));
    assert.ok(ok);
    assert.equal((s as any).providerToken(), jwt, "reused, not re-signed for every push");
    s.close();
  });
});
