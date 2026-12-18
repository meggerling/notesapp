import { newId, noteTitle, type FieldDef, type Folder, type Note, type PushNote, type SyncPullResponse, type SyncPushResponse } from "@quill/shared";
import { db, getCursor, setCursor, type LocalField, type LocalFolder, type LocalNote } from "./db";
import { settings } from "./settings";
import { AuthError, ServerError, api } from "./api";

export type SyncState =
  | { kind: "local" } // using the app without an account
  | { kind: "signedOut" } // the session ended; sign in again to resume syncing
  | { kind: "paused" } // user chose Work Offline
  | { kind: "offline" } // no network, or the server can't be reached
  | { kind: "syncing" }
  | { kind: "synced"; at: number }
  | { kind: "error"; message: string }; // the server answered with an error

let state: SyncState = { kind: "local" };
const listeners = new Set<() => void>();
const setState = (s: SyncState) => {
  state = s;
  listeners.forEach((l) => l());
};

export const syncStatus = {
  get: () => state,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

/**
 * Remote changes from a pull. A note with unsynced local edits is left alone: the next push sends
 * those edits with their base version, and the server decides (see resolveRejected).
 */
async function applyRemote(folders: Folder[], notes: Note[], fields: FieldDef[] = []) {
  await db.transaction("rw", db.notes, db.folders, db.fields, async () => {
    for (const f of fields) {
      const local = await db.fields.get(f.id);
      if (local?.dirty && local.updatedAt > f.updatedAt) continue;
      if (f.deleted) await db.fields.delete(f.id);
      else await db.fields.put({ ...f, dirty: 0 });
    }
    for (const f of folders) {
      const local = await db.folders.get(f.id);
      if (local?.dirty && local.updatedAt > f.updatedAt) continue;
      if (f.deleted) await db.folders.delete(f.id);
      else await db.folders.put({ ...f, dirty: 0 });
    }
    for (const n of notes) {
      const local = await db.notes.get(n.id);
      if (local?.dirty) {
        // Unknown base (edited before versions were tracked): the old rule, newest edit wins.
        if (local.baseUpdatedAt !== undefined || local.updatedAt > n.updatedAt) continue;
      }
      if (n.deleted) await db.notes.delete(n.id);
      else await db.notes.put({ ...n, dirty: 0, baseUpdatedAt: n.updatedAt });
    }
  });
}

/** Text that marks the copy of edits that couldn't be applied, in the note's title. */
const CONFLICT_SUFFIX = " (conflicted copy)";

function markConflicted(body: string): string {
  if (/^<h1>/i.test(body)) return body.replace(/<\/h1>/i, `${CONFLICT_SUFFIX}</h1>`);
  return `<h1>${noteTitle(body) || "Untitled"}${CONFLICT_SUFFIX}</h1>` + body;
}

/**
 * The server sent back its own copy of these notes (`sent` is what this device uploaded). Take it;
 * and if this device's text differs (someone else edited the note while this one was offline), keep
 * this device's text as a new note next to it, so neither edit is lost.
 */
async function resolveRejected(serverNotes: Note[], sent: LocalNote[]) {
  await db.transaction("rw", db.notes, async () => {
    for (const r of serverNotes) {
      const local = await db.notes.get(r.id);
      const serverBody = r.deleted ? "" : r.body;
      const uploaded = sent.find((s) => s.id === r.id);
      if (local?.dirty && local.body !== serverBody && uploaded?.body === serverBody && !r.deleted) {
        // The server took the upload (under a later timestamp) and the note was edited again since:
        // keep the newer edits, based on the server's version.
        await db.notes.update(r.id, { baseUpdatedAt: r.updatedAt });
        continue;
      }
      if (local && !local.deleted && local.trashedAt === null && local.body !== serverBody) {
        const t = Date.now();
        await db.notes.add({
          ...local,
          id: newId(),
          body: markConflicted(local.body),
          pinned: false,
          remindAt: null, // the original keeps the reminder; don't fire it twice
          createdAt: t,
          updatedAt: t,
          dirty: 1,
          baseUpdatedAt: null,
        });
      }
      if (r.deleted) await db.notes.delete(r.id);
      else await db.notes.put({ ...r, dirty: 0, baseUpdatedAt: r.updatedAt });
    }
  });
}

/** Small batches: on a weak connection each one that gets through is saved, instead of all or nothing. */
const BATCH = 20;

async function push() {
  const dirtyFolders = await db.folders.where("dirty").equals(1).toArray();
  const dirtyNotes = await db.notes.where("dirty").equals(1).toArray();
  const dirtyFields = await db.fields.where("dirty").equals(1).toArray();
  const toPush = (n: LocalNote): PushNote => {
    const { dirty: _, ...rest } = n;
    return rest;
  };
  const stripFolder = ({ dirty: _, ...rest }: LocalFolder): Folder => rest;
  const stripField = ({ dirty: _, ...rest }: LocalField): FieldDef => rest;

  for (let i = 0; i === 0 || i < dirtyNotes.length; i += BATCH) {
    const notes = dirtyNotes.slice(i, i + BATCH);
    const folders = i === 0 ? dirtyFolders : [];
    // Fields go with the first batch, so the notes that use them arrive with or after them.
    const fields = i === 0 ? dirtyFields : [];
    if (!notes.length && !folders.length && !fields.length) return;
    const res = await api<SyncPushResponse>("/api/sync", {
      body: { folders: folders.map(stripFolder), notes: notes.map(toPush), fields: fields.map(stripField) },
    });
    const rejected = new Set(res.rejected.notes.map((n) => n.id));
    // Mark what the server took as synced. A record edited again during the upload stays dirty, but
    // its base moves to the version just uploaded, so its next push isn't mistaken for a conflict.
    await db.transaction("rw", db.notes, db.folders, db.fields, async () => {
      for (const s of fields) {
        const cur = await db.fields.get(s.id);
        if (!cur || cur.updatedAt !== s.updatedAt) continue;
        if (cur.deleted) await db.fields.delete(s.id);
        else await db.fields.update(s.id, { dirty: 0 });
      }
      for (const s of notes) {
        if (rejected.has(s.id)) continue;
        const cur = await db.notes.get(s.id);
        if (!cur) continue;
        if (cur.updatedAt !== s.updatedAt) await db.notes.update(s.id, { baseUpdatedAt: s.updatedAt });
        else if (cur.deleted) await db.notes.delete(s.id);
        else await db.notes.update(s.id, { dirty: 0, baseUpdatedAt: s.updatedAt });
      }
      for (const s of folders) {
        const cur = await db.folders.get(s.id);
        if (!cur || cur.updatedAt !== s.updatedAt) continue;
        if (cur.deleted) await db.folders.delete(s.id);
        else await db.folders.update(s.id, { dirty: 0 });
      }
    });
    await applyRemote(res.rejected.folders, [], res.rejected.fields ?? []);
    await resolveRejected(res.rejected.notes, notes);
  }
}

let running: Promise<void> | null = null;
let again = false;

/** Push local changes, then pull remote ones. Safe to call any time. */
export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  const rounds = async () => {
    do {
      again = false;
      await syncOnce();
    } while (again);
  };
  // One window at a time: the Mac app can have several, and its Quick Note window saves notes too.
  const locked: Promise<void> = navigator.locks ? navigator.locks.request("propernotes-sync", rounds).then(() => {}) : rounds();
  const run = locked.finally(() => (running = null));
  running = run;
  return run;
}

// After a failure, try again soon, then less often: 2s, 5s, 15s, 30s, then every minute.
const RETRY_DELAYS = [2_000, 5_000, 15_000, 30_000, 60_000];
let failures = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleRetry() {
  clearTimeout(retryTimer);
  const delay = RETRY_DELAYS[Math.min(failures, RETRY_DELAYS.length - 1)];
  failures++;
  retryTimer = setTimeout(() => void syncNow(), delay);
}

async function syncOnce() {
  clearTimeout(retryTimer);
  const { token, offline, localOnly } = settings.get();
  if (!token) return setState({ kind: localOnly ? "local" : "signedOut" });
  if (offline) return setState({ kind: "paused" });
  if (!navigator.onLine) return setState({ kind: "offline" }); // the "online" event resumes syncing

  setState({ kind: "syncing" });
  try {
    // 1. Push everything changed locally.
    await push();
    // 2. Pull everything changed elsewhere (other devices, Claude, ChatGPT).
    const pulled = await api<SyncPullResponse>(`/api/sync?since=${await getCursor()}`);
    await applyRemote(pulled.folders, pulled.notes, pulled.fields ?? []);
    await setCursor(pulled.cursor);
    failures = 0;
    setState({ kind: "synced", at: Date.now() });
  } catch (e) {
    if (e instanceof AuthError) {
      // Session expired or revoked. Keep local notes and unsynced edits; they upload
      // when the same account signs in again.
      if (settings.get().token === token) settings.set({ token: "" });
      return setState({ kind: "signedOut" });
    }
    // Edits stay saved on this device either way; keep trying in the background.
    setState(e instanceof ServerError ? { kind: "error", message: e.message } : { kind: "offline" });
    scheduleRetry();
  }
}

let debounce: ReturnType<typeof setTimeout> | undefined;
/** Called after local edits; batches rapid typing into one sync. */
export function scheduleSync(delay = 1500) {
  clearTimeout(debounce);
  debounce = setTimeout(() => void syncNow(), delay);
}

/**
 * First sign-in on this device for an account: forget the cursor and mark every
 * local record dirty, so notes written without an account get uploaded to it.
 */
export async function resetForNewServer() {
  await setCursor(0);
  await db.notes.toCollection().modify({ dirty: 1 });
  await db.folders.toCollection().modify({ dirty: 1 });
  await db.fields.toCollection().modify({ dirty: 1 });
}

export function startSyncLoop() {
  void syncNow();
  window.addEventListener("online", () => {
    failures = 0;
    void syncNow();
  });
  window.addEventListener("offline", () => {
    if (settings.get().token) setState({ kind: "offline" });
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void syncNow();
  });
  setInterval(() => {
    if (document.visibilityState === "visible") void syncNow();
  }, 30_000);
  settings.subscribe(() => void syncNow());
}
