/** Commands for notes, folders and the app (as opposed to editing text: commands/editor.ts). */
import { FOLDER_INKS, folderInk, noteTitle, type FolderInk } from "@quill/shared";
import { db } from "../db";
import { deleteFolder, deleteForever, emptyTrash, moveNote, restoreNote, setFolderColor, setPinned, trashNote } from "../actions";
import { syncNow } from "../sync";
import { settings } from "../settings";
import { lastUndo, remember, runUndo } from "../undo";
import { confirmDialog, toast } from "../ui";
import * as I from "../icons";
import type { Command, CommandContext } from "./registry";
import type { Scope } from "../Sidebar";

const liveNote = (ctx: CommandContext) => !!ctx.note && ctx.note.trashedAt === null;
const trashedNote = (ctx: CommandContext) => !!ctx.note && ctx.note.trashedAt !== null;
const folderName = (ctx: CommandContext, id: string | null) => (id ? (ctx.folders.find((f) => f.id === id)?.name ?? "Unfiled") : "Unfiled");
const dot = (ink?: FolderInk) => <i className={"dot" + (ink ? "" : " hollow")} data-ink={ink} />;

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

export const appCommands: Command[] = [
  // ---- Notes ----
  {
    id: "note.new",
    title: (ctx) => (ctx.folder ? `New Note in ${ctx.folder.name}` : "New Note"),
    group: "Note",
    keys: ["Mod-Alt-n"],
    whileTyping: true,
    icon: I.Compose,
    keywords: "create add start",
    run: (ctx) => ctx.app.newNote(),
  },
  {
    id: "note.pin",
    title: (ctx) => (ctx.note?.pinned ? "Unpin Note" : "Pin Note"),
    group: "Note",
    icon: I.Pin,
    when: liveNote,
    checked: (ctx) => !!ctx.note?.pinned,
    run: async (ctx) => {
      const note = ctx.note!;
      const undo = await setPinned(note.id, !note.pinned);
      // No toast (the pin shows), but ⌘Z still reverses it.
      remember(note.pinned ? "Unpinned note" : "Pinned note", undo);
    },
  },
  {
    id: "note.moveTo",
    title: "Move Note to…",
    group: "Note",
    keywords: "folder file",
    when: liveNote,
    variants: (ctx) =>
      [null, ...ctx.folders]
        .filter((f) => (f?.id ?? null) !== ctx.note?.folderId)
        .map((f) => ({ arg: f?.id ?? null, title: `Move Note to ${f?.name ?? "Unfiled"}`, icon: dot(f ? folderInk(f) : undefined) })),
    run: async (ctx, arg) => {
      const to = arg as string | null;
      if (to === ctx.note!.folderId) return;
      const undo = await moveNote(ctx.note!.id, to);
      toast(`Moved to ${folderName(ctx, to)}`, undo);
    },
  },
  {
    id: "note.trash",
    title: "Move Note to Trash",
    group: "Note",
    icon: I.Trash,
    keywords: "delete remove",
    when: liveNote,
    run: async (ctx) => {
      const undo = await trashNote(ctx.note!.id);
      ctx.app.closeNote();
      toast("Moved to the Trash", undo);
    },
  },
  {
    id: "note.restore",
    title: "Recover Note",
    group: "Note",
    icon: I.Restore,
    keywords: "restore undelete trash",
    when: trashedNote,
    run: (ctx) => restoreNote(ctx.note!.id),
  },
  {
    id: "note.deleteForever",
    title: "Delete Note Forever…",
    group: "Note",
    keywords: "remove permanently trash",
    when: trashedNote,
    run: async (ctx) => {
      const ok = await confirmDialog({
        title: "Delete this note forever?",
        message: "It will be removed from all your devices. This can't be undone.",
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!ok) return;
      void deleteForever(ctx.note!.id);
      ctx.app.closeNote();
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
      if (ok) void emptyTrash();
    },
  },

  // ---- Go ----
  {
    id: "go.scope",
    title: "Go to…",
    group: "Go",
    keywords: "open folder view show",
    variants: (ctx) => {
      const views: [Scope, string, React.ReactNode][] = [
        ["all", "Everything", <I.Pages width={16} height={16} />],
        ["flagged", "Flagged", <I.Flag width={16} height={16} />],
        ...(ctx.showAssistants ? [["assistants", "From assistants", <I.Spark width={16} height={16} />] as [Scope, string, React.ReactNode]] : []),
        ["notes", "Unfiled", dot()],
        ...ctx.folders.map((f): [Scope, string, React.ReactNode] => [f.id, f.name, dot(folderInk(f))]),
        ["trash", "Trash", <I.Trash width={16} height={16} />],
      ];
      return views.filter(([scope]) => scope !== ctx.scope).map(([scope, name, icon]) => ({ arg: scope, title: `Go to ${name}`, icon }));
    },
    run: (ctx, arg) => ctx.app.goTo(arg as Scope),
  },

  // ---- Folders ----
  {
    id: "folder.new",
    title: "New Folder",
    group: "Folder",
    icon: I.FolderPlus,
    keywords: "create add",
    run: (ctx) => ctx.app.newFolder(),
  },
  {
    id: "folder.rename",
    title: (ctx) => `Rename “${ctx.folder?.name}”`,
    group: "Folder",
    icon: I.Pencil,
    when: (ctx) => !!ctx.folder,
    run: (ctx) => ctx.app.renameFolder(),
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
    run: (ctx, arg) => setFolderColor(ctx.folder!.id, arg as FolderInk),
  },
  {
    id: "folder.delete",
    title: (ctx) => `Delete “${ctx.folder?.name}”`,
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

  // ---- App ----
  {
    id: "edit.undo",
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
    run: (ctx) => ctx.app.toggleCommandBar(),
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
    icon: I.Gear,
    keywords: "preferences options account",
    run: (ctx) => ctx.app.openSettings(),
  },
];

/** A note's title for menus and the ⌘K bar. */
export const titleOfNote = (ctx: CommandContext) => (ctx.note ? noteTitle(ctx.note.body) : "");
