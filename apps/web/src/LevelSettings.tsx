/**
 * The settings a note takes from three levels (docs/ux-update-plan.md §2): your defaults (Settings ▸
 * Lists & Notes), its folder (the folder's menu ▸ Folder Settings…) and the note itself (its menu ▸
 * Note Settings…). One list of options draws all three, in the same order, so there is one layout to
 * learn. A folder or a note keeps only what it changed: each of its rows says where its value comes
 * from, a changed one is marked and has a way back, and changing a control is how you change it here.
 */
import { useSyncExternalStore, type ReactNode } from "react";
import {
  BUILT_IN_LIST_RULES,
  LIST_ORDERS,
  LIST_ORDER_NAMES,
  cleanListRules,
  isListOrder,
  noteListRules,
  noteTitle,
  type ListRules,
  type NoteListRules,
} from "@quill/shared";
import { useLiveQuery } from "dexie-react-hooks";
import { db, type LocalFolder, type LocalNote } from "./db";
import { templateName } from "./templates";
import { currentContext, keysOf } from "./commands";
import { setListRules } from "./commands/app";
import { setFolderLists } from "./actions";
import { flagColours } from "@quill/shared";
import { flagList, folderListsOf, settings } from "./settings";
import { Sheet, SheetHeader, toast } from "./ui";
import { FlagCountPicker, FlagDots, FlagEditor } from "./FlagOptions";

export type Level = { kind: "defaults" } | { kind: "folder"; folder: LocalFolder } | { kind: "note"; note: LocalNote; folder: LocalFolder | null };
/** A folder or a note: what the Folder Settings and Note Settings sheets show. */
export type LevelTarget = Exclude<Level, { kind: "defaults" }>;

type Key = keyof ListRules;
/** A change to a level: values to set, and `undefined` for the ones to take off it. */
type Patch = { [K in Key]?: ListRules[K] | undefined };

/** What a folder or note has changed, in a few words: "sorted A → Z, full width". */
export function describeOwn(own: NoteListRules): string {
  const parts: string[] = [];
  if (own.flagsFirst !== undefined) parts.push(own.flagsFirst ? "flagged on top" : "flagged stay put");
  if (own.checkedLast !== undefined) parts.push(own.checkedLast ? "checked at bottom" : "checked stay put");
  if (own.order !== undefined) parts.push(own.order === "manual" ? "in your order" : `sorted ${LIST_ORDER_NAMES[own.order]}`);
  if (own.flagCount !== undefined || own.flags) parts.push("its own flags");
  if (own.fullWidth !== undefined) parts.push(own.fullWidth ? "full width" : "reading column");
  if (own.assistants !== undefined) parts.push(own.assistants ? "visible to assistants" : "hidden from assistants");
  if (own.template !== undefined) parts.push(own.template ? "new notes from a template" : "new notes start blank");
  return parts.join(", ");
}

function Row(props: {
  id: string;
  label: string;
  /** Your defaults: what the option does. */
  help: string;
  /** A folder or note: where the value comes from, when it isn't set here. Absent at your defaults. */
  source?: string;
  changed: boolean;
  /** "Use folder setting": takes the value off this level. */
  back?: string;
  onReset?: () => void;
  children: ReactNode;
}) {
  const leveled = props.source !== undefined;
  return (
    <div className={"opt-row" + (props.changed ? " changed" : "")} data-setting={props.id}>
      {leveled && <i className="opt-dot" aria-hidden="true" />}
      <span className="opt-text">
        <span className="opt-label">
          {props.label}
          {props.changed && <span className="sr-only"> (changed here)</span>}
        </span>
        {!leveled ? (
          <small>{props.help}</small>
        ) : props.changed ? (
          <button type="button" className="opt-back" onClick={props.onReset}>
            {props.back}
          </button>
        ) : (
          <small>{props.source}</small>
        )}
      </span>
      {props.children}
    </div>
  );
}

function Switch(props: { label: string; checked: boolean; onChange: (on: boolean) => void; command?: string }) {
  return (
    <span className="switch-row opt-switch">
      <input type="checkbox" role="switch" aria-label={props.label} checked={props.checked} onChange={(e) => props.onChange(e.target.checked)} data-command={props.command} />
    </span>
  );
}

/** The options, for one level. */
export function LevelOptions({ level }: { level: Level }) {
  const { listDefaults } = useSyncExternalStore(settings.subscribe, settings.get);
  const isNote = level.kind === "note";
  const own: NoteListRules | null = level.kind === "defaults" ? null : ((isNote ? level.note.lists : level.folder.lists) ?? null);
  // What this level follows where it hasn't chosen: for a note, its folder's settings over your defaults.
  const folderOwn = isNote ? folderListsOf(level.note.folderId) : null;
  const outer = level.kind === "defaults" ? BUILT_IN_LIST_RULES : noteListRules(listDefaults, folderOwn);
  const rules = level.kind === "defaults" ? listDefaults : noteListRules(outer, own);
  const folderName = isNote && level.folder ? `“${level.folder.name}”` : "";

  const fromFolder = (...keys: Key[]) => !!folderOwn && keys.some((k) => folderOwn[k] !== undefined);
  const row = (id: string, label: string, help: string, ...keys: Key[]) => ({
    id,
    label,
    help,
    changed: !!own && keys.some((k) => own[k] !== undefined),
    ...(level.kind === "defaults"
      ? {}
      : {
          source: fromFolder(...keys) ? `From folder ${folderName}` : "Your default",
          back: fromFolder(...keys) ? "Use folder setting" : "Use your default",
          onReset: () => void set(Object.fromEntries(keys.map((k) => [k, undefined]))),
        }),
  });

  const set = async (patch: Patch) => {
    if (level.kind === "defaults") return settings.set({ listDefaults: { ...listDefaults, ...(patch as Partial<ListRules>) } });
    if (level.kind === "note") return setListRules({ ...currentContext(), targets: [level.note] }, patch as Partial<ListRules>);
    const f = level.folder;
    const lists = cleanListRules({ ...f.lists, ...patch });
    const undo = await setFolderLists(f.id, lists);
    toast(lists ? `Settings for notes in “${f.name}” saved` : `Notes in “${f.name}” follow your defaults`, undo);
  };
  const cmd = (id: string) => (isNote ? id : undefined);
  const last = flagColours(rules.flagCount).at(-1);
  const templates = useLiveQuery(() => db.notes.filter((n) => !!n.template && !n.deleted && n.trashedAt === null).toArray(), [], [] as LocalNote[]);
  // A template that's gone since: new notes start blank, as they do when it's used.
  const template = templates.some((t) => t.id === rules.template) ? rules.template! : "";

  return (
    <div className={"opt-list" + (level.kind === "defaults" ? "" : " leveled")}>
      <Row {...row("flagsFirst", "Flagged Items on Top", "Most urgent flag first, above the rest of each list.", "flagsFirst")}>
        <Switch label="Flagged Items on Top" checked={rules.flagsFirst} onChange={(on) => void set({ flagsFirst: on })} command={cmd("note.flagsFirst")} />
      </Row>
      <Row {...row("checkedLast", "Checked Items at Bottom", "When you check off an item, it moves below the items still to do.", "checkedLast")}>
        <Switch label="Checked Items at Bottom" checked={rules.checkedLast} onChange={(on) => void set({ checkedLast: on })} command={cmd("note.checkedLast")} />
      </Row>
      <Row {...row("order", "Keep Lists Sorted", "The order within those groups. Manually: items stay where you put them.", "order")}>
        <select
          className="keys-select"
          aria-label="Keep lists sorted"
          value={rules.order}
          data-command={cmd("note.listOrder")}
          onChange={(e) => isListOrder(e.target.value) && void set({ order: e.target.value })}
        >
          {LIST_ORDERS.map((o) => (
            <option key={o} value={o}>
              {LIST_ORDER_NAMES[o]}
            </option>
          ))}
        </select>
      </Row>
      <Row {...row("flags", "Flags", "How many to offer, most urgent first, and each one's colour and name.", "flagCount", "flags")}>
        <FlagCountPicker value={rules.flagCount} onChange={(n) => void set({ flagCount: n })} command={cmd("note.flagCount")} />
      </Row>
      <div className="opt-flags">
        <FlagEditor
          outer={outer}
          own={level.kind === "defaults" ? listDefaults.flags : own?.flags}
          count={rules.flagCount}
          outerName={level.kind === "defaults" ? "the built-in one" : fromFolder("flags") ? "the folder's" : "your default"}
          onChange={(flags) => void set({ flags: flags ?? (level.kind === "defaults" ? {} : undefined) })}
        />
        <p className="muted flag-count-hint">
          <FlagDots rules={rules} /> {flagList(rules)}.
          <span className="hide-touch">
            {" "}
            {keysOf("list.flag.red")} to {keysOf(`list.flag.${last}`)} flag an item.
          </span>
        </p>
      </div>
      <Row {...row("fullWidth", "Full Width", "A note's text uses the whole width of its pane, for wide tables and long lines.", "fullWidth")}>
        <Switch label="Full Width" checked={rules.fullWidth} onChange={(on) => void set({ fullWidth: on })} command={cmd("note.fullWidth")} />
      </Row>
      {!isNote && (
        <Row {...row("template", "New Notes Start From", "A new note begins as a copy of this template. Make templates in Templates, in the sidebar.", "template")}>
          <select className="keys-select opt-template" aria-label="New notes start from" value={template} onChange={(e) => void set({ template: e.target.value || null })}>
            <option value="">Blank Note</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>
                {templateName(t)}
              </option>
            ))}
          </select>
        </Row>
      )}
      <Row
        {...row(
          "assistants",
          "Visible to Claude & ChatGPT",
          "Assistants you've connected can find, read and change your notes. Off: to them, the notes aren't there.",
          "assistants",
        )}
      >
        <Switch label="Visible to Claude & ChatGPT" checked={rules.assistants} onChange={(on) => void set({ assistants: on })} command={cmd("note.assistants")} />
      </Row>
    </div>
  );
}

/** Folder Settings and Note Settings: the options for one folder's notes, or one note. */
export function LevelSettingsSheet({ target, onClose }: { target: LevelTarget; onClose: () => void }) {
  const isNote = target.kind === "note";
  const own = (isNote ? target.note.lists : target.folder.lists) ?? null;
  const title = isNote ? "Note Settings" : "Folder Settings";
  const inFolder = isNote && !!folderListsOf(target.note.folderId);
  const reset = async () => {
    if (isNote) return setListRules({ ...currentContext(), targets: [target.note] }, null);
    const undo = await setFolderLists(target.folder.id, null);
    toast(`Notes in “${target.folder.name}” follow your defaults`, undo);
  };
  return (
    <Sheet label={title} onClose={onClose} className="level-sheet" stops="medium">
      <SheetHeader title={title} />
      <p className="sheet-sub muted">
        {isNote
          ? `“${noteTitle(target.note.body) || "Untitled"}”${target.folder ? ` · in ${target.folder.name}` : ""}`
          : `“${target.folder.name}” · for the notes in it, unless a note chooses for itself`}
      </p>
      <LevelOptions level={target} />
      <footer className="opt-foot">
        <span className="muted">
          {own ? (
            <>
              <i className="opt-dot on" aria-hidden="true" /> Changed for this {isNote ? "note" : "folder"}
            </>
          ) : isNote ? (
            inFolder ? "Following its folder and your defaults" : "Following your defaults"
          ) : (
            "Following your defaults"
          )}
        </span>
        {own && (
          <button className="text-btn" data-command={isNote ? "note.listDefaults" : undefined} onClick={() => void reset()}>
            Reset All
          </button>
        )}
      </footer>
    </Sheet>
  );
}
