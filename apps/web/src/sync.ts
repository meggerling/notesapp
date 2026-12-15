import type { Folder, Note, SyncPullResponse, SyncPushResponse } from "@quill/shared";
import { db, getCursor, setCursor, type LocalFolder, type LocalNote } from "./db";
import { apiUrl, settings } from "./settings";

export type SyncState =
  | { kind: "local" } // no server configured
  | { kind: "paused" } // user chose Work Offline
  | { kind: "offline" } // server unreachable / no network
  | { kind: "syncing" }
  | { kind: "synced"; at: number }
  | { kind: "error"; message: string };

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

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.get().token}` },
  });
  if (res.status === 401) throw new AuthError();
  if (!res.ok) throw new Error(`Server returned ${res.status}`);
  return res.json() as Promise<T>;
}

class AuthError extends Error {
  constructor() {
    super("The access token was rejected");
  }
}

/** Server copy wins unless the local copy has newer unsynced edits. */
async function applyRemote(folders: Folder[], notes: Note[]) {
  await db.transaction("rw", db.notes, db.folders, async () => {
    for (const f of folders) {
      const local = await db.folders.get(f.id);
      if (local?.dirty && local.updatedAt > f.updatedAt) continue;
      if (f.deleted) await db.folders.delete(f.id);
      else await db.folders.put({ ...f, dirty: 0 });
    }
    for (const n of notes) {
      const local = await db.notes.get(n.id);
      if (local?.dirty && local.updatedAt > n.updatedAt) continue;
      if (n.deleted) await db.notes.delete(n.id);
      else await db.notes.put({ ...n, dirty: 0 });
    }
  });
}

let running: Promise<void> | null = null;
let again = false;

/** Push local changes, then pull remote ones. Safe to call any time. */
export function syncNow(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await syncOnce();
    } while (again);
  })().finally(() => (running = null));
  return running;
}

async function syncOnce() {
  const { token, offline } = settings.get();
  if (!token) return setState({ kind: "local" });
  if (offline) return setState({ kind: "paused" });
  if (!navigator.onLine) return setState({ kind: "offline" });

  setState({ kind: "syncing" });
  try {
    // 1. Push everything changed locally.
    const dirtyNotes = await db.notes.where("dirty").equals(1).toArray();
    const dirtyFolders = await db.folders.where("dirty").equals(1).toArray();
    if (dirtyNotes.length || dirtyFolders.length) {
      const strip = <T extends { dirty: 0 | 1 }>({ dirty: _, ...rest }: T) => rest;
      const res = await api<SyncPushResponse>("/api/sync", {
        method: "POST",
        body: JSON.stringify({ folders: dirtyFolders.map(strip), notes: dirtyNotes.map(strip) }),
      });
      // Clear `dirty` only if the record wasn't edited again while we were pushing.
      await db.transaction("rw", db.notes, db.folders, async () => {
        const clear = async (table: typeof db.notes | typeof db.folders, sent: (LocalNote | LocalFolder)[]) => {
          for (const s of sent) {
            const cur = await table.get(s.id);
            if (!cur || cur.updatedAt !== s.updatedAt) continue;
            if ((cur as LocalNote).deleted) await table.delete(s.id);
            else await table.update(s.id, { dirty: 0 });
          }
        };
        await clear(db.notes, dirtyNotes);
        await clear(db.folders, dirtyFolders);
      });
      // Server had newer copies of these: take them.
      await applyRemote(res.rejected.folders, res.rejected.notes);
    }

    // 2. Pull everything changed elsewhere (other devices, Claude, ChatGPT).
    const pulled = await api<SyncPullResponse>(`/api/sync?since=${await getCursor()}`);
    await applyRemote(pulled.folders, pulled.notes);
    await setCursor(pulled.cursor);
    setState({ kind: "synced", at: Date.now() });
  } catch (e) {
    if (e instanceof AuthError) setState({ kind: "error", message: e.message });
    else setState({ kind: "offline" }); // network failure: keep working locally, retry later
  }
}

let debounce: ReturnType<typeof setTimeout> | undefined;
/** Called after local edits; batches rapid typing into one sync. */
export function scheduleSync(delay = 1500) {
  clearTimeout(debounce);
  debounce = setTimeout(() => void syncNow(), delay);
}

/**
 * Switching servers: forget the cursor and mark every local record dirty so
 * notes written while offline-only get uploaded to the new account.
 */
export async function resetForNewServer() {
  await setCursor(0);
  await db.notes.toCollection().modify({ dirty: 1 });
  await db.folders.toCollection().modify({ dirty: 1 });
}

export function startSyncLoop() {
  void syncNow();
  window.addEventListener("online", () => void syncNow());
  window.addEventListener("offline", () => setState(settings.get().token ? { kind: "offline" } : { kind: "local" }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void syncNow();
  });
  setInterval(() => {
    if (document.visibilityState === "visible") void syncNow();
  }, 30_000);
  settings.subscribe(() => void syncNow());
}
