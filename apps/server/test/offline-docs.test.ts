// Live notes offline (phase B): the web app's LiveDoc (apps/web/src/liveDoc.ts) with storage in
// memory, against the server's real /collab. A device keeps each live note's Yjs document, opens and
// edits it without a connection, and sends what it changed when the connection comes back.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import * as Y from "yjs";
import type { Note, SharedNote } from "@quill/shared";
import { NotesDB } from "../src/db.ts";
import { createApp } from "../src/app.ts";
import { COLLAB_PATH, createCollab, type Collab } from "../src/collab.ts";
import { FIELD, yDocToHtml } from "../src/ydoc.ts";
import { LiveDoc, type DocStore, type StoredDoc } from "../../web/src/liveDoc.ts";

let server: Server;
let collab: Collab;
let db: NotesDB;
let base = "";
let wsUrl = "";
/** Nothing listens here: a device with no connection. */
const OFFLINE = "ws://127.0.0.1:9/collab";

before(async () => {
  db = new NotesDB(":memory:");
  server = createApp({ db, publicUrl: "http://notes.test", rateLimits: { perIp: 10_000, perUsername: 10 }, editSharing: true }).listen(0);
  await new Promise((r) => server.once("listening", r));
  collab = createCollab({ db, sessionTtlMs: 86_400_000, debounce: 30, maxDebounce: 100 });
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

const item = (t: string, checked = false) =>
  `<li data-type="taskItem" data-checked="${checked}"><label><input type="checkbox"><span></span></label><div><p>${t}</p></div></li>`;
const GROCERIES = `<h1>Groceries</h1><ul data-type="taskList">${item("milk")}${item("bread")}</ul>`;

async function newNote(owner: { token: string }, body = GROCERIES) {
  const n: Note = { id: crypto.randomUUID(), folderId: null, body, pinned: false, createdAt: 1000, updatedAt: 1000, trashedAt: null, deleted: false };
  await call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, baseUpdatedAt: null }] }, owner.token);
  return n;
}

/** A device's storage (IndexedDB in the app). */
function device() {
  const rows = new Map<string, StoredDoc>();
  const store: DocStore = {
    load: async (id) => rows.get(id),
    save: async (d) => void rows.set(d.id, { ...d, state: d.state.slice() }),
  };
  return { rows, store };
}

const open = (dev: ReturnType<typeof device>, id: string, token: string, url = wsUrl) =>
  LiveDoc.open({ id, url, token, store: dev.store, saveDelay: 5 });

/** Appends text after `needle`, as typing does. */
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

/** Ticks the checklist item whose text starts with `text`. */
function check(doc: Y.Doc, text: string) {
  const find = (el: Y.XmlFragment | Y.XmlElement): Y.XmlElement | undefined => {
    for (const c of el.toArray()) {
      if (!(c instanceof Y.XmlElement)) continue;
      if (c.nodeName === "taskItem" && c.toString().replace(/<[^>]+>/g, "").startsWith(text)) return c;
      const f = find(c);
      if (f) return f;
    }
  };
  const li = find(doc.getXmlFragment(FIELD));
  assert.ok(li, `${text} not found`);
  li.setAttribute("checked", true as unknown as string);
}

const html = (ld: LiveDoc) => yDocToHtml(ld.doc);
const count = (s: string, needle: string) => s.split(needle).length - 1;

describe("live notes offline", () => {
  test("a note opened live once opens and edits on this device without a connection", async () => {
    const ann = await person("ann.offline");
    const n = await newNote(ann);
    const phone = device();

    // First open, online: the document comes from the server and is kept.
    const first = await open(phone, n.id, ann.token);
    assert.equal(first.known, false, "nothing on the device yet");
    await until("synced", () => first.known);
    await first.close();
    assert.equal(phone.rows.get(n.id)?.pending, 0);

    // Offline: it opens at once from the device, and edits are kept as not yet sent.
    const offline = await open(phone, n.id, ann.token, OFFLINE);
    assert.equal(offline.known, true);
    assert.match(html(offline), /milk.*bread/);
    typeAfter(offline.doc, "milk", " (oat)");
    assert.equal(offline.pending, true);
    await offline.close();
    assert.equal(phone.rows.get(n.id)?.pending, 1, "kept as unsent across a restart");
    assert.doesNotMatch((await pull(ann, n.id)).body, /oat/);

    // Back online: sent, confirmed, and the server's stored note has it.
    const back = await open(phone, n.id, ann.token);
    assert.equal(back.pending, true);
    assert.equal(await back.whenConfirmed(3000), true);
    await until("stored", async () => (await pull(ann, n.id)).body.includes("milk (oat)"));
    await back.close();
    assert.equal(phone.rows.get(n.id)?.pending, 0);
  });

  test("a device never makes a note's first document itself", async () => {
    const bo = await person("bo.offline");
    const n = await newNote(bo);
    const phone = device();
    const ld = await open(phone, n.id, bo.token, OFFLINE);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(ld.known, false);
    await ld.close();
    assert.equal(phone.rows.size, 0, "nothing stored: it must come from the server");
  });

  test("two devices edit the same checklist offline: everything merges once", async () => {
    const cy = await person("cy.offline");
    const dee = await person("dee.offline");
    const n = await newNote(cy, `<h1>Groceries</h1><ul data-type="taskList">${item("milk")}${item("bread")}${item("apples")}</ul>`);
    await call("POST", `/api/notes/${n.id}/sharing`, { to: "dee.offline", role: "editor" }, cy.token);
    const phone = device();
    const laptop = device();
    for (const [dev, who] of [[phone, cy], [laptop, dee]] as const) {
      const ld = await open(dev, n.id, who.token);
      await until("synced", () => ld.known);
      await ld.close();
    }

    // Both offline: each ticks milk (the same item), types somewhere different, and ticks another item.
    const a = await open(phone, n.id, cy.token, OFFLINE);
    check(a.doc, "milk");
    typeAfter(a.doc, "bread", " x2");
    await a.close();
    const b = await open(laptop, n.id, dee.token, OFFLINE);
    check(b.doc, "milk");
    typeAfter(b.doc, "apples", " (green)");
    check(b.doc, "apples");
    await b.close();

    // Both back, one after the other.
    const a2 = await open(phone, n.id, cy.token);
    const b2 = await open(laptop, n.id, dee.token);
    assert.equal(await a2.whenConfirmed(3000), true);
    assert.equal(await b2.whenConfirmed(3000), true);
    await until("both have everything", () => html(a2) === html(b2) && html(a2).includes("green") && html(a2).includes("x2"));
    const merged = html(a2);
    assert.equal(count(merged, "milk"), 1, "the item both ticked is there once");
    assert.equal(count(merged, "data-checked=\"true\""), 2, "milk and apples ticked");
    assert.match(merged, /bread x2/);
    assert.match(merged, /apples \(green\)/);
    await until("stored", async () => (await pull(cy, n.id)).body === merged);
    await a2.close();
    await b2.close();
  });

  test("offline edits merge with an edit pushed over HTTP meanwhile (an older app, an AI tool)", async () => {
    const eve = await person("eve.offline");
    const n = await newNote(eve);
    const phone = device();
    const ld = await open(phone, n.id, eve.token);
    await until("synced", () => ld.known);
    await ld.close();

    const off = await open(phone, n.id, eve.token, OFFLINE);
    typeAfter(off.doc, "milk", " (oat)");
    await off.close();

    const now = await pull(eve, n.id);
    const pushed = now.body.replace("</ul>", `${item("eggs")}</ul>`);
    const r = await call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, body: pushed, updatedAt: Date.now(), baseUpdatedAt: now.updatedAt }] }, eve.token);
    assert.equal(r.body.rejected.notes.length, 0);

    const back = await open(phone, n.id, eve.token);
    assert.equal(await back.whenConfirmed(3000), true);
    await until("merged", () => html(back).includes("eggs"));
    assert.match(html(back), /milk \(oat\).*bread.*eggs/);
    await until("stored", async () => /milk \(oat\).*eggs/.test((await pull(eve, n.id)).body));
    await back.close();
  });

  test("changes made offline to a note that became view-only are never confirmed or applied", async () => {
    const fay = await person("fay.offline");
    const gus = await person("gus.offline");
    const n = await newNote(fay);
    await call("POST", `/api/notes/${n.id}/sharing`, { to: "gus.offline", role: "editor" }, fay.token);
    const phone = device();
    const ld = await open(phone, n.id, gus.token);
    await until("synced", () => ld.known);
    await ld.close();

    const off = await open(phone, n.id, gus.token, OFFLINE);
    typeAfter(off.doc, "bread", " (rye)");
    await off.close();
    // Fay makes Gus a viewer (removing and sharing again: there's no role-change endpoint yet).
    await call("DELETE", `/api/notes/${n.id}/members/${gus.id}`, undefined, fay.token);
    await call("POST", `/api/notes/${n.id}/sharing`, { to: "gus.offline", role: "viewer" }, fay.token);

    const back = await open(phone, n.id, gus.token);
    let scope = "";
    back.provider.on("authenticated", ({ scope: s }: { scope: string }) => (scope = s));
    assert.equal(await back.whenConfirmed(500), false);
    assert.equal(back.pending, true, "kept as unsent: the app keeps it as a copy (localDocs.ts)");
    assert.equal(scope || back.provider.authorizedScope, "readonly");
    await new Promise((r) => setTimeout(r, 150));
    assert.doesNotMatch((await pull(fay, n.id)).body, /rye/);
    await back.close();
  });
});
