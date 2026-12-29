import { Capacitor } from "@capacitor/core";
import {
  BUILT_IN_LIST_RULES,
  MAX_FLAGS,
  MIN_FLAGS,
  PRIORITY_NAMES,
  cleanListRules,
  flagColours,
  noteListRules,
  type ListRules,
  type NoteListRules,
} from "@quill/shared";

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
  /**
   * How lists keep their order in notes that haven't chosen for themselves (Settings ▸ Lists). Kept on
   * this device for now (docs/settings-plan.md phase 2 makes it follow the account).
   */
  listDefaults: ListRules;
  /** Return in a flagged list item gives the new item the same flag (sub-items start plain either way). */
  carryFlags: boolean;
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
export const defaultServerUrl = (import.meta.env?.VITE_SERVER_URL as string | undefined) || (isNative ? "" : location.origin);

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
    // Before list defaults, Move Checked Items to Bottom was the one list setting.
    listDefaults: noteListRules(
      { ...BUILT_IN_LIST_RULES, checkedLast: (s as { sinkChecked?: boolean }).sinkChecked ?? BUILT_IN_LIST_RULES.checkedLast },
      cleanListRules(s.listDefaults),
    ),
    carryFlags: s.carryFlags ?? true,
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

/** The rules a note's lists follow: its own, then your defaults. */
export const listRulesOf = (note: { lists?: NoteListRules | null } | null | undefined): ListRules =>
  noteListRules(current.listDefaults, note?.lists);

/** The choices for Flag Colours: 3 to 6. */
export const FLAG_COUNTS: readonly number[] = Array.from({ length: MAX_FLAGS - MIN_FLAGS + 1 }, (_, i) => MIN_FLAGS + i);

/** "Red, yellow, green and blue": the colours offered with `count` of them, most urgent first. */
export function flagColourList(count: number): string {
  const names = flagColours(count).map((p, i) => (i ? PRIORITY_NAMES[p].toLowerCase() : PRIORITY_NAMES[p]));
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
