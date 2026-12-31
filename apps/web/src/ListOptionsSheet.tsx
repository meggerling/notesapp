/**
 * List Options as a sheet (docs/settings-plan.md §5.2), for a note or a folder: how their lists keep
 * order, and their flags (how many, each one's colour and name).
 *
 * A note's: on a phone, where the ••• menu has no room for its Lists submenu, from ⌘K ▸ List Options…,
 * and from Lists ▸ Customize Flags… anywhere. It changes this note only.
 * A folder's: from the folder's menu. Its notes follow it unless they've chosen for themselves.
 * Settings ▸ Lists holds your defaults, for the rest.
 */
import { useSyncExternalStore } from "react";
import { LIST_ORDERS, LIST_ORDER_NAMES, cleanListRules, flagColours, noteListRules, noteTitle, type NoteListRules } from "@quill/shared";
import type { LocalFolder, LocalNote } from "./db";
import { currentContext, keysOf, run } from "./commands";
import { setListRules } from "./commands/app";
import { setFolderLists } from "./actions";
import { flagList, folderListsOf, settings } from "./settings";
import { Sheet, SheetHeader, toast } from "./ui";
import { FlagCountPicker, FlagDots, FlagEditor } from "./FlagOptions";
import * as I from "./icons";

export type ListOptionsTarget = { kind: "note"; note: LocalNote; folder: LocalFolder | null } | { kind: "folder"; folder: LocalFolder };

export function ListOptionsSheet({ target, onClose }: { target: ListOptionsTarget; onClose: () => void }) {
  const { listDefaults } = useSyncExternalStore(settings.subscribe, settings.get);
  const isNote = target.kind === "note";
  const own: NoteListRules | null = (isNote ? target.note.lists : target.folder.lists) ?? null;
  // What this level follows where it hasn't chosen: for a note, its folder's options over your defaults.
  const folderOwn = isNote ? folderListsOf(target.note.folderId) : null;
  const outer = noteListRules(listDefaults, folderOwn);
  const outerName = folderOwn && target.folder ? `“${target.folder.name}”` : "your defaults";
  const rules = noteListRules(outer, own);

  const set = async (patch: Partial<NoteListRules> | null) => {
    if (isNote) return setListRules({ ...currentContext(), targets: [target.note] }, patch);
    const f = target.folder;
    const lists = patch ? cleanListRules({ ...f.lists, ...patch }) : null;
    const undo = await setFolderLists(f.id, lists);
    toast(lists ? `List options for notes in “${f.name}” saved` : `Notes in “${f.name}” follow your defaults`, undo);
  };
  // A note's switches go through its commands (same toasts and Undo as its ••• menu).
  const go = (id: string, arg: unknown, patch: Partial<NoteListRules>) =>
    isNote ? run(id, arg, { ...currentContext(), targets: [target.note] }) : void set(patch);
  const last = flagColours(rules.flagCount).at(-1);

  return (
    <Sheet label="List Options" onClose={onClose}>
      <SheetHeader title="List Options" />
      <p className="sheet-sub muted">
        {isNote ? `“${noteTitle(target.note.body) || "Untitled"}”` : `Folder “${target.folder.name}” · for the notes in it`} ·{" "}
        {own ? (isNote ? "this note's own settings" : "its own settings") : `using ${outerName}`}
      </p>
      <section className="sheet-section">
        <label className="switch-row">
          <span>
            Flagged Items on Top
            <small>Most urgent flag first, above the rest of each list.</small>
          </span>
          <input
            type="checkbox"
            checked={rules.flagsFirst}
            onChange={() => go("note.flagsFirst", undefined, { flagsFirst: !rules.flagsFirst })}
            data-command={isNote ? "note.flagsFirst" : undefined}
          />
        </label>
        <label className="switch-row">
          <span>
            Checked Items at Bottom
            <small>When you check off an item, it moves below the items still to do.</small>
          </span>
          <input
            type="checkbox"
            checked={rules.checkedLast}
            onChange={() => go("note.checkedLast", undefined, { checkedLast: !rules.checkedLast })}
            data-command={isNote ? "note.checkedLast" : undefined}
          />
        </label>
      </section>
      <section className="sheet-section">
        <h3>Flags</h3>
        <FlagCountPicker value={rules.flagCount} onChange={(n) => go("note.flagCount", n, { flagCount: n })} />
        <FlagEditor outer={outer} own={own?.flags} count={rules.flagCount} outerName={outerName} onChange={(flags) => void set({ flags: flags ?? undefined })} />
        <p className="muted flag-count-hint">
          <FlagDots rules={rules} /> {flagList(rules)}.
          <span className="hide-touch">
            {" "}
            {keysOf("list.flag.red")} to {keysOf(`list.flag.${last}`)} flag an item.
          </span>
        </p>
      </section>
      <section className="sheet-section">
        <h3>Keep Lists Sorted</h3>
        <div className="choice-list" role="radiogroup" aria-label="Keep lists sorted">
          {LIST_ORDERS.map((o) => (
            <button
              key={o}
              className="choice-row"
              role="radio"
              aria-checked={rules.order === o}
              aria-current={rules.order === o || undefined}
              data-command={isNote ? "note.listOrder" : undefined}
              onClick={() => go("note.listOrder", o, { order: o })}
            >
              <span className="choice-name">{LIST_ORDER_NAMES[o]}</span>
              {rules.order === o && <I.Check width={18} height={18} className="choice-check" />}
            </button>
          ))}
        </div>
      </section>
      {own && (
        <button
          className="text-btn"
          data-command={isNote ? "note.listDefaults" : undefined}
          onClick={() => (isNote ? run("note.listDefaults", undefined, { ...currentContext(), targets: [target.note] }) : void set(null))}
        >
          {isNote && folderOwn ? "Use the Folder's Options" : "Use My Defaults"}
        </button>
      )}
    </Sheet>
  );
}
