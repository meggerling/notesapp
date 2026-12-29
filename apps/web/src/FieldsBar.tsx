/**
 * A note's fields, above its text: one chip per field (Owner: Alice), and + Field to add one. A chip
 * opens a picker: type to find a value or to add a new one, ↑↓ and Return to pick, and the field's own
 * settings (several values, rename, remove from the note, delete) at the bottom. A value's ••• renames
 * it, gives it a colour or deletes it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover } from "@base-ui/react/popover";
import { FOLDER_INKS, findOption, type FolderInk } from "@quill/shared";
import type { LocalField, LocalNote } from "./db";
import {
  addOption,
  createField,
  deleteField,
  deleteOption,
  fieldKey,
  renameField,
  renameOption,
  setFieldMulti,
  setNoteField,
  setOptionColor,
  toggleNoteOption,
  valuesOf,
} from "./noteFields";
import { editorUi, useEditorUi } from "./editorUi";
import { remember } from "./undo";
import { toast } from "./ui";
import * as I from "./icons";

export function FieldsBar({ note, fields, readOnly }: { note: LocalNote; fields: LocalField[]; readOnly: boolean }) {
  const ui = useEditorUi();
  const picker = ui.fieldPicker?.noteId === note.id ? ui.fieldPicker : null;
  const shown = fields.filter((f) => note.fields?.[f.id]);
  const barRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<Element | null>(null);
  // The chip the picker is for (once it's drawn: a field just added shows a moment later), or + Field.
  useLayoutEffect(() => {
    if (!picker) return setAnchor(null);
    const bar = barRef.current;
    const el = picker.fieldId ? bar?.querySelector(`[data-field="${picker.fieldId}"]`) : bar?.querySelector(".field-add");
    if (el) setAnchor(el);
  }, [picker, note.fields]);
  // Leaving the note closes its picker.
  useEffect(() => () => editorUi.set({ fieldPicker: null }), [note.id]);

  if (!shown.length && !picker) return null;
  const close = () => editorUi.set({ fieldPicker: null });
  const open = (fieldId: string | null) => editorUi.set({ fieldPicker: { noteId: note.id, fieldId } });
  const field = picker?.fieldId ? fields.find((f) => f.id === picker.fieldId) : undefined;

  return (
    <div className="fields-bar" ref={barRef}>
      {shown.map((f) => {
        const values = valuesOf(note.fields, f);
        return (
          <button
            key={f.id}
            className="field-chip"
            data-field={f.id}
            disabled={readOnly}
            aria-haspopup="dialog"
            aria-expanded={picker?.fieldId === f.id}
            aria-label={`${f.name}: ${values.map((v) => v.name).join(", ") || "empty"}`}
            onClick={() => open(f.id)}
          >
            <span className="field-name">{f.name}</span>
            {values.length ? values.map((v) => <Pill key={v.id} name={v.name} color={v.color} />) : <span className="field-empty">Empty</span>}
          </button>
        );
      })}
      {!readOnly && (
        <button className="field-add" onClick={() => open(null)} aria-haspopup="dialog" aria-expanded={!!picker && !picker.fieldId}>
          <I.Plus width={14} height={14} /> Field
        </button>
      )}
      {picker && anchor && (
        <FieldPopover key={picker.fieldId ?? "add"} anchor={anchor} onClose={close} label={field ? field.name : "Add a field"}>
          {field ? (
            <ValuePicker note={note} field={field} onDone={close} />
          ) : (
            <AddField note={note} fields={fields} onPick={(id) => open(id)} />
          )}
        </FieldPopover>
      )}
    </div>
  );
}

export function Pill({ name, color }: { name: string; color: FolderInk | null }) {
  return (
    <span className="field-pill" data-ink={color ?? undefined}>
      {name}
    </span>
  );
}

function FieldPopover(props: { anchor: Element; onClose: () => void; label: string; children: ReactNode }) {
  // Mount closed, then open, so it animates in (as menus do).
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(true), []);
  return (
    <Popover.Root open={open} onOpenChange={(o) => !o && setOpen(false)} onOpenChangeComplete={(o) => !o && props.onClose()}>
      <Popover.Portal>
        <Popover.Positioner className="menu-positioner" anchor={props.anchor} side="bottom" align="start" sideOffset={6} collisionPadding={8}>
          <Popover.Popup className="menu field-popover" aria-label={props.label} initialFocus={true}>
            {props.children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Up and down through `count` rows, Return to pick the active one. */
function useListKeys(count: number, pick: (i: number) => void) {
  const [active, setActive] = useState(0);
  useEffect(() => setActive((a) => Math.min(a, Math.max(0, count - 1))), [count]);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (count) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : count - 1)) % count);
    } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (count) pick(active);
    }
  };
  return { active, setActive, onKeyDown };
}

type Row = { kind: "option"; id: string; name: string; color: FolderInk | null } | { kind: "create"; name: string };

function ValuePicker({ note, field, onDone }: { note: LocalNote; field: LocalField; onDone: () => void }) {
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const picked = note.fields?.[field.id] ?? [];
  const q = query.trim().toLowerCase();
  const rows: Row[] = useMemo(() => {
    const list: Row[] = field.options.filter((o) => o.name.toLowerCase().includes(q)).map((o) => ({ kind: "option", ...o }));
    if (q && !findOption(field, query)) list.push({ kind: "create", name: query.trim() });
    return list;
  }, [field, q, query]);

  const pick = async (row: Row) => {
    let id: string;
    if (row.kind === "create") {
      const made = await addOption(field.id, row.name);
      if (!made) return;
      id = made.id;
    } else id = row.id;
    remember(`Set ${field.name}`, await toggleNoteOption(note.id, field, id));
    setQuery("");
    // One value: picking it is the answer. Several: keep picking.
    if (!field.multi) onDone();
  };
  const keys = useListKeys(rows.length, (i) => void pick(rows[i]));

  return (
    <div className="field-picker">
      {renaming ? (
        <NameInput
          value={field.name}
          label="Field name"
          onDone={(name) => {
            if (name !== null) void renameField(field.id, name);
            setRenaming(false);
          }}
        />
      ) : (
        <input
          className="field-input"
          value={query}
          placeholder={field.options.length ? `Find or add ${field.multi ? "values" : "a value"}` : "Type a value"}
          aria-label={`${field.name} value`}
          role="combobox"
          aria-expanded
          aria-autocomplete="list"
          onChange={(e) => {
            setQuery(e.target.value);
            keys.setActive(0);
          }}
          onKeyDown={(e) => {
            // Backspace in an empty field takes off the last value.
            if (e.key === "Backspace" && !query && picked.length) {
              e.preventDefault();
              void setNoteField(note.id, field.id, picked.slice(0, -1)).then((u) => remember(`Set ${field.name}`, u));
              return;
            }
            keys.onKeyDown(e);
          }}
          autoFocus
        />
      )}
      <div className="field-options" role="listbox" aria-label={field.name} aria-multiselectable={field.multi}>
        {rows.map((row, i) =>
          row.kind === "create" ? (
            <div
              key="create"
              role="option"
              aria-selected={false}
              className="menu-item"
              data-highlighted={keys.active === i || undefined}
              onPointerMove={() => keys.setActive(i)}
              onClick={() => void pick(row)}
            >
              <I.Plus width={16} height={16} />
              <span className="menu-label">
                Add <Pill name={row.name} color={null} />
              </span>
            </div>
          ) : editing === row.id ? (
            <OptionEditor key={row.id} field={field} optionId={row.id} onDone={() => setEditing(null)} />
          ) : (
            <div
              key={row.id}
              role="option"
              aria-selected={picked.includes(row.id)}
              className="menu-item field-option"
              data-highlighted={keys.active === i || undefined}
              onPointerMove={() => keys.setActive(i)}
              onClick={() => void pick(row)}
            >
              <span className="menu-label">
                <Pill name={row.name} color={row.color} />
              </span>
              {picked.includes(row.id) && <I.Check className="menu-check" width={16} height={16} />}
              <button
                className="field-option-edit"
                aria-label={`Edit ${row.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setEditing(row.id);
                }}
              >
                <I.More width={16} height={16} />
              </button>
            </div>
          ),
        )}
        {!rows.length && <p className="field-hint">{field.options.length ? "No match" : "Values you add show here."}</p>}
      </div>
      <div className="menu-sep" />
      <label className="menu-item field-toggle">
        <span className="menu-label">Several values</span>
        <MultiSwitch field={field} />
      </label>
      <button className="menu-item" onClick={() => setRenaming(true)}>
        <I.Pencil width={16} height={16} />
        <span className="menu-label">Rename Field</span>
      </button>
      <button
        className="menu-item"
        onClick={async () => {
          remember(`Removed ${field.name}`, await setNoteField(note.id, field.id, null));
          onDone();
        }}
      >
        <I.Close width={16} height={16} />
        <span className="menu-label">Remove from Note</span>
      </button>
      <button
        className="menu-item danger"
        onClick={async () => {
          const undo = await deleteField(field.id);
          remember(`Deleted ${field.name}`, undo);
          toast(`Deleted the ${field.name} field from every note`, undo);
          onDone();
        }}
      >
        <I.Trash width={16} height={16} />
        <span className="menu-label">Delete Field…</span>
      </button>
      <p className="field-hint">
        Search: <code>{fieldKey(field.name)}:{field.options[0] ? quoteName(field.options[0].name) : "value"}</code>
      </p>
    </div>
  );
}

/** Several values on or off. Shows the change at once, before it's saved. */
function MultiSwitch({ field }: { field: LocalField }) {
  const [on, setOn] = useState(field.multi);
  useEffect(() => setOn(field.multi), [field.multi]);
  return (
    <input
      type="checkbox"
      checked={on}
      onChange={(e) => {
        setOn(e.target.checked);
        void setFieldMulti(field.id, e.target.checked);
      }}
    />
  );
}

const quoteName = (name: string) => (/\s/.test(name) ? `"${name}"` : name);

/** Rename, colour or delete one value. */
function OptionEditor({ field, optionId, onDone }: { field: LocalField; optionId: string; onDone: () => void }) {
  const option = field.options.find((o) => o.id === optionId);
  if (!option) return null;
  return (
    <div className="field-option-editor">
      <NameInput
        value={option.name}
        label="Value name"
        onDone={(name) => {
          if (name !== null) void renameOption(field.id, option.id, name);
          onDone();
        }}
      />
      <div className="field-inks" role="radiogroup" aria-label="Colour">
        {[null, ...FOLDER_INKS].map((ink) => (
          <button
            key={ink ?? "none"}
            role="radio"
            aria-checked={option.color === ink}
            aria-label={ink ?? "No colour"}
            title={ink ?? "No colour"}
            className={"ink-swatch" + (ink ? "" : " plain")}
            data-ink={ink ?? undefined}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => void setOptionColor(field.id, option.id, ink)}
          />
        ))}
      </div>
      <button
        className="menu-item danger"
        onMouseDown={(e) => e.preventDefault()}
        onClick={async () => {
          const undo = await deleteOption(field.id, option.id);
          remember(`Deleted ${option.name}`, undo);
          toast(`Deleted “${option.name}” from ${field.name}`, undo);
          onDone();
        }}
      >
        <I.Trash width={16} height={16} />
        <span className="menu-label">Delete Value</span>
      </button>
    </div>
  );
}

/** A name being edited: Return or leaving it saves, Escape cancels (null). */
function NameInput({ value, label, onDone }: { value: string; label: string; onDone: (name: string | null) => void }) {
  const [text, setText] = useState(value);
  const done = useRef(false);
  const finish = (name: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(name);
  };
  return (
    <input
      className="field-input"
      value={text}
      aria-label={label}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(text.trim() && text !== value ? text : null)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          finish(text.trim() && text !== value ? text : null);
        } else if (e.key === "Escape") {
          // Cancels the rename, not the whole picker.
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      }}
    />
  );
}

/** + Field: one of the fields the note doesn't have yet, or a new one. */
function AddField({ note, fields, onPick }: { note: LocalNote; fields: LocalField[]; onPick: (fieldId: string) => void }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const list: ({ kind: "field"; field: LocalField } | { kind: "create"; name: string })[] = fields
      .filter((f) => !note.fields?.[f.id] && f.name.toLowerCase().includes(q))
      .map((field) => ({ kind: "field", field }));
    if (q && !fields.some((f) => f.name.toLowerCase() === q)) list.push({ kind: "create", name: query.trim() });
    return list;
  }, [fields, note.fields, q, query]);

  const pick = async (row: (typeof rows)[number]) => {
    const field = row.kind === "field" ? row.field : await createField(row.name);
    remember(`Added ${field.name}`, await setNoteField(note.id, field.id, note.fields?.[field.id] ?? []));
    onPick(field.id);
  };
  const keys = useListKeys(rows.length, (i) => void pick(rows[i]));

  return (
    <div className="field-picker">
      <input
        className="field-input"
        value={query}
        placeholder={fields.length ? "Find or create a field" : "Name a field, e.g. Owner"}
        aria-label="Field name"
        role="combobox"
        aria-expanded
        aria-autocomplete="list"
        onChange={(e) => {
          setQuery(e.target.value);
          keys.setActive(0);
        }}
        onKeyDown={keys.onKeyDown}
        autoFocus
      />
      <div className="field-options" role="listbox" aria-label="Fields">
        {rows.map((row, i) => (
          <div
            key={row.kind === "field" ? row.field.id : "create"}
            role="option"
            aria-selected={false}
            className="menu-item"
            data-highlighted={keys.active === i || undefined}
            onPointerMove={() => keys.setActive(i)}
            onClick={() => void pick(row)}
          >
            {row.kind === "field" ? (
              <>
                <I.Field width={16} height={16} />
                <span className="menu-label">{row.field.name}</span>
                <span className="menu-meta">{row.field.options.length || ""}</span>
              </>
            ) : (
              <>
                <I.Plus width={16} height={16} />
                <span className="menu-label">New field “{row.name}”</span>
              </>
            )}
          </div>
        ))}
        {!rows.length && (
          <p className="field-hint">{fields.length ? "This note has every field. Type a name for a new one." : "Fields hold a value picked from a list, like an owner or a status."}</p>
        )}
      </div>
    </div>
  );
}
