import { db } from "./db";
import { api, NetworkError, ServerError } from "./api";
import { isNative, settings } from "./settings";
import { resetForNewServer, syncNow } from "./sync";
import { forgetLocalDocIds } from "./localDocs";
import { type AppleProof, authorizeWithApple } from "./appleSignIn";

export interface AccountUser {
  id: string;
  username: string;
  email: string | null;
  emailVerified: boolean;
  /** False for accounts made with Google that haven't added a password. */
  hasPassword: boolean;
  /** Shown to people the user shares notes with; null shows the username. */
  displayName?: string | null;
}

/** The name people you share notes with see. Blank goes back to your username. */
export async function setDisplayName(displayName: string): Promise<AccountUser> {
  return (await api<{ user: AccountUser }>("/api/me/profile", { body: { displayName } })).user;
}

/** A sign-in provider (Google, later Apple and Microsoft) linked to the account. */
export interface LinkedIdentity {
  provider: string;
  email: string | null;
  createdAt: number;
}

export interface ProviderInfo {
  id: string;
  name: string;
}

/** How a sensitive change is confirmed: the password, or (accounts without one) an emailed code. */
export type Confirmation = { password: string } | { code: string } | Record<string, never>;

interface AuthResponse {
  token: string;
  user: AccountUser;
}

/** Which account the notes on this device belong to (unset = none yet). */
async function localAccount(): Promise<string | undefined> {
  return (await db.meta.get("account"))?.value as string | undefined;
}

async function clearLocalData() {
  await db.transaction("rw", [db.notes, db.folders, db.fields, db.meta, db.ydocs], async () => {
    await db.notes.clear();
    await db.folders.clear();
    await db.fields.clear();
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

export async function authConfig(
  serverUrl: string,
): Promise<{ allowSignups: boolean; email?: boolean; apple?: boolean; providers?: ProviderInfo[] }> {
  return api(`/api/auth/config`, { base: serverUrl.trim().replace(/\/$/, ""), token: "" });
}

/** Tries a last sync and returns how many local changes still haven't reached the server. */
export async function unsyncedCount(): Promise<number> {
  await syncNow().catch(() => {});
  return (
    (await db.notes.where("dirty").equals(1).count()) +
    (await db.folders.where("dirty").equals(1).count()) +
    (await db.fields.where("dirty").equals(1).count()) +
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
export async function deleteAccount(confirm: Confirmation | { apple: AppleProof }) {
  await api("/api/me", { method: "DELETE", body: confirm });
  await clearLocalData();
  settings.set({ token: "", userId: "", username: "", localOnly: false, offline: false });
}

/** `currentPassword` is ignored for accounts that don't have one yet. */
export async function changePassword(currentPassword: string, newPassword: string) {
  await api("/api/auth/password", { body: { currentPassword, newPassword } });
}

export interface ConnectorInfo {
  /** When the newest link was made. */
  createdAt: number;
  /** How many links work. Missing from older servers, which allow one. */
  count?: number;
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

export async function currentAccount(): Promise<{ user: AccountUser; identities: LinkedIdentity[] }> {
  const r = await api<{ user: AccountUser; identities?: LinkedIdentity[] }>("/api/me");
  return { user: r.user, identities: r.identities ?? [] };
}

/** Adds or changes the account's email. A code is emailed to verify it. */
export async function setEmail(email: string, confirm: Confirmation): Promise<AccountUser> {
  return (await api<{ user: AccountUser }>("/api/me/email", { body: { email: email.trim(), ...confirm } })).user;
}

/** Emails a code that confirms a sensitive change (accounts without a password). */
export async function sendConfirmCode() {
  await api("/api/me/confirm-code", { method: "POST", body: {} });
}

// ---- Google (and later Apple / Microsoft) --------------------------------------------

/**
 * Provider sign-in goes through the browser and back, so for now it's offered in the web app only.
 * The iPhone app (native sheets) and the Mac app (system browser + app link) come next.
 */
export const providerSignInAvailable = !isNative && import.meta.env.MODE !== "desktop";

/**
 * Leaves the app for the provider's sign-in page. It comes back to this page with the result in
 * the address's #fragment (see takeProviderResult). `link` adds the provider to the signed-in account.
 */
export async function startProviderSignIn(serverUrl: string, provider: string, link = false) {
  const base = cleanBase(serverUrl);
  const returnTo = location.origin + location.pathname;
  const { url } = await api<{ url: string }>(`/api/auth/oauth/${encodeURIComponent(provider)}/start`, {
    base,
    token: link ? undefined : "",
    body: { returnTo, link },
  });
  // Finish on the same server, even if the server field was edited but not yet used.
  sessionStorage.setItem(OAUTH_SERVER_KEY, base);
  location.assign(url);
}

const OAUTH_SERVER_KEY = "quill.oauthServer";

export type ProviderResult = { loginCode: string } | { error: string } | { linked: string };

/** Reads (and removes from the address bar) what the server sent back after a provider sign-in. */
export function takeProviderResult(): ProviderResult | null {
  const params = new URLSearchParams(location.hash.slice(1));
  const loginCode = params.get("login_code");
  const error = params.get("auth_error");
  const linked = params.get("linked");
  if (!loginCode && !error && !linked) {
    if (location.hash === "#") history.replaceState(null, "", location.pathname + location.search); // cancelled
    return null;
  }
  history.replaceState(null, "", location.pathname + location.search);
  if (loginCode) return { loginCode };
  if (error) return { error };
  return { linked: linked! };
}

/** Swaps the one-time code from a provider sign-in for a session on this device. */
export async function finishProviderSignIn(loginCode: string) {
  const base = cleanBase(sessionStorage.getItem(OAUTH_SERVER_KEY) || settings.get().serverUrl);
  sessionStorage.removeItem(OAUTH_SERVER_KEY);
  await finishSignIn(base, await api<AuthResponse>(`/api/auth/exchange`, { base, token: "", body: { code: loginCode } }));
}

/** The result this page was opened with, read once at startup before anything else looks at the address. */
let pendingResult: ProviderResult | null = providerSignInAvailable ? takeProviderResult() : null;
export const peekProviderResult = () => pendingResult;
export function consumeProviderResult() {
  const r = pendingResult;
  pendingResult = null;
  return r;
}

export async function unlinkProvider(provider: string) {
  await api(`/api/me/identities/${encodeURIComponent(provider)}`, { method: "DELETE" });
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

/** Creates an AI connector link; the account's other links keep working. The key is only ever shown now. */
export async function createConnectorLink(): Promise<{ key: string; mcpUrl: string }> {
  return api("/api/connector-key", { method: "POST", body: { keepOthers: true } });
}

export async function revokeConnectorLink() {
  await api("/api/connector-key", { method: "DELETE" });
}

/** An app that signed in with OAuth (a ChatGPT app, a Claude connector) and was allowed in. */
export interface ConnectedApp {
  id: string;
  name: string;
  connectedAt: number;
}

/** The apps connected with OAuth, or null when the server is too old to support them. */
export async function connectedApps(): Promise<ConnectedApp[] | null> {
  try {
    return await api<ConnectedApp[]>("/api/connected-apps");
  } catch (e) {
    if (e instanceof ServerError && e.status === 404) return null;
    throw e;
  }
}

/** Disconnects an app: its access ends at once, and it has to ask again to reconnect. */
export async function disconnectApp(id: string) {
  await api(`/api/connected-apps/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function describeError(e: unknown): string {
  if (e instanceof NetworkError) return e.message;
  return e instanceof Error ? e.message : "Something went wrong. Please try again.";
}
