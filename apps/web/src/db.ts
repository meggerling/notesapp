import Dexie, { type EntityTable } from "dexie";
import type { Folder, Note } from "@quill/shared";

/** `dirty` = 1 means changed locally and not yet accepted by the server. */
export type LocalNote = Note & { dirty: 0 | 1 };
export type LocalFolder = Folder & { dirty: 0 | 1 };

export const db = new Dexie("quill-notes") as Dexie & {
  notes: EntityTable<LocalNote, "id">;
  folders: EntityTable<LocalFolder, "id">;
  meta: EntityTable<{ key: string; value: number | string }, "key">;
};

db.version(1).stores({
  notes: "id, folderId, updatedAt, dirty",
  folders: "id, dirty",
  meta: "key",
});

export async function getCursor(): Promise<number> {
  return Number((await db.meta.get("cursor"))?.value ?? 0);
}

export async function setCursor(value: number) {
  await db.meta.put({ key: "cursor", value });
}
