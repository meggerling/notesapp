/**
 * One registry of everything you can do in Quill (docs/ux-plan.md §5.1). Shortcuts, the ⌘K bar,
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

export type Group = "Note" | "Edit" | "Format" | "List" | "Go" | "Folder" | "App";

/** What App lets commands do to its state. */
export interface AppActions {
  newNote(): Promise<void>;
  goTo(scope: Scope): void;
  openSettings(): void;
  openSignIn(): void;
  toggleCommandBar(): void;
  /** Starts naming a new folder in the sidebar. */
  newFolder(): void;
  /** Starts renaming the open folder in place. */
  renameFolder(): void;
  /** The open note was trashed or deleted: show something else. */
  closeNote(): void;
}

export interface CommandContext {
  /** The open note's editor, while it can be edited. */
  editor: Editor | null;
  /** The open note. */
  note: LocalNote | null;
  /** The open folder, when a folder (not Everything, Flagged…) is showing. */
  folder: LocalFolder | null;
  folders: LocalFolder[];
  scope: Scope;
  /** The sidebar lists "From assistants" (signed in, or there are such notes). */
  showAssistants: boolean;
  signedIn: boolean;
  offline: boolean;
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
  icon?: ComponentType<SVGProps<SVGSVGElement>>;
  /** Extra words the ⌘K bar matches. */
  keywords?: string;
  /** Listed in the ⌘K bar (default true). Editor commands show there only once you type. */
  palette?: boolean;
  when?: (ctx: CommandContext) => boolean;
  checked?: (ctx: CommandContext) => boolean;
  /** For commands that take an argument: the choices, e.g. one per folder. */
  variants?: (ctx: CommandContext) => Variant[];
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
export const isEnabled = (c: Command, ctx: CommandContext) => !c.when || c.when(ctx);

/** Runs a command if it applies right now. Returns whether it ran. */
export function run(id: string, arg?: unknown, ctx = currentContext()): boolean {
  const c = command(id);
  if (!isEnabled(c, ctx)) return false;
  const result = c.run(ctx, arg);
  if (result instanceof Promise) result.catch((e) => console.error(`Command ${id} failed`, e));
  return result !== false;
}

// ---------- Keys --------------------------------------------------------------------

/** Keys a browser tab never passes to the page. In a tab, a command shows its next binding instead. */
const TAKEN_BY_BROWSER = new Set(["Mod-t", "Mod-Shift-t", "Mod-n", "Mod-Shift-n", "Mod-w", "Mod-Shift-w", "Mod-q", "Mod-l"]);

/** The binding to show for this command on this platform, e.g. "Mod-Shift-t". */
export function primaryKey(c: Command): string | undefined {
  return c.keys?.find((k) => !inBrowserTab || !TAKEN_BY_BROWSER.has(k)) ?? c.keys?.[0];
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

/** "Mod-Alt-n" → tinykeys' "$mod+Alt+KeyN" (letters and digits by key position, so ⌥ doesn't change them). */
function toTinykeys(binding: string): string {
  const parts = binding.split(/-(?!$)/);
  const key = parts.pop()!;
  const mods = parts.map((m) => (m === "Mod" ? "$mod" : m === "Ctrl" ? "Control" : m === "Cmd" ? "Meta" : m));
  const code = /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key;
  return [...mods, code].join("+");
}

/**
 * Binds every app (non-editor) command's keys on `window`. Keys the editor or a field has already
 * handled are left alone. Returns a function that removes the bindings.
 */
export function bindAppKeys(): () => void {
  const typing: Record<string, (e: KeyboardEvent) => void> = {};
  const other: Record<string, (e: KeyboardEvent) => void> = {};
  for (const c of commands()) {
    if (c.editor || !c.keys) continue;
    for (const k of c.keys) {
      (c.whileTyping ? typing : other)[toTinykeys(k)] = (e) => {
        if (e.defaultPrevented) return;
        if (run(c.id)) e.preventDefault();
      };
    }
  }
  const inField = (e: KeyboardEvent) => e.target instanceof Element && e.target.matches("[contenteditable],input,select,textarea");
  const onTyping = createKeybindingsHandler(typing, { ignore: (e) => e.repeat || e.isComposing });
  const onOther = createKeybindingsHandler(other, { ignore: (e) => e.repeat || e.isComposing || inField(e) });
  const listener = (e: Event) => {
    onTyping(e);
    onOther(e);
  };
  window.addEventListener("keydown", listener);
  return () => window.removeEventListener("keydown", listener);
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
