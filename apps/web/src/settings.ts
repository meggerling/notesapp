import { Capacitor } from "@capacitor/core";

export interface Settings {
  /** Sync server base URL, e.g. https://notes.example.com. */
  serverUrl: string;
  /** Session token from signing in. Empty = not signed in. */
  token: string;
  /** Signed-in account (kept after sign-out to prefill the sign-in form). */
  username: string;
  userId: string;
  /** The account signs in with Apple and has no password (deleting it needs Apple, not a password). */
  appleAccount: boolean;
  /** User chose "Work Offline": never contact the server. */
  offline: boolean;
  /** User chose to use the app without an account (notes stay on this device). */
  localOnly: boolean;
  /** Checked checklist items move to the bottom of their list. */
  sinkChecked: boolean;
  /** Letter keys (N, /, ?, G then E…) work as shortcuts when you aren't typing. */
  singleKeys: boolean;
  /** iPhone: show a notification when a note changes on another device (it syncs either way). */
  changeAlerts: boolean;
}

const KEY = "quill.settings";
const listeners = new Set<() => void>();

export const isNative = Capacitor.isNativePlatform();
/**
 * In the browser the server hosts the app, so it's the same origin. The iOS app has
 * no origin; its server comes from VITE_SERVER_URL at build time (see .env.ios).
 */
export const defaultServerUrl = (import.meta.env.VITE_SERVER_URL as string | undefined) || (isNative ? "" : location.origin);

function read(): Settings {
  let s: Partial<Settings> = {};
  try {
    s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    /* storage unavailable or corrupt: start fresh */
  }
  return {
    serverUrl: s.serverUrl || defaultServerUrl,
    token: s.token ?? "",
    username: s.username ?? "",
    userId: s.userId ?? "",
    appleAccount: !!s.appleAccount,
    offline: !!s.offline,
    localOnly: !!s.localOnly,
    sinkChecked: s.sinkChecked ?? true,
    singleKeys: s.singleKeys ?? true,
    changeAlerts: !!s.changeAlerts,
  };
}

let current = read();

export const settings = {
  get: () => current,
  set(patch: Partial<Settings>) {
    current = { ...current, ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(current));
    } catch {
      /* storage unavailable: keep in memory */
    }
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};
