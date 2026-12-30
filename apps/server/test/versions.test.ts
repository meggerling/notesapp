// Version history: which earlier texts are kept, who sees them, and restoring one into a live note.
// Also what a deploy does to typing that isn't stored yet.
import { test, before, after, afterEach, describe, mock } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import type { Note, SharedNote } from "@quill/shared";
import { NotesDB } from "../src/db.ts";
import { createApp } from "../src/app.ts";
import { COLLAB_PATH, createCollab, type Collab } from "../src/collab.ts";
import { applyHtml, yDocToHtml } from "../src/ydoc.ts";

const MIN = 60_000;
const note = (body: string, createdAt = Date.now()): Note => ({
  id: crypto.randomUUID(), folderId: null, body, pinned: false, createdAt, updatedAt: createdAt, trashedAt: null, deleted: false,
});
const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) assert.fail(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
};
const client = (base: string) => {
  const call = async (method: string, path: string, body?: unknown, token?: string) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, body: text && r.headers.get("content-type")?.includes("json") ? JSON.parse(text) : undefined };
  };
  const person = async (username: string) => {
    const r = await call("POST", "/api/auth/signup", { username, password: "correct horse battery" });
    assert.equal(r.status, 201);
    return { id: r.body.user.id as string, token: r.body.token as string };
  };
  return { call, person };
};

describe("which texts are kept", () => {
  /** A database with one owner, and a clock the test moves. */
  const setup = () => {
    mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const db = new NotesDB(":memory:");
    const mk = (name: string) => db.createUser(crypto.randomUUID(), name, "hash").id;
    const n = note("<h1>Plan</h1><p>first</p>");
    const owner = mk("owner");
    db.putNote(owner, n);
    let last = n.updatedAt;
    const write = (body: string, by = owner, editedBy: Note["editedBy"] = null) => {
      const updatedAt = Math.max(Date.now(), last + 1);
      db.putNote(by, { ...n, body, updatedAt, baseUpdatedAt: last, editedBy });
      last = db.getNote(by, n.id)!.updatedAt;
    };
    return { db, mk, owner, n, write, bodies: (u = owner) => db.listVersions(n.id, u).map((v) => v.body.replace(/^<h1>Plan<\/h1>/, "")) };
  };
  afterEach(() => mock.timers.reset());

  test("one per stretch of editing, not one per save", () => {
    const t = setup();
    for (let i = 0; i < 25; i++) {
      mock.timers.tick(MIN);
      t.write(`<h1>Plan</h1><p>save ${i}</p>`);
    }
    assert.deepEqual(t.bodies(), ["<p>save 18</p>", "<p>save 8</p>"]);
  });

  test("before an AI tool's change, and before much of the note is removed, whatever the timing", () => {
    const t = setup();
    t.write("<h1>Plan</h1><p>mine</p>");
    assert.equal(t.bodies().length, 0);
    t.write("<h1>Plan</h1><p>the assistant's</p>", t.owner, "claude");
    assert.deepEqual(t.bodies(), ["<p>mine</p>"]);
    const long = `<p>${"many words ".repeat(40)}</p>`;
    t.write(`<h1>Plan</h1>${long}`);
    t.write("<h1>Plan</h1><p>oops</p>");
    assert.equal(t.bodies()[0], long);
  });

  test("when someone else takes over, but not on every turn of two people typing together", () => {
    const t = setup();
    const sam = t.mk("sam");
    t.db.addMember(t.n.id, sam, "editor", t.owner);
    mock.timers.tick(3 * MIN);
    t.write("<h1>Plan</h1><p>sam's</p>", sam);
    assert.deepEqual(t.bodies(), ["<p>first</p>"]);
    for (let i = 0; i < 20; i++) {
      mock.timers.tick(2000);
      t.write(`<h1>Plan</h1><p>turn ${i}</p>`, i % 2 ? sam : t.owner);
    }
    assert.equal(t.bodies().length, 1);
  });

  test("someone it's shared with sees only versions from after that; again after leaving and coming back", () => {
    const t = setup();
    mock.timers.tick(20 * MIN);
    t.write("<h1>Plan</h1><p>private salary figures</p>");
    mock.timers.tick(20 * MIN);
    t.write("<h1>Plan</h1><p>clean</p>");
    mock.timers.tick(MIN);
    const sam = t.mk("sam");
    t.db.addMember(t.n.id, sam, "editor", t.owner);
    assert.deepEqual(t.bodies(sam), []);
    assert.equal(t.bodies().length, 2);
    mock.timers.tick(20 * MIN);
    t.write("<h1>Plan</h1><p>after</p>");
    assert.deepEqual(t.bodies(sam), ["<p>clean</p>"]);
    t.db.removeMember(t.n.id, sam);
    mock.timers.tick(20 * MIN);
    t.write("<h1>Plan</h1><p>while sam was away</p>");
    mock.timers.tick(20 * MIN);
    t.write("<h1>Plan</h1><p>back</p>");
    mock.timers.tick(MIN);
    t.db.addMember(t.n.id, sam, "editor", t.owner);
    assert.deepEqual(t.bodies(sam), []);
    const hidden = t.db.listVersions(t.n.id, t.owner)[0];
    assert.equal(t.db.restoreVersion(t.n.id, sam, hidden.id), false, "nor can they restore one they can't see");
  });

  test("at most 100, for at most 90 days", () => {
    const t = setup();
    for (let i = 0; i < 130; i++) {
      mock.timers.tick(11 * MIN);
      t.write(`<h1>Plan</h1><p>n${i}</p>`);
    }
    assert.equal(t.bodies().length, 100);
    mock.timers.tick(91 * 86_400_000);
    t.write("<h1>Plan</h1><p>much later</p>");
    assert.deepEqual(t.bodies(), ["<p>n129</p>"]);
  });
});

describe("over HTTP, with live editing", () => {
  let server: Server;
  let collab: Collab;
  let db: NotesDB;
  let c: ReturnType<typeof client>;
  let wsUrl = "";
  before(async () => {
    db = new NotesDB(":memory:");
    server = createApp({ db, publicUrl: "http://notes.test", rateLimits: { perIp: 10_000, perUsername: 10 }, editSharing: true }).listen(0);
    await new Promise((r) => server.once("listening", r));
    collab = createCollab({ db, sessionTtlMs: 86_400_000, debounce: 30, maxDebounce: 100 });
    collab.attach(server);
    const port = (server.address() as AddressInfo).port;
    c = client(`http://127.0.0.1:${port}`);
    wsUrl = `ws://127.0.0.1:${port}${COLLAB_PATH}`;
  });
  after(async () => {
    await collab.close();
    server.closeAllConnections();
    server.close();
  });

  test("a restored version appears in everyone's open editor; what it replaced can be restored in turn; viewers have no history", async () => {
    const ann = await c.person("ann.v");
    const ben = await c.person("ben.v");
    const viv = await c.person("viv.v");
    const n = note("<h1>Trip</h1><p>Original plan</p>", 1000);
    await c.call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, baseUpdatedAt: null }] }, ann.token);
    await c.call("POST", `/api/notes/${n.id}/sharing`, { to: "ben.v", role: "editor" }, ann.token);
    await c.call("POST", `/api/notes/${n.id}/sharing`, { to: "viv.v", role: "viewer" }, ann.token);

    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({ url: wsUrl, name: n.id, document: doc, token: ann.token });
    await until("connected", () => provider.isSynced);
    applyHtml(doc, "<h1>Trip</h1><p>Ben ruined it</p>");
    const pull = async () => ((await c.call("GET", "/api/v2/sync?since=0", undefined, ben.token)).body.notes as SharedNote[]).find((x) => x.id === n.id)!;
    await until("stored", async () => (await pull()).body.includes("ruined"));

    const list = (await c.call("GET", `/api/notes/${n.id}/versions`, undefined, ben.token)).body.versions;
    assert.equal(list.length, 1);
    assert.equal(list[0].body, undefined, "the list has no text");
    assert.equal(list[0].editor, "ann.v");
    assert.match((await c.call("GET", `/api/notes/${n.id}/versions/${list[0].id}`, undefined, ben.token)).body.body, /Original plan/);

    assert.equal((await c.call("POST", `/api/notes/${n.id}/versions/${list[0].id}/restore`, undefined, ben.token)).status, 204);
    await until("restored in the open editor", () => /Original plan/.test(yDocToHtml(doc)) && !/ruined/.test(yDocToHtml(doc)));
    const after = await pull();
    assert.match(after.body, /Original plan/);
    assert.equal(after.lastEditorId, ben.id);

    const again = (await c.call("GET", `/api/notes/${n.id}/versions`, undefined, ann.token)).body.versions;
    assert.match((await c.call("GET", `/api/notes/${n.id}/versions/${again[0].id}`, undefined, ann.token)).body.body, /ruined/);

    for (const [who, status] of [[viv, 403], [await c.person("stranger.v"), 404]] as const) {
      assert.equal((await c.call("GET", `/api/notes/${n.id}/versions`, undefined, who.token)).status, status);
      assert.equal((await c.call("GET", `/api/notes/${n.id}/versions/${list[0].id}`, undefined, who.token)).status, status);
      assert.equal((await c.call("POST", `/api/notes/${n.id}/versions/${list[0].id}/restore`, undefined, who.token)).status, status);
    }
    provider.destroy();
  });

  test("restoring while someone's typing isn't stored yet replaces that typing, and keeps it as a version", async () => {
    // As in production, where the text is stored up to 10 seconds after it's typed.
    const slow = createCollab({ db, sessionTtlMs: 86_400_000, debounce: 60_000, maxDebounce: 60_000 });
    const http = createServer().listen(0);
    await new Promise((r) => http.once("listening", r));
    slow.attach(http);
    try {
      const cat = await c.person("cat.v");
      const n = note("<h1>List</h1><p>one</p>", 1000);
      db.putNote(cat.id, n);
      db.putNote(cat.id, { ...n, body: "<h1>List</h1><p>two</p>", updatedAt: 2000 });
      const doc = new Y.Doc();
      const url = `ws://127.0.0.1:${(http.address() as AddressInfo).port}${COLLAB_PATH}`;
      const provider = new HocuspocusProvider({ url, name: n.id, document: doc, token: cat.token });
      await until("connected", () => provider.isSynced);
      applyHtml(doc, "<h1>List</h1><p>two three</p>");
      await until("confirmed", () => provider.unsyncedChanges === 0);
      assert.doesNotMatch(db.getNote(cat.id, n.id)!.body, /three/);
      const first = db.listVersions(n.id, cat.id).at(-1)!;
      assert.match(first.body, /one/);
      assert.ok(db.restoreVersion(n.id, cat.id, first.id));
      await until("restored live", () => /<p>one<\/p>/.test(yDocToHtml(doc)) && !/two|three/.test(yDocToHtml(doc)));
      assert.match(db.listVersions(n.id, cat.id)[0].body, /two three/);
      provider.destroy();
    } finally {
      await slow.close();
      http.closeAllConnections();
      http.close();
    }
  });
});

test("a deploy (SIGTERM) stores what was typed a moment before", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quill-stop-"));
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  // Started as the container starts it (Dockerfile).
  const child = spawn(process.execPath, ["--import", "tsx", "apps/server/src/index.ts"], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), PUBLIC_URL: `http://127.0.0.1:${port}`, LIVE_EDITING: "1" },
    stdio: "ignore",
  });
  const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
  try {
    const base = `http://127.0.0.1:${port}`;
    await until("the server is up", () => fetch(`${base}/api/health`).then((r) => r.ok, () => false));
    const c = client(base);
    const ann = await c.person("ann.stop");
    const n = note("<h1>Deploy</h1><p>before</p>");
    await c.call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, baseUpdatedAt: null }] }, ann.token);
    const doc = new Y.Doc();
    const provider = new HocuspocusProvider({ url: `ws://127.0.0.1:${port}/collab`, name: n.id, document: doc, token: ann.token });
    await until("connected", () => provider.isSynced);
    applyHtml(doc, "<h1>Deploy</h1><p>typed just now</p>");
    await until("the server confirmed it", () => provider.unsyncedChanges === 0);
    child.kill("SIGTERM");
    assert.equal(await exited, 0);
    provider.destroy();
    const db = new NotesDB(join(dir, "notes.db"));
    assert.match(db.getNote(ann.id, n.id)!.body, /typed just now/);
  } finally {
    child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});
