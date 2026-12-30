import type { DatabaseSync } from "node:sqlite";

/**
 * Schema changes, applied in order, each once, inside a transaction. The tables and columns created in
 * NotesDB's constructor are the baseline (they predate this list and stay idempotent); every change
 * from now on is a new entry here. Never edit an entry that has shipped: add another.
 */
export interface Migration {
  version: number;
  name: string;
  up(db: DatabaseSync): void;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "sharing: note members, per-person note state, display names",
    up(db) {
      db.exec(`
        -- Who can reach a note. The owner has a row too (notes.user_id stays the owner), so every
        -- read is one join. A removed member keeps a row marked removed, so the removal syncs.
        CREATE TABLE note_members (
          note_id    TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role       TEXT NOT NULL,
          added_by   TEXT,
          created_at INTEGER NOT NULL,
          removed    INTEGER NOT NULL DEFAULT 0,
          seq        INTEGER NOT NULL,
          PRIMARY KEY (note_id, user_id)
        );
        CREATE INDEX note_members_user_seq ON note_members(user_id, seq);

        -- Each person's own folder, pin, trash and reminder for a note. The source of truth for those fields;
        -- the owner's values are also copied to the notes table, so older code still reads them.
        CREATE TABLE note_user_state (
          note_id    TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          folder_id  TEXT,
          pinned     INTEGER NOT NULL DEFAULT 0,
          trashed_at INTEGER,
          remind_at  INTEGER,
          updated_at INTEGER NOT NULL,
          seq        INTEGER NOT NULL,
          PRIMARY KEY (note_id, user_id)
        );
        CREATE INDEX note_user_state_user_seq ON note_user_state(user_id, seq);

        -- Pulls look for notes changed since a cursor, across owners. Databases from before accounts
        -- existed already have this index.
        CREATE INDEX IF NOT EXISTS notes_seq ON notes(seq);

        ALTER TABLE notes ADD COLUMN last_editor_id TEXT;
        ALTER TABLE users ADD COLUMN display_name TEXT;

        -- Every existing note belongs to its owner alone. Rows keep the note's seq, so devices
        -- don't download everything again.
        INSERT INTO note_members (note_id, user_id, role, added_by, created_at, removed, seq)
          SELECT id, user_id, 'owner', NULL, created_at, 0, seq FROM notes
          WHERE user_id IS NOT NULL AND user_id IN (SELECT id FROM users);
        INSERT INTO note_user_state (note_id, user_id, folder_id, pinned, trashed_at, remind_at, updated_at, seq)
          SELECT id, user_id, folder_id, pinned, trashed_at, remind_at, updated_at, seq FROM notes
          WHERE user_id IS NOT NULL AND user_id IN (SELECT id FROM users);
      `);
    },
  },
  {
    version: 2,
    name: "sharing: invites by email",
    up(db) {
      db.exec(`
        -- An invite to an address with no account (yet). Claimed when an account verifies that
        -- address, or through the emailed link by an account that has verified it. Only the
        -- link token's hash is stored. One pending invite per note and address.
        CREATE TABLE note_invites (
          id          TEXT PRIMARY KEY,
          note_id     TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          email       TEXT NOT NULL,
          role        TEXT NOT NULL,
          token_hash  TEXT NOT NULL UNIQUE,
          invited_by  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          created_at  INTEGER NOT NULL,
          expires_at  INTEGER NOT NULL,
          accepted_by TEXT,
          accepted_at INTEGER
        );
        CREATE INDEX note_invites_email ON note_invites(email);
        CREATE UNIQUE INDEX note_invites_pending ON note_invites(note_id, email) WHERE accepted_at IS NULL;
      `);
    },
  },
  {
    version: 3,
    name: "sharing: publish to web",
    up(db) {
      db.exec(`
        -- A note published as a public page at /p/<token>. The token is kept as is, not hashed: the
        -- page is public by design, and the owner needs the link again to copy it. Unpublishing sets
        -- revoked_at (the link stays dead; publishing again makes a new one). taken_down_at marks a
        -- page removed for abuse, which also stops the note being published again.
        CREATE TABLE share_links (
          token          TEXT PRIMARY KEY,
          note_id        TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          kind           TEXT NOT NULL,
          created_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
          created_at     INTEGER NOT NULL,
          revoked_at     INTEGER,
          taken_down_at  INTEGER,
          views          INTEGER NOT NULL DEFAULT 0,
          last_viewed_at INTEGER
        );
        CREATE UNIQUE INDEX share_links_live ON share_links(note_id, kind) WHERE revoked_at IS NULL;
      `);
    },
  },
  {
    version: 4,
    name: "live editing: Yjs state per note",
    up(db) {
      // NULL until the note is first opened for live editing; the server converts it then, once.
      db.exec("ALTER TABLE notes ADD COLUMN ydoc BLOB");
    },
  },
  {
    version: 5,
    name: "edit links: who joined with one, and who the owner removed",
    up(db) {
      // An edit link (share_links kind 'edit') lets anyone signed in join as an editor. joined_by_link
      // tells the owner who came in that way; kicked stops someone the owner removed from simply
      // joining again with the same link (sharing with them directly clears it).
      db.exec(`
        ALTER TABLE note_members ADD COLUMN joined_by_link INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE note_members ADD COLUMN kicked INTEGER NOT NULL DEFAULT 0;
      `);
    },
  },
  {
    version: 6,
    name: "sharing: field values, list rules and templates are each person's own",
    up(db) {
      // Field values point at the person's own field definitions, and list rules and the template mark
      // are how they keep the note, so they live with the folder and pin. The notes table keeps the
      // owner's copy (the baseline adds those columns there). Existing values are the owner's.
      db.exec(`
        ALTER TABLE note_user_state ADD COLUMN fields TEXT;
        ALTER TABLE note_user_state ADD COLUMN list_rules TEXT;
        ALTER TABLE note_user_state ADD COLUMN template INTEGER NOT NULL DEFAULT 0;
        UPDATE note_user_state SET
          fields = (SELECT n.fields FROM notes n WHERE n.id = note_user_state.note_id),
          list_rules = (SELECT n.list_rules FROM notes n WHERE n.id = note_user_state.note_id),
          template = COALESCE((SELECT n.template FROM notes n WHERE n.id = note_user_state.note_id), 0)
        WHERE user_id = (SELECT n.user_id FROM notes n WHERE n.id = note_user_state.note_id);
      `);
    },
  },
  {
    version: 7,
    name: "version history: earlier texts of a note",
    up(db) {
      // One row per earlier text worth going back to (NotesDB.keepVersion decides). edited_at and
      // editor_id say when and by whom that text was written; replaced_at, when it stopped being the
      // note's text, which is also what decides whether someone it was shared with later may see it.
      // Deleting a note now clears its history and its Yjs state; notes already deleted lose the latter here.
      db.exec(`
        CREATE TABLE note_versions (
          id          INTEGER PRIMARY KEY AUTOINCREMENT,
          note_id     TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
          body        TEXT NOT NULL,
          editor_id   TEXT,
          edited_by   TEXT,
          edited_at   INTEGER NOT NULL,
          replaced_at INTEGER NOT NULL
        );
        CREATE INDEX note_versions_note ON note_versions(note_id, id);
        UPDATE notes SET ydoc = NULL WHERE deleted = 1;
      `);
    },
  },
];

/** Applies the migrations this database hasn't had yet. */
export function migrate(db: DatabaseSync, migrations: Migration[] = MIGRATIONS) {
  db.exec(`CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)`);
  const done = new Set((db.prepare("SELECT version FROM migrations").all() as { version: number }[]).map((r) => r.version));
  for (const m of [...migrations].sort((a, b) => a.version - b.version)) {
    if (done.has(m.version)) continue;
    db.exec("BEGIN IMMEDIATE");
    try {
      m.up(db);
      db.prepare("INSERT INTO migrations (version, name, applied_at) VALUES (?, ?, ?)").run(m.version, m.name, Date.now());
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw new Error(`Database migration ${m.version} (${m.name}) failed: ${(e as Error).message}`);
    }
  }
}
