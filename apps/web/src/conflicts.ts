import { newId, noteTitle } from "@quill/shared";
import { db, type LocalNote } from "./db";

/** Text that marks the copy of edits that couldn't be applied, in the note's title. */
export const CONFLICT_SUFFIX = " (conflicted copy)";
/** For text kept from a shared note this account lost access to. */
export const UNSHARED_SUFFIX = " (no longer shared)";

export function markConflicted(body: string, suffix = CONFLICT_SUFFIX): string {
  if (/^<h1>/i.test(body)) return body.replace(/<\/h1>/i, `${suffix}</h1>`);
  return `<h1>${noteTitle(body) || "Untitled"}${suffix}</h1>` + body;
}

/**
 * Keeps `body` (this device's text of `local`, which couldn't be applied to the note) as a new note of
 * this account's own, not shared with anyone, its title marked with `suffix`. Call inside a
 * transaction on db.notes, or on its own.
 */
export async function keepCopy(local: LocalNote, body: string, suffix: string) {
  const t = Date.now();
  const { role: _r, ownerId: _o, lastEditorId: _l, members: _m, ...own } = local;
  await db.notes.add({
    ...own,
    id: newId(),
    body: markConflicted(body, suffix),
    pinned: false,
    remindAt: null, // the original keeps the reminder; don't fire it twice
    createdAt: t,
    updatedAt: t,
    dirty: 1,
    bodyDirty: 1,
    baseUpdatedAt: null,
  });
}
