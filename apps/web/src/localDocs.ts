// Live notes' Yjs documents on this device (see liveDoc.ts): where they're stored, one shared
// LiveDoc per note for everything on the device that uses it (the editor, the Flagged view, sending
// offline changes), and turning them into HTML for the note list.
import * as Y from "yjs";
import { htmlOf } from "./docHtml";
import { db, type LocalNote } from "./db";
import { SCHEMA_VERSION } from "@quill/editor-schema";
import { settings } from "./settings";
import { LiveDoc, type DocStore } from "./liveDoc";
import { CONFLICT_SUFFIX, keepCopy } from "./conflicts";

export { applyHtmlTo, htmlOf } from "./docHtml";

const store: DocStore = {
  load: (id) => db.ydocs.get(id),
  save: async (d) => {
    // A note removed meanwhile (deleted, or access lost) keeps no document.
    await db.transaction("rw", db.notes, db.ydocs, async () => {
      if (await db.notes.get(d.id)) await db.ydocs.put(d);
    });
    known?.add(d.id);
  },
};

/** Ids of the notes with a document on this device, once read (so opening a note needn't wait for it). */
let known: Set<string> | null = null;
export async function loadLocalDocIds() {
  known = new Set((await db.ydocs.toCollection().primaryKeys()) as string[]);
}
/** true or false; undefined until loadLocalDocIds has run. */
export const mayHaveLocalDoc = (id: string) => (known ? known.has(id) : undefined);
/** Signing out removes every note's document. */
export const forgetLocalDocIds = () => known?.clear();

/** With this app's schema version: the server refuses one too old to edit live notes safely (collab.ts). */
export const collabUrl = () => `${settings.get().serverUrl.replace(/\/$/, "").replace(/^http/, "ws")}/collab?schema=${SCHEMA_VERSION}`;

// ---- one LiveDoc per note --------------------------------------------------------------

type Entry = { ld: Promise<LiveDoc>; ready?: LiveDoc; refs: number; linger?: ReturnType<typeof setTimeout> };
const entries = new Map<string, Entry>();
/** Kept connected this long after the last user lets go, for reopening the note straight away. */
const LINGER = 3000;

/**
 * The note's document, connected to the server. Shared by everything on this device that uses it;
 * give it back with `release(id)`.
 */
export function acquire(id: string): Promise<LiveDoc> {
  let e = entries.get(id);
  if (!e) {
    const entry: Entry = {
      ld: LiveDoc.open({ id, url: collabUrl(), token: () => settings.get().token, store }).then(guard).then(followText),
      refs: 0,
    };
    entry.ld.then(
      (ld) => void (entry.ready = ld),
      () => entries.get(id) === entry && entries.delete(id),
    );
    entries.set(id, (e = entry));
  }
  clearTimeout(e.linger);
  e.refs++;
  return e.ld;
}

export function release(id: string) {
  const e = entries.get(id);
  if (!e || --e.refs > 0) return;
  clearTimeout(e.linger);
  e.linger = setTimeout(() => {
    if (e.refs > 0 || entries.get(id) !== e) return;
    entries.delete(id);
    void e.ld.then((ld) => ld.close());
  }, LINGER);
}

/**
 * Changes made here offline to a note this account may now only view can never be applied: keep
 * them as a note of its own, and take the server's document next time.
 */
function guard(ld: LiveDoc): LiveDoc {
  ld.provider.on("authenticated", ({ scope }: { scope: string }) => {
    if (scope === "readonly" && ld.pending) void dropLocalDoc(ld.id, CONFLICT_SUFFIX);
  });
  // The server closes the connection with 4403 when the owner changes this account's role or removes
  // it: sync, so the note's role (read-only or not, the banner) follows at once.
  ld.provider.on("close", ({ event }: { event: CloseEvent }) => {
    if (event?.code === 4403) accessChanged();
  });
  return ld;
}

let accessChanged = () => {};
/** What to do when the server says this account's access to an open note changed (live.ts: sync). */
export const onAccessChanged = (fn: () => void) => void (accessChanged = fn);

/**
 * Keeps the note's text on this device (the note list, search, the Flagged view) in step with its
 * document while it's open, whoever changed it. The server's copy, pulled over HTTP, can be older.
 */
function followText(ld: LiveDoc): LiveDoc {
  let timer: ReturnType<typeof setTimeout> | undefined;
  ld.doc.on("update", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!ld.known || ld.discarded) return;
      const body = htmlOf(ld.doc);
      void db.notes
        .where("id")
        .equals(ld.id)
        .modify((n) => {
          if (n.body !== body) n.body = body;
        });
    }, 300);
  });
  return ld;
}

/** Ids of notes whose document is open on this device: their text here follows it (see followText). */
export const openDocIds = () => [...entries.values()].flatMap((e) => (e.ready?.known && !e.ready.discarded ? [e.ready.id] : []));

/** Whether this note's document is kept on this device (it was opened live here). */
export const hasLocalDoc = async (id: string) => !!(await db.ydocs.get(id));

/** Ids of notes with changes made here that the server hasn't confirmed. */
export const pendingDocIds = async () => new Set((await db.ydocs.where("pending").equals(1).primaryKeys()) as string[]);

/**
 * Forgets the note's document on this device (the note was deleted, or this account lost access).
 * With `keepAs`, changes the server never got are kept first as a new note of this account's own,
 * its title marked with `keepAs`.
 */
export async function dropLocalDoc(id: string, keepAs?: string, note?: LocalNote) {
  const e = entries.get(id);
  const open = e ? await e.ld.catch(() => undefined) : undefined;
  open?.discard();
  const rec = await db.ydocs.get(id);
  if (!rec) return;
  const pending = open ? open.pending : rec.pending === 1;
  const local = note ?? (await db.notes.get(id));
  if (keepAs && pending && local) {
    const doc = open?.doc ?? decode(rec.state);
    await keepCopy(local, htmlOf(doc), keepAs);
  }
  await db.ydocs.delete(id);
  known?.delete(id);
}

function decode(state: Uint8Array) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

let flushing: Promise<void> | null = null;

/**
 * Sends changes made offline to live notes that aren't open (an open one's editor sends its own), and
 * updates their text in the note list from the merged document. Run after each sync.
 */
export function sendPendingDocs(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    for (const id of await pendingDocIds()) {
      const ld = await acquire(id);
      try {
        if (!(await ld.whenConfirmed(10_000))) continue; // still offline, or not allowed: next sync
        await ld.save();
        await db.notes.update(id, { body: htmlOf(ld.doc) });
      } finally {
        release(id);
      }
    }
  })()
    .catch((e) => console.error("Couldn't send offline changes to live notes", e))
    .finally(() => (flushing = null));
  return flushing;
}
