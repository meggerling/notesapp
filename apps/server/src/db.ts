import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  ASSISTANT_NAMES,
  FOLDER_INKS,
  NOTE_ROLES,
  cleanFieldDef,
  cleanListRules,
  cleanNoteFields,
  fieldKey,
  parseListRules,
  findOption,
  sortFields,
  type FieldDef,
  type NoteFields,
  isFolderIcon,
  sortFolders,
  type Assistant,
  type Folder,
  type FolderInk,
  type Note,
  type NoteMember,
  type NoteRole,
  type PushNote,
  type PushNoteV2,
  type SharedNote,
  type SyncPullResponse,
  type SyncPullResponseV2,
  type SyncPushRequest,
  type SyncPushRequestV2,
  type SyncPushResponse,
  type SyncPushResponseV2,
  htmlToText,
  noteTags,
  noteTitle,
  tagKey,
  tagWithin,
} from "@quill/shared";
import { migrate } from "./migrations.ts";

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
  /** Lower-cased. Unverified until the owner enters the code we emailed. */
  email: string | null;
  emailVerified: boolean;
  /** Shown to people the user shares notes with. null: the username is shown. */
  displayName: string | null;
  /** False for accounts made with Google (or another provider) that never set a password. */
  hasPassword: boolean;
}

export interface AppleLink {
  sub: string;
  userId: string;
  clientId: string;
  refreshToken: string | null;
}

/** passwordHash is "" when the account has no password. */
export type UserWithHash = User & { passwordHash: string };
/** A note's public page (publish to web). */
export interface PublishedLink {
  token: string;
  createdAt: number;
  views: number;
}
export type CodePurpose = "verify" | "reset" | "confirm";

/** A sign-in provider account (Google, later Apple and Microsoft) linked to a user. */
export interface Identity {
  provider: string;
  subject: string;
  userId: string;
  email: string | null;
  createdAt: number;
}

export interface OAuthState {
  provider: string;
  codeVerifier: string;
  nonce: string;
  returnTo: string;
  /** Set when a signed-in user is adding this provider to their account. */
  linkUserId: string | null;
}

/** Sync v2 with field definitions, which are each person's own (as in sync v1). */
export type PullV2 = SyncPullResponseV2 & { fields: FieldDef[] };
export type PushRequestV2 = SyncPushRequestV2 & { fields?: FieldDef[] };
export type PushResponseV2 = SyncPushResponseV2 & { rejected: SyncPushResponseV2["rejected"] & { fields: FieldDef[] } };

const toUser = (r: any): UserWithHash => ({
  id: r.id,
  username: r.username,
  createdAt: r.created_at,
  email: r.email ?? null,
  emailVerified: !!r.email_verified,
  displayName: r.display_name ?? null,
  hasPassword: !!r.password_hash,
  passwordHash: r.password_hash,
});

const toIdentity = (r: any): Identity => ({
  provider: r.provider,
  subject: r.subject,
  userId: r.user_id,
  email: r.email ?? null,
  createdAt: r.created_at,
});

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
export interface OAuthTokenRow {
  /** Set on tokens read back. */
  createdAt?: number;
  kind: "access" | "refresh";
  /** Tokens from one "Allow" share a grant, so refreshing or revoking acts on all of them. */
  grantId: string;
  clientId: string;
  userId: string;
  scopes: string[];
  resource: string | null;
  expiresAt: number;
}

/** An earlier text of a note, and who wrote it when. */
export interface NoteVersion {
  id: number;
  body: string;
  editorId: string | null;
  editor: string | null;
  editedBy: Note["editedBy"];
  editedAt: number;
}

/** How long one stretch of editing goes on before the text is kept as a version again. */
const VERSION_GAP = 10 * 60_000;
/** Sooner when someone else takes over. Not at once: two people typing together take turns all the time. */
const VERSION_GAP_OTHER = 2 * 60_000;
const VERSION_MAX = 100;
const VERSION_MAX_AGE = 90 * 86_400_000;

export class NotesDB {
  private db: DatabaseSync;
  /** Set by the app to send push notifications to the user's devices. */
  onChange?: ChangeListener;
  /**
   * Called after a note's text was replaced through sync or an AI tool, so a note that's edited live
   * (Yjs, collab.ts) takes the change into its document too.
   */
  onBodyWritten?: (noteId: string, body: string, userId: string) => void;
  /** Someone's access to a note changed (role changed, removed, left): live editing closes their connection. */
  onAccessChanged?: (noteId: string, userId: string) => void;
  /** Stores a note that's open for live editing as it is now: the stored text can be seconds behind it. */
  storeOpenNote?: (noteId: string) => void;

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
      -- Sign in with Apple: the Apple ID's stable subject, never its email. Accounts made this
      -- way have an empty password_hash. The refresh token lets deletion revoke access at Apple.
      CREATE TABLE IF NOT EXISTS apple_accounts (
        sub TEXT PRIMARY KEY,
        user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        refresh_token TEXT,
        created_at INTEGER NOT NULL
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
    // Who made a note's latest change (an AI assistant, or NULL for the user), and folder colours.
    const addColumn = (table: string, column: string, type: string) => {
      const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!cols.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    };
    addColumn("notes", "edited_by", "TEXT");
    addColumn("folders", "color", "TEXT");
    addColumn("users", "email", "TEXT");
    addColumn("users", "email_verified", "INTEGER NOT NULL DEFAULT 0");
    addColumn("notes", "remind_at", "INTEGER");
    addColumn("notes", "template", "INTEGER NOT NULL DEFAULT 0");
    // Where a folder goes in the sidebar, and its symbol.
    addColumn("folders", "sort_order", "REAL");
    addColumn("folders", "icon", "TEXT");
    addColumn("folders", "query", "TEXT");
    addColumn("folders", "list_rules", "TEXT");
    // Field values on notes (JSON: field id → option ids), and the fields themselves (see fields.ts).
    addColumn("notes", "fields", "TEXT");
    // A note's own list rules, where they differ from the owner's defaults (JSON; see listRules.ts).
    addColumn("notes", "list_rules", "TEXT");
    this.db.exec(`
      -- A verified address belongs to one account; unverified claims can overlap until one is verified.
      CREATE UNIQUE INDEX IF NOT EXISTS users_verified_email ON users(email) WHERE email_verified = 1;
      CREATE INDEX IF NOT EXISTS users_email ON users(email);
      -- One live code per account and purpose. Only a hash is stored.
      CREATE TABLE IF NOT EXISTS email_codes (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        purpose TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        email TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, purpose)
      );
      -- Sign-in providers. Keyed by the provider's own account id, never by email.
      CREATE TABLE IF NOT EXISTS identities (
        provider TEXT NOT NULL,
        subject TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (provider, subject),
        UNIQUE (user_id, provider)
      );
      -- A sign-in in progress (a few minutes at most). Kept here, not in a cookie, because
      -- Apple returns with a cross-site POST that drops SameSite cookies.
      CREATE TABLE IF NOT EXISTS oauth_states (
        state_hash TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        code_verifier TEXT NOT NULL,
        nonce TEXT NOT NULL,
        return_to TEXT NOT NULL,
        link_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      -- One-time codes the app swaps for a session after a provider sign-in, so session
      -- tokens never appear in a URL.
      CREATE TABLE IF NOT EXISTS login_codes (
        code_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS notes_user_seq ON notes(user_id, seq);
      CREATE INDEX IF NOT EXISTS folders_user_seq ON folders(user_id, seq);
      CREATE TABLE IF NOT EXISTS fields (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        multi INTEGER NOT NULL DEFAULT 0,
        options TEXT NOT NULL DEFAULT '[]',
        sort_order REAL,
        updated_at INTEGER NOT NULL,
        deleted INTEGER NOT NULL DEFAULT 0,
        seq INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS fields_user_seq ON fields(user_id, seq);

      -- OAuth for AI connectors (ChatGPT apps, Claude connectors). Secrets are stored as SHA-256 only.
      -- Apps that registered themselves (dynamic client registration); info is the registration as JSON.
      CREATE TABLE IF NOT EXISTS oauth_clients (
        client_id TEXT PRIMARY KEY,
        info TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      -- An app asked to connect and the person hasn't answered yet. params: the authorize request as JSON.
      CREATE TABLE IF NOT EXISTS oauth_requests (
        id_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
        params TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      -- One-time codes handed back to the app after the person allows it.
      CREATE TABLE IF NOT EXISTS oauth_codes (
        code_hash TEXT PRIMARY KEY,
        client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        params TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      -- Access and refresh tokens. A grant is one "Allow": its tokens are refreshed and revoked together.
      CREATE TABLE IF NOT EXISTS oauth_tokens (
        token_hash TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        grant_id TEXT NOT NULL,
        client_id TEXT NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        scopes TEXT NOT NULL,
        resource TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS oauth_tokens_grant ON oauth_tokens(grant_id);
      CREATE INDEX IF NOT EXISTS oauth_tokens_user ON oauth_tokens(user_id);
    `);
    migrate(this.db);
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

  /**
   * Creates a user. The very first account also takes ownership of notes from before accounts existed.
   * With `apple`, the account is linked to that Apple ID in the same transaction (and has no password).
   */
  createUser(
    id: string,
    username: string,
    passwordHash: string,
    email: string | null = null,
    apple?: { sub: string; clientId: string },
  ): User {
    return this.tx(() => {
      const first = this.userCount() === 0;
      const now = Date.now();
      this.db
        .prepare("INSERT INTO users (id, username, password_hash, created_at, email) VALUES (?, ?, ?, ?, ?)")
        .run(id, username, passwordHash, now, email);
      if (apple) {
        this.db
          .prepare("INSERT INTO apple_accounts (sub, user_id, client_id, created_at) VALUES (?, ?, ?, ?)")
          .run(apple.sub, id, apple.clientId, now);
      }
      if (first) {
        // Bump seq so devices that already synced these rows see them again under the new owner.
        for (const table of ["notes", "folders"]) {
          const ids = this.db.prepare(`SELECT id FROM ${table} WHERE user_id IS NULL`).all() as { id: string }[];
          for (const r of ids) {
            this.db.prepare(`UPDATE ${table} SET user_id = ?, seq = ? WHERE id = ?`).run(id, this.nextSeq(), r.id);
          }
        }
      }
      if (first) {
        // Those notes are the new account's alone.
        const claimed = this.db.prepare("SELECT * FROM notes WHERE user_id = ?").all(id) as any[];
        for (const n of claimed) this.claimNote(n, id);
      }
      return { id, username, createdAt: now, email, emailVerified: false, displayName: null, hasPassword: !!passwordHash };
    });
  }

  findUserByName(username: string): UserWithHash | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE username = ?").get(username) as any;
    return r ? toUser(r) : undefined;
  }

  getUser(id: string): UserWithHash | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as any;
    return r ? toUser(r) : undefined;
  }

  /** The account that has verified this address, if any. */
  findUserByVerifiedEmail(email: string): UserWithHash | undefined {
    const r = this.db.prepare("SELECT * FROM users WHERE email = ? AND email_verified = 1").get(email) as any;
    return r ? toUser(r) : undefined;
  }

  /** Accounts that entered this address but haven't verified it yet (a few at most). */
  findUsersByUnverifiedEmail(email: string): UserWithHash[] {
    return (this.db.prepare("SELECT * FROM users WHERE email = ? AND email_verified = 0 LIMIT 5").all(email) as any[]).map(toUser);
  }

  /** Sets a new, unverified address and drops any codes sent to the old one. */
  setEmail(userId: string, email: string) {
    this.tx(() => {
      this.db.prepare("UPDATE users SET email = ?, email_verified = 0 WHERE id = ?").run(email, userId);
      this.db.prepare("DELETE FROM email_codes WHERE user_id = ?").run(userId);
    });
  }

  /** Marks the address verified, and removes the same unverified address from any other account. */
  markEmailVerified(userId: string, email: string) {
    this.tx(() => {
      this.db.prepare("UPDATE users SET email = NULL WHERE email = ? AND email_verified = 0 AND id != ?").run(email, userId);
      this.db.prepare("UPDATE users SET email_verified = 1 WHERE id = ? AND email = ?").run(userId, email);
    });
  }

  /** Stores a one-time code (its hash), replacing any earlier one for the same purpose. */
  putEmailCode(userId: string, purpose: CodePurpose, codeHash: string, email: string, ttlMs: number) {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO email_codes (user_id, purpose, code_hash, email, expires_at, attempts) VALUES (?, ?, ?, ?, ?, 0)",
      )
      .run(userId, purpose, codeHash, email, Date.now() + ttlMs);
  }

  getEmailCode(userId: string, purpose: CodePurpose) {
    const r = this.db.prepare("SELECT * FROM email_codes WHERE user_id = ? AND purpose = ?").get(userId, purpose) as any;
    if (!r) return undefined;
    return { codeHash: r.code_hash as string, email: r.email as string, expiresAt: r.expires_at as number, attempts: r.attempts as number };
  }

  countEmailCodeAttempt(userId: string, purpose: CodePurpose) {
    this.db.prepare("UPDATE email_codes SET attempts = attempts + 1 WHERE user_id = ? AND purpose = ?").run(userId, purpose);
  }

  deleteEmailCode(userId: string, purpose: CodePurpose) {
    this.db.prepare("DELETE FROM email_codes WHERE user_id = ? AND purpose = ?").run(userId, purpose);
  }

  /** Signs out every device (after a password reset), and every app connected with OAuth. */
  deleteAllSessions(userId: string) {
    this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
    this.db.prepare("DELETE FROM oauth_tokens WHERE user_id = ?").run(userId);
  }

  /** The earliest account: the owner of data from the single-user days. */
  firstUser(): User | undefined {
    const r = this.db.prepare("SELECT * FROM users ORDER BY created_at, rowid LIMIT 1").get() as any;
    return r ? toUser(r) : undefined;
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

  /**
   * Permanently deletes an account with all its notes, folders, sessions and connector link.
   * Its notes that others have access to are deleted for them too, as tombstones their devices pick
   * up; notes shared with it lose it from their member lists.
   */
  deleteUser(userId: string) {
    this.tx(() => {
      if (this.legacyTokenOwner() === userId) {
        this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_token_retired', 1)").run();
      }
      const othersUse = `EXISTS (SELECT 1 FROM note_members o WHERE o.note_id = notes.id AND o.user_id != ? AND o.removed = 0)`;
      const shared = this.db
        .prepare(`SELECT id FROM notes WHERE user_id = ? AND deleted = 0 AND ${othersUse}`)
        .all(userId, userId) as { id: string }[];
      for (const { id } of shared) {
        this.tombstone(id);
        this.notify(this.activeMembers(id).filter((m) => m !== userId), null, [id]);
      }
      this.db.prepare(`DELETE FROM notes WHERE user_id = ? AND NOT ${othersUse}`).run(userId, userId);
      // Notes shared with this account: their other members see the member list change.
      const joined = this.db
        .prepare("SELECT note_id FROM note_members WHERE user_id = ? AND role != 'owner' AND removed = 0")
        .all(userId) as { note_id: string }[];
      for (const { note_id } of joined) {
        this.touchNote(note_id);
        this.onAccessChanged?.(note_id, userId);
        this.notify(this.activeMembers(note_id).filter((m) => m !== userId), null, []);
      }
      this.db.prepare("DELETE FROM note_members WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM note_user_state WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM folders WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM fields WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM devices WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM connector_keys WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM apple_accounts WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM email_codes WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM identities WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM oauth_states WHERE link_user_id = ?").run(userId);
      this.db.prepare("DELETE FROM login_codes WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM oauth_codes WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM oauth_tokens WHERE user_id = ?").run(userId);
      this.db.prepare("DELETE FROM users WHERE id = ?").run(userId);
    });
  }

  /** The Apple ID linked to an account, looked up by Apple's `sub` or by user. */
  appleLink(by: { sub: string } | { userId: string }): AppleLink | undefined {
    const r = ("sub" in by
      ? this.db.prepare("SELECT * FROM apple_accounts WHERE sub = ?").get(by.sub)
      : this.db.prepare("SELECT * FROM apple_accounts WHERE user_id = ?").get(by.userId)) as any;
    return r ? { sub: r.sub, userId: r.user_id, clientId: r.client_id, refreshToken: r.refresh_token ?? null } : undefined;
  }

  setAppleRefreshToken(sub: string, refreshToken: string) {
    this.db.prepare("UPDATE apple_accounts SET refresh_token = ? WHERE sub = ?").run(refreshToken, sub);
  }

  /** null (or blank) goes back to showing the username. */
  /** Notes shared with others carry this name in their member lists, so their members re-download them. */
  setDisplayName(userId: string, displayName: string | null) {
    this.tx(() => {
      this.db.prepare("UPDATE users SET display_name = ? WHERE id = ?").run(displayName?.trim() || null, userId);
      const shared = this.db
        .prepare(
          `SELECT m.note_id FROM note_members m JOIN notes n ON n.id = m.note_id
           WHERE m.user_id = ? AND m.removed = 0 AND n.deleted = 0
             AND EXISTS (SELECT 1 FROM note_members o WHERE o.note_id = m.note_id AND o.user_id != ? AND o.removed = 0)`,
        )
        .all(userId, userId) as { note_id: string }[];
      for (const { note_id } of shared) {
        this.touchNote(note_id);
        this.notify(this.activeMembers(note_id).filter((m) => m !== userId), null, []);
      }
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

  /** When the session was created (signed in), to allow sensitive changes soon after a fresh sign-in. */
  sessionCreatedAt(tokenHash: string): number | undefined {
    return (this.db.prepare("SELECT created_at FROM sessions WHERE token_hash = ?").get(tokenHash) as any)?.created_at;
  }

  // ---- sign-in providers ------------------------------------------------------------

  findIdentity(provider: string, subject: string): Identity | undefined {
    const r = this.db.prepare("SELECT * FROM identities WHERE provider = ? AND subject = ?").get(provider, subject) as any;
    return r ? toIdentity(r) : undefined;
  }

  identitiesFor(userId: string): Identity[] {
    return (this.db.prepare("SELECT * FROM identities WHERE user_id = ? ORDER BY created_at").all(userId) as any[]).map(toIdentity);
  }

  /** Links a provider account. Fails (throws) if it's linked elsewhere or the user already has this provider. */
  addIdentity(provider: string, subject: string, userId: string, email: string | null) {
    this.db
      .prepare("INSERT INTO identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(provider, subject, userId, email, Date.now());
  }

  /** Keeps the shown address current (people change their Google email). */
  updateIdentityEmail(provider: string, subject: string, email: string | null) {
    this.db.prepare("UPDATE identities SET email = ? WHERE provider = ? AND subject = ?").run(email, provider, subject);
  }

  removeIdentity(userId: string, provider: string): boolean {
    return this.db.prepare("DELETE FROM identities WHERE user_id = ? AND provider = ?").run(userId, provider).changes > 0;
  }

  putOAuthState(stateHash: string, s: OAuthState, ttlMs: number) {
    const now = Date.now();
    this.db.prepare("DELETE FROM oauth_states WHERE expires_at < ?").run(now);
    this.db
      .prepare(
        "INSERT INTO oauth_states (state_hash, provider, code_verifier, nonce, return_to, link_user_id, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(stateHash, s.provider, s.codeVerifier, s.nonce, s.returnTo, s.linkUserId, now + ttlMs);
  }

  /** Returns and removes the state (each can be used once), or undefined if unknown or expired. */
  takeOAuthState(stateHash: string): OAuthState | undefined {
    const r = this.db.prepare("DELETE FROM oauth_states WHERE state_hash = ? RETURNING *").get(stateHash) as any;
    if (!r || r.expires_at < Date.now()) return undefined;
    return { provider: r.provider, codeVerifier: r.code_verifier, nonce: r.nonce, returnTo: r.return_to, linkUserId: r.link_user_id };
  }

  putLoginCode(codeHash: string, userId: string, ttlMs: number) {
    const now = Date.now();
    this.db.prepare("DELETE FROM login_codes WHERE expires_at < ?").run(now);
    this.db.prepare("INSERT INTO login_codes (code_hash, user_id, expires_at) VALUES (?, ?, ?)").run(codeHash, userId, now + ttlMs);
  }

  /** Single use: the code is gone after this, whether or not it had expired. */
  takeLoginCode(codeHash: string): string | undefined {
    const r = this.db.prepare("DELETE FROM login_codes WHERE code_hash = ? RETURNING user_id, expires_at").get(codeHash) as any;
    return r && r.expires_at >= Date.now() ? r.user_id : undefined;
  }

  /** Signs out every device except the one making the request. */
  deleteOtherSessions(userId: string, keepTokenHash: string) {
    this.db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?").run(userId, keepTokenHash);
  }

  /** Adds a connector key next to the ones there are, so each assistant can have its own. */
  addConnectorKey(userId: string, keyHash: string) {
    this.db.prepare("INSERT INTO connector_keys (key_hash, user_id, created_at) VALUES (?, ?, ?)").run(keyHash, userId, Date.now());
  }

  /** Makes this the account's only connector key: every other one stops working. */
  replaceConnectorKey(userId: string, keyHash: string) {
    this.tx(() => {
      this.db.prepare("DELETE FROM connector_keys WHERE user_id = ?").run(userId);
      this.db.prepare("INSERT INTO connector_keys (key_hash, user_id, created_at) VALUES (?, ?, ?)").run(keyHash, userId, Date.now());
    });
  }

  /** When the newest key was made, and how many there are. */
  connectorKeyInfo(userId: string): { createdAt: number; count: number } | undefined {
    const r = this.db
      .prepare("SELECT MAX(created_at) AS created_at, COUNT(*) AS n FROM connector_keys WHERE user_id = ?")
      .get(userId) as any;
    return r.n ? { createdAt: r.created_at, count: r.n } : undefined;
  }

  /** Turns off every connector link the account has. */
  revokeConnectorKeys(userId: string) {
    this.db.prepare("DELETE FROM connector_keys WHERE user_id = ?").run(userId);
  }

  userForConnectorKey(keyHash: string): string | undefined {
    return (this.db.prepare("SELECT user_id FROM connector_keys WHERE key_hash = ?").get(keyHash) as any)?.user_id;
  }

  // ---- OAuth (AI connectors) ---------------------------------------------------------

  getOAuthClient(clientId: string): unknown | undefined {
    const r = this.db.prepare("SELECT info FROM oauth_clients WHERE client_id = ?").get(clientId) as any;
    return r ? JSON.parse(r.info) : undefined;
  }

  putOAuthClient(clientId: string, info: unknown) {
    this.db
      .prepare("INSERT OR REPLACE INTO oauth_clients (client_id, info, created_at) VALUES (?, ?, ?)")
      .run(clientId, JSON.stringify(info), Date.now());
  }

  putOAuthRequest(idHash: string, clientId: string, params: unknown, expiresAt: number) {
    this.db.prepare("DELETE FROM oauth_requests WHERE expires_at < ?").run(Date.now());
    this.db
      .prepare("INSERT INTO oauth_requests (id_hash, client_id, params, expires_at) VALUES (?, ?, ?, ?)")
      .run(idHash, clientId, JSON.stringify(params), expiresAt);
  }

  /** A pending request that hasn't expired. `take` removes it, so it can be answered only once. */
  oauthRequest(idHash: string, take = false): { clientId: string; params: any } | undefined {
    const r = this.db.prepare("SELECT * FROM oauth_requests WHERE id_hash = ?").get(idHash) as any;
    if (take && r) this.db.prepare("DELETE FROM oauth_requests WHERE id_hash = ?").run(idHash);
    if (!r || r.expires_at < Date.now()) return undefined;
    return { clientId: r.client_id, params: JSON.parse(r.params) };
  }

  putOAuthCode(codeHash: string, clientId: string, userId: string, params: unknown, expiresAt: number) {
    this.db.prepare("DELETE FROM oauth_codes WHERE expires_at < ?").run(Date.now());
    this.db
      .prepare("INSERT INTO oauth_codes (code_hash, client_id, user_id, params, expires_at) VALUES (?, ?, ?, ?, ?)")
      .run(codeHash, clientId, userId, JSON.stringify(params), expiresAt);
  }

  /** An unexpired code. `take` uses it up. */
  oauthCode(codeHash: string, take = false): { clientId: string; userId: string; params: any } | undefined {
    const r = this.db.prepare("SELECT * FROM oauth_codes WHERE code_hash = ?").get(codeHash) as any;
    if (take && r) this.db.prepare("DELETE FROM oauth_codes WHERE code_hash = ?").run(codeHash);
    if (!r || r.expires_at < Date.now()) return undefined;
    return { clientId: r.client_id, userId: r.user_id, params: JSON.parse(r.params) };
  }

  putOAuthToken(t: OAuthTokenRow & { tokenHash: string }) {
    this.db
      .prepare(
        `INSERT INTO oauth_tokens (token_hash, kind, grant_id, client_id, user_id, scopes, resource, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(t.tokenHash, t.kind, t.grantId, t.clientId, t.userId, t.scopes.join(" "), t.resource, t.expiresAt, Date.now());
  }

  /** An unexpired token of the given kind. */
  oauthToken(tokenHash: string, kind: "access" | "refresh"): OAuthTokenRow | undefined {
    const r = this.db.prepare("SELECT * FROM oauth_tokens WHERE token_hash = ? AND kind = ?").get(tokenHash, kind) as any;
    if (!r || r.expires_at < Date.now()) return undefined;
    return {
      kind: r.kind,
      grantId: r.grant_id,
      clientId: r.client_id,
      userId: r.user_id,
      scopes: r.scopes ? r.scopes.split(" ") : [],
      resource: r.resource,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
    };
  }

  /**
   * Winds down a grant's tokens made before `madeBefore`: they stop working at `until` at the latest.
   * Writes nothing when there are none, so it's cheap to call on every request.
   */
  retireOAuthTokens(grantId: string, madeBefore: number, until: number) {
    this.db
      .prepare("UPDATE oauth_tokens SET expires_at = ? WHERE grant_id = ? AND created_at < ? AND expires_at > ?")
      .run(until, grantId, madeBefore, until);
  }

  deleteExpiredOAuthTokens() {
    this.db.prepare("DELETE FROM oauth_tokens WHERE expires_at < ?").run(Date.now());
  }

  /** Ends a grant: its access and refresh tokens stop working. */
  revokeOAuthGrant(grantId: string) {
    this.db.prepare("DELETE FROM oauth_tokens WHERE grant_id = ?").run(grantId);
    this.db.prepare("DELETE FROM oauth_tokens WHERE expires_at < ?").run(Date.now());
  }

  /** Apps the person has connected with OAuth: one entry per grant still in use. */
  oauthGrants(userId: string): { grantId: string; clientId: string; connectedAt: number }[] {
    return (
      this.db
        .prepare(
          `SELECT grant_id, client_id, MIN(created_at) AS connected_at FROM oauth_tokens
           WHERE user_id = ? AND kind = 'refresh' AND expires_at >= ? GROUP BY grant_id ORDER BY connected_at`,
        )
        .all(userId, Date.now()) as any[]
    ).map((r) => ({ grantId: r.grant_id, clientId: r.client_id, connectedAt: r.connected_at }));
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
    return {
      id: r.id,
      name: r.name,
      color: inkOrNull(r.color),
      sortOrder: typeof r.sort_order === "number" ? r.sort_order : null,
      icon: isFolderIcon(r.icon) ? r.icon : null,
      query: queryOrNull(r.query),
      lists: parseListRules(r.list_rules),
      updatedAt: r.updated_at,
      deleted: !!r.deleted,
    };
  }

  /**
   * A row from NOTE_SELECT: the note as one member sees it. A note they lost access to, or that was
   * deleted, comes out as a tombstone.
   */
  private static sharedNote(r: any): SharedNote {
    const gone = !!r.deleted || !!r.removed;
    return {
      id: r.id,
      folderId: gone ? null : (r.folder_id ?? null),
      body: gone ? "" : r.body,
      pinned: !gone && !!r.pinned,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      trashedAt: gone ? null : (r.trashed_at ?? null),
      remindAt: gone ? null : (r.remind_at ?? null),
      deleted: gone,
      editedBy: assistantOrNull(r.edited_by),
      fields: gone ? null : parseNoteFields(r.fields),
      lists: gone ? null : parseListRules(r.list_rules),
      template: !gone && !!r.template,
      role: roleOrViewer(r.role),
      ownerId: r.owner_id,
      lastEditorId: r.last_editor_id ?? null,
    };
  }

  /** The note as sync v1 and older clients know it. */
  private static plainNote(n: SharedNote): Note {
    const { role: _r, ownerId: _o, lastEditorId: _l, members: _m, ...note } = n;
    return note;
  }

  private static field(r: any): FieldDef {
    let options: unknown = [];
    try {
      options = JSON.parse(r.options);
    } catch {
      /* stored by this class, so always JSON */
    }
    return cleanFieldDef({
      id: r.id,
      name: r.name,
      multi: !!r.multi,
      options,
      sortOrder: r.sort_order,
      updatedAt: r.updated_at,
      deleted: !!r.deleted,
    })!;
  }

  /**
   * A field definition, last-writer-wins on updatedAt like a folder. Returns the stored one if it was
   * newer (the push is rejected). Writes to an id owned by someone else are dropped.
   */
  putField(userId: string, pushed: FieldDef, origin: string | null = null): FieldDef | null {
    const f = cleanFieldDef(pushed);
    if (!f) return null;
    const existing = this.db.prepare("SELECT * FROM fields WHERE id = ?").get(f.id) as any;
    if (existing && existing.user_id !== userId) return null;
    if (existing && existing.updated_at > f.updatedAt) return NotesDB.field(existing);
    this.db
      .prepare(
        `INSERT INTO fields (id, user_id, name, multi, options, sort_order, updated_at, deleted, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, multi=excluded.multi, options=excluded.options,
           sort_order=excluded.sort_order, updated_at=excluded.updated_at, deleted=excluded.deleted, seq=excluded.seq`,
      )
      .run(f.id, userId, f.name, f.multi ? 1 : 0, JSON.stringify(f.options), f.sortOrder, f.updatedAt, f.deleted ? 1 : 0, this.nextSeq());
    this.onChange?.(userId, origin, []);
    return null;
  }

  /** The user's fields, in the apps' order. */
  listFields(userId: string): FieldDef[] {
    return sortFields(this.db.prepare("SELECT * FROM fields WHERE user_id = ? AND deleted = 0").all(userId).map(NotesDB.field));
  }

  /** A field by id or name (case ignored). */
  findField(userId: string, idOrName: string): FieldDef | undefined {
    const key = fieldKey(idOrName);
    return this.listFields(userId).find((f) => f.id === idOrName || f.name.toLowerCase() === idOrName.trim().toLowerCase() || fieldKey(f.name) === key);
  }

  // ---- folder writes (private to each user; last writer wins) -------------------

  /**
   * Returns the stored folder if it was newer than `f` (i.e. `f` was rejected).
   * Writes to an id owned by someone else are dropped.
   */
  putFolder(userId: string, f: Folder, origin: string | null = null): Folder | null {
    const existing = this.db.prepare("SELECT * FROM folders WHERE id = ?").get(f.id) as any;
    if (existing && existing.user_id !== userId) return null;
    if (existing && existing.updated_at > f.updatedAt) return NotesDB.folder(existing);
    // Clients from before folder colours, order or icons leave those out: keep the stored ones.
    const color = f.color === undefined ? inkOrNull(existing?.color) : inkOrNull(f.color);
    const order = f.sortOrder === undefined ? (existing?.sort_order ?? null) : f.sortOrder;
    const sortOrder = typeof order === "number" && Number.isFinite(order) ? order : null;
    const icon = f.icon === undefined ? (isFolderIcon(existing?.icon) ? existing.icon : null) : isFolderIcon(f.icon) ? f.icon : null;
    // A Smart Folder's search. Clients from before Smart Folders leave it out: it stays one.
    const query = f.query === undefined ? queryOrNull(existing?.query) : queryOrNull(f.query);
    // List options for its notes. Clients from before folder options leave them out: they stay.
    const lists = f.lists === undefined ? parseListRules(existing?.list_rules) : cleanListRules(f.lists);
    this.db
      .prepare(
        `INSERT INTO folders (id, user_id, name, color, sort_order, icon, query, list_rules, updated_at, deleted, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, color=excluded.color, sort_order=excluded.sort_order,
           icon=excluded.icon, query=excluded.query, list_rules=excluded.list_rules, updated_at=excluded.updated_at, deleted=excluded.deleted, seq=excluded.seq`,
      )
      .run(f.id, userId, f.name, color, sortOrder, icon, query, lists ? JSON.stringify(lists) : null, f.updatedAt, f.deleted ? 1 : 0, this.nextSeq());
    this.onChange?.(userId, origin, []);
    return null;
  }

  // ---- note writes ------------------------------------------------------------
  //
  // A note's text (`body`, `updatedAt`, `deleted`, `editedBy`) is shared by everyone with access.
  // Its folder, pin, trash and reminder are each person's own (note_user_state). Changing only those never
  // touches the shared row, so it can't make anyone else's edit look like a conflict.

  /**
   * Stores a note a device uploaded. Returns the note as this user now has it when that differs
   * from what was sent (the caller hands it back to the device), else null.
   *
   * Text changes need the owner or editor role and, with `baseUpdatedAt`, are only taken if the note
   * hasn't changed since that version; this doesn't depend on device clocks, which drift on devices
   * that were offline. Without it (older clients), the newer `updatedAt` wins.
   * Writes to a note the user has never had access to are dropped without saying it exists.
   */
  putNote(userId: string, pushed: PushNote | PushNoteV2, origin: string | null = null): SharedNote | null {
    const { baseUpdatedAt, ...n } = pushed;
    const existing = this.db.prepare("SELECT * FROM notes WHERE id = ?").get(n.id) as any;
    if (!existing) {
      if (n.body === undefined) return null; // only the per-person fields of a note this server never had
      this.insertNote(userId, { ...n, body: n.body });
      this.onChange?.(userId, origin, [n.id]);
      return null;
    }
    const member = this.db
      .prepare("SELECT role, removed FROM note_members WHERE note_id = ? AND user_id = ?")
      .get(n.id, userId) as { role: string; removed: number } | undefined;
    if (!member) return null;
    const current = () => this.noteFor(userId, n.id)!;
    // Gone for this user (removed, or deleted by its owner): hand back the tombstone, so a device with
    // unsynced text keeps it as a copy of its own.
    if (member.removed || existing.deleted) return n.deleted ? null : current();

    const role = roleOrViewer(member.role);
    const stale = baseUpdatedAt !== undefined ? existing.updated_at !== baseUpdatedAt : existing.updated_at > n.updatedAt;

    if (n.deleted) {
      // A member deleting a shared note leaves it; only the owner deletes it for everyone.
      if (role !== "owner") {
        this.leave(n.id, userId, origin);
        return null;
      }
      if (stale) return current();
      const members = this.activeMembers(n.id);
      this.tombstone(n.id, Math.max(n.updatedAt, existing.updated_at + 1));
      this.notify(members, origin, [n.id]);
      return null;
    }

    let textChanged = false;
    if (n.body !== undefined && n.body !== existing.body) {
      if (stale || role === "viewer") return current();
      // Fast-forward from the version the device saw. Keep updatedAt increasing even if its clock is behind.
      const updatedAt = baseUpdatedAt !== undefined && n.updatedAt <= existing.updated_at ? existing.updated_at + 1 : n.updatedAt;
      // Clients from before `editedBy` leave it out; the text changed, so it's the user's again.
      const editedBy = n.editedBy !== undefined ? assistantOrNull(n.editedBy) : null;
      this.keepVersion(existing, { body: n.body, editorId: userId, editedBy });
      this.db
        .prepare(
          `UPDATE notes SET body = ?, title = ?, plain = ?, updated_at = ?, edited_by = ?, last_editor_id = ?, seq = ?
           WHERE id = ?`,
        )
        .run(n.body, noteTitle(n.body), htmlToText(n.body), updatedAt, editedBy, userId, this.nextSeq(), n.id);
      textChanged = true;
      this.onBodyWritten?.(n.id, n.body, userId);
    }
    const stateChanged = this.putState(userId, n.id, role === "owner", n, n.updatedAt);
    // New text reaches everyone with access; the person's own folder/pin/trash/reminder only them.
    if (textChanged) this.notify(this.activeMembers(n.id), origin, [n.id]);
    else if (stateChanged) this.onChange?.(userId, origin, [n.id]);

    const now = current();
    const asSent =
      now.updatedAt === n.updatedAt &&
      (n.body === undefined || now.body === n.body) &&
      now.folderId === (n.folderId ?? null) &&
      now.pinned === !!n.pinned &&
      now.trashedAt === (n.trashedAt ?? null) &&
      (n.remindAt === undefined || now.remindAt === n.remindAt) &&
      (n.fields === undefined || sameJson(now.fields, cleanNoteFields(n.fields))) &&
      (n.lists === undefined || sameJson(now.lists, cleanListRules(n.lists))) &&
      (n.template === undefined || now.template === (n.template === true));
    return stale || !asSent ? now : null;
  }

  private insertNote(userId: string, n: Note) {
    const body = n.deleted ? "" : n.body;
    const fields = n.deleted ? null : jsonOrNull(cleanNoteFields(n.fields));
    const lists = n.deleted ? null : jsonOrNull(cleanListRules(n.lists));
    const template = n.template === true ? 1 : 0;
    const seq = this.nextSeq();
    this.db
      .prepare(
        `INSERT INTO notes (id, user_id, folder_id, body, title, plain, pinned, created_at, updated_at, trashed_at, deleted,
           edited_by, last_editor_id, remind_at, fields, list_rules, template, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        n.id,
        userId,
        n.folderId ?? null,
        body,
        noteTitle(body),
        htmlToText(body),
        n.pinned ? 1 : 0,
        n.createdAt,
        n.updatedAt,
        n.trashedAt ?? null,
        n.deleted ? 1 : 0,
        assistantOrNull(n.editedBy),
        userId,
        n.deleted ? null : reminderOrNull(n.remindAt),
        fields,
        lists,
        template,
        seq,
      );
    this.claimNote(
      {
        id: n.id,
        created_at: n.createdAt,
        folder_id: n.folderId,
        pinned: n.pinned,
        trashed_at: n.trashedAt,
        remind_at: n.deleted ? null : reminderOrNull(n.remindAt),
        fields,
        list_rules: lists,
        template,
        updated_at: n.updatedAt,
      },
      userId,
    );
  }

  /**
   * Makes `userId` the sole owner of a note row, keeping its folder, pin, trash, reminder, field values,
   * list rules and template mark as theirs.
   */
  private claimNote(
    n: {
      id: string;
      created_at: number;
      folder_id: string | null;
      pinned: unknown;
      trashed_at: number | null;
      remind_at?: number | null;
      fields?: string | null;
      list_rules?: string | null;
      template?: unknown;
      updated_at: number;
    },
    userId: string,
  ) {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO note_members (note_id, user_id, role, added_by, created_at, removed, seq)
         VALUES (?, ?, 'owner', NULL, ?, 0, ?)`,
      )
      .run(n.id, userId, n.created_at, this.nextSeq());
    this.db
      .prepare(
        `INSERT OR REPLACE INTO note_user_state (note_id, user_id, folder_id, pinned, trashed_at, remind_at, fields, list_rules, template,
           updated_at, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        n.id,
        userId,
        n.folder_id ?? null,
        n.pinned ? 1 : 0,
        n.trashed_at ?? null,
        n.remind_at ?? null,
        n.fields ?? null,
        n.list_rules ?? null,
        n.template ? 1 : 0,
        n.updated_at,
        this.nextSeq(),
      );
  }

  /**
   * Stores one person's folder, pin, trash, reminder, field values, list rules and template mark for a
   * note, unless what's stored was set later (`at` is the device's clock, as before). The owner's are
   * also copied to the notes table. Returns whether anything changed.
   */
  private putState(
    userId: string,
    noteId: string,
    isOwner: boolean,
    s: Pick<Note, "folderId" | "pinned" | "trashedAt" | "remindAt" | "fields" | "lists" | "template">,
    at: number,
  ): boolean {
    const cur = this.db
      .prepare(
        "SELECT folder_id, pinned, trashed_at, remind_at, fields, list_rules, template, updated_at FROM note_user_state WHERE note_id = ? AND user_id = ?",
      )
      .get(noteId, userId) as any;
    const folderId = s.folderId ?? null;
    const pinned = s.pinned ? 1 : 0;
    const trashedAt = s.trashedAt ?? null;
    // Clients from before reminders, fields, list rules or templates leave those out: keep the stored ones.
    const remindAt = s.remindAt === undefined ? (cur?.remind_at ?? null) : reminderOrNull(s.remindAt);
    const fields = s.fields === undefined ? (cur?.fields ?? null) : jsonOrNull(cleanNoteFields(s.fields));
    const lists = s.lists === undefined ? (cur?.list_rules ?? null) : jsonOrNull(cleanListRules(s.lists));
    const template = s.template === undefined ? (cur?.template ? 1 : 0) : s.template === true ? 1 : 0;
    if (
      cur &&
      (cur.updated_at > at ||
        (cur.folder_id === folderId &&
          cur.pinned === pinned &&
          cur.trashed_at === trashedAt &&
          (cur.remind_at ?? null) === remindAt &&
          (cur.fields ?? null) === fields &&
          (cur.list_rules ?? null) === lists &&
          (cur.template ? 1 : 0) === template))
    ) {
      return false;
    }
    this.db
      .prepare(
        `INSERT INTO note_user_state (note_id, user_id, folder_id, pinned, trashed_at, remind_at, fields, list_rules, template, updated_at, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(note_id, user_id) DO UPDATE SET folder_id = excluded.folder_id, pinned = excluded.pinned,
           trashed_at = excluded.trashed_at, remind_at = excluded.remind_at, fields = excluded.fields,
           list_rules = excluded.list_rules, template = excluded.template, updated_at = excluded.updated_at, seq = excluded.seq`,
      )
      .run(noteId, userId, folderId, pinned, trashedAt, remindAt, fields, lists, template, at, this.nextSeq());
    if (isOwner) {
      this.db
        .prepare("UPDATE notes SET folder_id = ?, pinned = ?, trashed_at = ?, remind_at = ?, fields = ?, list_rules = ?, template = ? WHERE id = ?")
        .run(folderId, pinned, trashedAt, remindAt, fields, lists, template, noteId);
    }
    return true;
  }

  /** Deletes a note for everyone; the row stays as a tombstone so the deletion syncs. */
  private tombstone(noteId: string, updatedAt?: number) {
    this.db
      .prepare(
        `UPDATE notes SET body = '', title = '', plain = '', ydoc = NULL, deleted = 1, updated_at = COALESCE(?, updated_at + 1), seq = ?
         WHERE id = ?`,
      )
      .run(updatedAt ?? null, this.nextSeq(), noteId);
    this.db.prepare("DELETE FROM note_versions WHERE note_id = ?").run(noteId);
    for (const m of this.activeMembers(noteId)) this.onAccessChanged?.(noteId, m);
  }

  /** Makes every member pull the note again (its member list changed). */
  private touchNote(noteId: string) {
    this.db.prepare("UPDATE notes SET seq = ? WHERE id = ?").run(this.nextSeq(), noteId);
  }

  private leave(noteId: string, userId: string, origin: string | null = null) {
    this.db.prepare("UPDATE note_members SET removed = 1, seq = ? WHERE note_id = ? AND user_id = ?").run(this.nextSeq(), noteId, userId);
    this.db.prepare("DELETE FROM note_user_state WHERE note_id = ? AND user_id = ?").run(noteId, userId);
    this.touchNote(noteId);
    this.onAccessChanged?.(noteId, userId);
    this.onChange?.(userId, origin, []);
    this.notify(this.activeMembers(noteId), null, []); // the member list changed
  }

  /** Everyone who currently has access to a note. */
  private activeMembers(noteId: string): string[] {
    return (this.db.prepare("SELECT user_id FROM note_members WHERE note_id = ? AND removed = 0").all(noteId) as any[]).map(
      (r) => r.user_id,
    );
  }

  /** Tells these users' devices to sync. With note ids, devices that show alerts may name the note. */
  private notify(userIds: string[], origin: string | null, noteIds: string[]) {
    for (const id of userIds) this.onChange?.(id, origin, noteIds);
  }

  // ---- sharing --------------------------------------------------------------------

  /**
   * Gives `userId` access to a note, or changes their role. The note lands outside their folders.
   * Ownership can't be given this way.
   */
  addMember(noteId: string, userId: string, role: Exclude<NoteRole, "owner">, addedBy: string | null) {
    this.tx(() => this.addMemberInTx(noteId, userId, role, addedBy));
  }

  private addMemberInTx(noteId: string, userId: string, role: Exclude<NoteRole, "owner">, addedBy: string | null, viaLink = false) {
    {
      const note = this.db.prepare("SELECT deleted FROM notes WHERE id = ?").get(noteId) as any;
      if (!note || note.deleted) throw new Error("No such note");
      if (!this.getUser(userId)) throw new Error("No such user");
      const cur = this.db.prepare("SELECT role FROM note_members WHERE note_id = ? AND user_id = ?").get(noteId, userId) as any;
      if (cur?.role === "owner") throw new Error("That's the note's owner");
      this.db
        .prepare(
          `INSERT INTO note_members (note_id, user_id, role, added_by, created_at, removed, seq) VALUES (?, ?, ?, ?, ?, 0, ?)
           ON CONFLICT(note_id, user_id) DO UPDATE SET
             -- Shared again after leaving: access starts now (version history before it stays closed).
             created_at = CASE WHEN note_members.removed = 1 THEN excluded.created_at ELSE note_members.created_at END,
             role = excluded.role, removed = 0, kicked = 0, seq = excluded.seq`,
        )
        .run(noteId, userId, role, addedBy, Date.now(), this.nextSeq());
      if (viaLink) this.db.prepare("UPDATE note_members SET joined_by_link = 1 WHERE note_id = ? AND user_id = ?").run(noteId, userId);
      if (cur && cur.role !== role) this.onAccessChanged?.(noteId, userId);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO note_user_state (note_id, user_id, folder_id, pinned, trashed_at, updated_at, seq)
           VALUES (?, ?, NULL, 0, NULL, 0, ?)`,
        )
        .run(noteId, userId, this.nextSeq());
      this.touchNote(noteId);
      this.notify(this.activeMembers(noteId), null, []);
    }
  }

  /**
   * Takes a member's access away. The owner can't be removed. `kicked` (the owner removed them, rather
   * than they left) keeps them from joining again with the note's edit link.
   */
  removeMember(noteId: string, userId: string, kicked = false) {
    this.tx(() => {
      const cur = this.db.prepare("SELECT role FROM note_members WHERE note_id = ? AND user_id = ? AND removed = 0").get(noteId, userId) as any;
      if (!cur) return;
      if (cur.role === "owner") throw new Error("The owner can't be removed");
      if (kicked) this.db.prepare("UPDATE note_members SET kicked = 1 WHERE note_id = ? AND user_id = ?").run(noteId, userId);
      this.leave(noteId, userId);
    });
  }

  /** Members who joined with the note's edit link (the share sheet says so). */
  joinedByLink(noteId: string): Set<string> {
    return new Set(
      (this.db.prepare("SELECT user_id FROM note_members WHERE note_id = ? AND removed = 0 AND joined_by_link = 1").all(noteId) as any[]).map(
        (r) => r.user_id as string,
      ),
    );
  }

  // ---- edit links -------------------------------------------------------------

  /** The note's edit link, if it has one turned on. */
  editLink(noteId: string): { token: string; createdAt: number } | undefined {
    const r = this.db.prepare("SELECT token, created_at FROM share_links WHERE note_id = ? AND kind = 'edit' AND revoked_at IS NULL").get(noteId) as any;
    return r ? { token: r.token, createdAt: r.created_at } : undefined;
  }

  /** Turns on an edit link at `token`, unless the note has one already (then that one is kept). */
  makeEditLink(noteId: string, userId: string, token: string): { token: string; createdAt: number } {
    return this.tx(() => {
      const live = this.editLink(noteId);
      if (live) return live;
      const now = Date.now();
      this.db
        .prepare("INSERT INTO share_links (token, note_id, kind, created_by, created_at) VALUES (?, ?, 'edit', ?, ?)")
        .run(token, noteId, userId, now);
      return { token, createdAt: now };
    });
  }

  /** Turns the edit link off for good; a new one has a new token. People who joined keep access. */
  revokeEditLink(noteId: string) {
    this.db.prepare("UPDATE share_links SET revoked_at = ? WHERE note_id = ? AND kind = 'edit' AND revoked_at IS NULL").run(Date.now(), noteId);
  }

  /** The note a live edit link opens, and who made it. Nothing for a deleted note or a revoked link. */
  editLinkByToken(token: string): { noteId: string; createdBy: string | null } | undefined {
    const r = this.db
      .prepare(
        `SELECT l.note_id, l.created_by FROM share_links l JOIN notes n ON n.id = l.note_id
         WHERE l.token = ? AND l.kind = 'edit' AND l.revoked_at IS NULL AND n.deleted = 0`,
      )
      .get(token) as any;
    return r ? { noteId: r.note_id, createdBy: r.created_by ?? null } : undefined;
  }

  /**
   * Joins a note with its edit link: added as an editor, or a viewer made one. The owner and editors
   * stay as they are. Refused (false) for someone the owner removed.
   */
  joinWithLink(noteId: string, userId: string, addedBy: string | null): boolean {
    return this.tx(() => {
      const row = this.db.prepare("SELECT role, removed, kicked FROM note_members WHERE note_id = ? AND user_id = ?").get(noteId, userId) as any;
      if (row && !row.removed && row.role !== "viewer") return true;
      if (row?.kicked) return false;
      this.addMemberInTx(noteId, userId, "editor", addedBy, !row || row.removed);
      return true;
    });
  }

  /** Everyone with access to a note, owner first. */
  listMembers(noteId: string): NoteMember[] {
    return (
      this.db
        .prepare(
          `SELECT m.user_id, m.role, COALESCE(u.display_name, u.username) AS name FROM note_members m
           JOIN users u ON u.id = m.user_id WHERE m.note_id = ? AND m.removed = 0
           ORDER BY m.role = 'owner' DESC, m.created_at`,
        )
        .all(noteId) as any[]
    ).map((r) => ({ userId: r.user_id, name: r.name, role: roleOrViewer(r.role) }));
  }

  /** Adds `members` to the notes that are shared (anyone besides the owner has access). */
  private attachMembers(userId: string, notes: SharedNote[]) {
    if (!notes.length) return;
    const rows = this.db
      .prepare(
        `SELECT o.note_id, o.user_id, o.role, COALESCE(u.display_name, u.username) AS name
         FROM note_members me
         JOIN note_members o ON o.note_id = me.note_id AND o.removed = 0
         JOIN users u ON u.id = o.user_id
         WHERE me.user_id = ? AND me.removed = 0
           AND EXISTS (SELECT 1 FROM note_members x WHERE x.note_id = me.note_id AND x.user_id != me.user_id AND x.removed = 0)
         ORDER BY o.role = 'owner' DESC, o.created_at`,
      )
      .all(userId) as any[];
    const byNote = new Map<string, NoteMember[]>();
    for (const r of rows) {
      const list = byNote.get(r.note_id) ?? [];
      list.push({ userId: r.user_id, name: r.name, role: roleOrViewer(r.role) });
      byNote.set(r.note_id, list);
    }
    for (const n of notes) {
      const members = byNote.get(n.id);
      if (members && !n.deleted) n.members = members;
    }
  }

  /** The user's role on a note they currently have access to, if any. */
  roleOf(noteId: string, userId: string): NoteRole | undefined {
    const r = this.db
      .prepare(
        `SELECT m.role FROM note_members m JOIN notes n ON n.id = m.note_id
         WHERE m.note_id = ? AND m.user_id = ? AND m.removed = 0 AND n.deleted = 0`,
      )
      .get(noteId, userId) as any;
    return r ? roleOrViewer(r.role) : undefined;
  }

  // ---- invites by email ---------------------------------------------------------------

  /**
   * Stores an invite for an address, replacing a pending one for the same note and address (a
   * resend gets a new link). Returns the invite's id.
   */
  putInvite(noteId: string, email: string, role: Exclude<NoteRole, "owner">, tokenHash: string, invitedBy: string, ttlMs: number): string {
    return this.tx(() => {
      this.db.prepare("DELETE FROM note_invites WHERE note_id = ? AND email = ? AND accepted_at IS NULL").run(noteId, email);
      const id = globalThis.crypto.randomUUID();
      const now = Date.now();
      this.db
        .prepare(
          `INSERT INTO note_invites (id, note_id, email, role, token_hash, invited_by, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, noteId, email, role, tokenHash, invitedBy, now, now + ttlMs);
      return id;
    });
  }

  /** Pending, unexpired invites for a note, for its owner's share sheet. */
  pendingInvites(noteId: string): { id: string; email: string; role: NoteRole; createdAt: number; expiresAt: number }[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM note_invites WHERE note_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY created_at`,
        )
        .all(noteId, Date.now()) as any[]
    ).map((r) => ({ id: r.id, email: r.email, role: roleOrViewer(r.role), createdAt: r.created_at, expiresAt: r.expires_at }));
  }

  /** Withdraws a pending invite. */
  deleteInvite(noteId: string, inviteId: string): boolean {
    return this.db.prepare("DELETE FROM note_invites WHERE id = ? AND note_id = ? AND accepted_at IS NULL").run(inviteId, noteId).changes > 0;
  }

  /** A pending, unexpired invite by its link token, with who sent it. */
  /**
   * A pending invite, by its link's token. With `includeAccepted`, also one already accepted (its
   * `acceptedBy` set), so following the link again can still open the note.
   */
  inviteByToken(
    tokenHash: string,
    includeAccepted = false,
  ): { id: string; noteId: string; email: string; role: NoteRole; invitedBy: string; acceptedBy: string | null } | undefined {
    const r = this.db
      .prepare(
        `SELECT i.* FROM note_invites i JOIN notes n ON n.id = i.note_id
         WHERE i.token_hash = ? AND n.deleted = 0
           AND ${includeAccepted ? "(i.accepted_at IS NOT NULL OR i.expires_at > ?)" : "i.accepted_at IS NULL AND i.expires_at > ?"}`,
      )
      .get(tokenHash, Date.now()) as any;
    return r
      ? { id: r.id, noteId: r.note_id, email: r.email, role: roleOrViewer(r.role), invitedBy: r.invited_by, acceptedBy: r.accepted_by ?? null }
      : undefined;
  }

  /** Turns an invite into membership (never lowering a role the user already has). */
  acceptInvite(inviteId: string, userId: string) {
    this.tx(() => {
      const inv = this.db.prepare("SELECT * FROM note_invites WHERE id = ? AND accepted_at IS NULL").get(inviteId) as any;
      if (!inv) return;
      this.db.prepare("UPDATE note_invites SET accepted_by = ?, accepted_at = ? WHERE id = ?").run(userId, Date.now(), inviteId);
      const note = this.db.prepare("SELECT deleted FROM notes WHERE id = ?").get(inv.note_id) as any;
      if (!note || note.deleted) return;
      const current = this.roleOf(inv.note_id, userId);
      if (current === "owner" || current === "editor") return;
      if (current === "viewer" && inv.role === "viewer") return;
      this.addMemberInTx(inv.note_id, userId, roleOrViewer(inv.role) as Exclude<NoteRole, "owner">, inv.invited_by);
    });
  }

  /** Accepts every pending invite to an address, once an account has verified it. Returns the note ids. */
  claimInvites(userId: string, email: string): string[] {
    const ids = (
      this.db
        .prepare("SELECT id, note_id FROM note_invites WHERE email = ? AND accepted_at IS NULL AND expires_at > ?")
        .all(email, Date.now()) as any[]
    ).map((r) => ({ id: r.id as string, noteId: r.note_id as string }));
    for (const i of ids) this.acceptInvite(i.id, userId);
    return ids.map((i) => i.noteId);
  }

  // ---- publish to web -------------------------------------------------------

  /** The note's live public page, if it's published. */
  publishedLink(noteId: string): PublishedLink | undefined {
    const r = this.db
      .prepare("SELECT * FROM share_links WHERE note_id = ? AND kind = 'publish' AND revoked_at IS NULL")
      .get(noteId) as any;
    return r ? { token: r.token, createdAt: r.created_at, views: r.views } : undefined;
  }

  /** Whether a page for this note was ever taken down for abuse. */
  publishTakenDown(noteId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM share_links WHERE note_id = ? AND taken_down_at IS NOT NULL").get(noteId);
  }

  /** Publishes the note at `token`, unless it's already published (then its link is kept). */
  publish(noteId: string, userId: string, token: string): PublishedLink {
    return this.tx(() => {
      const live = this.publishedLink(noteId);
      if (live) return live;
      const now = Date.now();
      this.db
        .prepare("INSERT INTO share_links (token, note_id, kind, created_by, created_at) VALUES (?, ?, 'publish', ?, ?)")
        .run(token, noteId, userId, now);
      return { token, createdAt: now, views: 0 };
    });
  }

  unpublish(noteId: string): boolean {
    return (
      this.db
        .prepare("UPDATE share_links SET revoked_at = ? WHERE note_id = ? AND kind = 'publish' AND revoked_at IS NULL")
        .run(Date.now(), noteId).changes > 0
    );
  }

  /** Removes a page for abuse: unpublished, and the note can't be published again. */
  takeDown(token: string): { noteId: string; ownerId: string | null } | undefined {
    return this.tx(() => {
      const r = this.db
        .prepare("SELECT l.note_id, n.user_id FROM share_links l JOIN notes n ON n.id = l.note_id WHERE l.token = ?")
        .get(token) as any;
      if (!r) return undefined;
      const now = Date.now();
      this.db
        .prepare("UPDATE share_links SET revoked_at = coalesce(revoked_at, ?), taken_down_at = ? WHERE token = ?")
        .run(now, now, token);
      return { noteId: r.note_id, ownerId: r.user_id ?? null };
    });
  }

  /**
   * What a public page shows, counting the view. Nothing once the link is revoked, or the note is
   * deleted or in its owner's trash.
   */
  viewPublished(token: string, count = true): { body: string; updatedAt: number } | undefined {
    const r = this.db
      .prepare(
        `SELECT n.body, n.updated_at FROM share_links l
         JOIN notes n ON n.id = l.note_id
         LEFT JOIN note_user_state s ON s.note_id = n.id AND s.user_id = n.user_id
         WHERE l.token = ? AND l.kind = 'publish' AND l.revoked_at IS NULL
           AND n.deleted = 0 AND s.trashed_at IS NULL`,
      )
      .get(token) as any;
    if (!r) return undefined;
    if (count) this.db.prepare("UPDATE share_links SET views = views + 1, last_viewed_at = ? WHERE token = ?").run(Date.now(), token);
    return { body: r.body, updatedAt: r.updated_at };
  }

  // ---- live editing (Yjs) ---------------------------------------------------

  /** A note's Yjs state (null until it was first opened for live editing) and its HTML. */
  noteYdoc(noteId: string): { ydoc: Uint8Array | null; body: string } | undefined {
    const r = this.db.prepare("SELECT ydoc, body FROM notes WHERE id = ? AND deleted = 0").get(noteId) as any;
    return r ? { ydoc: r.ydoc ? new Uint8Array(r.ydoc) : null, body: r.body } : undefined;
  }

  /** Saves the Yjs state alone (its HTML is already the note's body). */
  saveYdoc(noteId: string, state: Uint8Array) {
    this.db.prepare("UPDATE notes SET ydoc = ? WHERE id = ?").run(state, noteId);
  }

  /**
   * Saves a live-edited note: its Yjs state, and the HTML made from it as the note's body, so the
   * list, search, sync and the AI tools see it. Returns whether the text changed.
   */
  storeLive(noteId: string, state: Uint8Array, html: string, editorId: string | null): boolean {
    return this.tx(() => {
      const r = this.db.prepare("SELECT * FROM notes WHERE id = ?").get(noteId) as any;
      if (!r || r.deleted) return false;
      if (r.body === html) {
        this.saveYdoc(noteId, state);
        return false;
      }
      this.keepVersion(r, { body: html, editorId, editedBy: null });
      this.db
        .prepare(
          `UPDATE notes SET ydoc = ?, body = ?, title = ?, plain = ?, updated_at = ?, edited_by = NULL,
             last_editor_id = coalesce(?, last_editor_id), seq = ? WHERE id = ?`,
        )
        .run(state, html, noteTitle(html), htmlToText(html), Math.max(Date.now(), r.updated_at + 1), editorId, this.nextSeq(), noteId);
      this.notify(this.activeMembers(noteId), null, [noteId]);
      return true;
    });
  }

  // ---- version history ------------------------------------------------------

  /**
   * Keeps a note's text as an earlier version, just before `next` replaces it. Not on every save:
   * once per stretch of editing (VERSION_GAP), sooner when someone else takes over, and always before
   * an AI tool's change or one that removes much of the note. `row` is the note's row in `notes`.
   */
  private keepVersion(row: any, next: { body: string; editorId: string | null; editedBy: string | null }, always = false) {
    const text = htmlToText(row.body).trim();
    if (!text) return;
    const last = this.db
      .prepare("SELECT body, replaced_at FROM note_versions WHERE note_id = ? ORDER BY id DESC LIMIT 1")
      .get(row.id) as { body: string; replaced_at: number } | undefined;
    if (last?.body === row.body) return;
    const now = Date.now();
    const gap = now - (last?.replaced_at ?? row.created_at);
    const otherPerson = !!next.editorId && next.editorId !== (row.last_editor_id ?? row.user_id);
    const keep =
      always ||
      gap >= VERSION_GAP ||
      (otherPerson && gap >= VERSION_GAP_OTHER) ||
      (!!next.editedBy && !row.edited_by) ||
      (text.length >= 200 && htmlToText(next.body).trim().length < text.length / 2);
    if (!keep) return;
    this.db
      .prepare("INSERT INTO note_versions (note_id, body, editor_id, edited_by, edited_at, replaced_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(row.id, row.body, row.last_editor_id ?? row.user_id, row.edited_by ?? null, row.updated_at, now);
    this.db
      .prepare(
        `DELETE FROM note_versions WHERE note_id = ? AND (replaced_at < ? OR id NOT IN
           (SELECT id FROM note_versions WHERE note_id = ? ORDER BY id DESC LIMIT ?))`,
      )
      .run(row.id, now - VERSION_MAX_AGE, row.id, VERSION_MAX);
  }

  /** Keeps the note's text as it is now, whatever the timing (before its first conversion to Yjs). */
  keepCurrentVersion(noteId: string) {
    const row = this.db.prepare("SELECT * FROM notes WHERE id = ? AND deleted = 0").get(noteId) as any;
    if (row) this.keepVersion(row, { body: row.body, editorId: null, editedBy: null }, true);
  }

  /**
   * A note's earlier versions, newest first. Someone it's shared with sees only those that were the
   * note's text after it was shared with them: what was taken out before then stays out.
   */
  listVersions(noteId: string, userId: string): NoteVersion[] {
    this.storeOpenNote?.(noteId); // so a restore replaces (and keeps) what's really there
    return (
      this.db
        .prepare(
          `SELECT v.*, COALESCE(u.display_name, u.username) AS editor_name
           FROM note_versions v
           JOIN note_members m ON m.note_id = v.note_id AND m.user_id = ? AND m.removed = 0
           LEFT JOIN users u ON u.id = v.editor_id
           WHERE v.note_id = ? AND (m.role = 'owner' OR v.replaced_at >= m.created_at)
           ORDER BY v.id DESC`,
        )
        .all(userId, noteId) as any[]
    ).map((r) => ({
      id: r.id,
      body: r.body,
      editorId: r.editor_id ?? null,
      editor: r.editor_name ?? null,
      editedBy: assistantOrNull(r.edited_by),
      editedAt: r.edited_at,
    }));
  }

  /** Makes an earlier version the note's text again; the text it replaces is kept as a version. */
  restoreVersion(noteId: string, userId: string, versionId: number): boolean {
    const version = this.listVersions(noteId, userId).find((v) => v.id === versionId);
    if (!version) return false;
    return this.tx(() => {
      const row = this.db.prepare("SELECT * FROM notes WHERE id = ? AND deleted = 0").get(noteId) as any;
      if (!row) return false;
      if (row.body === version.body) return true;
      this.keepVersion(row, { body: version.body, editorId: userId, editedBy: null }, true);
      this.db
        .prepare(
          `UPDATE notes SET body = ?, title = ?, plain = ?, updated_at = ?, edited_by = NULL, last_editor_id = ?, seq = ? WHERE id = ?`,
        )
        .run(version.body, noteTitle(version.body), htmlToText(version.body), Math.max(Date.now(), row.updated_at + 1), userId, this.nextSeq(), noteId);
      this.onBodyWritten?.(noteId, version.body, userId);
      this.notify(this.activeMembers(noteId), null, [noteId]);
      return true;
    });
  }

  // ---- sync -----------------------------------------------------------------

  /** The user's notes changed since `since`: their text, their access, or their own folder/pin/trash. */
  private changedNotes(userId: string, since: number, ownedOnly: boolean): SharedNote[] {
    return this.db
      .prepare(
        `WITH changed(note_id) AS (
           SELECT note_id FROM note_members WHERE user_id = ? AND seq > ?
           UNION SELECT note_id FROM note_user_state WHERE user_id = ? AND seq > ?
           UNION SELECT n.id FROM notes n JOIN note_members mm ON mm.note_id = n.id AND mm.user_id = ? WHERE n.seq > ?
         )
         SELECT ${NOTE_COLUMNS}
         FROM changed c
         JOIN note_members m ON m.note_id = c.note_id AND m.user_id = ?
         JOIN notes n ON n.id = m.note_id
         LEFT JOIN note_user_state s ON s.note_id = m.note_id AND s.user_id = m.user_id
         ${ownedOnly ? "WHERE m.role = 'owner'" : ""}
         ORDER BY n.seq`,
      )
      .all(userId, since, userId, since, userId, since, userId)
      .map(NotesDB.sharedNote);
  }

  private changedFolders(userId: string, since: number): Folder[] {
    return this.db
      .prepare("SELECT * FROM folders WHERE user_id = ? AND seq > ? ORDER BY seq")
      .all(userId, since)
      .map(NotesDB.folder);
  }

  /** Field definitions are each person's own, like folders. */
  private changedFields(userId: string, since: number): FieldDef[] {
    return this.db
      .prepare("SELECT * FROM fields WHERE user_id = ? AND seq > ? ORDER BY seq")
      .all(userId, since)
      .map(NotesDB.field);
  }

  /** Sync v1: only notes the user owns, as older clients can't handle shared ones. */
  pull(userId: string, since: number): SyncPullResponse {
    const cursor = this.cursor();
    return {
      folders: this.changedFolders(userId, since),
      notes: this.changedNotes(userId, since, true).map(NotesDB.plainNote),
      fields: this.changedFields(userId, since),
      cursor,
    };
  }

  /** Sync v2: every note the user has access to, with their role and the members of shared ones. */
  pullV2(userId: string, since: number): PullV2 {
    const cursor = this.cursor();
    const notes = this.changedNotes(userId, since, false);
    this.attachMembers(userId, notes);
    return { folders: this.changedFolders(userId, since), notes, fields: this.changedFields(userId, since), cursor };
  }

  /** `origin`: the pushing device's session hash, so it isn't notified of its own edits. */
  private pushAll(userId: string, req: SyncPushRequest | PushRequestV2, origin: string | null): PushResponseV2 {
    return this.tx(() => {
      const rejected: PushResponseV2["rejected"] = { folders: [], notes: [], fields: [] };
      // Fields first, so notes pushed with them refer to fields that exist.
      for (const f of Array.isArray(req.fields) ? req.fields : []) {
        const r = this.putField(userId, f, origin);
        if (r) rejected.fields.push(r);
      }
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

  push(userId: string, req: SyncPushRequest, origin: string | null = null): SyncPushResponse {
    const res = this.pushAll(userId, req, origin);
    const { folders, notes, fields } = res.rejected;
    return { rejected: { folders, notes: notes.map(NotesDB.plainNote), fields }, cursor: res.cursor };
  }

  pushV2(userId: string, req: PushRequestV2, origin: string | null = null): PushResponseV2 {
    const res = this.pushAll(userId, req, origin);
    this.attachMembers(userId, res.rejected.notes);
    return res;
  }

  // ---- queries used by the MCP tools ---------------------------------------

  /** In sidebar order. */
  listFolders(userId: string): Folder[] {
    return sortFolders(this.db.prepare("SELECT * FROM folders WHERE user_id = ? AND deleted = 0").all(userId).map(NotesDB.folder));
  }

  findFolder(userId: string, idOrName: string): Folder | undefined {
    const r = this.db
      // The id first; then a folder before a Smart Folder of the same name (a name usually means a place).
      .prepare(
        "SELECT * FROM folders WHERE user_id = ? AND deleted = 0 AND (id = ? OR name = ? COLLATE NOCASE) ORDER BY id = ? DESC, (query IS NOT NULL) LIMIT 1",
      )
      .get(userId, idOrName, idOrName, idOrName);
    return r ? NotesDB.folder(r) : undefined;
  }

  /** The note as this user has it, including tombstones. */
  private noteFor(userId: string, id: string): SharedNote | undefined {
    const r = this.db.prepare(`SELECT ${NOTE_COLUMNS} ${NOTE_FROM} WHERE m.user_id = ? AND m.note_id = ?`).get(userId, id);
    return r ? NotesDB.sharedNote(r) : undefined;
  }

  /** A note the user can open (their own or shared with them), not deleted. */
  getNote(userId: string, id: string): SharedNote | undefined {
    const n = this.noteFor(userId, id);
    if (!n || n.deleted) return undefined;
    this.attachMembers(userId, [n]);
    return n;
  }

  /** Notes, newest first; templates only with `templates` (and then nothing else). Template is each person's own. */
  listNotes(
    userId: string,
    opts: { folderId?: string | null; limit?: number; includeTrashed?: boolean; templates?: boolean } = {},
  ): SharedNote[] {
    const where = ["m.user_id = ?", "m.removed = 0", "n.deleted = 0", opts.templates ? "s.template = 1" : "COALESCE(s.template, 0) = 0"];
    const args: (string | number)[] = [userId];
    if (!opts.includeTrashed) where.push("s.trashed_at IS NULL");
    if (opts.folderId !== undefined) {
      if (opts.folderId === null) where.push("s.folder_id IS NULL");
      else {
        where.push("s.folder_id = ?");
        args.push(opts.folderId);
      }
    }
    args.push(opts.limit ?? 50);
    return this.db
      .prepare(`SELECT ${NOTE_COLUMNS} ${NOTE_FROM} WHERE ${where.join(" AND ")} ORDER BY pinned DESC, n.updated_at DESC LIMIT ?`)
      .all(...args)
      .map(NotesDB.sharedNote);
  }

  /**
   * Every word must be in the note's text. A "#tag" must be one of its tags (or under it: #work finds
   * #work/clients, not #workshop, and not "#work" in code), as the apps' search reads it.
   */
  searchNotes(userId: string, query: string, limit = 20): SharedNote[] {
    let terms = query.trim().split(/\s+/).filter(Boolean);
    // "owner:alice": a field value. They're checked below, like tags; the text match skips them.
    const defs = this.listFields(userId);
    const picks: { field: FieldDef; option: string }[] = [];
    terms = terms.filter((t) => {
      const m = /^([^:]+):(.+)$/.exec(t);
      const field = m && defs.find((d) => fieldKey(d.name) === fieldKey(m[1]));
      if (!field) return true;
      picks.push({ field, option: m![2].replace(/^"|"$/g, "") });
      return false;
    });
    if (terms.length === 0 && !picks.length) return this.listNotes(userId, { limit });
    const tags = terms.filter((t) => /^#\p{L}/u.test(t)).map((t) => tagKey(t.slice(1)));
    const where = terms.map(() => "n.plain LIKE ? ESCAPE '\\'").join(" AND ") || "1";
    const args = terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    const found = this.db
      .prepare(
        `SELECT ${NOTE_COLUMNS} ${NOTE_FROM}
         WHERE m.user_id = ? AND m.removed = 0 AND n.deleted = 0 AND s.trashed_at IS NULL AND COALESCE(s.template, 0) = 0 AND ${where}
         ORDER BY (n.title LIKE ? ESCAPE '\\') DESC, n.updated_at DESC LIMIT ?`,
      )
      // With tags, the text match only narrows it down: they're checked below, then it's cut to size.
      .all(userId, ...args, args[0] ?? "", tags.length || picks.length ? -1 : limit)
      .map(NotesDB.sharedNote);
    if (!tags.length && !picks.length) return found;
    return found
      .filter((n) => {
        const has = noteTags(n.body).map(tagKey);
        return tags.every((key) => has.some((t) => tagWithin(t, key))) && picks.every((p) => noteHasValue(n.fields, p.field, p.option));
      })
      .slice(0, limit);
  }
}

/**
 * A note as one member sees it: shared fields from `notes`, theirs from `note_user_state` (folder, pin,
 * trash, reminder, field values, list rules and whether it's a template).
 */
const NOTE_COLUMNS = `n.id, n.user_id AS owner_id, n.body, n.created_at, n.updated_at, n.deleted, n.edited_by, n.last_editor_id,
  m.role, m.removed, s.folder_id, COALESCE(s.pinned, 0) AS pinned, s.trashed_at, s.remind_at,
  s.fields, s.list_rules, COALESCE(s.template, 0) AS template`;
const NOTE_FROM = `FROM note_members m JOIN notes n ON n.id = m.note_id
  LEFT JOIN note_user_state s ON s.note_id = m.note_id AND s.user_id = m.user_id`;

/** JSON for a cleaned value, or null for none. */
function jsonOrNull(v: unknown): string | null {
  return v == null ? null : JSON.stringify(v);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function reminderOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function roleOrViewer(v: unknown): NoteRole {
  return typeof v === "string" && (NOTE_ROLES as readonly string[]).includes(v) ? (v as NoteRole) : "viewer";
}

/** A Smart Folder's search: some text, not too long. Anything else means an ordinary folder. */
function queryOrNull(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim().slice(0, 500) : null;
}

function inkOrNull(v: unknown): FolderInk | null {
  return typeof v === "string" && (FOLDER_INKS as readonly string[]).includes(v) ? (v as FolderInk) : null;
}

function assistantOrNull(v: unknown): Assistant | null {
  return typeof v === "string" && v in ASSISTANT_NAMES ? (v as Assistant) : null;
}

function parseNoteFields(v: unknown): NoteFields | null {
  if (typeof v !== "string") return null;
  try {
    return cleanNoteFields(JSON.parse(v));
  } catch {
    return null;
  }
}

/** Whether a note has this value of a field: an option's name, or "any" / "none". */
export function noteHasValue(fields: NoteFields | null | undefined, field: FieldDef, value: string): boolean {
  const ids = (fields?.[field.id] ?? []).filter((id) => field.options.some((o) => o.id === id));
  const v = value.trim().toLowerCase();
  if (v === "any" && !findOption(field, v)) return ids.length > 0;
  if (v === "none" && !findOption(field, v)) return ids.length === 0;
  const option = findOption(field, value);
  return !!option && ids.includes(option.id);
}
