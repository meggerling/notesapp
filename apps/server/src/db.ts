import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  ASSISTANT_NAMES,
  FOLDER_INKS,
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
  type PushNote,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
  htmlToText,
  noteTags,
  noteTitle,
  tagKey,
  tagWithin,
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
  /** Lower-cased. Unverified until the owner enters the code we emailed. */
  email: string | null;
  emailVerified: boolean;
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

const toUser = (r: any): UserWithHash => ({
  id: r.id,
  username: r.username,
  createdAt: r.created_at,
  email: r.email ?? null,
  emailVerified: !!r.email_verified,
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
  kind: "access" | "refresh";
  /** Tokens from one "Allow" share a grant, so refreshing or revoking acts on all of them. */
  grantId: string;
  clientId: string;
  userId: string;
  scopes: string[];
  resource: string | null;
  expiresAt: number;
}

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
      return { id, username, createdAt: now, email, emailVerified: false, hasPassword: !!passwordHash };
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

  /** Permanently deletes an account with all its notes, folders, sessions and connector link. */
  deleteUser(userId: string) {
    this.tx(() => {
      if (this.legacyTokenOwner() === userId) {
        this.db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_token_retired', 1)").run();
      }
      this.db.prepare("DELETE FROM notes WHERE user_id = ?").run(userId);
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
    };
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
      updatedAt: r.updated_at,
      deleted: !!r.deleted,
    };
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
      editedBy: assistantOrNull(r.edited_by),
      fields: parseNoteFields(r.fields),
      lists: parseListRules(r.list_rules),
      template: !!r.template,
    };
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

  // ---- writes (all go through LWW) -----------------------------------------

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
    this.db
      .prepare(
        `INSERT INTO folders (id, user_id, name, color, sort_order, icon, query, updated_at, deleted, seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, color=excluded.color, sort_order=excluded.sort_order,
           icon=excluded.icon, query=excluded.query, updated_at=excluded.updated_at, deleted=excluded.deleted, seq=excluded.seq`,
      )
      .run(f.id, userId, f.name, color, sortOrder, icon, query, f.updatedAt, f.deleted ? 1 : 0, this.nextSeq());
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
    // Clients from before fields leave them out: keep the stored values.
    const fields = n.deleted ? null : n.fields === undefined ? parseNoteFields(existing?.fields) : cleanNoteFields(n.fields);
    // Clients from before list rules leave them out: keep the stored ones.
    const lists = n.deleted ? null : n.lists === undefined ? parseListRules(existing?.list_rules) : cleanListRules(n.lists);
    // Clients from before templates leave it out: a template stays one.
    const template = n.template === undefined ? !!existing?.template : n.template === true;
    // Clients from before `editedBy` leave it out: the assistant stays credited unless the text changed.
    const editedBy =
      n.editedBy !== undefined
        ? assistantOrNull(n.editedBy)
        : existing && existing.body === body
          ? assistantOrNull(existing.edited_by)
          : null;
    this.db
      .prepare(
        `INSERT INTO notes (id, user_id, folder_id, body, title, plain, pinned, created_at, updated_at, trashed_at, deleted, edited_by, remind_at, fields, list_rules, template, seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET folder_id=excluded.folder_id, body=excluded.body, title=excluded.title,
           plain=excluded.plain, pinned=excluded.pinned, updated_at=excluded.updated_at,
           trashed_at=excluded.trashed_at, deleted=excluded.deleted, edited_by=excluded.edited_by,
           remind_at=excluded.remind_at, fields=excluded.fields, list_rules=excluded.list_rules,
           template=excluded.template, seq=excluded.seq`,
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
        editedBy,
        remindAt,
        fields ? JSON.stringify(fields) : null,
        lists ? JSON.stringify(lists) : null,
        template ? 1 : 0,
        this.nextSeq(),
      );
    this.onChange?.(userId, origin, [n.id]);
    return adjusted ? { ...n, body, editedBy, remindAt, fields, lists, template } : null;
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
      fields: this.db
        .prepare("SELECT * FROM fields WHERE user_id = ? AND seq > ? ORDER BY seq")
        .all(userId, since)
        .map(NotesDB.field),
      cursor: this.cursor(),
    };
  }

  /** `origin`: the pushing device's session hash, so it isn't notified of its own edits. */
  push(userId: string, req: SyncPushRequest, origin: string | null = null): SyncPushResponse {
    return this.tx(() => {
      const rejected: SyncPushResponse["rejected"] = { folders: [], notes: [], fields: [] };
      // Fields first, so notes pushed with them refer to fields that exist.
      for (const f of Array.isArray(req.fields) ? req.fields : []) {
        const r = this.putField(userId, f, origin);
        if (r) rejected.fields!.push(r);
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

  getNote(userId: string, id: string): Note | undefined {
    const r = this.db.prepare("SELECT * FROM notes WHERE user_id = ? AND id = ? AND deleted = 0").get(userId, id);
    return r ? NotesDB.note(r) : undefined;
  }

  /** Notes, newest first; templates only with `templates` (and then nothing else). */
  listNotes(userId: string, opts: { folderId?: string | null; limit?: number; includeTrashed?: boolean; templates?: boolean } = {}): Note[] {
    const where = ["user_id = ?", "deleted = 0", opts.templates ? "template = 1" : "template = 0"];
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

  /**
   * Every word must be in the note's text. A "#tag" must be one of its tags (or under it: #work finds
   * #work/clients, not #workshop, and not "#work" in code), as the apps' search reads it.
   */
  searchNotes(userId: string, query: string, limit = 20): Note[] {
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
    const where = terms.map(() => "plain LIKE ? ESCAPE '\\'").join(" AND ") || "1";
    const args = terms.map((t) => `%${t.replace(/[\\%_]/g, (c) => "\\" + c)}%`);
    const found = this.db
      .prepare(
        `SELECT * FROM notes WHERE user_id = ? AND deleted = 0 AND trashed_at IS NULL AND template = 0 AND ${where}
         ORDER BY (title LIKE ? ESCAPE '\\') DESC, updated_at DESC LIMIT ?`,
      )
      // With tags, the text match only narrows it down: they're checked below, then it's cut to size.
      .all(userId, ...args, args[0] ?? "", tags.length || picks.length ? -1 : limit)
      .map(NotesDB.note);
    if (!tags.length && !picks.length) return found;
    return found
      .filter((n) => {
        const has = noteTags(n.body).map(tagKey);
        return tags.every((key) => has.some((t) => tagWithin(t, key))) && picks.every((p) => noteHasValue(n.fields, p.field, p.option));
      })
      .slice(0, limit);
  }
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
