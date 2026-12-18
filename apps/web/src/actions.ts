import { escapeHtml, htmlToText, newId, type FolderInk } from "@quill/shared";
import { db, type LocalNote } from "./db";
import { scheduleSync } from "./sync";
import { acquire, applyHtmlTo, dropLocalDoc, hasLocalDoc, htmlOf, release, sendPendingDocs } from "./localDocs";

const TRASH_DAYS = 30;

/** Monotonic timestamp so two quick edits never share an updatedAt. */
let last = 0;
function now() {
  last = Math.max(Date.now(), last + 1);
  return last;
}

/** Reverses an action, for the Undo button on a toast. */
export type Undo = () => Promise<void>;

async function patchNote(id: string, patch: Partial<LocalNote>) {
  await db.notes.update(id, { ...patch, updatedAt: now(), dirty: 1 });
  scheduleSync();
}

/** Applies `patch`, and returns how to put the changed fields back. */
async function undoablePatch(id: string, patch: Partial<LocalNote>): Promise<Undo> {
  const before = await db.notes.get(id);
  await patchNote(id, patch);
  if (!before) return async () => {};
  const restore = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof LocalNote]])) as Partial<LocalNote>;
  return async () => {
    const cur = await db.notes.get(id);
    if (cur && !cur.deleted) await patchNote(id, restore);
  };
}

/** Notes whose editor should take the cursor when it opens (just created here). */
export const justCreated = new Set<string>();

export const EMPTY_BODY = "<h1></h1>";

export async function createNote(folderId: string | null, body = EMPTY_BODY): Promise<string> {
  const t = now();
  const id = newId();
  await db.notes.add({
    id,
    folderId,
    body,
    pinned: false,
    createdAt: t,
    updatedAt: t,
    trashedAt: null,
    deleted: false,
    editedBy: null,
    dirty: 1,
    bodyDirty: 1,
    baseUpdatedAt: null,
  });
  justCreated.add(id);
  scheduleSync();
  return id;
}

/**
 * The body for a note started from the search field: the text becomes the title. "[ ] Groceries"
 * starts a checklist under the title "Groceries".
 */
export function bodyFromSearch(text: string): string {
  const m = text.match(/^\s*\[\s?\]\s*(.*)$/);
  const title = escapeHtml((m ? m[1] : text).trim());
  if (!m) return `<h1>${title}</h1><p></p>`;
  return (
    `<h1>${title}</h1><ul data-type="taskList"><li data-type="taskItem" data-checked="false">` +
    `<label><input type="checkbox"><span></span></label><div><p></p></div></li></ul>`
  );
}

/** The user edited the text on this device: it's theirs now, not an assistant's. */
export async function saveNoteBody(id: string, body: string) {
  // A view-only note can't change (the server would refuse it); the editor is read-only anyway.
  if ((await db.notes.get(id))?.role === "viewer") return;
  await patchNote(id, { body, editedBy: null, bodyDirty: 1 });
}
/**
 * A live-edited note's text, for this device's note list only: the server stores the real text from
 * the Yjs document, so nothing is uploaded (and no conflict is possible).
 */
export async function setLiveBody(id: string, body: string) {
  await db.notes.update(id, { body });
}
export const setPinned = (id: string, pinned: boolean) => patchNote(id, { pinned });
/** Reminder time in ms, or null to remove it. Each iPhone schedules it locally (see notifications.ts). */
export const setReminder = (id: string, remindAt: number | null) => patchNote(id, { remindAt });
export const moveNote = (id: string, folderId: string | null) => undoablePatch(id, { folderId });
export const trashNote = (id: string) => undoablePatch(id, { trashedAt: Date.now(), pinned: false });
export const restoreNote = (id: string) => patchNote(id, { trashedAt: null });
/**
 * Permanent delete: leaves a tombstone so the deletion reaches other devices. On a note someone else
 * shared, it removes it from this account only (the server treats it as leaving).
 */
export async function deleteForever(id: string) {
  await dropLocalDoc(id);
  await patchNote(id, { deleted: true, body: "", bodyDirty: 1 });
}

/** Notes you created and left blank are dropped when you leave them. */
export async function discardIfEmpty(id: string) {
  const n = await db.notes.get(id);
  if (n && !n.deleted && htmlToText(n.body).trim() === "") await deleteForever(id);
}

export async function createFolder(name: string): Promise<string> {
  const id = newId();
  await db.folders.add({ id, name: name.trim() || "New Folder", color: null, updatedAt: now(), deleted: false, dirty: 1 });
  scheduleSync();
  return id;
}

export async function renameFolder(id: string, name: string) {
  await db.folders.update(id, { name: name.trim() || "Untitled", updatedAt: now(), dirty: 1 });
  scheduleSync();
}

/** null goes back to the ink picked from the folder's id. */
export async function setFolderColor(id: string, color: FolderInk | null) {
  await db.folders.update(id, { color, updatedAt: now(), dirty: 1 });
  scheduleSync();
}

/** Deleting a folder moves its notes to the Trash. Returns how many, and how to undo it. */
export async function deleteFolder(id: string): Promise<{ moved: number; undo: Undo }> {
  const folder = await db.folders.get(id);
  const notes = await db.notes.where("folderId").equals(id).toArray();
  await db.transaction("rw", db.notes, db.folders, async () => {
    for (const n of notes) {
      await db.notes.update(n.id, { folderId: null, trashedAt: n.trashedAt ?? Date.now(), updatedAt: now(), dirty: 1 });
    }
    await db.folders.update(id, { deleted: true, updatedAt: now(), dirty: 1 });
  });
  scheduleSync();
  const undo: Undo = async () => {
    await db.transaction("rw", db.notes, db.folders, async () => {
      // A synced deletion removes the local record, so put the whole folder back.
      if (folder) await db.folders.put({ ...folder, deleted: false, updatedAt: now(), dirty: 1 });
      for (const n of notes) {
        const cur = await db.notes.get(n.id);
        if (cur && !cur.deleted) await db.notes.update(n.id, { folderId: id, trashedAt: n.trashedAt, updatedAt: now(), dirty: 1 });
      }
    });
    scheduleSync();
  };
  return { moved: notes.filter((n) => n.trashedAt === null).length, undo };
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

// ---------- Flagged items ----------------------------------------------------

export interface FlaggedItem {
  noteId: string;
  /** Position among the note's flagged items, in document order. */
  index: number;
  priority: "red" | "yellow" | "green";
  text: string;
  /** A checklist item (can be ticked off), not a bullet. */
  task: boolean;
}

const flaggedLis = (doc: Document) => Array.from(doc.body.querySelectorAll<HTMLLIElement>("li[data-priority]"));
const ownText = (li: Element) =>
  Array.from(li.children)
    .filter((c) => c.tagName !== "UL" && c.tagName !== "OL" && c.tagName !== "LABEL")
    .map((c) => (c.tagName === "DIV" ? Array.from(c.children).filter((d) => d.tagName === "P").map((p) => p.textContent).join(" ") : c.textContent))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/** Open (not checked off) flagged list items in a note body. */
export function flaggedItems(note: Pick<LocalNote, "id" | "body">): FlaggedItem[] {
  if (!note.body.includes("data-priority")) return [];
  const doc = new DOMParser().parseFromString(note.body, "text/html");
  return flaggedLis(doc)
    .map((li, index) => ({
      noteId: note.id,
      index,
      priority: li.getAttribute("data-priority") as FlaggedItem["priority"],
      text: ownText(li),
      task: li.getAttribute("data-type") === "taskItem",
      checked: li.getAttribute("data-checked") === "true",
    }))
    .filter((i) => !i.checked && ["red", "yellow", "green"].includes(i.priority))
    .map(({ checked: _, ...i }) => i);
}

/** `body` with the item ticked or unticked, or null if it isn't there. */
function tick(body: string, item: FlaggedItem, checked: boolean): string | null {
  const doc = new DOMParser().parseFromString(body, "text/html");
  const lis = flaggedLis(doc);
  // The note may have changed since the list was drawn: find the item by its text if it moved.
  const li = lis[item.index] && ownText(lis[item.index]) === item.text ? lis[item.index] : lis.find((l) => ownText(l) === item.text);
  if (!li || li.getAttribute("data-type") !== "taskItem") return null;
  li.setAttribute("data-checked", String(checked));
  const box = li.querySelector(":scope > label > input");
  if (checked) box?.setAttribute("checked", "checked");
  else box?.removeAttribute("checked");
  // The item stays where it is in the note; the editor shows done items last (listTools.ts).
  return doc.body.innerHTML;
}

/** Ticks a flagged checklist item (or unticks it) without opening the note. Returns how to undo it. */
export async function setFlaggedItemChecked(item: FlaggedItem, checked: boolean): Promise<Undo | null> {
  const n = await db.notes.get(item.noteId);
  if (!n || n.role === "viewer") return null;
  if (await hasLocalDoc(n.id)) {
    // A live note: change its Yjs document, which merges with everyone's edits. (Uploading the HTML
    // as well would add this device's offline edits to the note a second time.)
    const ld = await acquire(n.id);
    try {
      const body = tick(htmlOf(ld.doc), item, checked);
      if (body === null) return null;
      applyHtmlTo(ld.doc, body);
      await ld.save();
      await db.notes.update(n.id, { body });
    } finally {
      release(n.id);
    }
    void sendPendingDocs();
  } else {
    const body = tick(n.body, item, checked);
    if (body === null) return null;
    await saveNoteBody(n.id, body);
  }
  return async () => void (await setFlaggedItemChecked(item, !checked));
}
