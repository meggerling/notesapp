import { htmlToText, newId } from "@quill/shared";
import { db, type LocalNote } from "./db";
import { scheduleSync } from "./sync";

const TRASH_DAYS = 30;

/** Monotonic timestamp so two quick edits never share an updatedAt. */
let last = 0;
function now() {
  last = Math.max(Date.now(), last + 1);
  return last;
}

async function patchNote(id: string, patch: Partial<LocalNote>) {
  await db.notes.update(id, { ...patch, updatedAt: now(), dirty: 1 });
  scheduleSync();
}

export async function createNote(folderId: string | null): Promise<string> {
  const t = now();
  const id = newId();
  await db.notes.add({
    id,
    folderId,
    body: "<h1></h1>",
    pinned: false,
    createdAt: t,
    updatedAt: t,
    trashedAt: null,
    deleted: false,
    dirty: 1,
    baseUpdatedAt: null,
  });
  scheduleSync();
  return id;
}

export const saveNoteBody = (id: string, body: string) => patchNote(id, { body });
export const setPinned = (id: string, pinned: boolean) => patchNote(id, { pinned });
/** Reminder time in ms, or null to remove it. Each iPhone schedules it locally (see notifications.ts). */
export const setReminder = (id: string, remindAt: number | null) => patchNote(id, { remindAt });
export const moveNote = (id: string, folderId: string | null) => patchNote(id, { folderId });
export const trashNote = (id: string) => patchNote(id, { trashedAt: Date.now(), pinned: false });
export const restoreNote = (id: string) => patchNote(id, { trashedAt: null });
/** Permanent delete: leaves a tombstone so the deletion reaches other devices. */
export const deleteForever = (id: string) => patchNote(id, { deleted: true, body: "" });

/** Apple Notes drops notes you created and left blank. */
export async function discardIfEmpty(id: string) {
  const n = await db.notes.get(id);
  if (n && !n.deleted && htmlToText(n.body).trim() === "") await deleteForever(id);
}

export async function createFolder(name: string): Promise<string> {
  const id = newId();
  await db.folders.add({ id, name: name.trim() || "New Folder", updatedAt: now(), deleted: false, dirty: 1 });
  scheduleSync();
  return id;
}

export async function renameFolder(id: string, name: string) {
  await db.folders.update(id, { name: name.trim() || "Untitled", updatedAt: now(), dirty: 1 });
  scheduleSync();
}

/** Deleting a folder moves its notes to Recently Deleted, like Apple Notes. */
export async function deleteFolder(id: string) {
  await db.transaction("rw", db.notes, db.folders, async () => {
    const notes = await db.notes.where("folderId").equals(id).toArray();
    for (const n of notes) {
      await db.notes.update(n.id, { folderId: null, trashedAt: n.trashedAt ?? Date.now(), updatedAt: now(), dirty: 1 });
    }
    await db.folders.update(id, { deleted: true, updatedAt: now(), dirty: 1 });
  });
  scheduleSync();
}

export async function emptyTrash() {
  const trashed = await db.notes.filter((n) => n.trashedAt !== null && !n.deleted).toArray();
  for (const n of trashed) await deleteForever(n.id);
}

export async function purgeOldTrash() {
  const cutoff = Date.now() - TRASH_DAYS * 24 * 3600 * 1000;
  const old = await db.notes.filter((n) => n.trashedAt !== null && n.trashedAt < cutoff && !n.deleted).toArray();
  for (const n of old) await deleteForever(n.id);
}
