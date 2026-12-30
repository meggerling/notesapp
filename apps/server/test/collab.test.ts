// Live editing end to end (phase B): real Hocuspocus clients on the server's own port, and the
// HTTP sync path merging into the same Yjs document.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import type { Note, SharedNote } from "@quill/shared";
import { SCHEMA_VERSION } from "@quill/editor-schema";
import { NotesDB } from "../src/db.ts";
import { createApp } from "../src/app.ts";
import { COLLAB_PATH, createCollab, type Collab } from "../src/collab.ts";
import { FIELD, applyHtml, yDocToHtml } from "../src/ydoc.ts";

let server: Server;
let collab: Collab;
let db: NotesDB;
let base = "";
let wsUrl = "";

before(async () => {
  db = new NotesDB(":memory:");
  server = createApp({ db, publicUrl: "http://notes.test", rateLimits: { perIp: 10_000, perUsername: 10 }, editSharing: true }).listen(0);
  await new Promise((r) => server.once("listening", r));
  collab = createCollab({ db, sessionTtlMs: 86_400_000, debounce: 30, maxDebounce: 100, sessionCheck: 50 });
  collab.attach(server);
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  wsUrl = `ws://127.0.0.1:${port}${COLLAB_PATH}`;
});
after(async () => {
  await collab.close();
  server.closeAllConnections();
  server.close();
});

const call = async (method: string, path: string, body?: unknown, token?: string) => {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
};
const person = async (username: string) => {
  const r = await call("POST", "/api/auth/signup", { username, password: "correct horse battery" });
  assert.equal(r.status, 201);
  return { id: r.body.user.id as string, token: r.body.token as string };
};
const pull = async (p: { token: string }, id: string) =>
  ((await call("GET", "/api/v2/sync?since=0", undefined, p.token)).body.notes as SharedNote[]).find((n) => n.id === id)!;
const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) assert.fail(`timed out waiting for: ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
};

/** A live editor's connection: a Yjs document kept in step with the server's. */
async function connect(noteId: string, token: string, url = wsUrl) {
  const doc = new Y.Doc();
  let failed = "";
  const provider = new HocuspocusProvider({
    url,
    name: noteId,
    document: doc,
    token,
    onAuthenticationFailed: ({ reason }) => void (failed = reason || "denied"),
  });
  await until("connected", () => provider.isSynced || !!failed);
  const close = () => {
    provider.destroy();
    provider.configuration.websocketProvider.destroy(); // the socket it made for itself
  };
  return { doc, provider, failed, html: () => yDocToHtml(doc), close };
}

const GROCERIES = `<h1>Groceries</h1><ul data-type="taskList">${["milk", "bread"].map((t) => `<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>${t}</p></div></li>`).join("")}</ul>`;

async function newNote(owner: { token: string }, body = GROCERIES) {
  const n: Note = { id: crypto.randomUUID(), folderId: null, body, pinned: false, createdAt: 1000, updatedAt: 1000, trashedAt: null, deleted: false };
  await call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, baseUpdatedAt: null }] }, owner.token);
  return n;
}

/** Appends text at the end of the first paragraph-like text node containing `needle`, as typing does. */
function typeAfter(doc: Y.Doc, needle: string, text: string) {
  const walk = (el: Y.XmlFragment | Y.XmlElement): boolean => {
    for (const c of el.toArray()) {
      if (c instanceof Y.XmlText) {
        const s = c.toString();
        if (s.includes(needle)) {
          c.insert(s.indexOf(needle) + needle.length, text);
          return true;
        }
      } else if (walk(c as Y.XmlElement)) return true;
    }
    return false;
  };
  assert.ok(walk(doc.getXmlFragment(FIELD)), `${needle} not found`);
}

describe("live editing", () => {
  test("two people edit at once: each sees the other's typing, and the note's HTML follows for sync", async () => {
    const ann = await person("ann.live");
    const ben = await person("ben.live");
    const n = await newNote(ann);
    await call("POST", `/api/notes/${n.id}/sharing`, { to: "ben.live", role: "editor" }, ann.token);

    const a = await connect(n.id, ann.token);
    const b = await connect(n.id, ben.token);
    assert.equal(a.html(), b.html());
    assert.match(a.html(), /milk.*bread/);

    typeAfter(a.doc, "milk", " (oat)");
    typeAfter(b.doc, "bread", " x2");
    await until("both edits on both sides", () => a.html().includes("x2") && b.html().includes("(oat)"));
    assert.equal(a.html(), b.html());

    // Stored after the debounce: the HTML everyone else reads (list, search, AI tools, older apps).
    await until("stored", async () => (await pull(ann, n.id)).body.includes("bread x2"));
    const synced = await pull(ben, n.id);
    assert.match(synced.body, /milk \(oat\).*bread x2/);
    assert.ok(synced.updatedAt > 1000);
    a.close();
    b.close();
  });

  test("an edit pushed over HTTP (an older app, an AI tool) merges into the live document", async () => {
    const cy = await person("cy.live");
    const n = await newNote(cy);
    const live = await connect(n.id, cy.token);
    typeAfter(live.doc, "milk", " (oat)"); // typing live, not stored yet
    const before = await pull(cy, n.id);

    // Another device of Cy's, without live editing, adds an item to the version it has.
    const pushed = before.body.replace("</ul>", `<li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>eggs</p></div></li></ul>`);
    const r = await call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, body: pushed, updatedAt: Date.now(), baseUpdatedAt: before.updatedAt }] }, cy.token);
    assert.equal(r.body.rejected.notes.length, 0);

    await until("the pushed item reaches the live editor", () => live.html().includes("eggs"));
    assert.match(live.html(), /milk \(oat\).*bread.*eggs/, "the live typing survived too");
    await until("stored with both", async () => /milk \(oat\).*eggs/.test((await pull(cy, n.id)).body));
    live.close();
  });

  test("a note opened live once keeps its Yjs document: later HTTP edits go into it while nobody has it open", async () => {
    const di = await person("di.live");
    const n = await newNote(di);
    const first = await connect(n.id, di.token);
    first.close();
    await until("unloaded", () => !collab.hocuspocus.documents.has(n.id));
    assert.ok(db.noteYdoc(n.id)!.ydoc, "converted and stored once");

    const before = await pull(di, n.id);
    const pushed = before.body.replace("bread", "rye bread");
    await call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, body: pushed, updatedAt: Date.now(), baseUpdatedAt: before.updatedAt }] }, di.token);
    const again = await connect(n.id, di.token);
    assert.match(again.html(), /rye bread/);
    again.close();
  });

  test("viewers get live changes but can't change the note; strangers and bad tokens can't connect", async () => {
    const ed = await person("ed.live");
    const fi = await person("fi.live");
    const gus = await person("gus.live");
    const n = await newNote(ed);
    await call("POST", `/api/notes/${n.id}/sharing`, { to: "fi.live" }, ed.token);

    const owner = await connect(n.id, ed.token);
    const viewer = await connect(n.id, fi.token);
    assert.equal(viewer.failed, "");
    typeAfter(viewer.doc, "milk", " HACKED");
    typeAfter(owner.doc, "bread", " (owner)");
    await until("the owner's edit reaches the viewer", () => viewer.html().includes("(owner)"));
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(!owner.html().includes("HACKED"), "the viewer's edit never reached anyone");
    await until("stored", async () => (await pull(ed, n.id)).body.includes("(owner)"));
    assert.ok(!(await pull(ed, n.id)).body.includes("HACKED"));

    const stranger = await connect(n.id, gus.token);
    assert.notEqual(stranger.failed, "");
    const forged = await connect(n.id, "qs_not-a-real-session");
    assert.notEqual(forged.failed, "");
    for (const c of [owner, viewer, stranger, forged]) c.close();
  });

  test("access taken away while connected applies at once: a removed editor's or new viewer's edits are dropped", async () => {
    const ivy = await person("ivy.live");
    const jo = await person("jo.live");
    const n = await newNote(ivy);
    const shareAs = (role: string) => call("POST", `/api/notes/${n.id}/sharing`, { to: "jo.live", role }, ivy.token);
    await shareAs("editor");
    const owner = await connect(n.id, ivy.token);
    const jos = await connect(n.id, jo.token);
    typeAfter(jos.doc, "milk", " (jo)");
    await until("jo's edit while an editor", () => owner.html().includes("(jo)"));

    // Ivy makes Jo a viewer: Jo's open connection closes and comes back read-only.
    await call("DELETE", `/api/notes/${n.id}/members/${jo.id}`, undefined, ivy.token);
    await shareAs("viewer");
    typeAfter(jos.doc, "bread", " STALE");
    await until("reconnected read-only", () => jos.provider.authorizedScope === "readonly");
    typeAfter(jos.doc, "milk", " AGAIN");
    typeAfter(owner.doc, "bread", " (ivy)");
    await until("the owner's edit reaches Jo", () => jos.html().includes("(ivy)"));
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(!/STALE|AGAIN/.test(owner.html()), owner.html());
    await until("stored", async () => (await pull(ivy, n.id)).body.includes("(ivy)"));
    assert.ok(!/STALE|AGAIN/.test((await pull(ivy, n.id)).body));
    owner.close();
    jos.close();
  });

  test("the role menu and the edit link: someone who joins with the link edits live; made a viewer while open, their edits stop", async () => {
    const kay = await person("kay.live");
    const lou = await person("lou.live");
    const n = await newNote(kay);
    const token = (await call("POST", `/api/notes/${n.id}/edit-link`, {}, kay.token)).body.editLink.url.split("/join/")[1];
    assert.equal((await call("POST", `/api/links/${token}/join`, {}, lou.token)).status, 200);

    const owner = await connect(n.id, kay.token);
    const lous = await connect(n.id, lou.token);
    assert.equal(lous.provider.authorizedScope, "read-write");
    typeAfter(lous.doc, "milk", " (lou)");
    await until("lou's edit", () => owner.html().includes("(lou)"));

    // The owner's role menu: Lou's connection closes and comes back read-only.
    assert.equal((await call("PATCH", `/api/notes/${n.id}/members/${lou.id}`, { role: "viewer" }, kay.token)).status, 200);
    typeAfter(lous.doc, "bread", " STALE");
    await until("reconnected read-only", () => lous.provider.authorizedScope === "readonly");
    typeAfter(owner.doc, "bread", " (kay)");
    await until("the owner's edit reaches Lou", () => lous.html().includes("(kay)"));
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(!owner.html().includes("STALE"), owner.html());

    // And back: editing again.
    await call("PATCH", `/api/notes/${n.id}/members/${lou.id}`, { role: "editor" }, kay.token);
    // A viewer's editor sends nothing: the server closes the connection itself when the role changes.
    await until("reconnected read-write", () => lous.provider.authorizedScope === "read-write");
    typeAfter(lous.doc, "kay)", " (lou again)");
    await until("lou's edit again", () => owner.html().includes("(lou again)"));
    owner.close();
    lous.close();
  });

  test("signing out ends that session's live connections, even for someone only reading; others stay", async () => {
    const mo = await person("mo.live");
    const n = await newNote(mo);
    const second = (await call("POST", "/api/auth/login", { username: "mo.live", password: "correct horse battery" })).body.token as string;
    const here = await connect(n.id, mo.token);
    const there = await connect(n.id, second);
    let denied = "";
    there.provider.on("authenticationFailed", ({ reason }: { reason: string }) => void (denied = reason));
    assert.ok((await call("POST", "/api/auth/logout", {}, second)).status < 300);
    await until("the signed-out connection is refused", () => denied === "signed_out");
    typeAfter(there.doc, "milk", " GHOST");
    typeAfter(here.doc, "bread", " (mo)");
    await until("stored", async () => (await pull(mo, n.id)).body.includes("(mo)"));
    assert.ok(!here.html().includes("GHOST"));
    assert.ok(!there.html().includes("(mo)"), "nothing more reaches the signed-out device");
    here.close();
    there.close();
  });

  test("deleting the note, or its owner's account, while others have it open: they're cut off and no text is left behind", async () => {
    for (const how of ["note", "account"]) {
      const owner = await person(`own.${how}`);
      const guest = await person(`guest.${how}`);
      const n = await newNote(owner);
      await call("POST", `/api/notes/${n.id}/sharing`, { to: `guest.${how}`, role: "editor" }, owner.token);
      const g = await connect(n.id, guest.token);
      typeAfter(g.doc, "milk", " (guest)");
      await until("stored", async () => (await pull(owner, n.id)).body.includes("(guest)"));
      let denied = "";
      g.provider.on("authenticationFailed", ({ reason }: { reason: string }) => void (denied = reason));
      if (how === "account") db.deleteUser(owner.id);
      else {
        const now = await pull(owner, n.id);
        await call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, body: "", deleted: true, updatedAt: Date.now(), baseUpdatedAt: now.updatedAt }] }, owner.token);
      }
      await until(`${how}: the guest is refused`, () => denied === "not_found");
      typeAfter(g.doc, "bread", " LATE");
      g.close();
      await until("unloaded", () => !collab.hocuspocus.documents.has(n.id));
      const left = (db as any).db.prepare("SELECT body, ydoc, deleted FROM notes WHERE id = ?").get(n.id);
      assert.deepEqual({ ...left }, { body: "", ydoc: null, deleted: 1 }, how);
      assert.equal((db as any).db.prepare("SELECT count(*) AS c FROM note_versions WHERE note_id = ?").get(n.id).c, 0);
      assert.equal((await pull(guest, n.id)).deleted, true);
    }
  });

  test("an app on sync v1 beside a live editor: its edit merges, and it gets the live one", async () => {
    const ned = await person("ned.live");
    const n = await newNote(ned);
    const live = await connect(n.id, ned.token);
    typeAfter(live.doc, "milk", " (live)");
    await until("stored", async () => (await pull(ned, n.id)).body.includes("(live)"));
    const old = (await call("GET", "/api/sync?since=0", undefined, ned.token)).body.notes.find((x: Note) => x.id === n.id) as Note;
    assert.match(old.body, /milk \(live\)/);
    await call("POST", "/api/sync", { folders: [], notes: [{ ...old, body: old.body.replace("bread", "bread (old app)"), updatedAt: Date.now() + 5 }] }, ned.token);
    await until("the old app's edit is in the live document", () => live.html().includes("(old app)"));
    assert.match(live.html(), /milk \(live\)/);
    live.close();
  });

  test("an app whose editor is too old or too new for this server can't connect", async () => {
    const ola = await person("ola.live");
    const n = await newNote(ola);
    for (const [schema, want] of [["0", "update_app"], [String(SCHEMA_VERSION + 1), "update_app"], ["x", "update_app"], [String(SCHEMA_VERSION), ""]]) {
      const c = await connect(n.id, ola.token, `${wsUrl}?schema=${schema}`);
      assert.equal(c.failed, want, `schema ${schema}`);
      c.close();
    }
  });

  test("the server converts a note once, however many people open it at the same moment", async () => {
    const hal = await person("hal.live");
    const n = await newNote(hal);
    const conns = await Promise.all([1, 2, 3].map(() => connect(n.id, hal.token)));
    for (const c of conns) assert.equal((c.html().match(/milk/g) ?? []).length, 1);
    for (const c of conns) c.close();
  });
});

test("applyHtml on its own: a new version becomes the smallest change", () => {
  const doc = new Y.Doc();
  applyHtml(doc, GROCERIES);
  const before = Y.encodeStateAsUpdate(doc).length;
  applyHtml(doc, GROCERIES.replace("bread", "breads"));
  const delta = Y.encodeStateAsUpdate(doc).length - before;
  assert.ok(delta < 60, `one letter added is a small update (${delta} bytes)`);
});
