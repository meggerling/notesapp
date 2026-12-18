import Dexie, { type EntityTable } from "dexie";
import type { FieldDef, Folder, Note } from "@quill/shared";

/**
 * `dirty` = 1 means changed locally and not yet accepted by the server.
 * `baseUpdatedAt` is the server version the local copy started from (null: created on this device,
 * undefined: unknown, from before this was tracked). Sent with pushes so the server can tell when
 * someone else edited the note in the meantime.
 */
export type LocalNote = Note & { dirty: 0 | 1; baseUpdatedAt?: number | null };
export type LocalFolder = Folder & { dirty: 0 | 1 };
export type LocalField = FieldDef & { dirty: 0 | 1 };

export const db = new Dexie("quill-notes") as Dexie & {
  notes: EntityTable<LocalNote, "id">;
  folders: EntityTable<LocalFolder, "id">;
  fields: EntityTable<LocalField, "id">;
  meta: EntityTable<{ key: string; value: number | string }, "key">;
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

export async function getCursor(): Promise<number> {
  return Number((await db.meta.get("cursor"))?.value ?? 0);
}

export async function setCursor(value: number) {
  await db.meta.put({ key: "cursor", value });
}
