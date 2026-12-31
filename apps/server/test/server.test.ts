import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createServer as createHttpServer } from "node:http";
import { type KeyObject, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type Note, type PushNote, htmlToText, markdownToHtml, newId, noteTitle } from "@quill/shared";
import { NotesDB } from "../src/db.ts";
import { createApp, type AppOptions } from "../src/app.ts";
import { APPLE_ISSUER, AppleAuth, hashNonce } from "../src/apple.ts";

// Shaped like a Render-generated token: base64 with "/", "+" and "=".
const LEGACY = "u/fnXCTk+zaKP61/cw==";

async function startServer(opts: Partial<AppOptions> = {}) {
  const app = createApp({ db: new NotesDB(":memory:"), publicUrl: "http://notes.test",
    legacyToken: LEGACY,
    // Every test request comes from 127.0.0.1, so lift the per-IP limit; the per-username one stays real.
    rateLimits: { perIp: 10_000, perUsername: 10 },
    ...opts,
  });
  const server: Server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

let server: Server;
let base: string;
before(async () => ({ server, base } = await startServer()));
after(() => server.close());

const post = (path: string, body: unknown, token?: string) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
const get = (path: string, token?: string) =>
  fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
const json = (r: Response) => r.json() as Promise<any>;

async function signup(username: string, password = "correct horse battery") {
  const r = await post("/api/auth/signup", { username, password });
  assert.equal(r.status, 201, `signup ${username}`);
  return (await json(r)).token as string;
}

const note = (over: Partial<Note>): Note => ({
  id: crypto.randomUUID(),
  folderId: null,
  body: "<p>Hello</p>",
  pinned: false,
  createdAt: 1000,
  updatedAt: 1000,
  trashedAt: null,
  deleted: false,
  ...over,
});
const push = (token: string, notes: PushNote[]) => post("/api/sync", { folders: [], notes }, token).then(json);
const pull = (token: string, since = 0) => get(`/api/sync?since=${since}`, token).then(json);

// ---------------------------------------------------------------------------------------

describe("accounts", () => {
  test("sign up, sign in, sign out", async () => {
    const t1 = await signup("alice");
    const me = await json(await get("/api/me", t1));
    assert.equal(me.user.username, "alice");

    const login = await post("/api/auth/login", { username: "ALICE", password: "correct horse battery" });
    assert.equal(login.status, 200, "usernames are case-insensitive");
    const t2 = (await json(login)).token;

    assert.equal((await post("/api/auth/logout", {}, t2)).status, 204);
    assert.equal((await get("/api/me", t2)).status, 401, "signed-out session no longer works");
    assert.equal((await get("/api/me", t1)).status, 200, "other sessions are unaffected");
  });

  test("rejects bad input and duplicate usernames", async () => {
    assert.equal((await post("/api/auth/signup", { username: "a", password: "longenough" })).status, 400);
    assert.equal((await post("/api/auth/signup", { username: "bob smith", password: "longenough" })).status, 400);
    assert.equal((await post("/api/auth/signup", { username: "bobby", password: "short" })).status, 400);
    await signup("dupe");
    const again = await post("/api/auth/signup", { username: "DUPE", password: "longenough" });
    assert.equal(again.status, 409);
  });

  test("wrong password gives one generic message; repeated failures are rate-limited", async () => {
    await signup("carol");
    const r = await post("/api/auth/login", { username: "carol", password: "wrong password" });
    assert.equal(r.status, 401);
    assert.equal((await json(r)).error, "Incorrect email, username or password.");
    const unknown = await post("/api/auth/login", { username: "nobody-here", password: "whatever1" });
    assert.equal((await json(unknown)).error, "Incorrect email, username or password.", "no hint whether the user exists");
    let status = 0;
    for (let i = 0; i < 12 && status !== 429; i++) {
      status = (await post("/api/auth/login", { username: "carol", password: "wrong password" })).status;
    }
    assert.equal(status, 429);
  });

  test("per-IP limit covers sign-ups too", async () => {
    const s = await startServer({ rateLimits: { perIp: 3, perUsername: 10 } });
    const statuses = [];
    for (let i = 0; i < 4; i++) {
      const r = await fetch(`${s.base}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: `spam${i}`, password: "longenough" }),
      });
      statuses.push(r.status);
    }
    assert.deepEqual(statuses, [201, 201, 201, 429]);
    s.server.close();
  });

  test("changing password signs out other devices", async () => {
    const phone = await signup("dave", "first password");
    const laptop = (await json(await post("/api/auth/login", { username: "dave", password: "first password" }))).token;
    const bad = await post("/api/auth/password", { currentPassword: "nope nope", newPassword: "second password" }, phone);
    assert.equal(bad.status, 401);
    const ok = await post("/api/auth/password", { currentPassword: "first password", newPassword: "second password" }, phone);
    assert.equal(ok.status, 200);
    assert.equal((await get("/api/me", phone)).status, 200, "the device that changed it stays signed in");
    assert.equal((await get("/api/me", laptop)).status, 401);
    assert.equal((await post("/api/auth/login", { username: "dave", password: "second password" })).status, 200);
  });

  test("sign-ups can be turned off, except for the first account", async () => {
    const s = await startServer({ allowSignups: false });
    const signupAt = (u: string) =>
      fetch(`${s.base}/api/auth/signup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: u, password: "longenough" }),
      });
    assert.deepEqual(await (await fetch(`${s.base}/api/auth/config`)).json(), { allowSignups: true, email: false, apple: false, providers: [] });
    assert.equal((await signupAt("owner")).status, 201);
    assert.equal((await signupAt("stranger")).status, 403);
    assert.deepEqual(await (await fetch(`${s.base}/api/auth/config`)).json(), { allowSignups: false, email: false, apple: false, providers: [] });
    s.server.close();
  });
});

describe("sync", () => {
  test("requires a session", async () => {
    assert.equal((await get("/api/sync")).status, 401);
    assert.equal((await get("/api/sync", "qs_made_up")).status, 401);
    assert.equal((await get("/api/sync", LEGACY)).status, 401, "the old shared token no longer opens the app");
  });

  test("push then pull from another device", async () => {
    const t = await signup("erin");
    const n = note({ body: "<h1>Groceries</h1><p>milk</p>" });
    assert.equal((await push(t, [n])).rejected.notes.length, 0);
    const other = (await json(await post("/api/auth/login", { username: "erin", password: "correct horse battery" }))).token;
    const changes = await pull(other);
    assert.deepEqual(changes.notes.map((x: Note) => x.body), [n.body]);
    assert.equal((await pull(other, changes.cursor)).notes.length, 0, "nothing new after cursor");
  });

  test("last writer wins; stale writes get the server copy back", async () => {
    const t = await signup("frank");
    const n = note({ updatedAt: 5000, body: "<p>newer</p>" });
    await push(t, [n]);
    const stale = await push(t, [{ ...n, updatedAt: 4000, body: "<p>older</p>" }]);
    assert.equal(stale.rejected.notes[0].body, "<p>newer</p>");
    assert.equal((await push(t, [{ ...n, updatedAt: 6000, body: "<p>newest</p>" }])).rejected.notes.length, 0);
  });

  test("an offline edit never silently overwrites a change made elsewhere in the meantime", async () => {
    const t = await signup("offline-ivan");
    const n = note({ updatedAt: 1000, body: "<p>v1</p>" });
    await push(t, [{ ...n, baseUpdatedAt: null }]);
    // Meanwhile another device (or Claude) edits it...
    await push(t, [{ ...n, updatedAt: 2000, body: "<p>edited elsewhere</p>", baseUpdatedAt: 1000 }]);
    // ...and this device comes back online with an edit made from v1, with a clock far ahead.
    const res = await push(t, [{ ...n, updatedAt: 9_999_999, body: "<p>edited offline</p>", baseUpdatedAt: 1000 }]);
    assert.equal(res.rejected.notes[0].body, "<p>edited elsewhere</p>", "server keeps its copy and hands it back");
    assert.equal((await pull(t)).notes[0].body, "<p>edited elsewhere</p>");
  });

  test("an edit from the current version is taken even if the device clock is behind", async () => {
    const t = await signup("offline-judy");
    const n = note({ updatedAt: 5000, body: "<p>v1</p>" });
    await push(t, [{ ...n, baseUpdatedAt: null }]);
    const res = await push(t, [{ ...n, updatedAt: 3000, body: "<p>v2</p>", baseUpdatedAt: 5000 }]);
    const stored = (await pull(t)).notes[0];
    assert.equal(stored.body, "<p>v2</p>");
    assert.ok(stored.updatedAt > 5000, "timestamp still moves forward");
    assert.deepEqual(res.rejected.notes[0], stored, "the device is told the stored timestamp");
  });

  test("re-sending an upload whose reply was lost doesn't conflict with itself", async () => {
    const t = await signup("offline-ken");
    const n = note({ updatedAt: 1000, body: "<p>v1</p>" });
    await push(t, [{ ...n, baseUpdatedAt: null }]);
    const v2 = { ...n, updatedAt: 2000, body: "<p>v2</p>", baseUpdatedAt: 1000 };
    await push(t, [v2]);
    const again = await push(t, [v2]); // the reply never arrived, so the device tries again
    assert.equal(again.rejected.notes[0].body, "<p>v2</p>", "same text comes back: nothing to keep apart");
  });

  test("folder colours sync, and devices from before them keep the colour", async () => {
    const t = await signup("quinn");
    const id = crypto.randomUUID();
    const folder = (over: object) => ({ id, name: "Trips", updatedAt: 1000, deleted: false, ...over });
    const sendFolder = (f: object) => post("/api/sync", { folders: [f], notes: [] }, t).then(json);
    const stored = async () => (await pull(t)).folders.find((f: { id: string }) => f.id === id);
    await sendFolder(folder({ color: "teal" }));
    assert.equal((await stored()).color, "teal");
    await sendFolder(folder({ name: "Travel", updatedAt: 2000 })); // no color field
    assert.deepEqual([(await stored()).name, (await stored()).color], ["Travel", "teal"]);
    await sendFolder(folder({ color: "neon", updatedAt: 3000 }));
    assert.equal((await stored()).color, null, "unknown inks aren't stored");
  });

  test("a folder's list options sync, devices from before them keep them, and junk is dropped", async () => {
    const t = await signup("foldopts");
    const id = crypto.randomUUID();
    const folder = (over: object) => ({ id, name: "Work", updatedAt: 1000, deleted: false, ...over });
    const sendFolder = (f: object) => post("/api/sync", { folders: [f], notes: [] }, t).then(json);
    const stored = async () => (await pull(t)).folders.find((f: { id: string }) => f.id === id);
    await sendFolder(folder({ lists: { flagCount: 5, flags: { red: { color: "#FF8800", name: "Today" }, pink: {} }, bogus: 1 } }));
    assert.deepEqual((await stored()).lists, { flagCount: 5, flags: { red: { color: "#ff8800", name: "Today" } } });
    await sendFolder(folder({ name: "Office", updatedAt: 2000 })); // an app from before folder options
    assert.deepEqual((await stored()).lists, { flagCount: 5, flags: { red: { color: "#ff8800", name: "Today" } } });
    await sendFolder(folder({ lists: null, updatedAt: 3000 }));
    assert.equal((await stored()).lists, null);
  });

  test("folder order and icons sync, devices from before them keep both, and assistants see the order", async () => {
    const t = await signup("rosa");
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
    const folder = (id: string, over: object) => ({ id, name: "F", updatedAt: 1000, deleted: false, ...over });
    const sendFolders = (fs: object[]) => post("/api/sync", { folders: fs, notes: [] }, t).then(json);
    const stored = async (id: string) => (await pull(t)).folders.find((f: { id: string }) => f.id === id);
    await sendFolders([
      folder(ids[0], { name: "Zebra", sortOrder: 0, icon: "book" }),
      folder(ids[1], { name: "Apple", sortOrder: 1 }),
      folder(ids[2], { name: "Mango" }), // never placed: after the placed ones
    ]);
    assert.deepEqual([(await stored(ids[0])).sortOrder, (await stored(ids[0])).icon], [0, "book"]);
    assert.deepEqual([(await stored(ids[2])).sortOrder, (await stored(ids[2])).icon], [null, null]);
    // A device from before folder order renames it: the order and icon stay.
    await sendFolders([{ id: ids[0], name: "Zebras", color: null, updatedAt: 2000, deleted: false }]);
    assert.deepEqual([(await stored(ids[0])).name, (await stored(ids[0])).sortOrder, (await stored(ids[0])).icon], ["Zebras", 0, "book"]);
    await sendFolders([folder(ids[1], { name: "Apple", sortOrder: 1, icon: "rocket", updatedAt: 3000 })]);
    assert.equal((await stored(ids[1])).icon, null, "unknown icons aren't stored");

    const key = (await json(await post("/api/connector-key", {}, t))).key;
    const client = await mcpClient(`${base}/mcp/${key}`);
    const listed = parse(await client.callTool({ name: "list_folders", arguments: {} }));
    assert.deepEqual(
      listed.map((f: { name: string }) => f.name),
      ["Unfiled", "Zebras", "Apple", "Mango"],
    );
    await client.close();
  });

  test("assistants link notes with [[Title]] and give checklist items due dates", async () => {
    const t = await signup("linker");
    const key = (await json(await post("/api/connector-key", {}, t))).key;
    const client = await mcpClient(`${base}/mcp/${key}`);
    const call = async (name: string, args: Record<string, unknown>) => parse(await client.callTool({ name, arguments: args }));
    const pancakes = (await call("create_note", { title: "Pancakes", content: "Flour, eggs, milk." })).created;
    const plan = await call("create_note", {
      title: "Weekend",
      content: "Make [[pancakes]] and read [[Nothing by that name]].\n\n- [ ] Buy eggs 📅 2026-12-19",
    });
    const read = await call("fetch", { id: plan.created.id });
    const md: string = read.content ?? read.markdown ?? JSON.stringify(read);
    // The words stay as the assistant wrote them; the link goes to the note with that title.
    assert.match(md, new RegExp(`\\[pancakes\\]\\([^)]*#/note/${pancakes.id}\\)`), "the title became a link to that note");
    assert.match(md, /\[\[Nothing by that name\]\]/, "no note by that name: left as typed");
    assert.match(md, /- \[ \] Buy eggs 📅 2026-12-19/, "the due date comes back as written");
    const stored = (await pull(t)).notes.find((n: Note) => n.id === plan.created.id);
    assert.match(stored.body, /data-due="2026-12-19"/);
    await client.close();
  });

  test("Smart Folders sync, survive older apps, and aren't places for notes; tags are listed", async () => {
    const t = await signup("smarty");
    const id = crypto.randomUUID();
    const smart = { id, name: "Work this week", query: "#work due:week", updatedAt: 1000, deleted: false };
    await post("/api/sync", { folders: [smart], notes: [] }, t).then(json);
    const stored = async () => (await pull(t)).folders.find((f: { id: string }) => f.id === id);
    assert.equal((await stored()).query, "#work due:week");
    // An app from before Smart Folders renames it: it stays a Smart Folder.
    await post("/api/sync", { folders: [{ id, name: "This week", updatedAt: 2000, deleted: false }], notes: [] }, t).then(json);
    assert.deepEqual([(await stored()).name, (await stored()).query], ["This week", "#work due:week"]);
    // Turned back into an ordinary folder.
    await post("/api/sync", { folders: [{ ...smart, name: "This week", query: null, updatedAt: 3000 }], notes: [] }, t).then(json);
    assert.equal((await stored()).query, null);
    await post("/api/sync", { folders: [{ ...smart, name: "This week", updatedAt: 4000 }], notes: [] }, t).then(json);

    await push(t, [
      note({ body: "<h1>Plan</h1><p>#work #Travel</p>", updatedAt: 1000 }),
      note({ body: "<p>#work/clients call</p>", updatedAt: 1000 }),
      note({ body: "<h1>Workshop</h1><p>#workshop, and <code>#work</code> in code</p>", updatedAt: 1000 }),
    ]);
    const key = (await json(await post("/api/connector-key", {}, t))).key;
    const client = await mcpClient(`${base}/mcp/${key}`);
    const call = async (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const folders = parse(await call("list_folders", {}));
    assert.deepEqual(folders.map((f: { name: string }) => f.name), ["Unfiled"], "a saved search isn't a folder to put notes in");
    const refused = (await call("create_note", { title: "x", content: "y", folder: "This week" })) as { isError?: boolean; content: { text: string }[] };
    assert.ok(refused.isError);
    assert.match(refused.content[0].text, /Smart Folder/);
    // A real folder of the same name can still be made, and is found by that name.
    const made = parse(await call("create_folder", { name: "This week" }));
    assert.notEqual(made.id, id);
    assert.equal(made.alreadyExisted, undefined);
    // Most used first, then by name.
    assert.deepEqual(parse(await call("list_tags", {})), [
      { tag: "Travel", notes: 1 },
      { tag: "work", notes: 1 },
      { tag: "work/clients", notes: 1 },
      { tag: "workshop", notes: 1 },
    ]);
    // Searching a tag finds it and the tags under it: not #workshop, nor "#work" in code.
    const titles = (r: unknown) => parse(r).results.map((n: { title: string }) => n.title).sort();
    assert.deepEqual(titles(await call("search", { query: "#work" })), ["#work/clients call", "Plan"]);
    assert.deepEqual(titles(await call("search", { query: "#WORK call" })), ["#work/clients call"]);
    assert.deepEqual(titles(await call("search", { query: "#travel" })), ["Plan"]);
    await client.close();
  });

  test("templates sync, survive older apps, and stay out of assistants' lists and searches", async () => {
    const t = await signup("tempo");
    const tpl = note({ body: "<h1>Standup {{date}}</h1><p>Yesterday, today, blockers #work</p>", template: true, updatedAt: 1000 });
    const plain = note({ body: "<h1>Standup notes</h1><p>Shipped the gallery #work</p>", updatedAt: 1000 });
    await push(t, [tpl, plain]);
    const stored = async () => (await pull(t)).notes.find((n: Note) => n.id === tpl.id);
    assert.equal((await stored()).template, true);
    // An app from before templates edits it: it stays a template.
    const { template: _, ...old } = tpl;
    await push(t, [{ ...old, body: "<h1>Standup {{date}}</h1><p>Yesterday, today, blockers, kudos #work</p>", updatedAt: 2000 }]);
    assert.equal((await stored()).template, true);
    assert.match((await stored()).body, /kudos/);
    // Its own notes are ordinary ones.
    assert.equal((await pull(t)).notes.find((n: Note) => n.id === plain.id).template, false);

    const key = (await json(await post("/api/connector-key", {}, t))).key;
    const client = await mcpClient(`${base}/mcp/${key}`);
    const call = async (name: string, args: Record<string, unknown> = {}) => parse(await client.callTool({ name, arguments: args }));
    assert.deepEqual(await call("list_templates"), [
      { id: tpl.id, title: "Standup {{date}}", content: "# Standup {{date}}\n\nYesterday, today, blockers, kudos #work" },
    ]);
    const titles = (r: { title: string }[]) => r.map((n) => n.title);
    assert.deepEqual(titles(await call("list_notes")), ["Standup notes"]);
    assert.deepEqual(titles((await call("search", { query: "standup" })).results), ["Standup notes"]);
    assert.deepEqual(await call("list_tags"), [{ tag: "work", notes: 1 }]);
    // A note started from it, with a table.
    const made = await call("create_note", {
      title: "Standup December 16",
      content: "Yesterday, today, blockers\n\n| Who | Done |\n| --- | --- |\n| Ana | Gallery |",
    });
    assert.equal(made.created.template, undefined);
    const read = await call("fetch", { id: made.created.id });
    assert.equal(read.content, "# Standup December 16\n\nYesterday, today, blockers\n\n| Who | Done |\n| --- | --- |\n| Ana | Gallery |");
    await client.close();
  });

  test("a note's list rules sync, survive older apps and assistants' rewrites, and junk is dropped", async () => {
    const t = await signup("lister");
    const shop = note({ body: '<h1>Shopping</h1><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Milk</p></li></ul>', updatedAt: 1000 });
    await push(t, [{ ...shop, lists: { flagsFirst: true, order: "alpha", checkedLast: "yes", bogus: 1 } as never }]);
    const stored = async () => (await pull(t)).notes.find((n: Note) => n.id === shop.id);
    assert.deepEqual((await stored()).lists, { flagsFirst: true, order: "alpha" });
    // An app from before list rules edits it: they stay.
    await push(t, [{ ...shop, body: shop.body.replace("Milk", "Oat milk"), updatedAt: 2000 }]);
    assert.deepEqual((await stored()).lists, { flagsFirst: true, order: "alpha" });
    assert.match((await stored()).body, /Oat milk/);
    // An assistant rewrites the whole note (as Markdown, which has no place for them): they stay too.
    const key = (await json(await post("/api/connector-key", {}, t))).key;
    const client = await mcpClient(`${base}/mcp/${key}`);
    await client.callTool({ name: "update_note", arguments: { id: shop.id, mode: "replace", content: "- [ ] 🔴 Bread\n- [ ] Oat milk" } });
    await client.close();
    assert.deepEqual((await stored()).lists, { flagsFirst: true, order: "alpha" });
    // Back to the defaults.
    const now = await stored();
    await push(t, [{ ...now, lists: null, updatedAt: now.updatedAt + 1 }]);
    assert.equal((await stored()).lists, null);
  });

  test("fields sync, survive older apps, and assistants read, set and search them", async () => {
    const t = await signup("fielder");
    const owner = {
      id: crypto.randomUUID(),
      name: "Owner",
      multi: false,
      options: [
        { id: "o-alice", name: "Alice", color: "teal" },
        { id: "o-bob", name: "Bob", color: "bogus" },
      ],
      sortOrder: null,
      updatedAt: 1000,
      deleted: false,
    };
    const n = note({ body: "<h1>Launch</h1><p>plan</p>", fields: { [owner.id]: ["o-alice"] } });
    await post("/api/sync", { folders: [], notes: [n], fields: [owner] }, t).then(json);
    const pulled = await pull(t);
    assert.equal(pulled.fields.length, 1);
    assert.equal(pulled.fields[0].options[1].color, null, "an unknown colour is dropped");
    assert.deepEqual(pulled.notes[0].fields, { [owner.id]: ["o-alice"] });
    // An app from before fields edits the note: its values stay.
    const { fields: _, ...old } = n;
    await push(t, [{ ...old, body: "<h1>Launch</h1><p>plan v2</p>", updatedAt: 2000 }]);
    assert.deepEqual((await pull(t)).notes[0].fields, { [owner.id]: ["o-alice"] });
    // An older definition loses to the stored one.
    const stale = await post("/api/sync", { folders: [], notes: [], fields: [{ ...owner, name: "Old", updatedAt: 500 }] }, t).then(json);
    assert.equal(stale.rejected.fields[0].name, "Owner");

    const key = (await json(await post("/api/connector-key", {}, t))).key;
    const client = await mcpClient(`${base}/mcp/${key}`);
    const call = async (name: string, args: Record<string, unknown>) => parse(await client.callTool({ name, arguments: args }));
    assert.deepEqual((await call("fetch", { id: n.id })).metadata.fields, { Owner: "Alice" });
    // Setting values by name: a new option, and a new multi-value field.
    const made = await call("create_note", { title: "Hire", content: "", fields: { owner: "Carol", Labels: ["Home", "Urgent"] } });
    assert.deepEqual(made.created.fields, { Labels: ["Home", "Urgent"], Owner: "Carol" });
    const fields = await call("list_fields", {});
    assert.deepEqual(
      fields.map((f: { name: string; multi: boolean; options: { name: string }[] }) => [f.name, f.multi, f.options.map((o) => o.name)]),
      [["Labels", true, ["Home", "Urgent"]], ["Owner", false, ["Alice", "Bob", "Carol"]]],
    );
    const titles = async (query: string) => (await call("search", { query })).results.map((x: { title: string }) => x.title).sort();
    assert.deepEqual(await titles("owner:alice"), ["Launch"]);
    assert.deepEqual(await titles("owner:any"), ["Hire", "Launch"]);
    assert.deepEqual(await titles("labels:none"), ["Launch"]);
    assert.deepEqual(await titles("labels:urgent owner:carol"), ["Hire"]);
    assert.deepEqual(await titles("owner:alice v2"), ["Launch"]);
    // null removes a field from the note; a single-value field keeps one value.
    const upd = await call("update_note", { id: made.created.id, fields: { Labels: null, Owner: ["Alice", "Bob"] } });
    assert.deepEqual(upd.updated.fields, { Owner: "Bob" });
    await client.close();
  });

  test("users only ever see their own notes", async () => {
    const a = await signup("grace");
    const b = await signup("heidi");
    const secret = note({ body: "<p>grace's diary</p>", updatedAt: 1000 });
    await push(a, [secret]);
    assert.equal((await pull(b)).notes.length, 0);
    // Heidi tries to overwrite Grace's note by reusing its id.
    await push(b, [{ ...secret, body: "<p>hijacked</p>", updatedAt: 9999 }]);
    assert.equal((await pull(a)).notes[0].body, "<p>grace's diary</p>");
    assert.equal((await pull(b)).notes.length, 0);
  });

  test("preferences follow the account: the later change of each one wins", async () => {
    const t = await signup("prefs");
    assert.deepEqual((await json(await get("/api/me/prefs", t))).prefs, {});
    const send = (prefs: unknown) => post("/api/me/prefs", { prefs }, t).then(json);
    await send({ carryFlags: { v: false, t: 1000 }, listDefaults: { v: { flagsFirst: true, nonsense: 1 }, t: 1000 }, madeUp: { v: 1, t: 5 } });
    // Another device changed one of them later, and one earlier: each is judged on its own.
    const merged = (await send({ carryFlags: { v: true, t: 500 }, listDefaults: { v: { order: "alpha" }, t: 2000 }, spellcheck: { v: "yes", t: 9 } })).prefs;
    assert.deepEqual(merged, { carryFlags: { v: false, t: 1000 }, listDefaults: { v: { order: "alpha" }, t: 2000 } }, "unknown keys and bad values are dropped");
    assert.deepEqual((await get("/api/v2/sync?since=0", t).then(json)).prefs, merged, "they come down with a sync");
    assert.equal((await post("/api/me/prefs", {}, t)).status, 400);
    const other = await signup("prefs2");
    assert.deepEqual((await json(await get("/api/me/prefs", other))).prefs, {}, "each account has its own");
  });

  test("Visible to Claude & ChatGPT: a note with it off isn't there for an assistant", async () => {
    const t = await signup("private");
    const f = { id: newId(), name: "Journal", color: null, updatedAt: 1000, deleted: false, lists: { assistants: false } };
    await post("/api/sync", { folders: [f], notes: [] }, t);
    const open = note({ body: "<h1>Groceries</h1><p>zebra milk</p>" });
    const own = note({ body: "<h1>Diary</h1><p>zebra thoughts</p>", lists: { assistants: false } });
    const inFolder = note({ body: "<h1>Monday</h1><p>zebra day</p>", folderId: f.id });
    const shown = note({ body: "<h1>Reading list</h1><p>zebra books</p>", folderId: f.id, lists: { assistants: true } });
    await push(t, [open, own, inFolder, shown]);
    const key = (await json(await post("/api/connector-key", {}, t))).key;
    const client = await mcpClient(`${base}/mcp/${key}`);
    const call = async (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    const titles = (r: any) => (Array.isArray(r) ? r : r.results).map((n: { title: string }) => n.title).sort();

    // The note's own setting, then its folder's; a note in the folder can choose to be seen.
    assert.deepEqual(titles(parse(await call("search", { query: "zebra" }))), ["Groceries", "Reading list"]);
    assert.deepEqual(titles(parse(await call("list_notes", { limit: 2 }))), ["Groceries", "Reading list"], "hidden notes don't use up the limit");
    for (const hidden of [own, inFolder]) {
      assert.ok((await call("fetch", { id: hidden.id })).isError, "it can't be read");
      assert.ok((await call("update_note", { id: hidden.id, mode: "append", content: "x" })).isError, "or changed");
      assert.ok((await call("delete_note", { id: hidden.id })).isError, "or deleted");
    }
    assert.equal(parse(await call("fetch", { id: shown.id })).title, "Reading list");
    // [[Diary]] doesn't become a link: that would say the note exists.
    const made = parse(await call("create_note", { title: "Plan", content: "See [[Diary]] and [[Groceries]]" })).created;
    const body = (await pull(t)).notes.find((n: Note) => n.id === made.id).body;
    assert.ok(body.includes(`/#/note/${open.id}`) && !body.includes(own.id));

    // Your defaults (from the account's preferences) are the outermost layer: off there hides the rest,
    // and the note that chose to be seen still is.
    await post("/api/me/prefs", { prefs: { listDefaults: { v: { assistants: false }, t: 1000 } } }, t);
    assert.deepEqual(titles(parse(await call("search", { query: "zebra" }))), ["Reading list"]);
    await client.close();
  });
});

test("the first account takes ownership of notes from before accounts existed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quill-"));
  const file = join(dir, "notes.db");
  // A database in the old single-user format, with one note.
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    INSERT INTO meta VALUES ('seq', 1);
    CREATE TABLE folders (id TEXT PRIMARY KEY, name TEXT NOT NULL, updated_at INTEGER NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL);
    CREATE TABLE notes (id TEXT PRIMARY KEY, folder_id TEXT, body TEXT NOT NULL, title TEXT NOT NULL, plain TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, trashed_at INTEGER,
      deleted INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL);
    INSERT INTO notes VALUES ('old-note', NULL, '<h1>From before</h1>', 'From before', 'From before', 0, 1, 1, NULL, 0, 1);
  `);
  old.close();

  const s = await startServer({ db: new NotesDB(file) });
  const req = (path: string, body?: unknown, token?: string) =>
    fetch(`${s.base}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }).then((r) => r.json() as Promise<any>);
  const owner = (await req("/api/auth/signup", { username: "owner", password: "longenough" })).token;
  const second = (await req("/api/auth/signup", { username: "second", password: "longenough" })).token;
  assert.deepEqual((await req("/api/sync?since=0", undefined, owner)).notes.map((n: Note) => n.id), ["old-note"]);
  assert.equal((await req("/api/sync?since=0", undefined, second)).notes.length, 0);
  s.server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("markdown <-> text helpers", () => {
  const html = markdownToHtml("# Trip\n- [ ] passport\n- [x] tickets\n\nSome **bold** text");
  assert.match(html, /data-type="taskList"/);
  assert.equal(htmlToText(html), "Trip\n- [ ] passport\n- [x] tickets\nSome bold text");
  assert.equal(noteTitle(html), "Trip");
  assert.equal(noteTitle(""), "New Note");
});

// ---------------------------------------------------------------------------------------

async function mcpClient(url: string, headers?: Record<string, string>) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}
const parse = (r: any) => JSON.parse(r.content[0].text);

describe("MCP", () => {
  test("full tool flow with a personal connector key", async () => {
    const session = await signup("ivan");
    const created = await json(await post("/api/connector-key", {}, session));
    assert.match(created.key, /^qk_[\w-]+$/, "URL-safe key");
    assert.equal(created.mcpUrl, `http://notes.test/mcp/${created.key}`);
    assert.ok((await json(await get("/api/me", session))).connectorKey.createdAt);

    const client = await mcpClient(`${base}/mcp`, { Authorization: `Bearer ${created.key}` });
    const tools = (await client.listTools()).tools.map((t) => t.name).sort();
    assert.deepEqual(tools, [
      "create_folder", "create_note", "delete_note", "fetch",
      "list_fields", "list_folders", "list_notes", "list_tags", "list_templates", "search", "update_note",
    ]);

    await client.callTool({ name: "create_folder", arguments: { name: "Recipes" } });
    const made = parse(
      await client.callTool({
        name: "create_note",
        arguments: { title: "Pancakes", content: "- [ ] flour\n- [ ] eggs", folder: "recipes" },
      }),
    );
    assert.equal(made.created.folder, "Recipes");
    await client.callTool({ name: "update_note", arguments: { id: made.created.id, content: "- [ ] buttermilk" } });
    const read = parse(await client.callTool({ name: "fetch", arguments: { id: made.created.id } }));
    assert.equal(read.text, "Pancakes\n- [ ] flour\n- [ ] eggs\n- [ ] buttermilk");
    assert.equal(read.content, "# Pancakes\n\n- [ ] flour\n- [ ] eggs\n- [ ] buttermilk");
    assert.equal(read.metadata.folder, "Recipes");

    const found = parse(await client.callTool({ name: "search", arguments: { query: "buttermilk eggs" } }));
    assert.equal(found.results[0].url, `http://notes.test/#/note/${made.created.id}`);
    assert.equal(found.results[0].folder, "Recipes");

    await client.callTool({ name: "delete_note", arguments: { id: made.created.id } });
    assert.equal(parse(await client.callTool({ name: "search", arguments: { query: "buttermilk" } })).results.length, 0);

    // Changes made by the assistant sync to the user's devices.
    assert.ok((await pull(session)).notes.find((n: Note) => n.id === made.created.id).trashedAt);
    await client.close();
  });

  test("notes an assistant writes are credited to it until the user edits the text", async () => {
    const session = await signup("olive");
    const key = (await json(await post("/api/connector-key", {}, session))).key;
    const client = await mcpClient(`${base}/mcp/${key}`, { "User-Agent": "openai-mcp/1.0.0" });
    const made = parse(await client.callTool({ name: "create_note", arguments: { title: "Ideas", content: "- one" } }));
    const fromServer = async () => (await pull(session)).notes.find((n: Note) => n.id === made.created.id) as Note;
    assert.equal((await fromServer()).editedBy, "chatgpt");

    // A device from before this change pins it, leaving editedBy out: the credit stays.
    const synced = await fromServer();
    const { editedBy: _, ...old } = synced;
    await push(session, [{ ...old, pinned: true, updatedAt: synced.updatedAt + 1, baseUpdatedAt: synced.updatedAt }]);
    assert.equal((await fromServer()).editedBy, "chatgpt");

    // The user edits the text on a device: the note is theirs again.
    const pinned = await fromServer();
    await push(session, [{ ...pinned, body: "<h1>Ideas</h1><p>mine now</p>", editedBy: null, updatedAt: pinned.updatedAt + 1, baseUpdatedAt: pinned.updatedAt }]);
    assert.equal((await fromServer()).editedBy, null);

    // An assistant appending marks it again; a pin from an assistant doesn't.
    const viaClaude = await mcpClient(`${base}/mcp/${key}`, { "User-Agent": "Claude-User" });
    await viaClaude.callTool({ name: "update_note", arguments: { id: made.created.id, pinned: false } });
    assert.equal((await fromServer()).editedBy, null);
    await viaClaude.callTool({ name: "update_note", arguments: { id: made.created.id, content: "- two" } });
    assert.equal((await fromServer()).editedBy, "claude");
    await client.close();
    await viaClaude.close();
  });

  test("the default folder is called Unfiled, and the old name still works", async () => {
    const session = await signup("pat");
    const key = (await json(await post("/api/connector-key", {}, session))).key;
    const client = await mcpClient(`${base}/mcp/${key}`);
    assert.deepEqual(parse(await client.callTool({ name: "list_folders", arguments: {} }))[0], { id: null, name: "Unfiled" });
    for (const folder of ["Unfiled", "Notes"]) {
      const made = parse(await client.callTool({ name: "create_note", arguments: { title: "Loose", folder } }));
      assert.equal(made.created.folder, "Unfiled");
    }
    await client.close();
  });

  test("each key only reaches its own account, and replacing a key revokes the old one", async () => {
    const a = await signup("judy");
    const b = await signup("mallory");
    await push(a, [note({ body: "<h1>Judy's plans</h1>" })]);
    const keyB = (await json(await post("/api/connector-key", {}, b))).key;
    const asB = await mcpClient(`${base}/mcp/${keyB}`);
    assert.equal(parse(await asB.callTool({ name: "search", arguments: { query: "plans" } })).results.length, 0);
    await asB.close();

    const oldKey = (await json(await post("/api/connector-key", {}, a))).key;
    const newKey = (await json(await post("/api/connector-key", {}, a))).key;
    await assert.rejects(mcpClient(`${base}/mcp/${oldKey}`));
    const asA = await mcpClient(`${base}/mcp/${newKey}`);
    assert.equal(parse(await asA.callTool({ name: "search", arguments: { query: "plans" } })).results.length, 1);
    await asA.close();

    assert.equal((await fetch(`${base}/api/connector-key`, { method: "DELETE", headers: { Authorization: `Bearer ${a}` } })).status, 204);
    await assert.rejects(mcpClient(`${base}/mcp/${newKey}`));
  });

  test("the old shared token still works, as the first account, even with / in it", async () => {
    const s = await startServer();
    const t = (
      await (
        await fetch(`${s.base}/api/auth/signup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "first", password: "longenough" }),
        })
      ).json() as any
    ).token;
    await fetch(`${s.base}/api/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
      body: JSON.stringify({ folders: [], notes: [note({ body: "<h1>Mine</h1>" })] }),
    });
    for (const url of [`${s.base}/mcp/${encodeURIComponent(LEGACY)}`, `${s.base}/mcp/${LEGACY}`]) {
      const client = await mcpClient(url);
      assert.equal(parse(await client.callTool({ name: "search", arguments: { query: "mine" } })).results.length, 1);
      await client.close();
    }
    await assert.rejects(mcpClient(`${s.base}/mcp/wrong-token`));
    s.server.close();
  });

  test("every MCP request is logged, rejected ones too, and the key never is", async () => {
    const lines: string[] = [];
    const s = await startServer({ mcpLog: (l) => lines.push(l) });
    const t = (
      await (
        await fetch(`${s.base}/api/auth/signup`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "logme", password: "longenough" }),
        })
      ).json() as any
    ).token;
    const { key } = (await (
      await fetch(`${s.base}/api/connector-key`, { method: "POST", headers: { Authorization: `Bearer ${t}` } })
    ).json()) as any;

    const client = await mcpClient(`${s.base}/mcp/${key}`);
    await client.callTool({ name: "search", arguments: { query: "anything" } });
    await client.close();
    await assert.rejects(mcpClient(`${s.base}/mcp/wrong-token`));
    s.server.close();

    assert.ok(lines.some((l) => /^mcp 200 initialize \d+ms assistant via url/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /^mcp 200 tools\/call search \d+ms/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /^mcp 401 initialize .*\(no or unknown key\)/.test(l)), lines.join("\n"));
    assert.ok(lines.every((l) => !l.includes(key) && !l.includes("wrong-token")));
  });
});

describe("deleting an account", () => {
  const del = (token: string, body: unknown) =>
    fetch(`${base}/api/me`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });

  test("needs the password, then removes the account and everything in it", async () => {
    const t = await signup("leaving");
    const other = await signup("staying");
    const kept = note({ body: "<h1>Staying's note</h1>" });
    await push(other, [kept]);
    const mine = note({ body: "<h1>Leaving's note</h1>" });
    await push(t, [mine]);
    const key = (await json(await post("/api/connector-key", {}, t))).key;
    const t2 = (await json(await post("/api/auth/login", { username: "leaving", password: "correct horse battery" }))).token;

    const wrong = await del(t, { password: "not my password" });
    assert.equal(wrong.status, 403, "wrong password is refused, and isn't a 401 the app would read as signed out");
    assert.equal((await del(t, {})).status, 403);
    assert.equal((await get("/api/me", t)).status, 200, "nothing deleted yet");

    assert.equal((await del(t, { password: "correct horse battery" })).status, 204);
    assert.equal((await get("/api/me", t)).status, 401, "this session ended");
    assert.equal((await get("/api/me", t2)).status, 401, "sessions on other devices ended");
    await assert.rejects(mcpClient(`${base}/mcp/${key}`), "connector link stopped working");
    const login = await post("/api/auth/login", { username: "leaving", password: "correct horse battery" });
    assert.equal(login.status, 401, "can't sign in any more");

    assert.deepEqual(
      (await pull(other)).notes.map((n: Note) => n.id),
      [kept.id],
      "other accounts are untouched",
    );

    // The username is free again, and the new account starts empty.
    const fresh = await signup("leaving");
    assert.equal((await pull(fresh)).notes.length, 0);
    // The deleted note's id is free too: nothing of the old account comes back.
    await push(fresh, [note({ id: mine.id, body: "<p>new</p>", updatedAt: 5 })]);
    assert.equal((await pull(fresh)).notes[0].body, "<p>new</p>");
  });

  test("deleting the first account retires the old shared token for good", async () => {
    const s = await startServer();
    const call = (path: string, method: string, body: unknown, token?: string) =>
      fetch(`${s.base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      });
    const signupHere = async (username: string) =>
      ((await (await call("/api/auth/signup", "POST", { username, password: "longenough" })).json()) as any).token as string;

    const first = await signupHere("owner");
    const second = await signupHere("second");
    await call("/api/sync", "POST", { folders: [], notes: [note({ body: "<h1>Second's secret</h1>" })] }, second);
    (await mcpClient(`${s.base}/mcp/${LEGACY}`)).close(); // works while the owner exists

    assert.equal((await call("/api/me", "DELETE", { password: "longenough" }, first)).status, 204);
    // "second" is now the oldest account; the old token must not reach it.
    await assert.rejects(mcpClient(`${s.base}/mcp/${LEGACY}`));
    s.server.close();
  });
});

// ---------------------------------------------------------------------------------------

describe("Sign in with Apple", () => {
  const BUNDLE = "com.meggerling.notes";
  // Stand-in for appleid.apple.com: its own RSA key signs identity tokens, and it records
  // code exchanges and revocations (checking our ES256 client secret on each).
  const appleKey = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const ourKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const exchanged: string[] = [];
  const revoked: string[] = [];
  let mock: Server;
  let s: { server: Server; base: string };

  const checkClientSecret = (form: URLSearchParams) => {
    const [h, b, sig] = (form.get("client_secret") ?? "").split(".");
    const ok = cryptoVerify("SHA256", Buffer.from(`${h}.${b}`), { key: ourKey.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(sig ?? "", "base64url"));
    const claims = JSON.parse(Buffer.from(b, "base64url").toString());
    const header = JSON.parse(Buffer.from(h, "base64url").toString());
    return ok && header.kid === "KEY123" && claims.iss === "TEAM123" && claims.sub === form.get("client_id") && claims.aud === APPLE_ISSUER;
  };

  before(async () => {
    mock = createHttpServer(async (req, res) => {
      let raw = "";
      for await (const c of req) raw += c;
      const form = new URLSearchParams(raw);
      res.setHeader("Content-Type", "application/json");
      if (req.url === "/auth/keys") {
        return res.end(JSON.stringify({ keys: [{ ...appleKey.publicKey.export({ format: "jwk" }), kid: "AK1", alg: "RS256", use: "sig" }] }));
      }
      if (!checkClientSecret(form)) return (res.statusCode = 400), res.end(JSON.stringify({ error: "invalid_client" }));
      if (req.url === "/auth/token") {
        exchanged.push(form.get("code")!);
        return res.end(JSON.stringify({ refresh_token: `rt-${form.get("code")}`, access_token: "at", id_token: "x" }));
      }
      if (req.url === "/auth/revoke") {
        revoked.push(form.get("token")!);
        return res.end();
      }
      res.statusCode = 404;
      res.end();
    }).listen(0);
    await new Promise((r) => mock.once("listening", r));
    const apple = new AppleAuth({
      clientIds: [BUNDLE],
      teamId: "TEAM123",
      keyId: "KEY123",
      privateKey: ourKey.privateKey.export({ format: "pem", type: "pkcs8" }) as string,
      baseUrl: `http://127.0.0.1:${(mock.address() as AddressInfo).port}`,
    });
    s = await startServer({ apple });
  });
  after(() => {
    s.server.closeAllConnections(), s.server.close();
    mock.closeAllConnections(), mock.close();
  });

  const idToken = (claims: Record<string, unknown>, opts: { kid?: string; key?: KeyObject } = {}) => {
    const now = Math.floor(Date.now() / 1000);
    const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: opts.kid ?? "AK1" })).toString("base64url");
    const body = Buffer.from(
      JSON.stringify({ iss: APPLE_ISSUER, aud: BUNDLE, iat: now, exp: now + 600, ...claims }),
    ).toString("base64url");
    const sig = cryptoSign("RSA-SHA256", Buffer.from(`${head}.${body}`), opts.key ?? appleKey.privateKey).toString("base64url");
    return `${head}.${body}.${sig}`;
  };
  /** What the app sends: a token whose nonce is the hash of the raw nonce it keeps. */
  const appleProof = (sub: string, over: Record<string, unknown> = {}, code = `code-${crypto.randomUUID()}`) => {
    const nonce = crypto.randomUUID();
    return { identityToken: idToken({ sub, nonce: hashNonce(nonce), ...over }), nonce, authorizationCode: code };
  };
  const call = (path: string, method: string, body: unknown, token?: string) =>
    fetch(`${s.base}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });

  test("the server says it's available", async () => {
    assert.equal((await json(await call("/api/auth/config", "GET", undefined))).apple, true);
    assert.equal((await json(await get("/api/auth/config"))).apple, false, "off unless configured");
    assert.equal((await post("/api/auth/apple", appleProof("x"))).status, 404);
  });

  test("a new Apple ID creates an account; signing in again reaches the same one", async () => {
    const proof = appleProof("001234.apple.sub", { email: "abc@privaterelay.appleid.com" });
    const first = await call("/api/auth/apple", "POST", { ...proof, givenName: "Zoë" });
    assert.equal(first.status, 201);
    const made = await json(first);
    assert.equal(made.user.username, "zoe", "username from the shared first name");
    assert.ok(exchanged.includes(proof.authorizationCode), "code redeemed for a refresh token");

    const me = await json(await call("/api/me", "GET", undefined, made.token));
    assert.deepEqual(me.auth, { password: false, apple: true });
    await call("/api/sync", "POST", { folders: [], notes: [note({ body: "<h1>Apple note</h1>" })] }, made.token);

    // Later sign-ins: Apple sends no name, maybe a different relay email. Same account by `sub`.
    const again = await call("/api/auth/apple", "POST", appleProof("001234.apple.sub", { email: "other@example.com" }));
    assert.equal(again.status, 200);
    const back = await json(again);
    assert.equal(back.user.id, made.user.id);
    assert.equal((await json(await call("/api/sync?since=0", "GET", undefined, back.token))).notes.length, 1);

    // A second person with the same first name gets a suffixed username.
    const other = await json(await call("/api/auth/apple", "POST", { ...appleProof("009999.apple.sub"), givenName: "Zoe" }));
    assert.match(other.user.username, /^zoe-\d{4}$/);
    assert.notEqual(other.user.id, made.user.id);
  });

  test("an Apple account can't be signed into with a password", async () => {
    const made = await json(await call("/api/auth/apple", "POST", { ...appleProof("no.password.sub"), givenName: "Pat" }));
    for (const password of ["", "anything", "x".repeat(10)]) {
      const r = await call("/api/auth/login", "POST", { username: made.user.username, password });
      assert.ok(r.status === 400 || r.status === 401);
    }
    const change = await call("/api/auth/password", "POST", { currentPassword: "", newPassword: "longenough" }, made.token);
    assert.equal(change.status, 401);
  });

  test("bad tokens are refused", async () => {
    const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const nonce = "raw-nonce";
    const good = { sub: "bad.token.sub", nonce: hashNonce(nonce) };
    const cases: [string, string, string][] = [
      ["wrong audience", idToken({ ...good, aud: "com.someone.else" }), nonce],
      ["expired", idToken({ ...good, exp: Math.floor(Date.now() / 1000) - 3600 }), nonce],
      ["wrong issuer", idToken({ ...good, iss: "https://evil.example" }), nonce],
      ["signed by someone else", idToken(good, { key: otherKey }), nonce],
      ["unknown key id", idToken(good, { kid: "nope" }), nonce],
      ["nonce doesn't match", idToken(good), "some-other-nonce"],
      ["no nonce", idToken({ sub: "bad.token.sub" }), nonce],
      ["garbage", "not.a.jwt", nonce],
    ];
    for (const [why, identityToken, n] of cases) {
      const r = await call("/api/auth/apple", "POST", { identityToken, nonce: n, authorizationCode: "c" });
      assert.equal(r.status, 401, why);
    }
    assert.equal((await call("/api/auth/apple", "POST", {})).status, 401, "missing everything");
  });

  test("respects ALLOW_SIGNUPS: existing Apple accounts can sign in, new ones can't be made", async () => {
    const closed = await startServer({ apple: new AppleAuth({ clientIds: [BUNDLE], baseUrl: `http://127.0.0.1:${(mock.address() as AddressInfo).port}` }), allowSignups: false });
    const at = (body: unknown) =>
      fetch(`${closed.base}/api/auth/apple`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await at(appleProof("owner.sub"))).status, 201, "the first account can always be made");
    assert.equal((await at(appleProof("stranger.sub"))).status, 403);
    assert.equal((await at(appleProof("owner.sub"))).status, 200);
    closed.server.closeAllConnections(), closed.server.close();
  });

  test("deleting an Apple account needs a fresh Apple sign-in, then revokes access at Apple", async () => {
    const proof = appleProof("deleting.sub");
    const made = await json(await call("/api/auth/apple", "POST", proof));
    const del = (body: unknown) => call("/api/me", "DELETE", body, made.token);

    const noProof = await del({});
    assert.equal(noProof.status, 403);
    assert.match((await json(noProof)).error, /Apple/);
    assert.equal((await del({ password: "" })).status, 403);
    assert.equal((await del({ apple: appleProof("someone.else.sub") })).status, 403, "a different Apple ID");
    assert.equal((await del({ apple: appleProof("deleting.sub", { aud: "com.other" }) })).status, 403, "a bad token");
    assert.equal((await call("/api/me", "GET", undefined, made.token)).status, 200, "nothing deleted yet");
    assert.equal(revoked.length, 0);

    assert.equal((await del({ apple: appleProof("deleting.sub") })).status, 204);
    assert.deepEqual(revoked, [`rt-${proof.authorizationCode}`], "the stored refresh token is revoked");
    assert.equal((await call("/api/me", "GET", undefined, made.token)).status, 401);

    // Signing in with that Apple ID again starts a new, empty account.
    const fresh = await json(await call("/api/auth/apple", "POST", appleProof("deleting.sub")));
    assert.notEqual(fresh.user.id, made.user.id);
    assert.equal((await json(await call("/api/sync?since=0", "GET", undefined, fresh.token))).notes.length, 0);
  });

  test("without a stored refresh token, deletion redeems the confirming sign-in's code to revoke", async () => {
    // A server without the key can't redeem codes at sign-up...
    const db = new NotesDB(":memory:");
    const baseUrl = `http://127.0.0.1:${(mock.address() as AddressInfo).port}`;
    const keyless = await startServer({ db, apple: new AppleAuth({ clientIds: [BUNDLE], baseUrl }) } as Partial<AppOptions>);
    const made = (await (
      await fetch(`${keyless.base}/api/auth/apple`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(appleProof("late.key.sub")) })
    ).json()) as any;
    keyless.server.closeAllConnections(), keyless.server.close();
    assert.equal(db.appleLink({ sub: "late.key.sub" })?.refreshToken, null);

    // ...then the key is added, and the account is deleted.
    const keyed = await startServer({
      db,
      apple: new AppleAuth({ clientIds: [BUNDLE], baseUrl, teamId: "TEAM123", keyId: "KEY123", privateKey: ourKey.privateKey.export({ format: "pem", type: "pkcs8" }) as string }),
    } as Partial<AppOptions>);
    const confirm = appleProof("late.key.sub", {}, "confirm-code");
    const r = await fetch(`${keyed.base}/api/me`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.token}` },
      body: JSON.stringify({ apple: confirm }),
    });
    assert.equal(r.status, 204);
    assert.ok(revoked.includes("rt-confirm-code"));
    assert.equal(db.appleLink({ sub: "late.key.sub" }), undefined);
    keyed.server.closeAllConnections(), keyed.server.close();
  });
});

// ---------------------------------------------------------------------------------------

describe("email and password reset", () => {
  const sent: { to: string; subject: string; text: string }[] = [];
  let srv: Server;
  let url: string;
  before(async () => {
    ({ server: srv, base: url } = await startServer({ mailer: { send: async (m) => void sent.push(m) } }));
  });
  after(() => srv.close());

  const p = (path: string, body: unknown, token?: string) =>
    fetch(`${url}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  const me = (token: string) => fetch(`${url}/api/me`, { headers: { Authorization: `Bearer ${token}` } }).then(json);
  const lastCode = async (to: string) => {
    await new Promise((r) => setTimeout(r, 10)); // mail goes out in the background
    const m = [...sent].reverse().find((x) => x.to === to);
    return m?.text.match(/\b\d{6}\b/)?.[0];
  };
  const PW = "correct horse battery";
  const make = async (username: string, email?: string) => {
    const r = await p("/api/auth/signup", { username, password: PW, email });
    assert.equal(r.status, 201);
    return (await json(r)).token as string;
  };

  test("config says email is on", async () => {
    assert.equal((await json(await fetch(`${url}/api/auth/config`))).email, true);
    assert.equal((await json(await get("/api/auth/config"))).email, false, "off without a mailer");
  });

  test("an existing account adds an email, verifies it, then signs in with it", async () => {
    const t = await make("olduser");
    assert.equal((await me(t)).user.email, null);

    assert.equal((await p("/api/me/email", { email: "old@example.com", password: "wrong" }, t)).status, 403);
    const add = await p("/api/me/email", { email: " Old@Example.com ", password: PW }, t);
    assert.equal(add.status, 200);
    assert.deepEqual([(await json(add)).user.email, (await me(t)).user.emailVerified], ["old@example.com", false]);

    assert.equal((await p("/api/me/email/verify", { code: "000000" }, t)).status, 400);
    const code = await lastCode("old@example.com");
    const ok = await p("/api/me/email/verify", { code }, t);
    assert.equal(ok.status, 200);
    assert.equal((await json(ok)).user.emailVerified, true);

    const login = await p("/api/auth/login", { username: "OLD@example.com", password: PW });
    assert.equal(login.status, 200);
    assert.equal((await json(login)).user.username, "olduser");
  });

  test("forgot password: code by email, new password, every device signed out", async () => {
    const t = await make("forgetful", "forget@example.com");
    await p("/api/me/email/verify", { code: await lastCode("forget@example.com") }, t);

    assert.equal((await p("/api/auth/forgot", { email: "forget@example.com" })).status, 200);
    const code = await lastCode("forget@example.com");
    assert.match(sent.at(-1)!.subject, /reset/);

    const bad = await p("/api/auth/reset", { email: "forget@example.com", code: "999999", password: "brand new pass" });
    assert.equal(bad.status, 400);
    const r = await p("/api/auth/reset", { email: "forget@example.com", code, password: "brand new pass" });
    assert.equal(r.status, 200);
    const fresh = (await json(r)).token;
    assert.equal((await fetch(`${url}/api/me`, { headers: { Authorization: `Bearer ${t}` } })).status, 401, "old session ended");
    assert.equal((await me(fresh)).user.username, "forgetful");
    assert.equal((await p("/api/auth/reset", { email: "forget@example.com", code, password: "again again" })).status, 400, "code is single-use");
    assert.equal((await p("/api/auth/login", { username: "forgetful", password: "brand new pass" })).status, 200);
  });

  test("unknown or unverified addresses get the same answer and no email", async () => {
    await make("unverified", "unv@example.com");
    const before = sent.length;
    assert.equal((await p("/api/auth/forgot", { email: "nobody@example.com" })).status, 200);
    assert.equal((await p("/api/auth/forgot", { email: "unv@example.com" })).status, 200);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(sent.length, before);
  });

  test("too many wrong codes use the code up", async () => {
    const t = await make("guesser", "guess@example.com");
    const code = await lastCode("guess@example.com");
    const wrong = code === "123456" ? "654321" : "123456";
    for (let i = 0; i < 5; i++) await p("/api/me/email/verify", { code: wrong }, t);
    const r = await p("/api/me/email/verify", { code }, t);
    assert.equal(r.status, 400);
    assert.match((await json(r)).error, /expired/);
  });

  test("a verified email belongs to one account; verifying removes others' unverified claims", async () => {
    const a = await make("claimer1", "shared@example.com");
    const b = await make("claimer2", "shared@example.com");
    await p("/api/me/email/verify", { code: await lastCode("shared@example.com") }, b);
    assert.equal((await me(b)).user.emailVerified, true);
    assert.equal((await me(a)).user.email, null);
    assert.equal((await p("/api/me/email", { email: "shared@example.com", password: PW }, a)).status, 409);
    assert.equal((await p("/api/auth/signup", { username: "claimer3", password: PW, email: "shared@example.com" })).status, 409);
  });

  test("changing a verified email warns the old address", async () => {
    const t = await make("mover", "first@example.com");
    await p("/api/me/email/verify", { code: await lastCode("first@example.com") }, t);
    await p("/api/me/email", { email: "second@example.com", password: PW }, t);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(sent.some((m) => m.to === "first@example.com" && /changing/.test(m.subject)));
    assert.equal((await me(t)).user.emailVerified, false);
  });
});
