import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  type Folder,
  type Note,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  htmlToText,
  noteTitle,
} from "@quill/shared";

/**
 * Every write gets a monotonically increasing `seq`. Clients remember the
 * highest seq they've seen (their cursor) and pull everything newer.
 * Conflicts resolve last-writer-wins on `updatedAt`.
 */
export class NotesDB {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      INSERT OR IGNORE INTO meta (key, value) VALUES ('seq', 0);
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        seq INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        folder_id TEXT,
        body TEXT NOT NULL,
        title TEXT NOT NULL,
        plain TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        trashed_at INTEGER,
        deleted INTEGER NOT NULL DEFAULT 0,
        seq INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS notes_seq ON notes(seq);
      CREATE INDEX IF NOT EXISTS folders_seq ON folders(seq);
    `);
  }

  private nextSeq(): number {
    const row = this.db
      .prepare("UPDATE meta SET value = value + 1 WHERE key = 'seq' RETURNING value")
      .get() as { value: number };
    return row.value;
  }

  cursor(): number {
    return (this.db.prepare("SELECT value FROM meta WHERE key = 'seq'").get() as { value: number }).value;
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const r = fn();
      this.db.exec("COMMIT");
      return r;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  // ---- rows <-> objects ---------------------------------------------------

  private static folder(r: any): Folder {
    return { id: r.id, name: r.name, updatedAt: r.updated_at, deleted: !!r.deleted };
  }

  private static note(r: any): Note {
    return {
      id: r.id,
      folderId: r.folder_id ?? null,
      body: r.body,
      pinned: !!r.pinned,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      trashedAt: r.trashed_at ?? null,
      deleted: !!r.deleted,
    };
  }

  // ---- writes (all go through LWW) -----------------------------------------

  /** Returns the stored folder if it was newer than `f` (i.e. `f` was rejected). */
  putFolder(f: Folder): Folder | null {
    const existing = this.db.prepare("SELECT * FROM folders WHERE id = ?").get(f.id);
    if (existing && (existing as any).updated_at > f.updatedAt) return NotesDB.folder(existing);
    this.db
      .prepare(
        `INSERT INTO folders (id, name, updated_at, deleted, seq) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, updated_at=excluded.updated_at,
           deleted=excluded.deleted, seq=excluded.seq`,
      )
      .run(f.id, f.name, f.updatedAt, f.deleted ? 1 : 0, this.nextSeq());
    return null;
  }

  putNote(n: Note): Note | null {
    const existing = this.db.prepare("SELECT * FROM notes WHERE id = ?").get(n.id);
    if (existing && (existing as any).updated_at > n.updatedAt) return NotesDB.note(existing);
    const body = n.deleted ? "" : n.body;
    this.db
      .prepare(
        `INSERT INTO notes (id, folder_id, body, title, plain, pinned, created_at, updated_at, trashed_at, deleted, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET folder_id=excluded.folder_id, body=excluded.body, title=excluded.title,
           plain=excluded.plain, pinned=excluded.pinned, updated_at=excluded.updated_at,
           trashed_at=excluded.trashed_at, deleted=excluded.deleted, seq=excluded.seq`,
      )
      .run(
        n.id,
        n.folderId,
        body,
        noteTitle(body),
        htmlToText(body),
        n.pinned ? 1 : 0,
        n.createdAt,
        n.updatedAt,
        n.trashedAt,
        n.deleted ? 1 : 0,
        this.nextSeq(),
      );
    return null;
  }

  // ---- sync -----------------------------------------------------------------

  pull(since: number): SyncPullResponse {
    return {
      folders: this.db.prepare("SELECT * FROM folders WHERE seq > ? ORDER BY seq").all(since).map(NotesDB.folder),
      notes: this.db.prepare("SELECT * FROM notes WHERE seq > ? ORDER BY seq").all(since).map(NotesDB.note),
      cursor: this.cursor(),
    };
  }

  push(req: SyncPushRequest): SyncPushResponse {
    return this.tx(() => {
      const rejected: SyncPushResponse["rejected"] = { folders: [], notes: [] };
      for (const f of req.folders ?? []) {
        const r = this.putFolder(f);
        if (r) rejected.folders.push(r);
      }
      for (const n of req.notes ?? []) {
        const r = this.putNote(n);
        if (r) rejected.notes.push(r);
      }
      return { rejected, cursor: this.cursor() };
    });
  }

  // ---- queries used by the MCP tools ---------------------------------------

  listFolders(): Folder[] {
    return this.db.prepare("SELECT * FROM folders WHERE deleted = 0 ORDER BY name COLLATE NOCASE").all().map(NotesDB.folder);
  }

  findFolder(idOrName: string): Folder | undefined {
    const r = this.db
      .prepare("SELECT * FROM folders WHERE deleted = 0 AND (id = ? OR name = ? COLLATE NOCASE) LIMIT 1")
      .get(idOrName, idOrName);
    return r ? NotesDB.folder(r) : undefined;
  }

  getNote(id: string): Note | undefined {
    const r = this.db.prepare("SELECT * FROM notes WHERE id = ? AND deleted = 0").get(id);
    return r ? NotesDB.note(r) : undefined;
  }

  listNotes(opts: { folderId?: string | null; limit?: number; includeTrashed?: boolean } = {}): Note[] {
    const where = ["deleted = 0"];
    const args: (string | number)[] = [];
    if (!opts.includeTrashed) where.push("trashed_at IS NULL");
    if (opts.folderId !== undefined) {
      if (opts.folderId === null) where.push("folder_id IS NULL");
      else {
        where.push("folder_id = ?");
        args.push(opts.folderId);
      }
    }
    args.push(opts.limit ?? 50);
    return this.db
      .prepare(`SELECT * FROM notes WHERE ${where.join(" AND ")} ORDER BY pinned DESC, updated_at DESC LIMIT ?`)
      .all(...args)
      .map(NotesDB.note);
  }

  searchNotes(query: string, limit = 20): Note[] {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return this.listNotes({ limit });
    const where = terms.map(() => "plain LIKE ? ESCAPE '\\'").join(" AND ");
    const args = terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    return this.db
      .prepare(
        `SELECT * FROM notes WHERE deleted = 0 AND trashed_at IS NULL AND ${where}
         ORDER BY (title LIKE ? ESCAPE '\\') DESC, updated_at DESC LIMIT ?`,
      )
      .all(...args, args[0], limit)
      .map(NotesDB.note);
  }
}
