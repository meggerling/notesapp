/**
 * One registry of everything you can do in ProperNotes (docs/ux-plan.md §5.1). Shortcuts, the ⌘K bar,
 * toolbar buttons, menus and their tooltips all read it, so a command has one name, one shortcut and
 * one behaviour wherever it's used.
 *
 * Keys use ProseMirror's notation: "Mod-Shift-t" is ⇧⌘T on a Mac and Ctrl+Shift+T elsewhere.
 */
import type { ComponentType, ReactNode, SVGProps } from "react";
import type { Editor } from "@tiptap/react";
import { createKeybindingsHandler } from "tinykeys";
import type { LocalFolder, LocalNote } from "../db";
import type { Scope } from "../Sidebar";
import { inBrowserTab, isMac } from "../platform";
import { settings } from "../settings";
import type { ViewPrefs } from "../viewPrefs";
import { paneOf, type Pane } from "../panes";
import type { TagInfo } from "../tags";

export type Group = "Note" | "Edit" | "Format" | "List" | "Table" | "Go" | "Folder" | "View" | "App";

/** What the ⌘K bar shows: everything, notes only (⌘P), or the choices of one command (M: Move to…). */
export type BarMode = "all" | "notes" | { command: string };

/** What App lets commands do to its state. */
export interface AppActions {
  newNote(): Promise<void>;
  /** Starts a note from this template, where a new note would go. */
  fromTemplate(templateId: string): void;
  /** Opens a note (and shows it, wherever it is). */
  open(id: string): void;
  goTo(scope: Scope): void;
  openSettings(): void;
  openSignIn(): void;
  /** Opens the ⌘K bar, or closes it if it's already open in that mode. */
  commandBar(mode?: BarMode): void;
  showShortcuts(): void;
  focusSearch(): void;
  toggleSidebar(): void;
  /** A phone's Select mode for the note list: starts it, or ends it. */
  selectNotes(): void;
  back(): void;
  forward(): void;
  /** Starts naming a new folder in the sidebar. */
  newFolder(): void;
  /** Starts renaming a folder (the open one by default) in place; in a tag's view, the tag. */
  renameFolder(id?: string): void;
  /** Saves what's in the search field as a Smart Folder (or, editing one, as its new search). */
  saveSearch(): void;
  /** Puts the open Smart Folder's search in the search field, to change it. */
  editSmartFolder(): void;
  /** Notes left this view (trashed, moved, deleted): if the open one went, show the next. */
  closeNote(ids?: string[]): void;
  /** Asks which folder to move these notes to: a sheet by touch, the ⌘K bar otherwise. */
  chooseFolder(ids: string[]): void;
  /** Shows a note's List Options as a sheet (phones have no room for the ••• menu's Lists submenu). */
  listOptions(id: string): void;
  history(id: string): void;
  /** Shows a folder's List Options (for the notes in it) as a sheet. */
  folderListOptions(id: string): void;
  setView(patch: Partial<ViewPrefs>): void;
  /** In the gallery, the open note goes back to the cards. False where that isn't how it's showing. */
  leaveGalleryNote(): boolean;
}

export interface CommandContext {
  /** The open note's editor, while it can be edited. */
  editor: Editor | null;
  /** The open note. */
  note: LocalNote | null;
  /** Every note (Trash too), for linking to one. Not templates. */
  notes: LocalNote[];
  /** The templates, by name. */
  templates: LocalNote[];
  /** What note commands act on: the selected notes when there are several, otherwise the open note. */
  targets: LocalNote[];
  /** The open folder, when a folder (not Everything, Flagged…) is showing. A Smart Folder has a `query`. */
  folder: LocalFolder | null;
  /** The sidebar's folders, Smart Folders among them (see `places` for where notes can go). */
  folders: LocalFolder[];
  scope: Scope;
  /** The tags in use, nested ones after their parents. */
  tags: TagInfo[];
  /** The open tag, when a tag's notes are showing. */
  tag: TagInfo | null;
  /** What's typed in the search field, trimmed. */
  query: string;
  /** The sidebar lists "From assistants" (signed in, or there are such notes). */
  showAssistants: boolean;
  signedIn: boolean;
  offline: boolean;
  /** How the note list is sorted and grouped in this view. */
  view: ViewPrefs;
  sidebarHidden: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  app: AppActions;
}

/** One concrete choice of a command that takes an argument, e.g. "Move to Recipes". */
export interface Variant {
  arg: unknown;
  title: string;
  icon?: ReactNode;
  keywords?: string;
}

export interface Command {
  id: string;
  title: string | ((ctx: CommandContext) => string);
  /** Its name where it's listed out of context (the shortcut list, the Mac menu bar), if the title changes. */
  name?: string;
  group: Group;
  /** Every binding; the first one this platform can use is the one shown. */
  keys?: string[];
  /** Bound in the editor's own keymap, so it sees the cursor and runs before TipTap's defaults. */
  editor?: boolean;
  /**
   * Its keys stay with the editor even where it doesn't apply. Outside a list ⌥⌘1–3 would otherwise
   * change the heading level (TipTap), and ⌘[ / ⌘] go back and forward (the browser).
   */
  keepKeys?: boolean;
  /** An app shortcut that also works while typing in a text field or note. */
  whileTyping?: boolean;
  /**
   * Keys without ⌘ or Ctrl, in tinykeys' notation ("n", "[Shift]+?" for Shift if the layout needs it, "g e" for G then E), optionally with
   * the argument to run with. They work only when you aren't typing, and can be turned off in Settings.
   */
  single?: (string | [keys: string, arg: unknown])[];
  /** Its single keys work only with focus in this pane (or nowhere): Delete in the note list trashes a note. */
  singleIn?: Pane;
  /** Its keys (with ⌘) work only with focus in this pane: ⌥⌘↑ moves a folder from the sidebar. */
  keysIn?: Pane;
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  /** Extra words the ⌘K bar matches. */
  keywords?: string;
  /** Listed in the ⌘K bar (default true). Editor commands show there only once you type. */
  palette?: boolean;
  /** A Note command that starts a note rather than acting on the open one: the ⌘K bar doesn't name that one. */
  startsNote?: boolean;
  when?: (ctx: CommandContext) => boolean;
  checked?: (ctx: CommandContext) => boolean;
  /** For commands that take an argument: the choices, e.g. one per folder. */
  variants?: (ctx: CommandContext) => Variant[];
  /** For commands with variants: the argument in effect now, ticked where all the choices are listed (the Mac menu bar). */
  current?: (ctx: CommandContext) => unknown;
  /** False means "not handled here": a key then falls through to its default. */
  run: (ctx: CommandContext, arg?: unknown) => boolean | void | Promise<unknown>;
}

// ---------- The registry --------------------------------------------------------

const registry = new Map<string, Command>();

/** Adds commands. Registering an id again replaces it, which is how a hot reload updates a command. */
export function register(commands: Command[]) {
  const ids = new Set<string>();
  for (const c of commands) {
    if (ids.has(c.id)) throw new Error(`Command ${c.id} is defined twice`);
    ids.add(c.id);
    registry.set(c.id, c);
  }
}

export const commands = () => [...registry.values()];

export function command(id: string): Command {
  const c = registry.get(id);
  if (!c) throw new Error(`No command ${id}`);
  return c;
}

// ---------- Context --------------------------------------------------------------

let appContext: Omit<CommandContext, "editor"> | null = null;
let activeEditor: Editor | null = null;

/** App calls this on every render, so commands see its current state. */
export function setAppContext(ctx: Omit<CommandContext, "editor">) {
  appContext = ctx;
}

/** The open note's editor registers itself while it's mounted and editable. */
export function setActiveEditor(editor: Editor | null) {
  activeEditor = editor;
}

export function currentContext(): CommandContext {
  if (!appContext) throw new Error("Commands used before the app rendered");
  return { ...appContext, editor: activeEditor && !activeEditor.isDestroyed && activeEditor.isEditable ? activeEditor : null };
}

export const titleOf = (c: Command, ctx: CommandContext) => (typeof c.title === "function" ? c.title(ctx) : c.title);
/** Its name out of context: "Move Note to Trash" rather than "Move 3 Notes to Trash". */
export const nameOf = (c: Command) => c.name ?? (typeof c.title === "string" ? c.title : c.id);
export const isEnabled = (c: Command, ctx: CommandContext) => !c.when || c.when(ctx);

/** Runs a command if it applies right now. Returns whether it ran. */
/** The last command run, and when (see runFromMenu). */
let lastRun = { id: "", at: 0 };

export function run(id: string, arg?: unknown, ctx = currentContext()): boolean {
  const c = command(id);
  if (!isEnabled(c, ctx)) return false;
  const result = c.run(ctx, arg);
  if (result instanceof Promise) result.catch((e) => console.error(`Command ${id} failed`, e));
  if (result === false) return false;
  lastRun = { id, at: performance.now() };
  return true;
}

// ---------- Keys --------------------------------------------------------------------

/**
 * Keys a browser tab keeps for itself (or that people expect it to: ⌘D bookmarks). In a tab, a
 * command uses its next binding instead, and isn't bound to these at all.
 */
const TAKEN_BY_BROWSER = new Set([
  "Mod-t",
  "Mod-Shift-t",
  "Mod-n",
  "Mod-Shift-n",
  "Mod-w",
  "Mod-Shift-w",
  "Mod-q",
  "Mod-l",
  "Mod-d",
  "Mod-,",
  // Next and previous tab, and the first, second… tab.
  "Mod-Alt-ArrowLeft",
  "Mod-Alt-ArrowRight",
  "Mod-1",
  "Mod-2",
]);
const usable = (k: string) => !inBrowserTab || !TAKEN_BY_BROWSER.has(k);

/** The binding to show for this command on this platform, e.g. "Mod-Shift-t". */
export function primaryKey(c: Command): string | undefined {
  return c.keys?.find(usable);
}

const GLYPHS: Record<string, [mac: string, other: string]> = {
  ArrowUp: ["↑", "↑"],
  ArrowDown: ["↓", "↓"],
  ArrowLeft: ["←", "←"],
  ArrowRight: ["→", "→"],
  Enter: ["↵", "Enter"],
  Escape: ["esc", "Esc"],
  Backspace: ["⌫", "Backspace"],
  Delete: ["⌦", "Delete"],
};

/** "Mod-Alt-Shift-t" → "⌥⇧⌘T" on a Mac, "Ctrl+Alt+Shift+T" elsewhere. */
export function formatKey(binding: string): string {
  const parts = binding.split(/-(?!$)/);
  const key = parts.pop()!;
  const mods = new Set(parts.map((m) => (m === "Mod" ? (isMac ? "Meta" : "Ctrl") : m === "Cmd" ? "Meta" : m === "Control" ? "Ctrl" : m)));
  const name = GLYPHS[key]?.[isMac ? 0 : 1] ?? (key.length === 1 ? key.toUpperCase() : key);
  if (isMac) return (mods.has("Ctrl") ? "⌃" : "") + (mods.has("Alt") ? "⌥" : "") + (mods.has("Shift") ? "⇧" : "") + (mods.has("Meta") ? "⌘" : "") + name;
  return [...["Ctrl", "Alt", "Shift", "Meta"].filter((m) => mods.has(m)).map((m) => (m === "Meta" ? "Win" : m)), name].join("+");
}

/** The shortcut to show for a command, e.g. "⇧⌘T"; undefined if it has none. */
export function keysOf(id: string): string | undefined {
  const k = primaryKey(command(id));
  return k && formatKey(k);
}

/** "[Shift]+?" → "?", "g e" → "G E", "Backspace" → "⌫". */
export function formatSingle(binding: string): string {
  return binding
    .split(" ")
    .map((press) => {
      const key = press.split("+").pop()!;
      return GLYPHS[key]?.[isMac ? 0 : 1] ?? (key.length === 1 ? key.toUpperCase() : key);
    })
    .join(" ");
}

/**
 * The note being typed in just went away (its owner stopped sharing it): the rest of the sentence must not
 * land on the list as single keys, where letters are commands (N makes a note, Delete trashes one).
 * Plain keys do nothing until there's been a pause in the typing.
 */
export function swallowTyping(pause = 1000) {
  const done = () => window.removeEventListener("keydown", swallow, true);
  let timer = setTimeout(done, pause);
  const swallow = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || inField(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    clearTimeout(timer);
    timer = setTimeout(done, pause);
  };
  window.addEventListener("keydown", swallow, true);
}

/** A command's single keys and the argument each runs with, e.g. [["g e", "all"]]. */
export const singleKeys = (c: Command): [string, unknown][] =>
  (c.single ?? []).map((k) => (typeof k === "string" ? [k, undefined] : k));

/** Keys named by what they are, not by the character they type, so ⌥ and Shift don't change them. */
const CODES: Record<string, string> = {
  "[": "BracketLeft",
  "]": "BracketRight",
  "/": "Slash",
  "\\": "Backslash",
  "'": "Quote",
  ";": "Semicolon",
  ",": "Comma",
  ".": "Period",
  "-": "Minus",
  "=": "Equal",
  "`": "Backquote",
};

/** "Mod-Alt-n" → tinykeys' "$mod+Alt+KeyN" (letters and digits by key position, so ⌥ doesn't change them). */
function toTinykeys(binding: string): string {
  const parts = binding.split(/-(?!$)/);
  const key = parts.pop()!;
  const mods = parts.map((m) => (m === "Mod" ? "$mod" : m === "Ctrl" ? "Control" : m === "Cmd" ? "Meta" : m));
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : (CODES[key] ?? key);
  return [...mods, code].join("+");
}

const FIELD = "[contenteditable],input,select,textarea";
const inField = (el: EventTarget | Element | null) => el instanceof Element && el.matches(FIELD);
/** Focus is in an open menu, dialog or the ⌘K bar, which have their own keys. */
const inOverlay = (el: EventTarget | Element | null) => el instanceof Element && !!el.closest('[role="menu"],[role="dialog"],[role="alertdialog"],[role="listbox"].cmd-list');

type Handler = (e: KeyboardEvent) => void;
/** Runs the first command bound to a key that applies right now. */
function handler(list: [Command, unknown][], single = false): Handler {
  return (e) => {
    if (e.defaultPrevented) return;
    for (const [c, arg] of list) {
      if (single && c.singleIn && e.target !== document.body && paneOf(e.target) !== c.singleIn) continue;
      if (!single && c.keysIn && paneOf(e.target) !== c.keysIn) continue;
      if (run(c.id, arg)) {
        e.preventDefault();
        return;
      }
    }
  };
}

/**
 * Binds every app (non-editor) command's keys on `window`. Keys the editor or a field has already
 * handled are left alone. Returns a function that removes the bindings.
 */
export function bindAppKeys(): () => void {
  const typing = new Map<string, [Command, unknown][]>();
  const other = new Map<string, [Command, unknown][]>();
  const single = new Map<string, [Command, unknown][]>();
  const add = (map: Map<string, [Command, unknown][]>, key: string, c: Command, arg?: unknown) => {
    map.set(key, [...(map.get(key) ?? []), [c, arg]]);
  };
  for (const c of commands()) {
    if (c.editor) continue;
    for (const k of (c.keys ?? []).filter(usable)) add(c.whileTyping ? typing : other, toTinykeys(k), c);
    for (const [k, arg] of singleKeys(c)) add(single, k, c, arg);
  }
  const bind = (map: Map<string, [Command, unknown][]>, isSingle = false) =>
    Object.fromEntries([...map].map(([k, list]) => [k, handler(list, isSingle)]));
  const onTyping = createKeybindingsHandler(bind(typing), { ignore: (e) => e.repeat || e.isComposing });
  const onOther = createKeybindingsHandler(bind(other), { ignore: (e) => e.repeat || e.isComposing || inField(e.target) });
  const onSingle = createKeybindingsHandler(bind(single, true), {
    ignore: (e) => e.repeat || e.isComposing || !settings.get().singleKeys || inField(e.target) || inOverlay(e.target),
  });
  const listener = (e: Event) => {
    onTyping(e);
    onOther(e);
    onSingle(e);
  };
  window.addEventListener("keydown", listener);
  return () => window.removeEventListener("keydown", listener);
}

/**
 * Runs a command chosen in the Mac app's menu bar. A menu shortcut should only reach us if the page
 * didn't handle the key itself, so apply the same rules a key in the page would: editing commands
 * need the cursor in the note, the others mustn't fire while you're typing in a field. And in case
 * the menu ever gets a key the page also handled, a command the page has just run isn't run again.
 */
export function runFromMenu(id: string, arg: unknown, byKey: boolean): boolean {
  const c = registry.get(id);
  if (!c) return false;
  if (byKey) {
    const el = document.activeElement;
    if (c.editor ? !el?.closest(".ProseMirror") : !c.whileTyping && inField(el)) return false;
    if (lastRun.id === id && performance.now() - lastRun.at < 300) return false;
  }
  return run(id, arg);
}

/** Keys bound to more than one command where that can't be right (dev check; see the e2e test). */
export function keyConflicts(): string[] {
  const seen = new Map<string, Command[]>();
  for (const c of commands()) {
    const layer = c.editor ? "editor" : "app";
    for (const k of c.keys ?? []) seen.set(`${layer} ${k}`, [...(seen.get(`${layer} ${k}`) ?? []), c]);
    for (const [k] of singleKeys(c)) seen.set(`single ${k}`, [...(seen.get(`single ${k}`) ?? []), c]);
  }
  // A key can be shared by commands that each say when they apply (e.g. ⌘⌫: Move to Trash, or Delete
  // Forever in the Trash); otherwise the first one would always win.
  return [...seen]
    .filter(([, cs]) => cs.length > 1 && cs.some((c) => !c.when))
    .map(([k, cs]) => `${k}: ${cs.map((c) => c.id).join(", ")}`);
}

/** The editor's keymap, for TipTap's addKeyboardShortcuts: every binding of every editor command. */
export function editorKeymap(): Record<string, () => boolean> {
  const map: Record<string, () => boolean> = {};
  for (const c of commands()) {
    if (!c.editor || !c.keys) continue;
    for (const k of c.keys) map[k] = () => run(c.id) || !!c.keepKeys;
  }
  return map;
}

/** Folders notes can be in: not Smart Folders, which are saved searches. */
export const places = (folders: LocalFolder[]) => folders.filter((f) => !f.query);
