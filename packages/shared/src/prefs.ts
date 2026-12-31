/**
 * Preferences that follow the account (docs/settings-plan.md §8.2): your defaults for notes and lists, and
 * how you write. Each is stored with the time it was last changed; where two devices changed the same one,
 * the later change wins, and different ones never collide. The rest of Settings (appearance, keyboard,
 * this Mac's Quick Note) stays with the device.
 */
import { cleanListRules, type NoteListRules } from "./listRules";

export const PREF_KEYS = ["listDefaults", "carryFlags", "smartPunctuation", "spellcheck"] as const;
export type PrefKey = (typeof PREF_KEYS)[number];
export interface PrefValues {
  /** Your defaults, as the rules that differ from the built-in ones. */
  listDefaults: NoteListRules;
  carryFlags: boolean;
  smartPunctuation: boolean;
  spellcheck: boolean;
}
export type Prefs = { [K in PrefKey]?: { v: PrefValues[K]; t: number } };

export const isPrefKey = (k: unknown): k is PrefKey => (PREF_KEYS as readonly unknown[]).includes(k);

/** Prefs from untrusted input (a request, storage): known keys with valid values and times. */
export function cleanPrefs(input: unknown): Prefs {
  const out: Prefs = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [k, e] of Object.entries(input as Record<string, unknown>)) {
    if (!isPrefKey(k) || !e || typeof e !== "object") continue;
    const { v, t } = e as { v: unknown; t: unknown };
    if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) continue;
    if (k === "listDefaults") {
      if (v && typeof v === "object" && !Array.isArray(v)) out.listDefaults = { v: cleanListRules(v) ?? {}, t };
    } else if (typeof v === "boolean") out[k] = { v, t };
  }
  return out;
}

/** `a` with `b` over it wherever b's change is the later one. */
export function mergePrefs(a: Prefs, b: Prefs): Prefs {
  const out: Prefs = { ...a };
  for (const k of PREF_KEYS) {
    const e = b[k];
    if (e && e.t > (a[k]?.t ?? 0)) (out as Record<string, unknown>)[k] = e;
  }
  return out;
}

/** Prefs as stored (JSON text). */
export function parsePrefs(json: string | null | undefined): Prefs {
  if (!json) return {};
  try {
    return cleanPrefs(JSON.parse(json));
  } catch {
    return {};
  }
}
