import { db } from "./db";
import { api, NetworkError } from "./api";
import { settings } from "./settings";
import { resetForNewServer, syncNow } from "./sync";
import { type AppleProof, authorizeWithApple } from "./appleSignIn";

interface AuthResponse {
  token: string;
  user: { id: string; username: string };
}

/** Which account the notes on this device belong to (unset = none yet). */
async function localAccount(): Promise<string | undefined> {
  return (await db.meta.get("account"))?.value as string | undefined;
}

async function clearLocalData() {
  await db.transaction("rw", db.notes, db.folders, db.meta, async () => {
    await db.notes.clear();
    await db.folders.clear();
    await db.meta.clear();
  });
}

export async function signIn(mode: "login" | "signup", serverUrl: string, username: string, password: string) {
  const base = serverUrl.trim().replace(/\/$/, "");
  const res = await api<AuthResponse>(`/api/auth/${mode}`, { base, token: "", body: { username: username.trim(), password } });
  await finishSignIn(base, res, false);
}

/** Shows Apple's sheet, then signs into (or creates) the account linked to that Apple ID. */
export async function signInWithApple(serverUrl: string) {
  const base = serverUrl.trim().replace(/\/$/, "");
  const proof = await authorizeWithApple();
  const res = await api<AuthResponse>("/api/auth/apple", { base, token: "", body: proof });
  await finishSignIn(base, res, true);
}

async function finishSignIn(base: string, res: AuthResponse, appleAccount: boolean) {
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

export async function authConfig(serverUrl: string): Promise<{ allowSignups: boolean; apple?: boolean }> {
  return api(`/api/auth/config`, { base: serverUrl.trim().replace(/\/$/, ""), token: "" });
}

/** Tries a last sync and returns how many local changes still haven't reached the server. */
export async function unsyncedCount(): Promise<number> {
  await syncNow().catch(() => {});
  return (await db.notes.where("dirty").equals(1).count()) + (await db.folders.where("dirty").equals(1).count());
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
