// Fields: named properties on notes with a pick-list of values, e.g. Owner: Alice, Status: Doing.
//
// A field's definition (its name, whether a note can have several of its values, and the values to
// pick from) is stored once per account and synced like a folder. A note only keeps which options it
// has, by id (Note.fields), so renaming an option or changing its colour shows on every note at once.

import { FOLDER_INKS, type FolderInk } from "./index";

export interface FieldOption {
  id: string;
  name: string;
  /** One of FOLDER_INKS, or null for the plain grey chip. */
  color: FolderInk | null;
}

export interface FieldDef {
  id: string;
  name: string;
  /** A note can have several of its values (like tags), not just one (like an owner). */
  multi: boolean;
  /** The values to pick from, in the order the picker lists them. */
  options: FieldOption[];
  /** Where it goes among the fields, lowest first; null: after the placed ones, by name. */
  sortOrder: number | null;
  /** Client-side wall clock (ms) of the last edit. Used for last-writer-wins. */
  updatedAt: number;
  deleted: boolean;
}

/** A note's field values: field id → the ids of its options that the note has. */
export type NoteFields = Record<string, string[]>;

export const FIELD_LIMITS = { name: 60, options: 200, fieldsPerNote: 50 } as const;

const isId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 64;
const cleanName = (v: unknown, fallback: string) =>
  (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, FIELD_LIMITS.name) : "") || fallback;
const inkOrNull = (v: unknown): FolderInk | null =>
  typeof v === "string" && (FOLDER_INKS as readonly string[]).includes(v) ? (v as FolderInk) : null;

/** A field definition from a device or the database, made safe to store (or null if it isn't one). */
export function cleanFieldDef(v: unknown): FieldDef | null {
  if (!v || typeof v !== "object") return null;
  const f = v as Record<string, unknown>;
  if (!isId(f.id) || typeof f.updatedAt !== "number" || !Number.isFinite(f.updatedAt)) return null;
  const seen = new Set<string>();
  const options: FieldOption[] = [];
  for (const o of Array.isArray(f.options) ? f.options : []) {
    if (!o || typeof o !== "object" || !isId((o as FieldOption).id) || seen.has((o as FieldOption).id)) continue;
    seen.add((o as FieldOption).id);
    options.push({ id: (o as FieldOption).id, name: cleanName((o as FieldOption).name, "Untitled"), color: inkOrNull((o as FieldOption).color) });
    if (options.length >= FIELD_LIMITS.options) break;
  }
  const order = f.sortOrder;
  return {
    id: f.id,
    name: cleanName(f.name, "Field"),
    multi: !!f.multi,
    options,
    sortOrder: typeof order === "number" && Number.isFinite(order) ? order : null,
    updatedAt: f.updatedAt,
    deleted: !!f.deleted,
  };
}

/**
 * A note's field values, made safe to store: ids only, each once, fields with no values dropped
 * (a field the note shows with nothing picked yet is kept as an empty list). null if there are none.
 */
export function cleanNoteFields(v: unknown): NoteFields | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out: NoteFields = {};
  let n = 0;
  for (const [fieldId, ids] of Object.entries(v as Record<string, unknown>)) {
    if (!isId(fieldId) || !Array.isArray(ids)) continue;
    out[fieldId] = [...new Set(ids.filter(isId))].slice(0, FIELD_LIMITS.options);
    if (++n >= FIELD_LIMITS.fieldsPerNote) break;
  }
  return n ? out : null;
}

/** Fields in the order the apps list them: placed ones first, then by name. */
export function sortFields<T extends Pick<FieldDef, "name" | "sortOrder">>(fields: T[]): T[] {
  const byName = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
  return [...fields].sort((a, b) => {
    const pa = a.sortOrder;
    const pb = b.sortOrder;
    if (pa !== null && pb !== null && pa !== pb) return pa - pb;
    if ((pa === null) !== (pb === null)) return pa === null ? 1 : -1;
    return byName.compare(a.name, b.name);
  });
}

/** How a field is named in a search: its name in lower case without spaces or punctuation ("Due date" → duedate). */
export const fieldKey = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}_]/gu, "");

/** A note's values as names, field by field in the fields' order (unknown or deleted ones left out). */
export function noteFieldValues(fields: NoteFields | null | undefined, defs: FieldDef[]): { field: FieldDef; options: FieldOption[] }[] {
  if (!fields) return [];
  const out: { field: FieldDef; options: FieldOption[] }[] = [];
  for (const def of sortFields(defs.filter((d) => !d.deleted))) {
    const ids = fields[def.id];
    if (!ids) continue;
    out.push({ field: def, options: def.options.filter((o) => ids.includes(o.id)) });
  }
  return out;
}

/** The option of `def` with this name (case and extra spaces ignored). */
export const findOption = (def: Pick<FieldDef, "options">, name: string) => {
  const n = name.replace(/\s+/g, " ").trim().toLowerCase();
  return def.options.find((o) => o.name.toLowerCase() === n);
};
