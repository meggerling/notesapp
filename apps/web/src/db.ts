import Dexie, { type EntityTable } from "dexie";
import type { FieldDef, Folder, Note, SharedNote } from "@quill/shared";
import type { StoredDoc } from "./liveDoc";

/**
 * `dirty` = 1 means changed locally and not yet accepted by the server.
 * `baseUpdatedAt` is the server version the local copy started from (null: created on this device,
 * undefined: unknown, from before this was tracked). Sent with pushes so the server can tell when
 * someone else edited the note in the meantime.
 * `bodyDirty` = 0 means the text hasn't changed here since the last sync (only the folder, pin, trash
 * or reminder did), so the upload leaves the text out and someone else's edit isn't a conflict.
 * Unknown (records from before it was tracked) counts as changed.
 * `role`, `ownerId`, `lastEditorId` and `members` come from the server (sync v2); a note without a
 * role is this account's own.
 */
export type LocalNote = Note &
  Partial<Pick<SharedNote, "role" | "ownerId" | "lastEditorId" | "members">> & {
    dirty: 0 | 1;
    baseUpdatedAt?: number | null;
    bodyDirty?: 0 | 1;
  };

/** Someone else's note, shared with this account. */
export const sharedWithMe = (n: Pick<LocalNote, "role">) => !!n.role && n.role !== "owner";
/** This account's note, shared with others. */
export const sharedByMe = (n: Pick<LocalNote, "role" | "members">) => !sharedWithMe(n) && (n.members?.length ?? 0) > 1;
export const viewOnly = (n: Pick<LocalNote, "role">) => n.role === "viewer";
/**
 * Someone besides the owner can edit the note. Such a note is always edited live (Yjs), on every
 * device: two people editing its HTML would make conflicted copies. Only a server with live editing
 * on lets the owner give edit access, so the server is known to have /collab.
 */
export const editedTogether = (n: Pick<LocalNote, "role" | "members">) =>
  n.role === "editor" || !!n.members?.some((m) => m.role === "editor");
/** The name of whoever shared a note with this account. */
export const ownerName = (n: Pick<LocalNote, "ownerId" | "members">) => n.members?.find((m) => m.userId === n.ownerId)?.name ?? "someone";
export type LocalFolder = Folder & { dirty: 0 | 1 };
export type LocalField = FieldDef & { dirty: 0 | 1 };

export const db = new Dexie("quill-notes") as Dexie & {
  notes: EntityTable<LocalNote, "id">;
  folders: EntityTable<LocalFolder, "id">;
  fields: EntityTable<LocalField, "id">;
  meta: EntityTable<{ key: string; value: number | string }, "key">;
  /** Live notes' Yjs documents (liveDoc.ts), for notes opened live on this device. */
  ydocs: EntityTable<StoredDoc, "id">;
};

db.version(1).stores({
  notes: "id, folderId, updatedAt, dirty",
  folders: "id, dirty",
  meta: "key",
});

// Synced notes match the server, so their own version is their base. Unsynced ones stay unknown and
// upload with last-writer-wins, as before.
db.version(2)
  .stores({ notes: "id, folderId, updatedAt, dirty", folders: "id, dirty", meta: "key" })
  .upgrade((tx) =>
    tx
      .table("notes")
      .toCollection()
      .modify((n: LocalNote) => {
        if (n.dirty === 0) n.baseUpdatedAt = n.updatedAt;
      }),
  );

// Fields (see @quill/shared fields.ts): definitions sync like folders.
db.version(3).stores({ notes: "id, folderId, updatedAt, dirty", folders: "id, dirty", fields: "id, dirty", meta: "key" });

// Live notes' Yjs documents (liveDoc.ts). Tables a version doesn't list are kept.
db.version(4).stores({ ydocs: "id, pending" });

export async function getCursor(): Promise<number> {
  return Number((await db.meta.get("cursor"))?.value ?? 0);
}

export async function setCursor(value: number) {
  await db.meta.put({ key: "cursor", value });
}
