/**
 * Fields on notes (Owner: Alice, Status: Doing): the definitions, kept and synced like folders, and the
 * actions that change them or a note's values. See @quill/shared fields.ts for the data model.
 */
import { useLiveQuery } from "dexie-react-hooks";
import { FOLDER_INKS, findOption, newId, sortFields, type FieldDef, type FieldOption, type FolderInk, type NoteFields } from "@quill/shared";
import { db, type LocalField } from "./db";
import { stamp, undoablePatch, type Undo } from "./actions";
import { scheduleSync } from "./sync";

const NONE: LocalField[] = [];

/** The fields, in order (deleted ones left out). */
export function useFields(): LocalField[] {
  return useLiveQuery(async () => sortFields(await db.fields.filter((f) => !f.deleted).toArray()), [], NONE);
}

async function patchField(id: string, change: (f: LocalField) => Partial<LocalField>) {
  const f = await db.fields.get(id);
  if (!f) return;
  await db.fields.update(id, { ...change(f), updatedAt: Math.max(stamp(), f.updatedAt + 1), dirty: 1 });
  scheduleSync();
}

/** A new field, after the others. */
export async function createField(name: string, multi = false): Promise<LocalField> {
  const all = await db.fields.filter((f) => !f.deleted).toArray();
  const orders = all.map((f) => f.sortOrder).filter((o): o is number => typeof o === "number");
  const field: LocalField = {
    id: newId(),
    name: name.replace(/\s+/g, " ").trim().slice(0, 60) || "Field",
    multi,
    options: [],
    sortOrder: orders.length ? Math.max(...orders) + 1 : all.length,
    updatedAt: stamp(),
    deleted: false,
    dirty: 1,
  };
  await db.fields.add(field);
  scheduleSync();
  return field;
}

export const renameField = (id: string, name: string) =>
  patchField(id, (f) => ({ name: name.replace(/\s+/g, " ").trim().slice(0, 60) || f.name }));

export const setFieldMulti = (id: string, multi: boolean) => patchField(id, () => ({ multi }));

/** Deletes a field everywhere. Notes keep their values until then, so Undo brings them back. */
export async function deleteField(id: string): Promise<Undo> {
  await patchField(id, () => ({ deleted: true }));
  return async () => {
    const f = await db.fields.get(id);
    // Synced away on another device meanwhile: the definition is gone from here.
    if (!f) return false;
    await patchField(id, () => ({ deleted: false }));
  };
}

/** The next colour for a new option: one its siblings use least, so a field's options look different. */
function nextInk(options: FieldOption[]): FolderInk {
  const used = (ink: FolderInk) => options.filter((o) => o.color === ink).length;
  return [...FOLDER_INKS].sort((a, b) => used(a) - used(b))[0];
}

/** Adds an option to a field (or returns the one with that name). */
export async function addOption(fieldId: string, name: string): Promise<FieldOption | null> {
  const f = await db.fields.get(fieldId);
  const clean = name.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!f || !clean) return null;
  const existing = findOption(f, clean);
  if (existing) return existing;
  const option: FieldOption = { id: newId(), name: clean, color: nextInk(f.options) };
  await patchField(fieldId, (cur) => ({ options: [...cur.options, option] }));
  return option;
}

export const renameOption = (fieldId: string, optionId: string, name: string) =>
  patchField(fieldId, (f) => ({
    options: f.options.map((o) => (o.id === optionId ? { ...o, name: name.replace(/\s+/g, " ").trim().slice(0, 60) || o.name } : o)),
  }));

export const setOptionColor = (fieldId: string, optionId: string, color: FolderInk | null) =>
  patchField(fieldId, (f) => ({ options: f.options.map((o) => (o.id === optionId ? { ...o, color } : o)) }));

/** Removes an option from the field, and so from every note that has it. Returns how to put it back. */
export async function deleteOption(fieldId: string, optionId: string): Promise<Undo> {
  const before = await db.fields.get(fieldId);
  const index = before?.options.findIndex((o) => o.id === optionId) ?? -1;
  if (!before || index < 0) return async () => false;
  const option = before.options[index];
  await patchField(fieldId, (f) => ({ options: f.options.filter((o) => o.id !== optionId) }));
  return async () => {
    if (!(await db.fields.get(fieldId))) return false;
    await patchField(fieldId, (f) => {
      const options = f.options.filter((o) => o.id !== optionId);
      options.splice(Math.min(index, options.length), 0, option);
      return { options };
    });
  };
}

/** Moves an option to `index` in its field's list. */
export const moveOption = (fieldId: string, optionId: string, index: number) =>
  patchField(fieldId, (f) => {
    const option = f.options.find((o) => o.id === optionId);
    if (!option) return {};
    const options = f.options.filter((o) => o.id !== optionId);
    options.splice(Math.max(0, Math.min(index, options.length)), 0, option);
    return { options };
  });

/**
 * Sets a note's values of a field (option ids; [] shows the field with nothing picked). null takes the
 * field off the note. Returns how to undo it.
 */
export async function setNoteField(noteId: string, fieldId: string, optionIds: string[] | null): Promise<Undo> {
  const n = await db.notes.get(noteId);
  if (!n) return async () => false;
  const next: NoteFields = { ...(n.fields ?? {}) };
  if (optionIds === null) delete next[fieldId];
  else next[fieldId] = [...new Set(optionIds)];
  return undoablePatch(noteId, { fields: Object.keys(next).length ? next : null });
}

/** Picks or unpicks one option on a note: several stay for a multi-value field; otherwise it replaces the value. */
export async function toggleNoteOption(noteId: string, field: FieldDef, optionId: string): Promise<Undo> {
  const n = await db.notes.get(noteId);
  const cur = n?.fields?.[field.id] ?? [];
  const has = cur.includes(optionId);
  const next = field.multi ? (has ? cur.filter((id) => id !== optionId) : [...cur, optionId]) : has ? [] : [optionId];
  return setNoteField(noteId, field.id, next);
}

/** A note's values of a field, as options that still exist. */
export const valuesOf = (fields: NoteFields | null | undefined, field: FieldDef): FieldOption[] => {
  const ids = fields?.[field.id] ?? [];
  return field.options.filter((o) => ids.includes(o.id));
};

/** How a field is searched for, e.g. owner:"Ann Lee". */
export { fieldKey } from "@quill/shared";
