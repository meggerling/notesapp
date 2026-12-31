import { Capacitor } from "@capacitor/core";
import {
  BUILT_IN_LIST_RULES,
  MAX_FLAGS,
  MIN_FLAGS,
  PRIORITIES,
  cleanListRules,
  flagColor,
  flagColours,
  flagName,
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
  /** Paper, Midnight, or whichever the system is using. This device. */
  theme: Theme;
  /** The size of a note's text, in px. This device. */
  textSize: number;
  /** The typeface of a note's text (titles stay in the serif). This device. */
  noteFont: NoteFont;
  /** How wide a note's text column is, where the note isn't Full Width. This device. */
  lineWidth: LineWidth;
  /** Curly quotes, — and … as you type. */
  smartPunctuation: boolean;
  /** Underline misspelled words in notes. */
  spellcheck: boolean;
  /** The Settings pane last open, to open there again. */
  settingsPane: string;
  /** iPhone: show a notification when a note changes on another device (it syncs either way). */
  changeAlerts: boolean;
}

export type Theme = "system" | "light" | "dark";
export type NoteFont = "sans" | "serif" | "mono";
export type LineWidth = "narrow" | "medium" | "wide";
export const TEXT_SIZES: readonly number[] = [14, 15, 16, 17, 18, 20];
const oneOf = <T extends string>(v: unknown, all: readonly T[], or: T): T => (all.includes(v as T) ? (v as T) : or);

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
    theme: oneOf(s.theme, ["system", "light", "dark"], "system"),
    textSize: TEXT_SIZES.includes(s.textSize as number) ? (s.textSize as number) : 16,
    noteFont: oneOf(s.noteFont, ["sans", "serif", "mono"], "sans"),
    lineWidth: oneOf(s.lineWidth, ["narrow", "medium", "wide"], "medium"),
    smartPunctuation: s.smartPunctuation ?? true,
    spellcheck: s.spellcheck ?? true,
    settingsPane: typeof s.settingsPane === "string" ? s.settingsPane : "",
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

// Folders' list options, by folder id (App keeps this up to date from the database), so a note's rules
// can be worked out anywhere without a database read.
let folderLists = new Map<string, NoteListRules>();

/** Takes the folders' list options; a change re-renders whatever reads `settings` (their notes' rules changed). */
export function setFolderLists(folders: readonly { id: string; lists?: NoteListRules | null; deleted?: boolean }[]) {
  const next = new Map<string, NoteListRules>();
  for (const f of folders) if (f.lists && !f.deleted) next.set(f.id, f.lists);
  const key = (m: Map<string, NoteListRules>) => JSON.stringify([...m].sort());
  if (key(next) === key(folderLists)) return;
  folderLists = next;
  current = { ...current }; // a new snapshot, so subscribers see a change
  listeners.forEach((l) => l());
}

/** A folder's own list options, or null. */
export const folderListsOf = (id: string | null | undefined): NoteListRules | null => (id ? (folderLists.get(id) ?? null) : null);

/** The rules a note's lists follow: its own, then its folder's, then your defaults. */
export const listRulesOf = (note: { lists?: NoteListRules | null; folderId?: string | null } | null | undefined): ListRules =>
  noteListRules(current.listDefaults, folderListsOf(note?.folderId), note?.lists);

/** The rules a folder's notes follow unless they change them: its own, then your defaults. */
export const folderRulesOf = (folder: { lists?: NoteListRules | null } | null | undefined): ListRules =>
  noteListRules(current.listDefaults, folder?.lists);

/**
 * The flag colours you chose, as CSS custom properties (--flag-red: #ff8800…) for an element whose flags
 * follow `rules`. Flags you didn't recolour keep the theme's colours.
 */
export function flagVars(rules: ListRules): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of PRIORITIES) {
    const c = flagColor(rules, p);
    if (c) out[`--flag-${p}`] = c;
  }
  return out;
}

/** The choices for Flag Colours: 3 to 6. */
export const FLAG_COUNTS: readonly number[] = Array.from({ length: MAX_FLAGS - MIN_FLAGS + 1 }, (_, i) => MIN_FLAGS + i);

/** "Urgent, Soon, Green and Blue": the flags offered under `rules`, most urgent first. */
export function flagList(rules: ListRules, count = rules.flagCount): string {
  const names = flagColours(count).map((p) => flagName(rules, p));
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
