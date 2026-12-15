import { Capacitor } from "@capacitor/core";

export interface Settings {
  /** Sync server base URL, e.g. https://notes.example.com. Empty = same origin. */
  serverUrl: string;
  /** Access token printed by the server on startup. Empty = local-only mode. */
  token: string;
  /** User chose "Work Offline": never contact the server. */
  offline: boolean;
}

const KEY = "quill.settings";
const listeners = new Set<() => void>();

/** In the browser the server usually hosts the app; in the iOS app there is no origin to fall back to. */
export const isNative = Capacitor.isNativePlatform();
export const defaultServerUrl = isNative ? "" : location.origin;

function read(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { serverUrl: s.serverUrl ?? defaultServerUrl, token: s.token ?? "", offline: !!s.offline };
  } catch {
    return { serverUrl: defaultServerUrl, token: "", offline: false };
  }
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

export function apiUrl(path: string): string {
  return current.serverUrl.replace(/\/$/, "") + path;
}
