/** Commands for notes, folders and the app (as opposed to editing text: commands/editor.ts). */
import {
  FOLDER_ICONS,
  FOLDER_INKS,
  LIST_ORDERS,
  LIST_ORDER_NAMES,
  folderInk,
  htmlToMarkdown,
  isFlagCount,
  isListOrder,
  noteListRules,
  noteTitle,
  type FolderIcon,
  type FolderInk,
  type ListRules,
} from "@quill/shared";
import { db, ownerName, sharedWithMe, viewOnly, type LocalNote } from "../db";
import {
  createNote,
  deleteFolder,
  deleteForever,
  emptyTrash,
  forEach,
  moveFolder,
  moveNote,
  restoreNote,
  setFolderColor,
  setFolderIcon,
  setNoteLists,
  setPinned,
  trashNote,
} from "../actions";
import { syncNow } from "../sync";
import { FLAG_COUNTS, folderListsOf, listRulesOf, settings, isNative } from "../settings";
import { isMac } from "../platform";
import { isMobile } from "../panes";
import { soloNote, viewState } from "../viewState";
import { lastUndo, remember, runUndo } from "../undo";
import { SORT_NAMES, type SortBy } from "../viewPrefs";
import { confirmDialog, toast } from "../ui";
import { haptic } from "../haptics";
import * as I from "../icons";
import { places, type Command, type CommandContext } from "./registry";
import { tagScope } from "../tags";
import { addTag, renameTag } from "../tagEdits";
import { editorUi } from "../editorUi";
import { addStarterTemplates, saveAsTemplate, templateName } from "../templates";
import type { Scope } from "../Sidebar";

const live = (ctx: CommandContext) => ctx.targets.length > 0 && ctx.targets.every((n) => n.trashedAt === null);
const trashed = (ctx: CommandContext) => ctx.targets.length > 0 && ctx.targets.every((n) => n.trashedAt !== null);
const one = (ctx: CommandContext) => ctx.targets.length === 1;
const ids = (ctx: CommandContext) => ctx.targets.map((n) => n.id);
/** "Note", or "3 Notes" when several are selected. */
const noun = (ctx: CommandContext) => (ctx.targets.length > 1 ? `${ctx.targets.length} Notes` : "Note");
const folderName = (ctx: CommandContext, id: string | null) => (id ? (ctx.folders.find((f) => f.id === id)?.name ?? "Unfiled") : "Unfiled");
const dot = (ink?: FolderInk) => <i className={"dot" + (ink ? "" : " hollow")} data-ink={ink} />;
const noteLink = (n: LocalNote) => `${settings.get().serverUrl.replace(/\/+$/, "")}/#/note/${n.id}`;

async function copy(text: string, done: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast("Couldn't copy to the clipboard");
  }
}

export const INK_NAMES: Record<FolderInk, string> = {
  ultramarine: "Ultramarine",
  oxblood: "Oxblood",
  teal: "Teal",
  plum: "Plum",
  moss: "Moss",
  sepia: "Sepia",
  slate: "Slate",
  rose: "Rose",
};

export const ICON_NAMES: Record<FolderIcon, string> = {
  book: "Book",
  utensils: "Fork and Knife",
  briefcase: "Briefcase",
  home: "House",
  cart: "Cart",
  plane: "Plane",
  heart: "Heart",
  star: "Star",
  bulb: "Light Bulb",
  code: "Code",
  music: "Music",
  leaf: "Leaf",
};

/** The note a note-list option acts on: the one note targeted, if it can change. */
const listNote = (ctx: CommandContext) => (live(ctx) && one(ctx) ? ctx.targets[0] : null);

/** What a change of a note's list rules says it did. */
function listRulesMessage(patch: Partial<ListRules>, outer: string): string {
  // A setting taken off the note: it follows the level outside again.
  const keys = Object.keys(patch) as (keyof ListRules)[];
  if (keys.length && keys.every((k) => patch[k] === undefined)) return `This note follows ${outer} there again`;
  if (patch.fullWidth !== undefined) return patch.fullWidth ? "This note uses the full width" : "This note keeps to a reading column";
  if (patch.assistants !== undefined) return patch.assistants ? "Claude and ChatGPT can see this note" : "This note is hidden from Claude and ChatGPT";
  if (patch.flagsFirst !== undefined) return patch.flagsFirst ? "Flagged items go to the top of this note's lists" : "Flagged items stay where you put them";
  if (patch.checkedLast !== undefined) return patch.checkedLast ? "Checked items go to the bottom of this note's checklists" : "Checked items stay where they are";
  if (patch.flagCount) return `This note offers ${patch.flagCount} flags`;
  if ("flags" in patch) return "This note's flags changed";
  if (patch.order) return patch.order === "manual" ? "This note's lists stay in your order" : `This note's lists are kept sorted ${LIST_ORDER_NAMES[patch.order]}`;
  return "This note's settings changed";
}

/**
 * Changes the list rules of the targeted note (`patch`; null: back to your defaults). The open note's lists
 * sort to them at once (Editor.tsx); Undo puts the rules back, and the items too if nothing has changed since.
 */
export async function setListRules(ctx: CommandContext, patch: Partial<ListRules> | null) {
  const note = listNote(ctx);
  if (!note) return;
  const defaults = noteListRules(settings.get().listDefaults, folderListsOf(note.folderId));
  const before = noteListRules(defaults, note.lists);
  const lists = patch ? { ...note.lists, ...patch } : null;
  const after = noteListRules(defaults, lists);
  const undoRules = await setNoteLists(note.id, lists);
  // Only a note open here sorts now; and only a change of what applies moves anything.
  const editor = ctx.editor && ctx.note?.id === note.id ? ctx.editor : null;
  const moves = editor && (before.flagsFirst !== after.flagsFirst || before.checkedLast !== after.checkedLast || before.order !== after.order);
  const outer = folderListsOf(note.folderId) ? "its folder" : "your defaults";
  toast(patch ? listRulesMessage(patch, outer) : `This note follows ${outer}`, async () => {
    if (moves && !editor.isDestroyed) editor.commands.undoListRulesSort();
    await undoRules();
  });
}

/** Where the open folder is in the sidebar, and how many folders there are. */
const placeOf = (ctx: CommandContext) => ({ index: ctx.folders.findIndex((f) => f.id === ctx.folder?.id), count: ctx.folders.length });

export const appCommands: Command[] = [
  // ---- Notes ----
  {
    id: "note.new",
    title: (ctx) => (ctx.folder ? `New Note in ${ctx.folder.name}` : ctx.tag ? `New Note Tagged #${ctx.tag.tag}` : "New Note"),
    name: "New Note",
    group: "Note",
    // ⌘N where the app gets it (Mac app, iPad, installed web app); a browser tab keeps ⌘N, so ⌥⌘N there.
    keys: ["Mod-n", "Mod-Alt-n"],
    single: ["n"],
    whileTyping: true,
    icon: I.Compose,
    keywords: "create add start",
    startsNote: true,
    run: (ctx) => ctx.app.newNote(),
  },
  {
    id: "note.fromTemplate",
    title: "New Note from Template…",
    group: "Note",
    icon: I.Template,
    keywords: "create start meeting journal boilerplate",
    startsNote: true,
    variants: (ctx) => ctx.templates.map((t) => ({ arg: t.id, title: `New Note from ${templateName(t)}`, icon: <I.Template width={16} height={16} /> })),
    run: (ctx, arg) => {
      if (typeof arg === "string") return ctx.app.fromTemplate(arg);
      // Which one? None yet: the Templates view, which offers some to start with.
      if (!ctx.templates.length) return ctx.app.goTo("templates");
      ctx.app.commandBar({ command: "note.fromTemplate" });
    },
  },
  {
    // In a template: a note from it.
    id: "template.use",
    title: "New Note from This Template",
    group: "Note",
    icon: I.Compose,
    keywords: "create start use",
    when: (ctx) => !!ctx.note?.template && ctx.note.trashedAt === null && ctx.targets.length === 1 && ctx.targets[0].id === ctx.note.id,
    run: (ctx) => ctx.app.fromTemplate(ctx.note!.id),
  },
  {
    id: "note.saveAsTemplate",
    title: "Save as Template",
    group: "Note",
    icon: I.Template,
    keywords: "copy reuse boilerplate",
    when: (ctx) => live(ctx) && one(ctx) && !ctx.targets[0].template,
    run: async (ctx) => {
      const id = await saveAsTemplate(ctx.targets[0]);
      toast(`Saved “${noteTitle(ctx.targets[0].body) || "Untitled"}” as a template`, () => deleteForever(id));
    },
  },
  {
    id: "templates.starters",
    title: "Add Starter Templates",
    group: "Note",
    icon: I.Template,
    keywords: "meeting notes daily journal to-do project plan examples",
    startsNote: true,
    run: async (ctx) => {
      const added = await addStarterTemplates();
      if (!added.length) return toast("You have the starter templates already");
      if (ctx.scope !== "templates") ctx.app.goTo("templates");
      toast(`Added ${added.length} ${added.length === 1 ? "template" : "templates"}`, async () => {
        for (const id of added) await deleteForever(id);
      });
    },
  },
  {
    id: "note.pin",
    title: (ctx) => `${ctx.targets.every((n) => n.pinned) ? "Unpin" : "Pin"} ${noun(ctx)}`,
    name: "Pin or Unpin Note",
    group: "Note",
    keys: ["Mod-Shift-p"],
    single: ["p"],
    singleIn: "list",
    icon: I.Pin,
    when: live,
    checked: (ctx) => ctx.targets.length > 0 && ctx.targets.every((n) => n.pinned),
    run: async (ctx) => {
      const pin = !ctx.targets.every((n) => n.pinned);
      const undo = await forEach(ids(ctx), (id) => setPinned(id, pin));
      // No toast (the pin shows), but ⌘Z still reverses it.
      remember(pin ? "Pinned" : "Unpinned", undo);
    },
  },
  {
    id: "note.moveTo",
    title: (ctx) => `Move ${noun(ctx)} to…`,
    name: "Move Note to…",
    group: "Note",
    keywords: "folder file",
    single: ["m"],
    singleIn: "list",
    when: live,
    variants: (ctx) =>
      [null, ...places(ctx.folders)]
        .filter((f) => !one(ctx) || (f?.id ?? null) !== ctx.targets[0].folderId)
        .map((f) => ({ arg: f?.id ?? null, title: `Move ${noun(ctx)} to ${f?.name ?? "Unfiled"}`, icon: dot(f ? folderInk(f) : undefined) })),
    run: async (ctx, arg) => {
      // No folder given (the M key, a menu, a swipe): ask which.
      if (arg === undefined) return ctx.app.chooseFolder(ids(ctx));
      const to = arg as string | null;
      const moving = ctx.targets.filter((n) => n.folderId !== to);
      if (!moving.length) return;
      const undo = await forEach(
        moving.map((n) => n.id),
        (id) => moveNote(id, to),
      );
      // Notes moved out of the folder you're looking at leave the list: show the next one.
      if ((ctx.folder && ctx.folder.id !== to) || (ctx.scope === "notes" && to !== null)) ctx.app.closeNote(moving.map((n) => n.id));
      const name = folderName(ctx, to);
      toast(moving.length > 1 ? `Moved ${moving.length} notes to ${name}` : `Moved to ${name}`, undo);
    },
  },
  {
    id: "note.duplicate",
    title: "Duplicate Note",
    group: "Note",
    keys: ["Mod-d"],
    icon: I.Copy,
    keywords: "copy clone",
    when: (ctx) => live(ctx) && one(ctx),
    run: async (ctx) => {
      const note = ctx.targets[0];
      const id = await createNote(note.folderId, note.body, { lists: note.lists });
      ctx.app.open(id);
      toast(`Duplicated “${noteTitle(note.body)}”`, () => deleteForever(id));
    },
  },
  // A note's lists (docs/settings-plan.md §5): how they keep their order, over your defaults in Settings.
  {
    id: "note.flagsFirst",
    title: "Flagged Items on Top",
    group: "Note",
    icon: I.Flag,
    keywords: "lists sort priority flags order",
    when: (ctx) => !!listNote(ctx),
    checked: (ctx) => !!listNote(ctx) && listRulesOf(listNote(ctx)).flagsFirst,
    run: (ctx) => setListRules(ctx, { flagsFirst: !listRulesOf(listNote(ctx)).flagsFirst }),
  },
  {
    id: "note.checkedLast",
    title: "Checked Items at Bottom",
    group: "Note",
    icon: I.Checklist,
    keywords: "lists sort checklist done completed sink order",
    when: (ctx) => !!listNote(ctx),
    checked: (ctx) => !!listNote(ctx) && listRulesOf(listNote(ctx)).checkedLast,
    run: (ctx) => setListRules(ctx, { checkedLast: !listRulesOf(listNote(ctx)).checkedLast }),
  },
  {
    id: "note.listOrder",
    title: "Keep Lists Sorted By…",
    group: "Note",
    icon: I.Sort,
    keywords: "lists sort order alphabetical newest oldest edited manual",
    when: (ctx) => !!listNote(ctx),
    current: (ctx) => (listNote(ctx) ? listRulesOf(listNote(ctx)).order : undefined),
    variants: (ctx) => {
      const note = listNote(ctx);
      const now = note ? listRulesOf(note).order : null;
      return LIST_ORDERS.filter((o) => o !== now).map((o) => ({ arg: o, title: `Keep Lists Sorted: ${LIST_ORDER_NAMES[o]}` }));
    },
    run: (ctx, arg) => (isListOrder(arg) ? setListRules(ctx, { order: arg }) : ctx.app.commandBar({ command: "note.listOrder" })),
  },
  {
    id: "note.flagCount",
    title: "Number of Flags…",
    group: "Note",
    icon: I.Flag,
    keywords: "lists flags priority colours colors more blue purple gray grey",
    when: (ctx) => !!listNote(ctx),
    current: (ctx) => (listNote(ctx) ? listRulesOf(listNote(ctx)).flagCount : undefined),
    variants: (ctx) => {
      const note = listNote(ctx);
      const now = note ? listRulesOf(note).flagCount : null;
      return FLAG_COUNTS.filter((n) => n !== now).map((n) => ({ arg: n, title: `Number of Flags: ${n}` }));
    },
    run: (ctx, arg) => (isFlagCount(arg) ? setListRules(ctx, { flagCount: arg }) : ctx.app.commandBar({ command: "note.flagCount" })),
  },
  {
    id: "note.fullWidth",
    title: "Full Width",
    group: "Note",
    keywords: "wide width column layout tables margins",
    when: (ctx) => !!listNote(ctx),
    checked: (ctx) => !!listNote(ctx) && listRulesOf(listNote(ctx)).fullWidth,
    run: (ctx) => setListRules(ctx, { fullWidth: !listRulesOf(listNote(ctx)).fullWidth }),
  },
  {
    id: "note.openWindow",
    title: "Open in New Window",
    group: "Note",
    icon: I.Pages,
    keywords: "separate window pop out float side by side",
    when: (ctx) => !isMobile() && !isNative && !soloNote && ctx.targets.length === 1,
    run: (ctx) => {
      const id = ctx.targets[0].id;
      if (window.quillDesktop?.openNote) window.quillDesktop.openNote(id);
      else window.open(`${location.pathname}#/window/${id}`, "_blank", "popup,width=620,height=760");
    },
  },
  {
    id: "note.info",
    title: () => (viewState.get().info ? "Hide Note Info" : "Show Note Info"),
    name: "Note Info",
    group: "Note",
    keys: ["Mod-Alt-i"],
    whileTyping: true,
    icon: I.Info,
    keywords: "outline headings contents word count backlinks statistics details inspector panel",
    when: (ctx) => !!ctx.note,
    checked: () => viewState.get().info,
    run: () => viewState.toggleInfo(),
  },
  {
    id: "note.assistants",
    title: "Visible to Claude & ChatGPT",
    group: "Note",
    keywords: "ai assistant private hide hidden connector mcp secret",
    when: (ctx) => !!listNote(ctx),
    checked: (ctx) => !!listNote(ctx) && listRulesOf(listNote(ctx)).assistants,
    run: (ctx) => setListRules(ctx, { assistants: !listRulesOf(listNote(ctx)).assistants }),
  },
  {
    id: "note.listDefaults",
    title: (ctx) => (folderListsOf(listNote(ctx)?.folderId) ? "Use the Folder's Settings" : "Use My Defaults"),
    name: "Use My Defaults for This Note",
    group: "Note",
    keywords: "lists sort reset settings",
    when: (ctx) => !!listNote(ctx)?.lists,
    run: (ctx) => setListRules(ctx, null),
  },
  {
    id: "note.listOptions",
    title: "Note Settings…",
    group: "Note",
    icon: I.Sort,
    keywords: "lists list options sort flagged checked order settings flags colours colors names customize full width",
    when: (ctx) => !!listNote(ctx),
    run: (ctx) => ctx.app.listOptions(listNote(ctx)!.id),
  },
  {
    id: "note.history",
    title: "Version History…",
    group: "Note",
    icon: I.History,
    keywords: "versions restore earlier previous undo changes",
    // Kept by the server; only for people who can edit the note.
    when: (ctx) => one(ctx) && ctx.signedIn && !viewOnly(ctx.targets[0]) && ctx.targets[0].trashedAt === null,
    run: (ctx) => ctx.app.history(ctx.targets[0].id),
  },
  {
    id: "note.copyLink",
    title: "Copy Link",
    group: "Note",
    icon: I.Link,
    keywords: "url share claude chatgpt",
    // The link opens the note in ProperNotes on the web: it needs an account on a server.
    when: (ctx) => one(ctx) && ctx.signedIn && !!settings.get().serverUrl,
    run: (ctx) => copy(noteLink(ctx.targets[0]), "Link copied"),
  },
  {
    id: "note.copyMarkdown",
    title: "Copy as Markdown",
    group: "Note",
    icon: I.Markdown,
    keywords: "export text clipboard",
    when: (ctx) => ctx.targets.length > 0,
    run: (ctx) =>
      copy(ctx.targets.map((n) => htmlToMarkdown(n.body)).join("\n\n---\n\n"), ctx.targets.length > 1 ? `Copied ${ctx.targets.length} notes as Markdown` : "Copied as Markdown"),
  },
  {
    id: "note.trash",
    title: (ctx) => `Move ${noun(ctx)} to Trash`,
    name: "Move Note to Trash",
    group: "Note",
    keys: ["Mod-Backspace"],
    single: ["Backspace", "Delete"],
    singleIn: "list",
    icon: I.Trash,
    keywords: "delete remove",
    when: live,
    run: async (ctx) => {
      const undo = await forEach(ids(ctx), trashNote);
      haptic.warning();
      ctx.app.closeNote(ids(ctx));
      toast(ctx.targets.length > 1 ? `Moved ${ctx.targets.length} notes to the Trash` : "Moved to the Trash", undo);
    },
  },
  {
    id: "note.restore",
    title: (ctx) => `Recover ${noun(ctx)}`,
    name: "Recover Note",
    group: "Note",
    icon: I.Restore,
    keywords: "restore undelete trash",
    when: trashed,
    run: async (ctx) => {
      const undo = await forEach(ids(ctx), restoreNote);
      ctx.app.closeNote(ids(ctx));
      toast(ctx.targets.length > 1 ? `Recovered ${ctx.targets.length} notes` : `Recovered “${noteTitle(ctx.targets[0].body)}”`, undo);
    },
  },
  {
    id: "note.deleteForever",
    title: (ctx) => `Delete ${noun(ctx)} Forever…`,
    name: "Delete Note Forever…",
    group: "Note",
    keys: ["Mod-Backspace"],
    single: ["Backspace", "Delete"],
    singleIn: "list",
    icon: I.Trash,
    keywords: "remove permanently trash",
    when: trashed,
    run: async (ctx) => {
      const n = ctx.targets.length;
      const one = ctx.targets[0];
      // Someone else's note leaves this account's notes; one's own shared note goes for everyone.
      const others = n === 1 ? (one.members?.length ?? 1) - 1 : 0;
      const ok = await confirmDialog(
        n === 1 && sharedWithMe(one)
          ? {
              title: "Remove this note from your notes?",
              message: `It's ${ownerName(one)}'s note, so it stays theirs. You'll lose access on all your devices.`,
              confirmLabel: "Remove",
              destructive: true,
            }
          : {
              title: n > 1 ? `Delete ${n} notes forever?` : "Delete this note forever?",
              message:
                others > 0
                  ? `It's shared with ${others === 1 ? "1 other person" : `${others} other people`}: it will be deleted for them too, and from all your devices. This can't be undone.`
                  : `${n > 1 ? "They" : "It"} will be removed from all your devices. This can't be undone.`,
              confirmLabel: "Delete",
              destructive: true,
            },
      );
      if (!ok) return;
      for (const id of ids(ctx)) void deleteForever(id);
      haptic.warning();
      ctx.app.closeNote(ids(ctx));
    },
  },
  {
    id: "trash.empty",
    title: "Empty Trash…",
    group: "Note",
    keywords: "delete permanently",
    when: (ctx) => ctx.scope === "trash",
    run: async () => {
      const count = await db.notes.filter((n) => n.trashedAt !== null && !n.deleted).count();
      if (!count) return;
      const ok = await confirmDialog({
        title: "Empty the Trash?",
        message: `${count} ${count === 1 ? "note" : "notes"} will be deleted permanently, on all your devices. This can't be undone.`,
        confirmLabel: "Empty Trash",
        destructive: true,
      });
      if (!ok) return;
      haptic.warning();
      void emptyTrash();
    },
  },

  // ---- Go ----
  {
    id: "go.scope",
    title: "Go to…",
    group: "Go",
    keywords: "open folder view show",
    // G then E, F or T (Linear's sequences). The second key is never a shortcut of its own.
    single: [
      ["g e", "all"],
      ["g d", "today"],
      ["g o", "todo"],
      ["g f", "flagged"],
      ["g t", "trash"],
    ],
    variants: (ctx) => {
      const views: [Scope, string, React.ReactNode][] = [
        ["all", "Everything", <I.Pages width={16} height={16} />],
        ["today", "Today", <I.Calendar width={16} height={16} />],
        ["todo", "Open To-dos", <I.Checklist width={16} height={16} />],
        ["flagged", "Flagged", <I.Flag width={16} height={16} />],
        ...(ctx.showAssistants ? [["assistants", "From assistants", <I.Spark width={16} height={16} />] as [Scope, string, React.ReactNode]] : []),
        ["shared", "Shared with me", <I.People width={16} height={16} />],
        ["notes", "Unfiled", dot()],
        ...ctx.folders.map((f): [Scope, string, React.ReactNode] => [f.id, f.name, f.query ? <I.SmartFolder width={16} height={16} /> : dot(folderInk(f))]),
        ...ctx.tags.filter((t) => !t.implied).map((t): [Scope, string, React.ReactNode] => [tagScope(t.tag), `#${t.tag}`, <I.Hash width={16} height={16} />]),
        ["templates", "Templates", <I.Template width={16} height={16} />],
        ["trash", "Trash", <I.Trash width={16} height={16} />],
      ];
      return views.filter(([scope]) => scope !== ctx.scope).map(([scope, name, icon]) => ({ arg: scope, title: `Go to ${name}`, icon }));
    },
    run: (ctx, arg) => ctx.app.goTo(arg as Scope),
  },
  {
    id: "app.goToNote",
    title: "Go to Note…",
    group: "Go",
    keys: ["Mod-p", "Mod-o"],
    whileTyping: true,
    icon: I.Pages,
    keywords: "open find switch quick",
    run: (ctx) => ctx.app.commandBar("notes"),
  },
  {
    id: "app.search",
    title: "Search All Notes",
    group: "Go",
    keys: ["Mod-Alt-f", "Mod-Shift-f"],
    single: ["/"],
    whileTyping: true,
    icon: I.Search,
    keywords: "find filter",
    run: (ctx) => ctx.app.focusSearch(),
  },
  {
    id: "nav.back",
    title: "Back",
    group: "Go",
    keys: ["Mod-Alt-["],
    whileTyping: true,
    icon: I.Back,
    keywords: "previous note history",
    when: (ctx) => ctx.canGoBack,
    run: (ctx) => ctx.app.back(),
  },
  {
    id: "nav.forward",
    title: "Forward",
    group: "Go",
    keys: ["Mod-Alt-]"],
    whileTyping: true,
    icon: I.Forward,
    keywords: "next note history",
    when: (ctx) => ctx.canGoForward,
    run: (ctx) => ctx.app.forward(),
  },

  // ---- Tags ----
  {
    id: "note.tag",
    title: (ctx) => `Tag ${noun(ctx)}…`,
    name: "Tag Note…",
    group: "Note",
    icon: I.Hash,
    keywords: "label hashtag #",
    when: (ctx) => live(ctx) && ctx.tags.some((t) => !t.implied),
    // The tags in use; a new one is typed in the note (#tag).
    variants: (ctx) =>
      ctx.tags
        .filter((t) => !t.implied)
        .map((t) => ({ arg: t.tag, title: `Tag ${noun(ctx)} #${t.tag}`, icon: <I.Hash width={16} height={16} />, keywords: t.tag })),
    run: async (ctx, arg) => {
      if (typeof arg !== "string") return ctx.app.commandBar({ command: "note.tag" });
      const { changed, undo } = await addTag(ids(ctx), arg);
      if (!changed) return toast(ctx.targets.length > 1 ? `They’re all tagged #${arg} already` : `Tagged #${arg} already`);
      toast(changed > 1 ? `Tagged ${changed} notes #${arg}` : `Tagged #${arg}`, undo);
    },
  },
  {
    id: "note.addField",
    title: "Add Field…",
    name: "Add Field…",
    group: "Note",
    icon: I.Field,
    keywords: "property owner status attribute select dropdown",
    when: (ctx) => !!ctx.note && ctx.note.trashedAt === null && one(ctx) && ctx.targets[0].id === ctx.note.id,
    run: (ctx) => {
      if (!ctx.note) return;
      ctx.app.open(ctx.note.id);
      editorUi.set({ fieldPicker: { noteId: ctx.note.id, fieldId: null } });
    },
  },
  {
    id: "tag.rename",
    title: (ctx) => `Rename #${ctx.tag?.tag}`,
    name: "Rename Tag",
    group: "Folder",
    icon: I.Pencil,
    keywords: "tag change",
    when: (ctx) => !!ctx.tag && !ctx.tag.implied,
    run: (ctx) => ctx.app.renameFolder(),
  },
  {
    id: "tag.delete",
    title: (ctx) => `Delete #${ctx.tag?.tag}`,
    name: "Delete Tag",
    group: "Folder",
    icon: I.Trash,
    keywords: "tag remove",
    when: (ctx) => !!ctx.tag,
    run: async (ctx) => {
      // Like deleting a folder: no question first, and Undo puts it back. The notes stay; only the tag
      // (and any under it) comes out of their text.
      const tag = ctx.tag!;
      const { changed, undo } = await renameTag(tag.tag, null);
      ctx.app.goTo("all");
      toast(`Deleted #${tag.tag} from ${changed} ${changed === 1 ? "note" : "notes"}`, async () => {
        await undo();
        ctx.app.goTo(tagScope(tag.tag));
      });
    },
  },

  // ---- Smart Folders ----
  {
    id: "search.save",
    title: (ctx) => (ctx.query ? `Save “${ctx.query}” as a Smart Folder` : "Save Search as Smart Folder"),
    name: "Save Search as Smart Folder",
    group: "Folder",
    icon: I.SmartFolder,
    keywords: "smart folder saved search filter",
    when: (ctx) => !!ctx.query && ctx.scope !== "trash",
    run: (ctx) => ctx.app.saveSearch(),
  },
  {
    id: "smart.edit",
    title: "Edit Search…",
    name: "Edit Smart Folder Search",
    group: "Folder",
    icon: I.Search,
    keywords: "smart folder change query filter",
    when: (ctx) => !!ctx.folder?.query,
    run: (ctx) => ctx.app.editSmartFolder(),
  },

  // ---- Folders ----
  {
    id: "folder.new",
    title: "New Folder",
    group: "Folder",
    keys: ["Mod-Shift-n", "Mod-Alt-Shift-n"],
    whileTyping: true,
    icon: I.FolderPlus,
    keywords: "create add",
    run: (ctx) => ctx.app.newFolder(),
  },
  {
    id: "folder.rename",
    title: (ctx) => `Rename “${ctx.folder?.name}”`,
    name: "Rename Folder",
    group: "Folder",
    icon: I.Pencil,
    when: (ctx) => !!ctx.folder,
    run: (ctx) => ctx.app.renameFolder(),
  },
  {
    id: "folder.listOptions",
    title: (ctx) => `Settings for “${ctx.folder?.name}”…`,
    name: "Folder Settings…",
    group: "Folder",
    icon: I.Sort,
    keywords: "lists list options flags colours colors names sort checked order defaults folder full width",
    // A Smart Folder holds no notes of its own.
    when: (ctx) => !!ctx.folder && !ctx.folder.query,
    run: (ctx) => ctx.app.folderListOptions(ctx.folder!.id),
  },
  {
    id: "folder.ink",
    title: "Folder Ink…",
    group: "Folder",
    keywords: "colour color",
    when: (ctx) => !!ctx.folder,
    variants: (ctx) =>
      FOLDER_INKS.filter((ink) => ink !== folderInk(ctx.folder!)).map((ink) => ({
        arg: ink,
        title: `Ink “${ctx.folder!.name}” ${INK_NAMES[ink]}`,
        icon: dot(ink),
      })),
    run: (ctx, arg) => (arg ? setFolderColor(ctx.folder!.id, arg as FolderInk) : ctx.app.commandBar({ command: "folder.ink" })),
  },
  {
    id: "folder.icon",
    title: "Folder Icon…",
    group: "Folder",
    keywords: "symbol emoji picture",
    when: (ctx) => !!ctx.folder,
    variants: (ctx) => [
      ...(ctx.folder!.icon ? [{ arg: "none", title: `Show “${ctx.folder!.name}” as a Dot`, icon: dot(folderInk(ctx.folder!)) }] : []),
      ...FOLDER_ICONS.filter((icon) => icon !== ctx.folder!.icon).map((icon) => ({
        arg: icon,
        title: `Give “${ctx.folder!.name}” the ${ICON_NAMES[icon]} Icon`,
        icon: <I.FolderSymbol icon={icon} width={16} height={16} />,
      })),
    ],
    run: (ctx, arg) =>
      arg ? setFolderIcon(ctx.folder!.id, arg === "none" ? null : (arg as FolderIcon)) : ctx.app.commandBar({ command: "folder.icon" }),
  },
  {
    id: "folder.moveUp",
    title: "Move Folder Up",
    group: "Folder",
    keys: ["Mod-Alt-ArrowUp"],
    keysIn: "sidebar",
    icon: I.ArrowUp,
    keywords: "reorder order",
    when: (ctx) => !!ctx.folder && placeOf(ctx).index > 0,
    run: (ctx) => moveFolder(ctx.folder!.id, placeOf(ctx).index - 1),
  },
  {
    id: "folder.moveDown",
    title: "Move Folder Down",
    group: "Folder",
    keys: ["Mod-Alt-ArrowDown"],
    keysIn: "sidebar",
    icon: I.ArrowDown,
    keywords: "reorder order",
    when: (ctx) => !!ctx.folder && placeOf(ctx).index < placeOf(ctx).count - 1,
    run: (ctx) => moveFolder(ctx.folder!.id, placeOf(ctx).index + 1),
  },
  {
    id: "folder.delete",
    title: (ctx) => `Delete “${ctx.folder?.name}”`,
    name: "Delete Folder",
    group: "Folder",
    icon: I.Trash,
    keywords: "remove",
    when: (ctx) => !!ctx.folder,
    run: async (ctx) => {
      const folder = ctx.folder!;
      const { moved, undo } = await deleteFolder(folder.id);
      ctx.app.goTo("all");
      toast(
        moved ? `Deleted “${folder.name}”. ${moved} ${moved === 1 ? "note" : "notes"} moved to the Trash.` : `Deleted “${folder.name}”`,
        async () => {
          await undo();
          ctx.app.goTo(folder.id);
        },
      );
    },
  },

  // ---- View ----
  {
    id: "view.sort",
    title: "Sort Notes by…",
    group: "View",
    keywords: "order date title",
    when: (ctx) => ctx.scope !== "flagged",
    checked: (ctx) => ctx.view.sort !== "edited",
    variants: (ctx) =>
      (Object.keys(SORT_NAMES) as SortBy[]).filter((s) => s !== ctx.view.sort).map((s) => ({ arg: s, title: `Sort by ${SORT_NAMES[s]}` })),
    run: (ctx, arg) => (arg ? ctx.app.setView({ sort: arg as SortBy }) : ctx.app.commandBar({ command: "view.sort" })),
  },
  {
    id: "view.groupByDate",
    title: (ctx) => (ctx.view.groupByDate ? "Don't Group by Date" : "Group by Date"),
    name: "Group by Date",
    group: "View",
    keywords: "sections today yesterday",
    when: (ctx) => ctx.scope !== "flagged" && ctx.view.sort !== "title",
    checked: (ctx) => ctx.view.groupByDate,
    run: (ctx) => ctx.app.setView({ groupByDate: !ctx.view.groupByDate }),
  },
  {
    // ⌘1 and ⌘2 in the Mac app, as in Apple Notes (a browser tab keeps them for its tabs).
    id: "view.list",
    title: "View as List",
    group: "View",
    keys: ["Mod-1"],
    icon: I.Rows,
    keywords: "rows layout",
    when: (ctx) => ctx.scope !== "flagged",
    checked: (ctx) => !ctx.view.gallery,
    run: (ctx) => ctx.app.setView({ gallery: false }),
  },
  {
    id: "view.focus",
    title: () => (viewState.get().focus ? "Exit Focus Mode" : "Focus Mode"),
    name: "Focus Mode",
    group: "View",
    keys: ["Mod-."],
    whileTyping: true,
    icon: I.Focus,
    keywords: "distraction free zen full screen hide panes write typewriter",
    // A phone already shows the note alone.
    when: (ctx) => !isMobile() && !!ctx.note,
    checked: () => viewState.get().focus,
    run: () => viewState.toggleFocus(),
  },
  {
    id: "view.keepOnTop",
    title: "Keep on Top",
    group: "View",
    icon: I.Pin,
    keywords: "always on top float window above pin",
    when: () => !!window.quillDesktop?.keepOnTop,
    checked: () => viewState.get().onTop,
    run: () => void viewState.toggleOnTop(),
  },
  {
    id: "view.select",
    title: "Select Notes",
    group: "View",
    icon: I.Check,
    keywords: "multiple several bulk choose edit",
    // A phone has no ⌘-click: this is how several notes are moved, pinned or deleted at once.
    when: (ctx) => isMobile() && ctx.scope !== "flagged",
    run: (ctx) => ctx.app.selectNotes(),
  },
  {
    id: "view.gallery",
    title: "View as Gallery",
    group: "View",
    keys: ["Mod-2"],
    icon: I.Gallery,
    keywords: "cards grid thumbnails previews layout",
    when: (ctx) => ctx.scope !== "flagged",
    checked: (ctx) => ctx.view.gallery,
    run: (ctx) => ctx.app.setView({ gallery: true }),
  },
  {
    id: "view.compact",
    title: (ctx) => (ctx.view.compact ? "Show Previews" : "Compact Rows"),
    name: "Compact Rows",
    group: "View",
    icon: I.Rows,
    keywords: "density dense list preview snippet one line",
    // Rows only: cards have their previews.
    when: (ctx) => ctx.scope !== "flagged" && !ctx.view.gallery,
    checked: (ctx) => ctx.view.compact,
    run: (ctx) => ctx.app.setView({ compact: !ctx.view.compact }),
  },
  {
    id: "view.pinned",
    title: (ctx) => (ctx.view.pinnedCollapsed ? "Show Pinned Notes" : "Collapse Pinned Notes"),
    name: "Collapse Pinned Notes",
    group: "View",
    icon: I.Pin,
    keywords: "fold hide shelf",
    when: (ctx) => ctx.scope !== "flagged",
    checked: (ctx) => ctx.view.pinnedCollapsed,
    run: (ctx) => ctx.app.setView({ pinnedCollapsed: !ctx.view.pinnedCollapsed }),
  },
  {
    id: "view.sidebar",
    title: (ctx) => (ctx.sidebarHidden ? "Show Sidebar" : "Hide Sidebar"),
    name: "Show or Hide Sidebar",
    group: "View",
    keys: isMac ? ["Ctrl-Mod-s"] : ["Ctrl-Shift-s"],
    whileTyping: true,
    icon: I.Sidebar,
    keywords: "folders panel",
    when: () => !isMobile(),
    run: (ctx) => ctx.app.toggleSidebar(),
  },

  // ---- App ----
  {
    id: "edit.undo",
    name: "Undo",
    title: () => {
      const last = lastUndo();
      return last ? `Undo “${last.label}”` : "Undo";
    },
    group: "Edit",
    // While you're typing, ⌘Z belongs to the text.
    keys: ["Mod-z"],
    icon: I.Undo,
    when: () => !!lastUndo(),
    run: async () => {
      const last = lastUndo();
      if (!last) return;
      toast((await runUndo(last)) ? `Undone: ${last.label}` : `Can't undo “${last.label}”: the note was deleted`);
    },
  },
  {
    id: "app.commands",
    title: "Commands",
    group: "App",
    keys: ["Mod-k"],
    whileTyping: true,
    palette: false,
    icon: I.Search,
    run: (ctx) => ctx.app.commandBar("all"),
  },
  {
    id: "app.shortcuts",
    title: "Keyboard Shortcuts",
    group: "App",
    keys: ["Mod-/"],
    single: ["[Shift]+?"],
    whileTyping: true,
    icon: I.Keyboard,
    keywords: "keys help cheat sheet",
    run: (ctx) => ctx.app.showShortcuts(),
  },
  {
    id: "sync.now",
    title: "Sync Now",
    group: "App",
    icon: I.Sync,
    when: (ctx) => ctx.signedIn,
    run: () => syncNow(),
  },
  {
    id: "sync.offline",
    title: (ctx) => (ctx.offline ? "Turn Off Work Offline" : "Work Offline"),
    name: "Work Offline",
    group: "App",
    icon: I.Sync,
    keywords: "pause sync online",
    when: (ctx) => ctx.signedIn,
    checked: (ctx) => ctx.offline,
    run: (ctx) => settings.set({ offline: !ctx.offline }),
  },
  {
    id: "app.signIn",
    title: "Sign In…",
    group: "App",
    keywords: "account sync log in",
    when: (ctx) => !ctx.signedIn,
    run: (ctx) => ctx.app.openSignIn(),
  },
  {
    id: "app.settings",
    title: "Settings…",
    group: "App",
    keys: ["Mod-,"],
    whileTyping: true,
    icon: I.Gear,
    keywords: "preferences options account",
    // The Mac app has a Settings window; elsewhere it's a sheet over the app.
    run: (ctx) => (window.quillDesktop?.openSettings ? window.quillDesktop.openSettings() : ctx.app.openSettings()),
  },
];

/** A note's title for menus and the ⌘K bar. */
export const titleOfNote = (ctx: CommandContext) => (ctx.targets.length === 1 ? noteTitle(ctx.targets[0].body) : "");
