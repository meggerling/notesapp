/**
 * The Mac app's menu bar, generated from the command registry (docs/ux-plan.md §7.1): the same names
 * and shortcuts as the ⌘K bar and the shortcut list, enabled as they are right now. The Electron
 * shell (desktop/preload.cjs) builds the native menus from this and sends back what's chosen.
 */
import { FOLDER_ICONS, FOLDER_INKS, PRIORITIES, flagColours, folderInk, type Priority } from "@quill/shared";
import {
  ICON_NAMES,
  INK_NAMES,
  command,
  currentContext,
  isEnabled,
  nameOf,
  primaryKey,
  run,
  runFromMenu,
  titleOf,
  type Command,
  type CommandContext,
} from "./commands";
import { listRulesOf } from "./settings";

export type MenuEntry =
  | { id: string; arg?: unknown; label: string; accelerator?: string; enabled: boolean; checked?: boolean }
  | { separator: true }
  | { label: string; submenu: MenuEntry[]; enabled: boolean };
export interface MenuModel {
  /** Extra items for the app menu (ProperNotes ▸), after About. */
  app: MenuEntry[];
  menus: { label: string; items: MenuEntry[] }[];
}

interface DesktopBridge {
  /** The window has no title bar (Mac): the page makes room for its buttons (styles.css). */
  titleBar?: "inset";
  setMenu(model: MenuModel): void;
  onCommand(cb: (msg: { id: string; arg?: unknown; byKey: boolean }) => void): () => void;
  /** Shows a native context menu at the pointer; resolves with what was chosen, once it closes. (Mac apps from Phase 6 on.) */
  popup?(entries: MenuEntry[]): Promise<{ id: string; arg?: unknown } | null>;
  /** Opens a note in a window of its own; the Settings window; this window over other apps' windows. */
  openNote?(id: string): void;
  openSettings?(): void;
  keepOnTop?: { get(): Promise<boolean>; set(on: boolean): Promise<boolean> };
  /** The Quick Note shortcut, for Settings (Mac apps from Phase 7d on). */
  quickNote?: {
    get(): Promise<QuickNoteKeys>;
    set(keys: string | null): Promise<QuickNoteKeys>;
    /** Hides the Quick Note window, keeping it for next time. */
    hide?(): void;
  };
}
/** The Quick Note shortcut as an Electron accelerator (null: off), whether it works, and the ones offered. */
export interface QuickNoteKeys {
  keys: string | null;
  active: boolean;
  choices: string[];
}
declare global {
  interface Window {
    quillDesktop?: DesktopBridge;
  }
}

/** Which commands go in which menu, in order. "-" is a separator; "List Item" groups the item commands. */
const LAYOUT: { label: string; items: (string | "-" | { submenu: string; items: string[] })[] }[] = [
  { label: "File", items: ["note.new", "note.fromTemplate", "folder.new", "-", "app.goToNote", "app.search", "app.commands"] },
  {
    label: "Format",
    items: [
      "format.title",
      "format.heading",
      "format.subheading",
      "format.body",
      "format.mono",
      "block.turnInto",
      "-",
      "format.bold",
      "format.italic",
      "format.underline",
      "format.strike",
      "format.highlight",
      "format.code",
      "format.quote",
      "-",
      "format.link",
      "insert.noteLink",
      "insert.divider",
      "insert.date",
      {
        submenu: "Table",
        items: [
          "table.insert",
          "-",
          "table.rowAbove",
          "table.rowBelow",
          "table.columnLeft",
          "table.columnRight",
          "-",
          "table.headerRow",
          "table.headerColumn",
          "-",
          "table.deleteRow",
          "table.deleteColumn",
          "table.delete",
        ],
      },
      "-",
      { submenu: "Folding", items: ["section.collapse", "section.expand", "-", "section.collapseAll", "section.expandAll", "-", "list.collapseAll", "list.expandAll"] },
      "-",
      "list.bullets",
      "list.numbered",
      "list.checklist",
      "list.turnInto",
      "-",
      "list.check",
      "-",
      "list.indent",
      "list.outdent",
      {
        submenu: "List Item",
        items: [
          ...PRIORITIES.map((p) => `list.flag.${p}`),
          "list.flag.clear",
          "-",
          "list.move.up",
          "list.move.down",
          "list.move.top",
          "list.move.bottom",
          "list.pickUp",
          "-",
          "list.delete",
        ],
      },
      { submenu: "Checklist", items: ["list.checkAll", "list.uncheckAll", "list.foldCompleted", "-", "list.deleteChecked"] },
    ],
  },
  {
    label: "Note",
    items: [
      "note.pin",
      "note.moveTo",
      "note.tag",
      "note.duplicate",
      "-",
      { submenu: "Lists", items: ["note.flagsFirst", "note.checkedLast", "-", "note.flagCount", "note.listOrder", "-", "note.listOptions", "note.listDefaults"] },
      "note.fullWidth",
      "note.assistants",
      "-",
      "note.info",
      "note.openWindow",
      "note.history",
      "note.copyLink",
      "note.copyMarkdown",
      "-",
      "note.trash",
      "note.restore",
      "note.deleteForever",
      "-",
      "trash.empty",
    ],
  },
  { label: "View", items: ["view.list", "view.gallery", "-", "view.sidebar", "view.focus", "view.keepOnTop", "-", "view.sort", "view.groupByDate", "view.compact", "view.pinned"] },
  { label: "Go", items: ["nav.back", "nav.forward", "-", "go.scope"] },
  { label: "Help", items: ["app.shortcuts"] },
];

/** "Mod-Shift-t" → Electron's "CmdOrCtrl+Shift+T". */
function accelerator(binding: string): string {
  const parts = binding.split(/-(?!$)/);
  const key = parts.pop()!;
  const KEYS: Record<string, string> = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", Enter: "Return", Escape: "Esc" };
  const mods = parts.map((m) => (m === "Mod" ? "CmdOrCtrl" : m === "Meta" ? "Cmd" : m));
  return [...mods, KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key)].join("+");
}

function entry(c: Command, ctx: CommandContext): MenuEntry {
  // Editing commands depend on where the cursor is, which changes without the app re-rendering:
  // they're enabled while a note is open for editing, and do nothing where they don't apply.
  const enabled = c.editor ? !!ctx.editor : isEnabled(c, ctx);
  if (c.variants) {
    // All the choices, the current one ticked, rather than the ⌘K bar's "everything but this one".
    const current = c.current
      ? c.current(ctx)
      : c.id === "go.scope"
        ? ctx.scope
        : c.id === "view.sort"
          ? ctx.view.sort
          : c.id === "note.moveTo" && ctx.targets.length === 1
            ? ctx.targets[0].folderId
            : undefined;
    // (Each command leaves out the current choice; with nothing current, they list them all.)
    const all = c.variants({ ...ctx, scope: "", targets: [], view: { ...ctx.view, sort: "" as never } });
    const label = nameOf(c).replace(/^Go to…$/, "Go to").replace(/…$/, "");
    return {
      label,
      enabled,
      submenu: all.map((v) => ({
        id: c.id,
        arg: v.arg,
        label: v.title.replace(/^(Go to|Move Note to|Move \d+ Notes to|Sort by|Tag Note|Tag \d+ Notes|Keep Lists Sorted:|Number of Flags:) /, ""),
        enabled,
        ...(current !== undefined ? { checked: v.arg === current } : {}),
      })),
    };
  }
  const key = primaryKey(c);
  return {
    id: c.id,
    // A ticked item keeps its name ("Group by Date ✓", not "Don't Group by Date ✓").
    // Flags go by the open note's names for them.
    label: c.id.startsWith("list.flag.") || !(c.editor || c.checked) ? titleOf(c, ctx) : nameOf(c),
    accelerator: key && accelerator(key),
    enabled,
    ...(c.checked && !c.editor ? { checked: c.checked(ctx) } : {}),
  };
}

/** A flag colour the open note doesn't offer (Flag Colours): left out of the menu bar. */
function unoffered(id: string, ctx: CommandContext): boolean {
  const m = /^list\.flag\.(\w+)$/.exec(id);
  return !!m && m[1] !== "clear" && !flagColours(listRulesOf(ctx.note).flagCount).includes(m[1] as Priority);
}

function build(ctx: CommandContext): MenuModel {
  const items = (ids: (string | "-" | { submenu: string; items: string[] })[]): MenuEntry[] =>
    ids.filter((id) => typeof id !== "string" || !unoffered(id, ctx)).map((id) =>
      id === "-"
        ? { separator: true }
        : typeof id === "object"
          ? submenu(id.submenu, items(id.items))
          : entry(command(id), ctx),
    );
  // Open when anything in it can be done (Find ▸ Search All Notes works with no note open).
  const submenu = (label: string, sub: MenuEntry[]): MenuEntry => ({ label, submenu: sub, enabled: sub.some((e) => "enabled" in e && e.enabled) });
  return {
    app: [entry(command("app.settings"), ctx)],
    menus: [
      {
        label: "Edit",
        items: [
          { id: "undo", label: "Undo", accelerator: "CmdOrCtrl+Z", enabled: true },
          { id: "redo", label: "Redo", accelerator: "Shift+CmdOrCtrl+Z", enabled: true },
          { separator: true },
          ...items([{ submenu: "Find", items: ["find.show", "find.replace", "find.next", "find.previous", "-", "app.search"] }, "block.duplicate", "block.delete"]),
        ],
      },
      ...LAYOUT.map((m) => ({ label: m.label, items: items(m.items) })),
    ],
  };
}

const sep: MenuEntry = { separator: true };

/**
 * Shows a native right-click menu (Mac app) and runs what's chosen from it, while what the menu was
 * for is still the target (the caller clears that once this settles).
 */
export async function popupMenu(entries: MenuEntry[]): Promise<void> {
  const picked = await window.quillDesktop?.popup?.(entries);
  if (picked) runFromMenu(picked.id, picked.arg, false);
}

/** A note's right-click menu (the same as its ••• menu: menus.tsx NoteMenuItems), for the Mac app. */
export function noteMenuEntries(ctx = currentContext()): MenuEntry[] {
  const e = (id: string) => entry(command(id), ctx);
  if (ctx.targets.length && ctx.targets.every((n) => n.trashedAt !== null)) {
    return [e("note.restore"), e("note.copyMarkdown"), sep, e("note.deleteForever")];
  }
  if (ctx.targets.length === 1 && ctx.targets[0].template) {
    return [e("template.use"), sep, e("note.pin"), e("note.duplicate"), sep, e("note.copyMarkdown"), sep, e("note.trash")];
  }
  return [
    e("note.pin"),
    e("note.moveTo"),
    ...(ctx.tags.some((t) => !t.implied) ? [e("note.tag")] : []),
    e("note.duplicate"),
    e("note.saveAsTemplate"),
    ...(ctx.targets.length === 1
      ? [sep, { label: "Lists", enabled: true, submenu: [e("note.flagsFirst"), e("note.checkedLast"), sep, e("note.flagCount"), e("note.listOrder"), sep, e("note.listOptions"), e("note.listDefaults")] }, e("note.fullWidth"), e("note.assistants")]
      : []),
    sep,
    ...(ctx.signedIn ? [e("note.history"), e("note.copyLink")] : []),
    e("note.copyMarkdown"),
    sep,
    e("note.trash"),
  ];
}

/** A folder's right-click menu (menus.tsx FolderMenuItems), for the Mac app: its ink and icon as submenus. */
export function folderMenuEntries(ctx = currentContext()): MenuEntry[] {
  const e = (id: string, label?: string) => ({ ...entry(command(id), ctx), ...(label ? { label } : {}) }) as MenuEntry;
  // A tag in the sidebar.
  if (ctx.tag) return [e("note.new"), e("tag.rename", "Rename Tag"), sep, e("tag.delete", "Delete Tag")];
  const folder = ctx.folder;
  if (!folder) return [];
  const kind = folder.query ? "Smart Folder" : "Folder";
  const ink = folderInk(folder);
  return [
    e("note.new"),
    ...(folder.query ? [e("smart.edit")] : []),
    e("folder.rename", `Rename ${kind}`),
    ...(folder.query ? [] : [e("folder.listOptions", "Folder Settings…")]),
    {
      label: "Ink",
      enabled: true,
      submenu: FOLDER_INKS.map((i) => ({ id: "folder.ink", arg: i, label: INK_NAMES[i], enabled: true, checked: i === ink })),
    },
    // A Smart Folder has its own symbol.
    ...(folder.query
      ? []
      : [
          {
            label: "Icon",
            enabled: true,
            submenu: [
              { id: "folder.icon", arg: "none", label: "Dot", enabled: true, checked: !folder.icon },
              sep,
              ...FOLDER_ICONS.map((i) => ({ id: "folder.icon", arg: i, label: ICON_NAMES[i], enabled: true, checked: i === folder.icon })),
            ],
          },
        ]),
    sep,
    e("folder.moveUp"),
    e("folder.moveDown"),
    sep,
    e("folder.delete", `Delete ${kind}`),
  ];
}

/**
 * Edit ▸ Undo and Redo: typing in the note, what's typed in a field, or else the last thing done
 * (Move to Trash, Move to…), which the built-in Undo item knows nothing about.
 */
function undoOrRedo(redo: boolean) {
  const el = document.activeElement;
  if (el?.closest(".ProseMirror")) return run(redo ? "text.redo" : "text.undo");
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return document.execCommand(redo ? "redo" : "undo");
  return redo ? run("text.redo") : run("edit.undo") || run("text.undo");
}

let last = "";
let listening = false;

/** Sends the menu bar to the Mac app if it changed (called after each render of the app). */
export function syncDesktopMenu() {
  const bridge = window.quillDesktop;
  if (!bridge) return;
  if (!listening) {
    listening = true;
    bridge.onCommand(({ id, arg, byKey }) => (id === "undo" || id === "redo" ? undoOrRedo(id === "redo") : runFromMenu(id, arg, byKey)));
  }
  const model = build(currentContext());
  const json = JSON.stringify(model);
  if (json === last) return;
  last = json;
  bridge.setMenu(model);
}
