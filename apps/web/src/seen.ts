import type { Note } from "@quill/shared";

/**
 * Which assistant changes the user has looked at: note id -> the note's updatedAt when they last
 * opened it. Kept on this device only. A note an assistant changed since then counts as unread.
 */
const KEY = "quill.seen";
const listeners = new Set<() => void>();

function read(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}

let seen = read();

export const seenStore = {
  get: () => seen,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

export const isUnread = (n: Pick<Note, "id" | "editedBy" | "updatedAt">, s = seen) =>
  !!n.editedBy && (s[n.id] ?? 0) < n.updatedAt;

/** The user opened the note: its assistant changes are read. */
export function markSeen(n: Pick<Note, "id" | "editedBy" | "updatedAt">) {
  if (!isUnread(n)) return;
  seen = { ...seen, [n.id]: n.updatedAt };
  // Only notes from assistants need an entry; keep the newest few hundred.
  const entries = Object.entries(seen);
  if (entries.length > 500) seen = Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, 400));
  try {
    localStorage.setItem(KEY, JSON.stringify(seen));
  } catch {
    /* storage unavailable: keep in memory */
  }
  listeners.forEach((l) => l());
}
