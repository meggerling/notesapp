/** Checklist and flag counts per note, remembered until its text changes (the list asks on every render). */
import { PRIORITIES, noteStats, type NoteStats } from "@quill/shared";
import type { LocalNote } from "./db";

const statsCache = new Map<string, { body: string; stats: NoteStats }>();

/** noteStats, remembered per note until its body changes. */
export function statsOf(n: Pick<LocalNote, "id" | "body">): NoteStats {
  const hit = statsCache.get(n.id);
  if (hit && hit.body === n.body) return hit.stats;
  const stats = noteStats(n.body);
  statsCache.set(n.id, { body: n.body, stats });
  return stats;
}

export const openFlags = (s: NoteStats) => PRIORITIES.reduce((sum, p) => sum + s.flags[p], 0);
