import {
  cleanListRules,
  escapeHtml,
  htmlToText,
  isBlankBody,
  isListSort,
  isPriority,
  newId,
  rulesForList,
  sortFolders,
  sortedIndices,
  type FolderIcon,
  type FolderInk,
  type ListRules,
  type ListSort,
  type NoteListRules,
  type Priority,
} from "@quill/shared";
import { db, type LocalNote } from "./db";
import { listRulesOf } from "./settings";
import { scheduleSync } from "./sync";
import { acquire, applyHtmlTo, dropLocalDoc, hasLocalDoc, htmlOf, release, sendPendingDocs } from "./localDocs";

const TRASH_DAYS = 30;

/** Monotonic timestamp so two quick edits never share an updatedAt. */
let last = 0;
function now() {
  last = Math.max(Date.now(), last + 1);
  return last;
}

/** For records edited elsewhere (noteFields.ts): the same clock. */
export const stamp = () => now();

/** Reverses an action, for ⌘Z and the Undo button on a toast (see undo.ts). False: nothing left to undo. */
export type Undo = () => Promise<boolean | void>;

async function patchNote(id: string, patch: Partial<LocalNote>) {
  await db.notes.update(id, { ...patch, updatedAt: now(), dirty: 1 });
  scheduleSync();
}

/** Applies `patch`, and returns how to put the changed fields back. */
export async function undoablePatch(id: string, patch: Partial<LocalNote>): Promise<Undo> {
  const before = await db.notes.get(id);
  await patchNote(id, patch);
  if (!before) return async () => false;
  const restore = Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof LocalNote]])) as Partial<LocalNote>;
  return async () => {
    const cur = await db.notes.get(id);
    // Deleted for good since (Empty Trash, or on another device): there's nothing to put back.
    if (!cur || cur.deleted) return false;
    await patchNote(id, restore);
  };
}

/** Notes whose editor should take the cursor when it opens (just created here). */
export const justCreated = new Set<string>();

export const EMPTY_BODY = "<h1></h1>";

/**
 * Adds a note. `template` makes it a template; `open: false` is for one that isn't about to open (the
 * cursor goes to the end of a note that is).
 */
export async function createNote(
  folderId: string | null,
  body = EMPTY_BODY,
  opts: { template?: boolean; open?: boolean; lists?: NoteListRules | null } = {},
): Promise<string> {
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
    ...(opts.template ? { template: true } : {}),
    // A copy (Duplicate, a template, a note from a template) keeps the list rules it was set to.
    ...(cleanListRules(opts.lists) ? { lists: cleanListRules(opts.lists) } : {}),
    dirty: 1,
    bodyDirty: 1,
    baseUpdatedAt: null,
  });
  if (opts.open !== false) justCreated.add(id);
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

/** The open note's editor, while it has edits waiting to be saved (Editor.tsx). */
let openNoteSaver: (() => Promise<void>) | null = null;
export function setOpenNoteSaver(save: () => Promise<void>): () => void {
  openNoteSaver = save;
  return () => {
    if (openNoteSaver === save) openNoteSaver = null;
  };
}
/**
 * Saves what's just been typed in the open note now, rather than in a moment. Anything that changes
 * notes' text from outside the editor (renaming a tag, checking an item in Flagged) does this first,
 * so it works on the latest text and the editor's own save doesn't put the old text back after.
 */
export const saveOpenNote = async () => {
  await openNoteSaver?.();
};
export const setPinned = (id: string, pinned: boolean) => undoablePatch(id, { pinned });
/** Sets a note's own list rules (Flagged Items on Top and the like); null: it follows your defaults. */
export const setNoteLists = (id: string, lists: NoteListRules | null) => undoablePatch(id, { lists: cleanListRules(lists) });
/** Reminder time in ms, or null to remove it. Each iPhone schedules it locally (see notifications.ts). */
export const setReminder = (id: string, remindAt: number | null) => patchNote(id, { remindAt });
export const moveNote = (id: string, folderId: string | null) => undoablePatch(id, { folderId });
export const trashNote = (id: string) => undoablePatch(id, { trashedAt: Date.now(), pinned: false });
export const restoreNote = (id: string) => undoablePatch(id, { trashedAt: null });

/** Does `action` to each note, and returns one Undo that reverses them all. */
export async function forEach(ids: string[], action: (id: string) => Promise<Undo>): Promise<Undo> {
  const undos = await Promise.all(ids.map(action));
  return async () => (await Promise.all(undos.map((u) => u()))).some((r) => r !== false);
}
/**
 * Permanent delete: leaves a tombstone so the deletion reaches other devices. On a note someone else
 * shared, it removes it from this account only (the server treats it as leaving).
 */
export async function deleteForever(id: string) {
  await dropLocalDoc(id);
  await patchNote(id, { deleted: true, body: "", bodyDirty: 1 });
}

const isBlank = (n: LocalNote) => isBlankBody(n.body);

/** Notes started here with tags in them (a new note in a tag's view): only those tags is still blank. */
export const startedWithTags = new Set<string>();
const onlyTags = (n: LocalNote) => htmlToText(n.body).replace(/(^|\s)#\p{L}[\p{L}\p{N}_\-/]*/gu, "").trim() === "";

/** Notes you created and left blank are dropped when you leave them. */
export async function discardIfEmpty(id: string) {
  const n = await db.notes.get(id);
  if (n && !n.deleted && (isBlank(n) || (startedWithTags.has(id) && onlyTags(n)))) await deleteForever(id);
}

/**
 * Drops blank notes left behind when the app was closed (or killed in the background) with a new note
 * still empty. Leaves `keep` (the open note) alone, and anything changed in the last 10 minutes, which
 * another device may still have open.
 */
export async function discardEmptyNotes(keep: string | null) {
  const cutoff = Date.now() - 10 * 60_000;
  const blank = await db.notes
    .filter((n) => !n.deleted && n.trashedAt === null && !n.pinned && !n.editedBy && n.id !== keep && n.updatedAt < cutoff && isBlank(n))
    .toArray();
  for (const n of blank) await deleteForever(n.id);
}

/**
 * A new folder goes at the end of the sidebar (once folders have been put in order; until then they go
 * by name). With a `query`, it's a Smart Folder: that search, saved.
 */
export async function createFolder(name: string, query: string | null = null): Promise<string> {
  const id = newId();
  const orders = (await db.folders.filter((f) => !f.deleted).toArray()).map((f) => f.sortOrder).filter((o) => typeof o === "number");
  const sortOrder = orders.length ? Math.max(...orders) + 1 : null;
  await db.folders.add({
    id,
    name: name.trim() || (query ? "Smart Folder" : "New Folder"),
    color: null,
    sortOrder,
    icon: null,
    query: query?.trim() || null,
    updatedAt: now(),
    deleted: false,
    dirty: 1,
  });
  scheduleSync();
  return id;
}

/** Changes a Smart Folder's search. */
export async function setFolderQuery(id: string, query: string) {
  await db.folders.update(id, { query: query.trim(), updatedAt: now(), dirty: 1 });
  scheduleSync();
}

/**
 * Puts a folder at `index` among the others (as they are without it). The first time, every folder
 * gets a place, in the order the sidebar shows; after that only the moved one changes, to halfway
 * between its new neighbours, so two devices moving different folders don't undo each other.
 */
export async function moveFolder(id: string, index: number) {
  const all = sortFolders(await db.folders.filter((f) => !f.deleted).toArray());
  const moving = all.find((f) => f.id === id);
  if (!moving) return;
  const rest = all.filter((f) => f.id !== id);
  const at = Math.max(0, Math.min(index, rest.length));
  const before = rest[at - 1]?.sortOrder;
  const after = rest[at]?.sortOrder;
  const placed = rest.every((f) => typeof f.sortOrder === "number");
  // No room left between two neighbours (after very many moves): number them all again.
  const cramped = typeof before === "number" && typeof after === "number" && after - before < 1e-6;
  await db.transaction("rw", db.folders, async () => {
    if (!placed || cramped) {
      const order = [...rest];
      order.splice(at, 0, moving);
      for (const [i, f] of order.entries()) if (f.sortOrder !== i) await db.folders.update(f.id, { sortOrder: i, updatedAt: now(), dirty: 1 });
      return;
    }
    const sortOrder =
      typeof before === "number" && typeof after === "number" ? (before + after) / 2 : typeof before === "number" ? before + 1 : (after ?? 0) - 1;
    await db.folders.update(id, { sortOrder, updatedAt: now(), dirty: 1 });
  });
  scheduleSync();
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

/** Sets a folder's list options for its notes (null: they follow your defaults). Returns how to undo it. */
export async function setFolderLists(id: string, lists: NoteListRules | null): Promise<Undo> {
  const before = (await db.folders.get(id))?.lists ?? null;
  await db.folders.update(id, { lists: cleanListRules(lists), updatedAt: now(), dirty: 1 });
  scheduleSync();
  return async () => {
    await db.folders.update(id, { lists: before, updatedAt: now(), dirty: 1 });
    scheduleSync();
  };
}

/** null goes back to a plain ink dot. */
export async function setFolderIcon(id: string, icon: FolderIcon | null) {
  await db.folders.update(id, { icon, updatedAt: now(), dirty: 1 });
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
  priority: Priority;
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
    .filter((i) => !i.checked && isPriority(i.priority))
    .map(({ checked: _, ...i }) => i);
}

/**
 * `body` with the item ticked or unticked, or null if it isn't there. With `rules`, its list is re-sorted
 * the way the editor does after a tick: by the note's rules, or the list's own Keep Sorted.
 */
function tick(body: string, item: FlaggedItem, checked: boolean, rules: ListRules | null): string | null {
  const doc = new DOMParser().parseFromString(body, "text/html");
  const lis = flaggedLis(doc);
  // The note may have changed since the list was drawn: find the item by its text if it moved.
  const li = lis[item.index] && ownText(lis[item.index]) === item.text ? lis[item.index] : lis.find((l) => ownText(l) === item.text);
  if (!li || li.getAttribute("data-type") !== "taskItem") return null;
  li.setAttribute("data-checked", String(checked));
  const box = li.querySelector(":scope > label > input");
  if (checked) box?.setAttribute("checked", "checked");
  else box?.removeAttribute("checked");
  const list = li.parentElement;
  if (list && rules) {
    const sort = list.getAttribute("data-sort");
    const own: ListSort | null = list.hasAttribute("data-sort-auto") ? (isListSort(sort) ? sort : "priority") : null;
    const items = [...list.children];
    const order = sortedIndices(
      items.map((el) => ({
        text: ownText(el),
        created: Number(el.getAttribute("data-created")) || 0,
        updated: Number(el.getAttribute("data-updated")) || 0,
        priority: el.getAttribute("data-priority"),
        checked: el.getAttribute("data-checked") === "true",
      })),
      rulesForList(rules, own),
    );
    for (const i of order) list.appendChild(items[i]);
  }
  return doc.body.innerHTML;
}

/** Ticks a flagged checklist item (or unticks it) without opening the note. Returns how to undo it. */
export async function setFlaggedItemChecked(item: FlaggedItem, checked: boolean): Promise<Undo | null> {
  await saveOpenNote();
  const n = await db.notes.get(item.noteId);
  if (!n || n.role === "viewer") return null;
  if (await hasLocalDoc(n.id)) {
    // A live note: change its Yjs document, which merges with everyone's edits. (Uploading the HTML
    // as well would add this device's offline edits to the note a second time.) The item stays where it
    // is: a re-sort here, merged with someone else's edits, could move items twice.
    const ld = await acquire(n.id);
    try {
      const body = tick(htmlOf(ld.doc), item, checked, null);
      if (body === null) return null;
      applyHtmlTo(ld.doc, body);
      await ld.save();
      await db.notes.update(n.id, { body });
    } finally {
      release(n.id);
    }
    void sendPendingDocs();
  } else {
    const body = tick(n.body, item, checked, listRulesOf(n));
    if (body === null) return null;
    await saveNoteBody(n.id, body);
  }
  return async () => void (await setFlaggedItemChecked(item, !checked));
}
