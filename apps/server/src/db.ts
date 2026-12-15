import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  type Folder,
  type Note,
  type PushNote,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  htmlToText,
  noteTitle,
} from "@quill/shared";

/** A device registered for push notifications, tied to the session that registered it. */
export interface Device {
  token: string;
  userId: string;
  sessionHash: string;
  platform: string;
  alerts: boolean;
}

/**
 * Called after a write is accepted. `origin` is the session hash of the device that wrote it
 * (null: Claude/ChatGPT or another server-side writer), so that device isn't told about its own edit.
 */
export type ChangeListener = (userId: string, origin: string | null, noteIds: string[]) => void;

export interface User {
  id: string;
  username: string;
  createdAt: number;
}

/**
 * Every write gets a monotonically increasing `seq`. Clients remember the
 * highest seq they've seen (their cursor) and pull everything newer.
 * Note edits carry the version they started from, so concurrent edits are detected (see putNote);
 * folders, and notes from older clients, resolve last-writer-wins on `updatedAt`.
 *
 * All note and folder data is scoped to a user. Ids are random UUIDs; a write
 * to an id owned by another user is ignored, so ids can't be used to reach
 * someone else's notes.
 */
export class NotesDB {
  private db: DatabaseSync;
  /** Set by the app to send push notifications to the user's other devices. */
  onChange?: ChangeListener;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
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
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS connector_keys (
        key_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL
      );
      -- Push tokens live and die with the session that registered them: signing out, a revoked or
      -- expired session and account deletion all remove them.
      CREATE TABLE IF NOT EXISTS devices (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
        platform TEXT NOT NULL,
        alerts INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);
    `);
    // Databases from before accounts existed: add the owner column. Rows with a
    // NULL owner are claimed by the first account (see createUser).
    for (const table of ["notes", "folders"]) {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === "user_id")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN user_id TEXT`);
    }
    const noteCols = this.db.prepare("PRAGMA table_info(notes)").all() as { name: string }[];
    if (!noteCols.some((c) => c.name === "remind_at")) this.db.exec("ALTER TABLE notes ADD COLUMN remind_at INTEGER");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS notes_user_seq ON notes(user_id, seq);
      CREATE INDEX IF NOT EXISTS folders_user_seq ON folders(user_id, seq);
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

  // ---- users, sessions, connector keys ----------------------------------------

  userCount(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
  }

  /** Creates a user. The very first account also takes ownership of notes from before accounts existed. */
  createUser(id: string, username: string, passwordHash: string): User {
    return this.tx(() => {
      const first = this.userCount() === 0;
      const now = Date.now();
      this.db
        .prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)")
        .run(id, username, passwordHash, now);
      if (first) {
        // Bump seq so devices that already synced these rows see them again under the new owner.
        for (const table of ["notes", "folders"]) {
          const ids = this.db.prepare(`SELECT id FROM ${table} WHERE user_id IS NULL`).all() as { id: string }[];
          for (const r of ids) {
            this.db.prepare(`UPDATE ${table} SET user_id = ?, seq = ? WHERE id = ?`).run(id, this.nextSeq(), r.id);
          }
        }
      }
      return { id, username, createdAt: now };
    });
  }

  findUserByName(username: string): (User & { passwordHash: string }) | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE username = ?").get(username) as any;
    return r ? { id: r.id, username: r.username, createdAt: r.created_at, passwordHash: r.password_hash } : undefined;
  }

  getUser(id: string): (User & { passwordHash: string }) | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as any;
    return r ? { id: r.id, username: r.username, createdAt: r.created_at, passwordHash: r.password_hash } : undefined;
  }

  /** The earliest account: the owner of data from the single-user days. */
  firstUser(): User | undefined {
    const r = this.db.prepare("SELECT * FROM users ORDER BY created_at, rowid LIMIT 1").get() as any;
    return r ? { id: r.id, username: r.username, createdAt: r.created_at } : undefined;
  }

  /**
   * The account the old shared QUILL_TOKEN acts as: the first account, which took over the notes
   * from before accounts existed. Once that account is deleted the old token is retired for good,
   * so it can never start reaching whichever account is now the oldest.
   */
  legacyTokenOwner(): string | undefined {
    const retired = this.db.prepare("SELECT 1 FROM meta WHERE key = 'legacy_token_retired'").get();
    return retired ? undefined : this.firstUser()?.id;
  }

  /** Permanently deletes an account with all its notes, folders, sessions and connector link. */
  deleteUser(userId: string) {
    this.tx(() => {
      if (this.legacyTokenOwner() === userId) {
        this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_token_retired', 1)").run();
      }
      this.db.prepare("DELETE FROM notes WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM folders WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM devices WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM connector_keys WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    });
  }

  setPassword(userId: string, passwordHash: string) {
    this.db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(passwordHash, userId);
  }

  createSession(tokenHash: string, userId: string, ttlMs: number) {
    const now = Date.now();
    this.db
      .prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
      .run(tokenHash, userId, now, now + ttlMs);
  }

  /** Returns the session's user and extends the session (sliding expiry). */
  useSession(tokenHash: string, ttlMs: number): string | undefined {
    const now = Date.now();
    const r = this.db.prepare("SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").get(tokenHash) as any;
    if (!r) return undefined;
    if (r.expires_at < now) {
      this.deleteSession(tokenHash);
      return undefined;
    }
    // Only write when at least a day has passed, to keep reads cheap.
    if (r.expires_at - now < ttlMs - 86_400_000) {
      this.db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run(now + ttlMs, tokenHash);
    }
    return r.user_id;
  }

  deleteSession(tokenHash: string) {
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  /** Signs out every device except the one making the request. */
  deleteOtherSessions(userId: string, keepTokenHash: string) {
    this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, keepTokenHash);
  }

  /** One connector key per user: creating a new one revokes the old one. */
  replaceConnectorKey(userId: string, keyHash: string) {
    this.tx(() => {
      this.db.prepare("DELETE FROM connector_keys WHERE user_id = ?").run(userId);
      this.db.prepare("INSERT INTO connector_keys (key_hash, user_id, created_at) VALUES (?, ?, ?)").run(keyHash, userId, Date.now());
    });
  }

  connectorKeyInfo(userId: string): { createdAt: number } | undefined {
    const r = this.db.prepare("SELECT created_at FROM connector_keys WHERE user_id = ?").get(userId) as any;
    return r ? { createdAt: r.created_at } : undefined;
  }

  revokeConnectorKey(userId: string) {
    this.db.prepare("DELETE FROM connector_keys WHERE user_id = ?").run(userId);
  }

  userForConnectorKey(keyHash: string): string | undefined {
    return (this.db.prepare("SELECT user_id FROM connector_keys WHERE key_hash = ?").get(keyHash) as any)?.user_id;
  }

  // ---- push devices -------------------------------------------------------------------

  /** Registers (or moves) a push token to this session. A token belongs to one device, so one row. */
  putDevice(userId: string, sessionHash: string, token: string, platform: string, alerts: boolean) {
    this.db
      .prepare(
        `INSERT INTO devices (token, user_id, session_hash, platform, alerts, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(token) DO UPDATE SET user_id=excluded.user_id, session_hash=excluded.session_hash,
           platform=excluded.platform, alerts=excluded.alerts, updated_at=excluded.updated_at`,
      )
      .run(token, userId, sessionHash, platform, alerts ? 1 : 0, Date.now());
  }

  /** Removes a token, only if it belongs to this user. */
  deleteDevice(userId: string, token: string) {
    this.db.prepare("DELETE FROM devices WHERE token = ? AND user_id = ?").run(token, userId);
  }

  /** APNs said the token is no longer valid (app removed, token rotated). */
  forgetDeviceToken(token: string) {
    this.db.prepare("DELETE FROM devices WHERE token = ?").run(token);
  }

  devices(userId: string): Device[] {
    return (this.db.prepare("SELECT * FROM devices WHERE user_id = ?").all(userId) as any[]).map((r) => ({
      token: r.token,
      userId: r.user_id,
      sessionHash: r.session_hash,
      platform: r.platform,
      alerts: !!r.alerts,
    }));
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
      remindAt: r.remind_at ?? null,
    };
  }

  // ---- writes (all go through LWW) -----------------------------------------

  /**
   * Returns the stored folder if it was newer than `f` (i.e. `f` was rejected).
   * Writes to an id owned by someone else are dropped.
   */
  putFolder(userId: string, f: Folder, origin: string | null = null): Folder | null {
    const existing = this.db.prepare("SELECT * FROM folders WHERE id = ?").get(f.id) as any;
    if (existing && existing.user_id !== userId) return null;
    if (existing && existing.updated_at > f.updatedAt) return NotesDB.folder(existing);
    this.db
      .prepare(
        `INSERT INTO folders (id, user_id, name, updated_at, deleted, seq) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, updated_at=excluded.updated_at,
           deleted=excluded.deleted, seq=excluded.seq`,
      )
      .run(f.id, userId, f.name, f.updatedAt, f.deleted ? 1 : 0, this.nextSeq());
    this.onChange?.(userId, origin, []);
    return null;
  }

  /**
   * Returns the stored note when `n` wasn't stored exactly as sent (the caller hands it back to the
   * device). With `baseUpdatedAt`, an edit is only taken if the note hasn't changed since that
   * version; this doesn't depend on device clocks, which drift on devices that were offline.
   */
  putNote(userId: string, pushed: PushNote, origin: string | null = null): Note | null {
    const { baseUpdatedAt, ...rest } = pushed;
    let n: Note = rest;
    const existing = this.db.prepare("SELECT * FROM notes WHERE id = ?").get(n.id) as any;
    if (existing && existing.user_id !== userId) return null;
    let adjusted = false;
    if (existing && baseUpdatedAt !== undefined) {
      if (existing.updated_at !== baseUpdatedAt) return NotesDB.note(existing);
      // Fast-forward from the version the device saw. Keep updatedAt increasing even if its clock is behind.
      if (n.updatedAt <= existing.updated_at) {
        n = { ...n, updatedAt: existing.updated_at + 1 };
        adjusted = true;
      }
    } else if (existing && existing.updated_at > n.updatedAt) return NotesDB.note(existing);
    const body = n.deleted ? "" : n.body;
    // Clients from before reminders existed don't send the field: keep the stored reminder.
    if (n.remindAt === undefined) n = { ...n, remindAt: existing?.remind_at ?? null };
    const remindAt = n.deleted || typeof n.remindAt !== "number" || !Number.isFinite(n.remindAt) ? null : n.remindAt;
    this.db
      .prepare(
        `INSERT INTO notes (id, user_id, folder_id, body, title, plain, pinned, created_at, updated_at, trashed_at, deleted, remind_at, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET folder_id=excluded.folder_id, body=excluded.body, title=excluded.title,
           plain=excluded.plain, pinned=excluded.pinned, updated_at=excluded.updated_at,
           trashed_at=excluded.trashed_at, deleted=excluded.deleted, remind_at=excluded.remind_at, seq=excluded.seq`,
      )
      .run(
        n.id,
        userId,
        n.folderId,
        body,
        noteTitle(body),
        htmlToText(body),
        n.pinned ? 1 : 0,
        n.createdAt,
        n.updatedAt,
        n.trashedAt,
        n.deleted ? 1 : 0,
        remindAt,
        this.nextSeq(),
      );
    this.onChange?.(userId, origin, [n.id]);
    return adjusted ? { ...n, body, remindAt } : null;
  }

  // ---- sync -----------------------------------------------------------------

  pull(userId: string, since: number): SyncPullResponse {
    return {
      folders: this.db
        .prepare("SELECT * FROM folders WHERE user_id = ? AND seq > ? ORDER BY seq")
        .all(userId, since)
        .map(NotesDB.folder),
      notes: this.db
        .prepare("SELECT * FROM notes WHERE user_id = ? AND seq > ? ORDER BY seq")
        .all(userId, since)
        .map(NotesDB.note),
      cursor: this.cursor(),
    };
  }

  /** `origin`: the pushing device's session hash, so it isn't notified of its own edits. */
  push(userId: string, req: SyncPushRequest, origin: string | null = null): SyncPushResponse {
    return this.tx(() => {
      const rejected: SyncPushResponse["rejected"] = { folders: [], notes: [] };
      for (const f of req.folders ?? []) {
        const r = this.putFolder(userId, f, origin);
        if (r) rejected.folders.push(r);
      }
      for (const n of req.notes ?? []) {
        const r = this.putNote(userId, n, origin);
        if (r) rejected.notes.push(r);
      }
      return { rejected, cursor: this.cursor() };
    });
  }

  // ---- queries used by the MCP tools ---------------------------------------

  listFolders(userId: string): Folder[] {
    return this.db
      .prepare("SELECT * FROM folders WHERE user_id = ? AND deleted = 0 ORDER BY name COLLATE NOCASE")
      .all(userId)
      .map(NotesDB.folder);
  }

  findFolder(userId: string, idOrName: string): Folder | undefined {
    const r = this.db
      .prepare("SELECT * FROM folders WHERE user_id = ? AND deleted = 0 AND (id = ? OR name = ? COLLATE NOCASE) LIMIT 1")
      .get(userId, idOrName, idOrName);
    return r ? NotesDB.folder(r) : undefined;
  }

  getNote(userId: string, id: string): Note | undefined {
    const r = this.db.prepare("SELECT * FROM notes WHERE user_id = ? AND id = ? AND deleted = 0").get(userId, id);
    return r ? NotesDB.note(r) : undefined;
  }

  listNotes(userId: string, opts: { folderId?: string | null; limit?: number; includeTrashed?: boolean } = {}): Note[] {
    const where = ["user_id = ?", "deleted = 0"];
    const args: (string | number)[] = [userId];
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

  searchNotes(userId: string, query: string, limit = 20): Note[] {
    const terms = query.trim().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return this.listNotes(userId, { limit });
    const where = terms.map(() => "plain LIKE ? ESCAPE '\\'").join(" AND ");
    const args = terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    return this.db
      .prepare(
        `SELECT * FROM notes WHERE user_id = ? AND deleted = 0 AND trashed_at IS NULL AND ${where}
         ORDER BY (title LIKE ? ESCAPE '\\') DESC, updated_at DESC LIMIT ?`,
      )
      .all(userId, ...args, args[0], limit)
      .map(NotesDB.note);
  }
}
