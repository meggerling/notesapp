import { db } from "./db";
import { api, NetworkError } from "./api";
import { settings } from "./settings";
import { resetForNewServer, syncNow } from "./sync";
import { forgetLocalDocIds } from "./localDocs";
import { type AppleProof, authorizeWithApple } from "./appleSignIn";

export interface AccountUser {
  id: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  /** Shown to people the user shares notes with; null shows the username. */
  displayName?: string | null;
}

/** The name people you share notes with see. Blank goes back to your username. */
export async function setDisplayName(displayName: string): Promise<AccountUser> {
  return (await api<{ user: AccountUser }>("/api/me/profile", { body: { displayName } })).user;
}

interface AuthResponse {
  token: string;
  user: AccountUser;
}

/** Which account the notes on this device belong to (unset = none yet). */
async function localAccount(): Promise<string | undefined> {
  return (await db.meta.get("account"))?.value as string | undefined;
}

async function clearLocalData() {
  await db.transaction("rw", [db.notes, db.folders, db.meta, db.ydocs], async () => {
    await db.notes.clear();
    await db.folders.clear();
    await db.meta.clear();
    await db.ydocs.clear();
  });
  forgetLocalDocIds();
}

const cleanBase = (serverUrl: string) => serverUrl.trim().replace(/\/$/, "");

/** `login` is an email or a username. `email` is only used when creating an account. */
/** `invite` is an invite link's token: signing up with the address it went to verifies that address. */
export async function signIn(mode: "login" | "signup", serverUrl: string, login: string, password: string, email = "", invite?: string) {
  const base = cleanBase(serverUrl);
  const body =
    mode === "signup" ? { username: login.trim(), password, email: email.trim() || undefined, invite } : { username: login.trim(), password };
  await finishSignIn(base, await api<AuthResponse>(`/api/auth/${mode}`, { base, token: "", body }));
}

/** Shows Apple's sheet, then signs into (or creates) the account linked to that Apple ID. */
export async function signInWithApple(serverUrl: string) {
  const base = cleanBase(serverUrl);
  const proof = await authorizeWithApple();
  await finishSignIn(base, await api<AuthResponse>("/api/auth/apple", { base, token: "", body: proof }), true);
}

/** Emails a 6-digit reset code if the address belongs to an account. */
export async function requestPasswordReset(serverUrl: string, email: string) {
  await api(`/api/auth/forgot`, { base: cleanBase(serverUrl), token: "", body: { email: email.trim() } });
}

/** Sets a new password with the emailed code, and signs in. */
export async function resetPassword(serverUrl: string, email: string, code: string, password: string) {
  const base = cleanBase(serverUrl);
  await finishSignIn(base, await api<AuthResponse>(`/api/auth/reset`, { base, token: "", body: { email: email.trim(), code, password } }));
}

async function finishSignIn(base: string, res: AuthResponse, appleAccount = false) {
  const previous = await localAccount();
  if (previous && previous !== res.user.id) {
    // Notes on this device belong to a different account; never mix them.
    await clearLocalData();
  }
  if (previous !== res.user.id) {
    // Upload anything written on this device before signing in.
    await resetForNewServer();
    await db.meta.put({ key: "account", value: res.user.id });
  }
  settings.set({
    serverUrl: base,
    token: res.token,
    username: res.user.username,
    userId: res.user.id,
    appleAccount,
    localOnly: false,
    offline: false,
  });
  await syncNow();
}

export async function authConfig(serverUrl: string): Promise<{ allowSignups: boolean; email?: boolean; apple?: boolean }> {
  return api(`/api/auth/config`, { base: serverUrl.trim().replace(/\/$/, ""), token: "" });
}

/** Tries a last sync and returns how many local changes still haven't reached the server. */
export async function unsyncedCount(): Promise<number> {
  await syncNow().catch(() => {});
  return (
    (await db.notes.where("dirty").equals(1).count()) +
    (await db.folders.where("dirty").equals(1).count()) +
    (await db.ydocs.where("pending").equals(1).count()) // live notes edited offline
  );
}

/** Signs out and removes this account's notes from the device (they stay on the server). */
export async function signOut() {
  const { token } = settings.get();
  if (token) await api("/api/auth/logout", { method: "POST" }).catch(() => {});
  await clearLocalData();
  settings.set({ token: "", userId: "", localOnly: false, offline: false });
}

/**
 * Permanently deletes the account on the server (notes, folders, connector link, every session),
 * then clears this device the same way signing out does.
 */
export async function deleteAccount(confirm: { password: string } | { apple: AppleProof }) {
  await api("/api/me", { method: "DELETE", body: confirm });
  await clearLocalData();
  settings.set({ token: "", userId: "", username: "", localOnly: false, offline: false });
}

export async function changePassword(currentPassword: string, newPassword: string) {
  await api("/api/auth/password", { body: { currentPassword, newPassword } });
}

export interface ConnectorInfo {
  createdAt: number;
}

export async function connectorInfo(): Promise<ConnectorInfo | null> {
  const me = await api<{ connectorKey: ConnectorInfo | null; auth?: { password: boolean; apple: boolean } }>("/api/me");
  // Keep track of whether this account signs in with Apple (and has no password), for Settings.
  if (me.auth) settings.set({ appleAccount: me.auth.apple && !me.auth.password });
  return me.connectorKey;
}

export async function currentUser(): Promise<AccountUser> {
  return (await api<{ user: AccountUser }>("/api/me")).user;
}

/** Adds or changes the account's email (needs the password). A code is emailed to verify it. */
export async function setEmail(email: string, password: string): Promise<AccountUser> {
  return (await api<{ user: AccountUser }>("/api/me/email", { body: { email: email.trim(), password } })).user;
}

/** Verifying an address also accepts notes shared with it, so this syncs to bring them in. */
export async function verifyEmail(code: string): Promise<AccountUser> {
  const user = (await api<{ user: AccountUser }>("/api/me/email/verify", { body: { code } })).user;
  void syncNow();
  return user;
}

export async function resendEmailCode() {
  await api("/api/me/email/resend", { method: "POST", body: {} });
}

/** Creates (or replaces) this account's AI connector link. The key is only ever shown now. */
export async function createConnectorLink(): Promise<{ key: string; mcpUrl: string }> {
  return api("/api/connector-key", { method: "POST" });
}

export async function revokeConnectorLink() {
  await api("/api/connector-key", { method: "DELETE" });
}

export function describeError(e: unknown): string {
  if (e instanceof NetworkError) return e.message;
  return e instanceof Error ? e.message : "Something went wrong. Please try again.";
}
