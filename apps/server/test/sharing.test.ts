// Phase 0 of sharing (docs/sharing-plan.md): who can see and change a shared note, per-person
// folder/pin/trash, sync v2, and the migration of existing databases.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Note, PushNote, PushNoteV2, SharedNote } from "@quill/shared";
import { NotesDB } from "../src/db.ts";
import { createApp } from "../src/app.ts";

let db: NotesDB;
let server: Server;
let base: string;
before(async () => {
  db = new NotesDB(":memory:");
  server = createApp({ db, publicUrl: "http://notes.test", rateLimits: { perIp: 10_000, perUsername: 10 } }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const send = (method: string, path: string, body?: unknown, token?: string) =>
  fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const json = (r: Response) => r.json() as Promise<any>;

interface Person {
  id: string;
  token: string;
}
async function person(username: string): Promise<Person> {
  const r = await send("POST", "/api/auth/signup", { username, password: "correct horse battery" });
  assert.equal(r.status, 201, `signup ${username}`);
  const { token, user } = await json(r);
  return { id: user.id, token };
}

const note = (over: Partial<Note> = {}): Note => ({
  id: crypto.randomUUID(),
  folderId: null,
  body: "<h1>Groceries</h1><ul><li><p>milk</p></li></ul>",
  pinned: false,
  createdAt: 1000,
  updatedAt: 1000,
  trashedAt: null,
  deleted: false,
  ...over,
});

const pullV1 = (p: Person, since = 0) => send("GET", `/api/sync?since=${since}`, undefined, p.token).then(json);
const pullV2 = (p: Person, since = 0) => send("GET", `/api/v2/sync?since=${since}`, undefined, p.token).then(json);
const pushV1 = (p: Person, notes: PushNote[]) => send("POST", "/api/sync", { folders: [], notes }, p.token).then(json);
const pushV2 = (p: Person, notes: PushNoteV2[]) => send("POST", "/api/v2/sync", { folders: [], notes }, p.token).then(json);
const find = async (p: Person, id: string): Promise<SharedNote | undefined> =>
  (await pullV2(p)).notes.find((n: SharedNote) => n.id === id);

/** Owner creates a note and shares it with each member at the given role. */
async function sharedNote(owner: Person, members: [Person, "editor" | "viewer"][], over: Partial<Note> = {}) {
  const n = note(over);
  assert.equal((await pushV2(owner, [{ ...n, baseUpdatedAt: null }])).rejected.notes.length, 0);
  for (const [m, role] of members) db.addMember(n.id, m.id, role, owner.id);
  return n;
}

async function mcpFor(p: Person) {
  const { key } = await json(await send("POST", "/api/connector-key", {}, p.token));
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp/${key}`)));
  return client;
}
const parse = (r: any) => JSON.parse(r.content[0].text);

// ---------------------------------------------------------------------------------------

describe("sync v2", () => {
  test("a note shared after the member's cursor passed it still arrives, with roles and members", async () => {
    const ann = await person("ann");
    const ben = await person("ben");
    const n = note();
    await pushV2(ann, [{ ...n, baseUpdatedAt: null }]);
    const cursor = (await pullV2(ben)).cursor; // Ben is up to date, and the note is older than that
    db.addMember(n.id, ben.id, "editor", ann.id);

    const got = (await pullV2(ben, cursor)).notes;
    assert.deepEqual(got.map((x: SharedNote) => [x.id, x.role, x.ownerId]), [[n.id, "editor", ann.id]]);
    assert.deepEqual(
      got[0].members.map((m: any) => [m.name, m.role]),
      [["ann", "owner"], ["ben", "editor"]],
    );
    assert.equal(got[0].folderId, null, "lands outside Ben's folders");
    const own = await find(ann, n.id);
    assert.equal(own?.role, "owner");
    assert.equal(own?.members?.length, 2, "the owner sees who it's shared with");
  });

  test("sync v1 only ever shows notes the user owns", async () => {
    const cat = await person("cat");
    const dan = await person("dan");
    const n = await sharedNote(cat, [[dan, "editor"]]);
    assert.equal((await pullV1(dan)).notes.length, 0, "an older app never sees a shared note");
    assert.deepEqual((await pullV1(cat)).notes.map((x: Note) => x.id), [n.id]);
    assert.equal("role" in (await pullV1(cat)).notes[0], false, "v1 notes keep their old shape");
  });

  test("an editor's text reaches the owner, on v1 and v2, credited to the editor", async () => {
    const eve = await person("eve");
    const fay = await person("fay");
    const n = await sharedNote(eve, [[fay, "editor"]]);
    const theirs = (await find(fay, n.id))!;
    const body = "<h1>Groceries</h1><ul><li><p>milk</p></li><li><p>eggs</p></li></ul>";
    const res = await pushV2(fay, [{ ...theirs, body, updatedAt: 2000, baseUpdatedAt: theirs.updatedAt }]);
    assert.equal(res.rejected.notes.length, 0);
    const owner = (await find(eve, n.id))!;
    assert.equal(owner.body, body);
    assert.equal(owner.lastEditorId, fay.id);
    assert.equal((await pullV1(eve)).notes[0].body, body, "an older app sees the edit too");
  });

  test("folder, pin and trash are each person's own and don't disturb anyone else", async () => {
    const gil = await person("gil");
    const hal = await person("hal");
    const n = await sharedNote(gil, [[hal, "editor"]]);
    const gilCursor = (await pullV2(gil)).cursor;
    const hals = (await find(hal, n.id))!;
    const folder = crypto.randomUUID();
    await send("POST", "/api/v2/sync", { folders: [{ id: folder, name: "Home", updatedAt: 1, deleted: false }], notes: [] }, hal.token);

    // Hal pins it and files it, from a device that sends the whole note (as v1 apps do).
    const res = await pushV2(hal, [{ ...hals, pinned: true, folderId: folder, updatedAt: 5000, baseUpdatedAt: hals.updatedAt }]);
    const back = res.rejected.notes[0];
    assert.deepEqual([back.pinned, back.folderId, back.updatedAt], [true, folder, hals.updatedAt], "Hal is told the shared version didn't move");
    assert.equal((await pullV2(gil, gilCursor)).notes.length, 0, "Gil has nothing new to download");
    const gils = (await find(gil, n.id))!;
    assert.deepEqual([gils.pinned, gils.folderId], [false, null]);

    // Hal trashes it: gone from Hal's list only.
    const now = (await find(hal, n.id))!;
    await pushV2(hal, [{ ...now, trashedAt: 6000, updatedAt: 6000, baseUpdatedAt: now.updatedAt }]);
    assert.equal((await find(hal, n.id))!.trashedAt, 6000);
    assert.equal((await find(gil, n.id))!.trashedAt, null);
  });

  test("someone else pinning a note never turns a text edit into a conflict", async () => {
    const ida = await person("ida");
    const jon = await person("jon");
    const n = await sharedNote(ida, [[jon, "editor"]]);
    const seenByBoth = (await find(ida, n.id))!;
    // Jon edits the text...
    const jons = (await find(jon, n.id))!;
    await pushV2(jon, [{ ...jons, body: "<h1>Groceries</h1><p>bread</p>", updatedAt: 3000, baseUpdatedAt: jons.updatedAt }]);
    // ...while Ida, offline, pinned it. A v2 app leaves the unchanged text out: no conflict.
    const { body: _, ...pinOnly } = { ...seenByBoth, pinned: true, updatedAt: 4000, baseUpdatedAt: seenByBoth.updatedAt };
    const res = await pushV2(ida, [pinOnly]);
    assert.equal(res.rejected.notes[0].body, "<h1>Groceries</h1><p>bread</p>", "Ida gets Jon's text");
    assert.equal(res.rejected.notes[0].pinned, true, "and keeps her pin");
    // A real text conflict is still caught.
    const clash = await pushV2(ida, [{ ...seenByBoth, body: "<h1>Groceries</h1><p>jam</p>", updatedAt: 5000, baseUpdatedAt: seenByBoth.updatedAt }]);
    assert.equal(clash.rejected.notes[0].body, "<h1>Groceries</h1><p>bread</p>");
  });

  test("a viewer can't change the text, but can pin it", async () => {
    const kim = await person("kim");
    const lou = await person("lou");
    const n = await sharedNote(kim, [[lou, "viewer"]]);
    const lous = (await find(lou, n.id))!;
    assert.equal(lous.role, "viewer");
    const res = await pushV2(lou, [{ ...lous, body: "<p>vandalised</p>", updatedAt: 9000, baseUpdatedAt: lous.updatedAt }]);
    assert.equal(res.rejected.notes[0].body, n.body, "the server copy comes back");
    assert.equal((await find(kim, n.id))!.body, n.body);
    await pushV2(lou, [{ ...lous, pinned: true, updatedAt: 9001, baseUpdatedAt: lous.updatedAt }]);
    assert.equal((await find(lou, n.id))!.pinned, true);
    // Nor can a viewer delete it for everyone: that just leaves it.
    await pushV2(lou, [{ ...lous, deleted: true, updatedAt: 9002, baseUpdatedAt: lous.updatedAt }]);
    assert.equal((await find(kim, n.id))!.deleted, false);
    assert.equal((await find(kim, n.id))!.members, undefined, "no longer shared");
  });

  test("a stranger can't read, write or even detect a note", async () => {
    const max = await person("max");
    const ned = await person("ned");
    const n = await sharedNote(max, []);
    const res = await pushV2(ned, [{ ...n, body: "<p>hijacked</p>", updatedAt: 99_999 }]);
    assert.equal(res.rejected.notes.length, 0, "nothing comes back that would reveal the note exists");
    const pinOnly: PushNoteV2 = { ...n, pinned: true, updatedAt: 99_999 };
    delete pinOnly.body;
    await pushV2(ned, [pinOnly]);
    assert.equal((await find(max, n.id))!.body, n.body);
    assert.equal((await pullV2(ned)).notes.length, 0);
    assert.throws(() => db.addMember(n.id, max.id, "viewer", ned.id), /owner/);
  });

  test("losing access: the note goes, and unsynced edits come back so the device can keep them", async () => {
    const oli = await person("oli");
    const pam = await person("pam");
    const n = await sharedNote(oli, [[pam, "editor"]]);
    const pams = (await find(pam, n.id))!;
    const cursor = (await pullV2(pam)).cursor;
    db.removeMember(n.id, pam.id);

    const gone = (await pullV2(pam, cursor)).notes;
    assert.deepEqual(gone.map((x: SharedNote) => [x.id, x.deleted, x.body]), [[n.id, true, ""]]);
    const res = await pushV2(pam, [{ ...pams, body: "<p>written offline</p>", updatedAt: 7000, baseUpdatedAt: pams.updatedAt }]);
    assert.equal(res.rejected.notes[0].deleted, true, "the device is told, so it keeps its text as a copy");
    assert.equal((await find(oli, n.id))!.body, n.body);
    assert.throws(() => db.removeMember(n.id, oli.id), /owner/);
  });

  test("the owner deleting a note deletes it for everyone; a member deleting it just leaves", async () => {
    const quin = await person("quin");
    const rae = await person("rae");
    const sam = await person("sam");
    const n = await sharedNote(quin, [[rae, "editor"], [sam, "editor"]]);
    const raes = (await find(rae, n.id))!;
    await pushV2(rae, [{ ...raes, deleted: true, updatedAt: 8000, baseUpdatedAt: raes.updatedAt }]);
    assert.equal((await find(rae, n.id))!.deleted, true);
    assert.deepEqual((await find(sam, n.id))!.members!.map((m) => m.name), ["quin", "sam"]);

    const quins = (await find(quin, n.id))!;
    await pushV2(quin, [{ ...quins, deleted: true, updatedAt: 9000, baseUpdatedAt: quins.updatedAt }]);
    assert.equal((await find(sam, n.id))!.deleted, true);
  });

  test("deleting an account deletes its shared notes for everyone, and leaves notes shared with it", async () => {
    const tia = await person("tia");
    const uma = await person("uma");
    const theirs = await sharedNote(tia, [[uma, "editor"]]);
    const umas = await sharedNote(uma, [[tia, "editor"]]);
    const del = await send("DELETE", "/api/me", { password: "correct horse battery" }, tia.token);
    assert.equal(del.status, 204);
    assert.equal((await find(uma, theirs.id))!.deleted, true);
    const kept = (await find(uma, umas.id))!;
    assert.equal(kept.deleted, false);
    assert.equal(kept.members, undefined, "Tia is gone from the member list");
  });
});

describe("reminders and push notifications on shared notes", () => {
  test("a reminder is the person's own", async () => {
    const ari = await person("arin");
    const bo = await person("bodhi");
    const n = await sharedNote(ari, [[bo, "editor"]]);
    const bos = (await find(bo, n.id))!;
    await pushV2(bo, [{ ...bos, remindAt: 1_900_000_000_000, updatedAt: 5000, baseUpdatedAt: bos.updatedAt }]);
    assert.equal((await find(bo, n.id))!.remindAt, 1_900_000_000_000);
    assert.equal((await find(ari, n.id))!.remindAt, null, "Ari's iPhone doesn't ring for Bo's reminder");
    // An app from before reminders leaves the field out: Bo's reminder stays.
    const { remindAt: _, ...old } = (await find(bo, n.id))!;
    await pushV2(bo, [{ ...old, pinned: true, updatedAt: 6000, baseUpdatedAt: old.updatedAt }]);
    assert.equal((await find(bo, n.id))!.remindAt, 1_900_000_000_000);
  });

  test("new text notifies every member; a pin only the person who pinned", async () => {
    const cy = await person("cyrus");
    const di = await person("dina");
    const n = await sharedNote(cy, [[di, "editor"]]);
    const calls: [string, string | null, string[]][] = [];
    db.onChange = (userId, origin, ids) => calls.push([userId, origin, ids]);
    try {
      const dis = (await find(di, n.id))!;
      await pushV2(di, [{ ...dis, body: "<h1>Groceries</h1><p>oat milk</p>", updatedAt: 2000, baseUpdatedAt: dis.updatedAt }]);
      assert.deepEqual(calls.map(([u, , ids]) => [u, ids]).sort(), [[cy.id, [n.id]], [di.id, [n.id]]].sort());
      assert.ok(calls.every(([, origin]) => origin), "the writing device is named, so it isn't told about its own edit");

      calls.length = 0;
      const now = (await find(cy, n.id))!;
      await pushV2(cy, [{ ...now, pinned: true, updatedAt: 3000, baseUpdatedAt: now.updatedAt }]);
      assert.deepEqual(calls.map(([u]) => u), [cy.id]);
    } finally {
      db.onChange = undefined;
    }
  });
});

describe("display names", () => {
  test("set, shown to people a note is shared with, and blank goes back to the username", async () => {
    const vic = await person("vic");
    const wes = await person("wes");
    const n = await sharedNote(vic, [[wes, "viewer"]]);
    const { cursor } = await pullV2(wes);
    const set = await send("POST", "/api/me/profile", { displayName: "  Victoria   R. " }, vic.token);
    // Devices that already have the note download it again, with the new name.
    const since = await pullV2(wes, cursor);
    assert.deepEqual(since.notes.map((x: SharedNote) => [x.id, x.members![0].name]), [[n.id, "Victoria R."]]);
    assert.equal((await json(set)).user.displayName, "Victoria R.");
    assert.equal((await find(wes, n.id))!.members![0].name, "Victoria R.");
    assert.equal((await json(await send("GET", "/api/me", undefined, vic.token))).user.displayName, "Victoria R.");

    for (const bad of ["x".repeat(61), "<script>", 42]) {
      assert.equal((await send("POST", "/api/me/profile", { displayName: bad }, vic.token)).status, 400);
    }
    await send("POST", "/api/me/profile", { displayName: "" }, vic.token);
    assert.equal((await find(wes, n.id))!.members![0].name, "vic");
  });
});

describe("AI connector and shared notes", () => {
  test("sees notes shared with the user, labelled, and respects view-only", async () => {
    const xia = await person("xia");
    const yan = await person("yan");
    const editable = await sharedNote(xia, [[yan, "editor"]], { body: "<h1>Trip plan</h1><p>Lisbon</p>" });
    const readable = await sharedNote(xia, [[yan, "viewer"]], { body: "<h1>Budget</h1><p>tight</p>" });
    const ai = await mcpFor(yan);

    const listed = parse(await ai.callTool({ name: "list_notes", arguments: {} }));
    const byTitle = Object.fromEntries(listed.map((x: any) => [x.title, x]));
    assert.deepEqual([byTitle["Trip plan"].sharedBy, byTitle["Trip plan"].access], ["xia", "edit"]);
    assert.equal(byTitle["Budget"].access, "view");
    assert.equal(parse(await ai.callTool({ name: "search", arguments: { query: "Lisbon" } })).results.length, 1);

    const ok = await ai.callTool({ name: "update_note", arguments: { id: editable.id, content: "- Porto" } });
    assert.equal(ok.isError, undefined);
    assert.match((await find(xia, editable.id))!.body, /Porto/);

    const refused: any = await ai.callTool({ name: "update_note", arguments: { id: readable.id, content: "- splurge" } });
    assert.equal(refused.isError, true);
    assert.match(refused.content[0].text, /view-only/);
    assert.equal((await find(xia, readable.id))!.body, readable.body);

    // Pinning is the user's own, so it's fine even on a view-only note.
    await ai.callTool({ name: "update_note", arguments: { id: readable.id, pinned: true } });
    assert.equal((await find(yan, readable.id))!.pinned, true);
    assert.equal((await find(xia, readable.id))!.pinned, false);

    // Someone else's assistant can't reach it.
    const stranger = await mcpFor(await person("zed"));
    const miss: any = await stranger.callTool({ name: "fetch", arguments: { id: editable.id } });
    assert.equal(miss.isError, true);
    await ai.close();
    await stranger.close();
  });
});

test("migrating a database from before sharing keeps every note with its owner, without a re-download", () => {
  const dir = mkdtempSync(join(tmpdir(), "quill-"));
  const file = join(dir, "notes.db");
  const old = new DatabaseSync(file);
  // The schema as it was before migrations: accounts, notes with user_id, no sharing tables.
  old.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    INSERT INTO meta VALUES ('seq', 7);
    CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
      seq INTEGER NOT NULL, user_id TEXT, color TEXT);
    CREATE TABLE notes (id TEXT PRIMARY KEY, folder_id TEXT, body TEXT NOT NULL, title TEXT NOT NULL, plain TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, trashed_at INTEGER,
      deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL, user_id TEXT, edited_by TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL, email TEXT, email_verified INTEGER NOT NULL DEFAULT 0);
    INSERT INTO users VALUES ('u1', 'olduser', 'x', 1, NULL, 0);
    INSERT INTO folders VALUES ('f1', 'Work', 1, 0, 2, 'u1', NULL);
    INSERT INTO notes VALUES ('n1', 'f1', '<h1>Pinned</h1>', 'Pinned', 'Pinned', 1, 1, 50, NULL, 0, 5, 'u1', NULL);
    INSERT INTO notes VALUES ('n2', NULL, '<h1>Binned</h1>', 'Binned', 'Binned', 0, 1, 60, 60, 0, 6, 'u1', 'claude');
    INSERT INTO notes VALUES ('n3', NULL, '', '', '', 0, 1, 70, NULL, 1, 7, 'u1', NULL);
  `);
  old.close();

  const before = new NotesDB(file);
  const v1 = before.pull("u1", 0);
  assert.deepEqual(
    v1.notes.map((n) => [n.id, n.folderId, n.pinned, n.trashedAt, n.deleted, n.editedBy]),
    [["n1", "f1", true, null, false, null], ["n2", null, false, 60, false, "claude"], ["n3", null, false, null, true, null]],
  );
  assert.equal(before.cursor(), 7, "no seq was used up: devices don't download everything again");
  assert.equal(before.pull("u1", 7).notes.length, 0);
  assert.deepEqual(before.pullV2("u1", 0).notes.map((n) => n.role), ["owner", "owner", "owner"]);

  // Opening it again doesn't run the migration twice.
  const again = new NotesDB(file);
  assert.equal(again.pull("u1", 0).notes.length, 3);
  const check = new DatabaseSync(file);
  assert.deepEqual(check.prepare("SELECT version FROM migrations").all().map((r: any) => r.version), [1, 2, 3, 4, 5, 6, 7]);
  assert.equal((check.prepare("SELECT COUNT(*) AS n FROM note_members").get() as any).n, 3);
  check.close();
  rmSync(dir, { recursive: true, force: true });
});

test("migrating a database from the app's first version, before accounts, which already has a notes_seq index", () => {
  const dir = mkdtempSync(join(tmpdir(), "quill-"));
  const file = join(dir, "notes.db");
  const old = new DatabaseSync(file);
  // The first version's own schema, plus the owner column and account it gained later.
  old.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    INSERT INTO meta VALUES ('seq', 2);
    CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
      seq INTEGER NOT NULL);
    CREATE TABLE notes (id TEXT PRIMARY KEY, folder_id TEXT, body TEXT NOT NULL, title TEXT NOT NULL, plain TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, trashed_at INTEGER,
      deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL);
    CREATE INDEX notes_seq ON notes(seq);
    CREATE INDEX folders_seq ON folders(seq);
    ALTER TABLE notes ADD COLUMN user_id TEXT;
    ALTER TABLE folders ADD COLUMN user_id TEXT;
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL);
    INSERT INTO users VALUES ('u1', 'firstuser', 'x', 1);
    INSERT INTO folders VALUES ('f1', 'Work', 1, 0, 1, 'u1');
    INSERT INTO notes VALUES ('n1', 'f1', '<h1>First</h1>', 'First', 'First', 1, 1, 50, NULL, 0, 2, 'u1');
  `);
  old.close();

  const db = new NotesDB(file);
  assert.deepEqual(
    db.pullV2("u1", 0).notes.map((n) => [n.id, n.role, n.folderId, n.pinned, n.body]),
    [["n1", "owner", "f1", true, "<h1>First</h1>"]],
  );
  assert.equal(db.cursor(), 2);
  rmSync(dir, { recursive: true, force: true });
});
