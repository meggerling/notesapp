import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { EditorContent, getHTMLFromFragment, useEditor, useEditorState, type Editor as TEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Placeholder } from "@tiptap/extensions";
import { ASSISTANT_NAMES, folderInk } from "@quill/shared";
import type { LocalFolder, LocalNote } from "./db";
import { deleteForever, justCreated, moveNote, restoreNote, saveNoteBody, setPinned, setReminder, trashNote } from "./actions";
import * as I from "./icons";
import { ListTools, SORT_MODES, currentItemPriority, findItem, listAutoSort, type MoveDir, type Priority } from "./listTools";
import { BlockTools, Highlight, allHighlighted, blockSpan, indexAtPos, isHighlighted, selectedLines } from "./blockTools";
import { ITEM_TYPES, pickState, setPicks, togglePick, type PickState } from "./multiSelect";
import { isNative, settings } from "./settings";
import { ensureNotificationPermission } from "./notifications";
import { statsOf } from "./NoteList";
import { Menu, confirmDialog, keyLabel as key, toast } from "./ui";

interface MenuState {
  pos: number;
  anchor: DOMRect;
}

/** Open the note at one of its flagged items (from the Flagged view). */
export interface Reveal {
  noteId: string;
  index: number;
  text: string;
  /** Distinguishes asking twice for the same item. */
  at: number;
}

interface Props {
  note: LocalNote;
  folders: LocalFolder[];
  /** Where the back button goes on phones, e.g. "Everything". */
  backLabel: string;
  reveal: Reveal | null;
  onBack: () => void;
  onDeleted: () => void;
}

const presetFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const reminderFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export function Editor({ note, folders, backLabel, reveal, onBack, onDeleted }: Props) {
  const trashed = note.trashedAt !== null;
  const lastSaved = useRef(note.body);
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flush = useRef<() => void>(() => {});
  const scrollRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [moveMenu, setMoveMenu] = useState<DOMRect | null>(null);
  // The format capsule fades while typing, and comes back on pointer movement or a selection.
  const [typing, setTyping] = useState(false);
  // Checkmarks animate only once the note has loaded, not for items that were already checked.
  const [live, setLive] = useState(false);
  const [glow, setGlow] = useState<{ top: number; left: number; width: number; height: number; at: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [reminderAnchor, setReminderAnchor] = useState<DOMRect | null>(null);
  const closeReminder = useCallback(() => setReminderAnchor(null), []);
  const remindAt = note.remindAt ?? null;
  const now = useNow(30_000);
  const [focusAtEnd] = useState(() => justCreated.delete(note.id));

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Highlight,
      BlockTools,
      ListTools.configure({
        sinkChecked: () => settings.get().sinkChecked,
        onOpenMenu: (pos, anchor) => setMenu({ pos, anchor }),
      }),
      Placeholder.configure({
        // "Start writing…" only in a note that's no more than a title, not on every empty line.
        placeholder: ({ editor, node, pos }) =>
          pos === 0 && node.type.name === "heading" ? "Title" : editor.state.doc.childCount <= 2 ? "Start writing…" : "",
      }),
    ],
    content: note.body,
    editable: !trashed,
    autofocus: focusAtEnd ? "end" : false,
    onUpdate: ({ editor, transaction }) => {
      // Only real edits save. (setEditable also emits "update", and saving then would rewrite a note
      // an assistant wrote in the editor's own HTML, taking the credit away from it just by opening it.)
      if (!transaction.docChanged) return;
      clearTimeout(pending.current);
      if (editor.isFocused) setTyping(true);
      // Keep the document itself (it never changes once made) and serialize it with its
      // own schema. The editor may already be torn down when we flush on leaving the
      // note, and editor.getHTML() throws then: the edit was lost and the app crashed.
      const doc = editor.state.doc;
      const save = () => {
        pending.current = undefined;
        const html = getHTMLFromFragment(doc.content, doc.type.schema);
        if (html === lastSaved.current) return;
        lastSaved.current = html;
        void saveNoteBody(note.id, html);
      };
      flush.current = save;
      pending.current = setTimeout(save, 350);
    },
    onSelectionUpdate: ({ editor }) => {
      if (!editor.state.selection.empty) setTyping(false);
    },
  });

  // Save immediately when leaving the note.
  useEffect(
    () => () => {
      clearTimeout(pending.current);
      flush.current();
    },
    [],
  );

  useEffect(() => {
    const t = setTimeout(() => setLive(true), 400);
    return () => clearTimeout(t);
  }, []);

  // A newer version arrived via sync (another device, Claude, ChatGPT).
  useEffect(() => {
    if (!editor || note.body === lastSaved.current) return;
    if (editor.isFocused && pending.current) return; // user is mid-edit; their save will win
    lastSaved.current = note.body;
    editor.commands.setContent(note.body, { emitUpdate: false });
  }, [editor, note.body]);

  useEffect(() => editor?.setEditable(!trashed, false), [editor, trashed]);

  // Opened from the Flagged view: scroll to the item, put the cursor in it and light it up briefly.
  useEffect(() => {
    if (!editor || !reveal) return;
    const t = setTimeout(() => {
      const textOf = (li: Element) => (li.querySelector(":scope > div > p, :scope > p")?.textContent ?? "").replace(/\s+/g, " ").trim();
      const lis = Array.from(editor.view.dom.querySelectorAll("li[data-priority]"));
      const li =
        (lis[reveal.index] && textOf(lis[reveal.index]) === reveal.text ? lis[reveal.index] : lis.find((l) => textOf(l) === reveal.text)) ??
        lis[reveal.index];
      const scroller = scrollRef.current;
      if (!li || !scroller) return;
      const p = li.querySelector(":scope > div > p, :scope > p");
      if (p && editor.isEditable) {
        try {
          editor.chain().focus(editor.view.posAtDOM(p, p.childNodes.length), { scrollIntoView: false }).run();
        } catch {
          /* the item moved meanwhile: just scroll to it */
        }
      }
      li.scrollIntoView({ block: "center" });
      const r = li.getBoundingClientRect();
      const s = scroller.getBoundingClientRect();
      setGlow({ top: r.top - s.top + scroller.scrollTop, left: r.left - s.left - 8, width: r.width + 16, height: r.height, at: reveal.at });
    }, 80);
    return () => clearTimeout(t);
  }, [editor, reveal]);

  const picking = useEditorState({
    editor,
    selector: ({ editor: e }) => (e ? pickState(e.state) : null),
    equalityFn: (a, b) => a === b,
  });

  /** The items a menu opened at `pos` acts on together, if several: the picked ones, or a selection's lines. */
  const groupAt = (e: TEditor, pos: number): { lines: number[]; picking: boolean } | null => {
    const { active, picks } = pickState(e.state);
    if (active && picks.length > 1 && picks.includes(pos)) return { lines: picks, picking: true };
    const lines = menuLines(e, pos);
    return lines.length > 1 ? { lines, picking: false } : null;
  };
  const group = editor && menu ? groupAt(editor, menu.pos) : null;

  const folderOf = (id: string | null) => (id ? folders.find((f) => f.id === id) : undefined);
  const current = folderOf(note.folderId);

  return (
    <section className="editor-pane" onPointerMove={(e) => e.pointerType === "mouse" && setTyping(false)}>
      <header className="toolbar">
        <button className="icon-btn mobile-only back" onClick={onBack} aria-label={`Back to ${backLabel}`}>
          <I.Back /> <span>{backLabel}</span>
        </button>
        <span className="toolbar-spacer" />
        {trashed ? (
          <div className="toolbar-group">
            <button className="text-btn" onClick={() => void restoreNote(note.id)}>
              <I.Restore /> Recover
            </button>
            <button
              className="text-btn danger"
              onClick={async () => {
                const ok = await confirmDialog({
                  title: "Delete this note forever?",
                  message: "It will be removed from all your devices. This can't be undone.",
                  confirmLabel: "Delete",
                  destructive: true,
                });
                if (ok) {
                  void deleteForever(note.id);
                  onDeleted();
                }
              }}
            >
              Delete
            </button>
          </div>
        ) : (
          <div className="toolbar-group">
            <button
              className="move-btn"
              aria-haspopup="menu"
              aria-label={`Folder: ${current?.name ?? "Unfiled"}. Move to another folder`}
              title="Move to folder"
              onClick={(e) => setMoveMenu(e.currentTarget.getBoundingClientRect())}
            >
              <i className={"dot" + (current ? "" : " hollow")} data-ink={current ? folderInk(current) : undefined} />
              <span>{current?.name ?? "Unfiled"}</span>
              <I.Chevron width={14} height={14} />
            </button>
            <button
              className={"icon-btn" + (remindAt && remindAt > now ? " active" : "")}
              onClick={(e) => setReminderAnchor(e.currentTarget.getBoundingClientRect())}
              aria-haspopup="menu"
              aria-label={remindAt && remindAt > now ? `Reminder: ${reminderFmt.format(remindAt)}` : "Add reminder"}
              title="Reminder"
            >
              <I.Bell />
            </button>
            <button
              className={"icon-btn" + (note.pinned ? " active" : "")}
              onClick={() => void setPinned(note.id, !note.pinned)}
              aria-label={note.pinned ? "Unpin" : "Pin"}
              aria-pressed={note.pinned}
              title={note.pinned ? "Unpin" : "Pin"}
            >
              <I.Pin />
            </button>
            <button
              className="icon-btn"
              onClick={async () => {
                const undo = await trashNote(note.id);
                onDeleted();
                toast("Moved to the Trash", undo);
              }}
              aria-label="Move to Trash"
              title="Move to Trash"
            >
              <I.Trash />
            </button>
          </div>
        )}
      </header>
      <div className="editor-scroll" ref={scrollRef}>
        {trashed && <p className="trash-banner">This note is in the Trash. Recover it to edit.</p>}
        {remindAt && !trashed && (
          <button
            className={"reminder-chip" + (remindAt <= now ? " past" : "")}
            onClick={(e) => setReminderAnchor(e.currentTarget.getBoundingClientRect())}
          >
            <I.Bell width={14} height={14} /> {remindAt > now ? "Remind me" : "Reminded"} {reminderFmt.format(remindAt)}
          </button>
        )}
        <EditorContent editor={editor} className={"note-editor" + (live ? " live" : "")} />
        <NoteFooter note={note} />
        {glow && (
          <div
            key={glow.at}
            className="reveal-glow"
            style={{ top: glow.top, left: glow.left, width: glow.width, height: glow.height }}
            onAnimationEnd={() => setGlow(null)}
          />
        )}
      </div>
      {editor && !trashed && (picking?.active ? (
        <PickBar editor={editor} state={picking} onMenu={setMenu} />
      ) : (
        <FormatCapsule editor={editor} faded={typing} onFlagMenu={setMenu} />
      ))}
      {editor &&
        menu &&
        (group ? (
          <GroupMenu editor={editor} {...menu} {...group} onClose={closeMenu} />
        ) : ["listItem", "taskItem"].includes(editor.state.doc.nodeAt(menu.pos)?.type.name ?? "") ? (
          <ItemMenu editor={editor} {...menu} onClose={closeMenu} />
        ) : (
          <BlockMenu editor={editor} {...menu} onClose={closeMenu} />
        ))}
      {moveMenu && (
        <Menu anchor={moveMenu} onClose={() => setMoveMenu(null)} label="Move to folder" width={232}>
          <div className="menu-caption">Move to</div>
          {[null, ...folders].map((f) => {
            const id = f?.id ?? null;
            const here = id === note.folderId;
            return (
              <button
                key={id ?? "unfiled"}
                role="menuitem"
                className="menu-item"
                aria-current={here || undefined}
                onClick={async () => {
                  setMoveMenu(null);
                  if (here) return;
                  const undo = await moveNote(note.id, id);
                  toast(`Moved to ${f?.name ?? "Unfiled"}`, undo);
                }}
              >
                <i className={"dot" + (f ? "" : " hollow")} data-ink={f ? folderInk(f) : undefined} />
                <span className="menu-label">{f?.name ?? "Unfiled"}</span>
                {here && <I.Check className="menu-check" width={16} height={16} />}
              </button>
            );
          })}
        </Menu>
      )}
      {reminderAnchor && <ReminderMenu noteId={note.id} remindAt={remindAt} anchor={reminderAnchor} onClose={closeReminder} />}
    </section>
  );
}

// ---------- Footer -----------------------------------------------------------

function useNow(every: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

function ago(t: number, now: number): string {
  const min = Math.round((now - t) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  return "on " + new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function edited(t: number): string {
  const d = new Date(t);
  const today = new Date();
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === today.toDateString()) return time;
  const day = d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(d.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
  return `${day}, ${time}`;
}

/** When it was edited, how long it is and whether it has synced; and which assistant changed it. */
function NoteFooter({ note }: { note: LocalNote }) {
  const now = useNow(60_000);
  const { token } = useSyncExternalStore(settings.subscribe, settings.get);
  const words = statsOf(note).words;
  const sync = !token ? "On this device" : note.dirty ? "Waiting to sync" : "Synced";
  return (
    <footer className="note-footer">
      {note.editedBy && (
        <p className="by">
          <I.Spark width={13} height={13} /> {ASSISTANT_NAMES[note.editedBy]} changed this note {ago(note.updatedAt, now)}
        </p>
      )}
      <p>
        Edited {edited(note.updatedAt)} · {words} {words === 1 ? "word" : "words"} · {sync}
      </p>
    </footer>
  );
}

// ---------- Format capsule ---------------------------------------------------

function FormatCapsule({ editor, faded, onFlagMenu }: { editor: TEditor; faded: boolean; onFlagMenu: (m: MenuState) => void }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      title: e.isActive("heading", { level: 1 }),
      heading: e.isActive("heading", { level: 2 }),
      bold: e.isActive("bold"),
      italic: e.isActive("italic"),
      strike: e.isActive("strike"),
      bullets: e.isActive("bulletList"),
      tasks: e.isActive("taskList"),
      priority: currentItemPriority(e.state),
    }),
  });
  const c = () => editor.chain().focus();
  const btn = (label: string, on: boolean, run: () => void, child: React.ReactNode, cls = "", keys?: string) => (
    <button
      className={`cap-btn ${cls}${on ? " active" : ""}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
      aria-label={label}
      title={keys ? `${label} (${keys})` : label}
      aria-pressed={on}
    >
      {child}
    </button>
  );
  return (
    <div className={"capsule" + (faded ? " faded" : "")} role="toolbar" aria-label="Formatting">
      {btn("Title", s.title, () => c().toggleHeading({ level: 1 }).run(), <span className="glyph serif">T</span>)}
      {btn("Heading", s.heading, () => c().toggleHeading({ level: 2 }).run(), <span className="glyph serif sm">H</span>, "hide-narrow")}
      {btn("Bold", s.bold, () => c().toggleBold().run(), <b className="glyph">B</b>, "", key("⌘B", "Ctrl+B"))}
      {btn("Italic", s.italic, () => c().toggleItalic().run(), <i className="glyph">I</i>, "", key("⌘I", "Ctrl+I"))}
      {btn("Strikethrough", s.strike, () => c().toggleStrike().run(), <s className="glyph">S</s>, "hide-narrow")}
      <span className="cap-sep" aria-hidden="true" />
      {btn("Bulleted list", s.bullets, () => c().toggleBulletList().run(), <I.ListIcon />)}
      {btn("Checklist", s.tasks, () => c().toggleTaskList().run(), <I.Checklist />)}
      {s.priority !== undefined && (
        <button
          className={"cap-btn flag-btn" + (s.priority ? ` flag-${s.priority}` : "")}
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            const pos = editor.state.selection.$from;
            for (let d = pos.depth; d > 0; d--) {
              if (["listItem", "taskItem"].includes(pos.node(d).type.name)) {
                onFlagMenu({ pos: pos.before(d), anchor: e.currentTarget.getBoundingClientRect() });
                return;
              }
            }
          }}
          aria-label="Flag item"
          title="Flag item"
        >
          <I.Flag />
        </button>
      )}
    </div>
  );
}

const FLAGS: { p: Priority; label: string; keys: string }[] = [
  { p: "red", label: "Red", keys: key("⌥⌘1", "Ctrl+Alt+1") },
  { p: "yellow", label: "Yellow", keys: key("⌥⌘2", "Ctrl+Alt+2") },
  { p: "green", label: "Green", keys: key("⌥⌘3", "Ctrl+Alt+3") },
];

const MOVES: { dir: MoveDir; label: string; keys: string }[] = [
  { dir: "up", label: "Move Up", keys: key("⇧⌘↑", "Ctrl+Shift+↑") },
  { dir: "down", label: "Move Down", keys: key("⇧⌘↓", "Ctrl+Shift+↓") },
  { dir: "top", label: "Move to Top", keys: key("⌥⇧⌘↑", "Ctrl+Shift+Alt+↑") },
  { dir: "bottom", label: "Move to Bottom", keys: key("⌥⇧⌘↓", "Ctrl+Shift+Alt+↓") },
];

/** Options for one list item (from its handle or a right-click): flag, move, delete. */
function ItemMenu({ editor, pos, anchor, onClose }: MenuState & { editor: TEditor; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const node = editor.state.doc.nodeAt(pos);
  const [sorting, setSorting] = useState(false);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    // Defer so the click that opened the menu doesn't close it.
    const t = setTimeout(() => document.addEventListener("pointerdown", down));
    document.addEventListener("keydown", esc);
    editor.on("update", onClose);
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", esc);
      editor.off("update", onClose);
    };
  }, [editor, onClose]);

  if (!node) return null;
  const priority = node.attrs.priority as Priority | null;
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - 228));
  const below = anchor.bottom + 450 < window.innerHeight;
  const style = below ? { left, top: anchor.bottom + 4 } : { left, bottom: window.innerHeight - anchor.top + 4 };
  const list = findItem(editor.state.doc, 0, pos)?.list;
  const auto = list ? listAutoSort(list) : null;
  // A list kept in an order of its own (not just by flag) can't be rearranged by hand.
  const fixed = !!auto && auto !== "priority";

  if (sorting && list) {
    const last = list.attrs.sortBy as string | null;
    return (
      <div className="item-menu" ref={ref} style={style} role="menu" aria-label="Sort list">
        <button role="menuitem" className="menu-back" onClick={() => setSorting(false)}>
          <span className="menu-with-swatch">
            <I.Chevron width={16} height={16} style={{ transform: "rotate(90deg)" }} />
            Sort List
          </span>
        </button>
        <button
          role="menuitemcheckbox"
          aria-checked={!!auto}
          onClick={run(() => editor.chain().focus().setListAutoSort(!auto, pos).run())}
          title="Keep this list in order as items are added, edited, flagged or checked"
        >
          Keep Sorted
          <i className={"switch" + (auto ? " on" : "")} aria-hidden="true" />
        </button>
        <div className="menu-caption">{auto ? "Keep sorted by" : "Sort once by"}</div>
        {SORT_MODES.map(({ mode, label }) => {
          const on = auto ? auto === mode : last === mode;
          return (
            <button
              key={mode}
              role={auto ? "menuitemradio" : "menuitem"}
              aria-checked={auto ? on : undefined}
              onClick={run(() =>
                auto ? editor.chain().focus().setListAutoSort(true, pos, mode).run() : editor.chain().focus().sortList(mode, pos).run(),
              )}
            >
              {label}
              {on && <I.Check className="menu-check" width={16} height={16} />}
            </button>
          );
        })}
        {!auto && (
          <button role="menuitem" disabled={!editor.can().reverseList(pos)} onClick={run(() => editor.chain().focus().reverseList(pos).run())}>
            Reverse Order
          </button>
        )}
        <p className="menu-hint">
          Flagged items stay on top{settings.get().sinkChecked ? " and checked items at the bottom" : ""}; the rest sort
          within. Sub-items move with their item.
        </p>
      </div>
    );
  }

  return (
    <div className="item-menu" ref={ref} style={style} role="menu">
      <div className="flag-row">
        {FLAGS.map(({ p, label, keys }) => (
          <button
            key={p}
            className={`flag-swatch flag-${p}` + (priority === p ? " on" : "")}
            onClick={run(() => editor.chain().focus().setItemPriority(priority === p ? null : p, pos).run())}
            aria-label={`${label} flag`}
            aria-pressed={priority === p}
            title={`${label} flag (${keys})`}
          >
            <I.Flag width={16} height={16} />
          </button>
        ))}
        <button
          className="flag-swatch flag-none"
          disabled={!priority}
          onClick={run(() => editor.chain().focus().setItemPriority(null, pos).run())}
          aria-label="Clear flag"
          title={`Clear flag (${key("⌥⌘0", "Ctrl+Alt+0")})`}
        >
          ✕
        </button>
      </div>
      <HighlightButton editor={editor} pos={pos} run={run} />
      {MOVES.map(({ dir, label, keys }) => (
        <button
          key={dir}
          role="menuitem"
          disabled={fixed || !editor.can().moveListItem(dir, pos)}
          onClick={run(() => editor.chain().focus().moveListItem(dir, pos).run())}
        >
          {label} <kbd>{keys}</kbd>
        </button>
      ))}
      <button role="menuitem" disabled={!editor.can().indentItem(pos)} onClick={run(() => editor.chain().focus().indentItem(pos).run())}>
        Nest Under Item Above <kbd>⇥</kbd>
      </button>
      <button
        role="menuitem"
        disabled={!editor.can().outdentListItem(pos)}
        onClick={run(() => editor.chain().focus().outdentListItem(pos).run())}
      >
        Move Out a Level <kbd>⇧⇥</kbd>
      </button>
      <button role="menuitem" aria-haspopup="menu" onClick={() => setSorting(true)}>
        Sort List…
        <span className="menu-sort-state">
          {auto ? `Auto · ${SORT_MODES.find((m) => m.mode === auto)?.label}` : ""}
          <I.Chevron width={14} height={14} style={{ transform: "rotate(-90deg)" }} />
        </span>
      </button>
      {editor.state.doc.nodeAt(pos)?.type.name === "taskItem" ? (
        <button role="menuitem" onClick={run(() => editor.chain().focus().setItemKind("bullet", pos).run())}>
          Turn into Bullet
        </button>
      ) : (
        <button role="menuitem" onClick={run(() => editor.chain().focus().setItemKind("task", pos).run())}>
          Turn into Checkbox
        </button>
      )}
      <SelectMultipleButton editor={editor} pos={pos} run={run} />
      <button role="menuitem" className="danger" onClick={run(() => editor.chain().focus().deleteListItem(pos).run())}>
        Delete Item
      </button>
      <p className="menu-hint">
        Drag the handle to move an item · right-click any item for this menu · type <code>!!!</code>,{" "}
        <code>!!</code> or <code>!</code> at the start of an item to flag it · Tab nests an item under the one
        above; <code>-</code> or <code>[ ]</code> at its start makes it a bullet or a checkbox
      </p>
    </div>
  );
}

/** Closes on an outside click, Escape or any edit; places the menu below its anchor if it fits. */
function useFloatingMenu(editor: TEditor, anchor: DOMRect, onClose: () => void, height: number) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const t = setTimeout(() => document.addEventListener("pointerdown", down));
    document.addEventListener("keydown", esc);
    editor.on("update", onClose);
    return () => {
      clearTimeout(t);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", esc);
      editor.off("update", onClose);
    };
  }, [editor, onClose]);
  const left = Math.max(8, Math.min(anchor.left, window.innerWidth - 228));
  const below = anchor.bottom + height < window.innerHeight;
  const style = below ? { left, top: anchor.bottom + 4 } : { left, bottom: window.innerHeight - anchor.top + 4 };
  return { ref, style };
}

/** Starts picking several items with this one, or adds it to (or takes it out of) the picked ones. */
function SelectMultipleButton({ editor, pos, run }: { editor: TEditor; pos: number; run: (fn: () => void) => () => void }) {
  const { active, picks } = pickState(editor.state);
  const picked = picks.includes(pos);
  return (
    <button role="menuitem" onClick={run(() => editor.view.dispatch(togglePick(editor.state, pos)))}>
      <span className="menu-with-swatch">
        <i className={"ms-swatch" + (picked ? " on" : "")} aria-hidden="true" />
        {!active ? "Select Multiple" : picked ? "Remove from Selection" : "Add to Selection"}
      </span>
    </button>
  );
}

function HighlightButton({ editor, pos, run }: { editor: TEditor; pos: number; run: (fn: () => void) => () => void }) {
  const on = isHighlighted(editor.state.doc, pos);
  return (
    <button
      role="menuitemcheckbox"
      aria-checked={on}
      disabled={!editor.can().toggleBlockHighlight(pos)}
      onClick={run(() => editor.chain().focus().toggleBlockHighlight(pos).run())}
    >
      <span className="menu-with-swatch">
        <i className={"highlight-swatch" + (on ? " on" : "")} aria-hidden="true" />
        {on ? "Remove Highlight" : "Highlight"}
      </span>
      <kbd>{key("⇧⌘E", "Ctrl+Shift+E")}</kbd>
    </button>
  );
}

/**
 * The lines a menu acts on: every line the selection touches, when it spans several
 * and the menu was opened on one of them (otherwise just the one line, so empty here).
 */
function menuLines(editor: TEditor, pos: number): number[] {
  const { state } = editor;
  const lines = selectedLines(state);
  const node = state.doc.nodeAt(pos);
  if (!node || lines.length < 2) return [];
  const { from, to } = state.selection;
  return pos < to && pos + node.nodeSize > from ? lines : [];
}

/**
 * Options for several items at once: the picked ones ("Select Multiple"), or the lines a
 * selection spans. Flag, highlight, nest, move out, change kind or delete them all.
 */
function GroupMenu({
  editor,
  anchor,
  lines,
  picking,
  onClose,
}: MenuState & { editor: TEditor; lines: number[]; picking: boolean; onClose: () => void }) {
  const { ref, style } = useFloatingMenu(editor, anchor, onClose, 420);
  const doc = editor.state.doc;
  const items = lines.filter((p) => ITEM_TYPES.has(doc.nodeAt(p)?.type.name ?? ""));
  const flags = items.map((p) => (doc.nodeAt(p)!.attrs.priority as Priority | null) ?? null);
  const shared = flags.length > 0 && flags.every((f) => f === flags[0]) ? flags[0] : undefined;
  const kinds = new Set(items.map((p) => doc.nodeAt(p)!.type.name));
  const on = allHighlighted(doc, lines);
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const onlyItems = items.length === lines.length;
  const what = onlyItems ? `${lines.length} items` : `${lines.length} lines`;
  const c = () => editor.chain().focus();

  return (
    <div className="item-menu" ref={ref} style={style} role="menu" aria-label={`Options for ${what}`}>
      <div className="menu-caption">{what} selected</div>
      {items.length > 0 && (
        <div className="flag-row">
          {FLAGS.map(({ p, label, keys }) => (
            <button
              key={p}
              className={`flag-swatch flag-${p}` + (shared === p ? " on" : "")}
              onClick={run(() => c().setItemsPriority(shared === p ? null : p, items).run())}
              aria-label={`${label} flag on ${items.length} items`}
              aria-pressed={shared === p}
              title={`${label} flag (${keys})`}
            >
              <I.Flag width={16} height={16} />
            </button>
          ))}
          <button
            className="flag-swatch flag-none"
            disabled={flags.every((f) => !f)}
            onClick={run(() => c().setItemsPriority(null, items).run())}
            aria-label="Clear flags"
            title={`Clear flags (${key("⌥⌘0", "Ctrl+Alt+0")})`}
          >
            ✕
          </button>
        </div>
      )}
      <button
        role="menuitemcheckbox"
        aria-checked={on}
        disabled={!editor.can().toggleLinesHighlight(lines)}
        onClick={run(() => c().toggleLinesHighlight(lines).run())}
      >
        <span className="menu-with-swatch">
          <i className={"highlight-swatch" + (on ? " on" : "")} aria-hidden="true" />
          {on ? "Remove Highlight" : "Highlight All"}
        </span>
      </button>
      {items.length > 0 && (
        <>
          <button role="menuitem" disabled={!editor.can().shiftItems("in", items)} onClick={run(() => c().shiftItems("in", items).run())}>
            Nest Under Item Above <kbd>⇥</kbd>
          </button>
          <button role="menuitem" onClick={run(() => c().shiftItems("out", items).run())}>
            Move Out a Level <kbd>⇧⇥</kbd>
          </button>
          {kinds.has("listItem") && (
            <button role="menuitem" onClick={run(() => c().setItemsKind("task", items).run())}>
              Turn into Checkboxes
            </button>
          )}
          {kinds.has("taskItem") && (
            <button role="menuitem" onClick={run(() => c().setItemsKind("bullet", items).run())}>
              Turn into Bullets
            </button>
          )}
        </>
      )}
      {picking ? (
        <button role="menuitem" onClick={run(() => editor.view.dispatch(setPicks(editor.state.tr, false)))}>
          Done Selecting
        </button>
      ) : (
        items.length > 1 && (
          <button role="menuitem" onClick={run(() => editor.view.dispatch(setPicks(editor.state.tr, true, items)))}>
            <span className="menu-with-swatch">
              <i className="ms-swatch on" aria-hidden="true" />
              Select These Items
            </span>
          </button>
        )
      )}
      {items.length > 0 && (picking || onlyItems) && (
        <button
          role="menuitem"
          className="danger"
          onClick={run(() => {
            c()
              .deleteItems(items)
              .command(({ tr }) => {
                setPicks(tr, false);
                return true;
              })
              .run();
            toast(`${items.length} items deleted`, () => editor.chain().focus().undo().run());
          })}
        >
          Delete {items.length} Items
        </button>
      )}
      <p className="menu-hint">
        {picking
          ? "Drag the handle of any selected item to move them all; they land together where you drop them."
          : "Drag the handle to move them together. Tab and Shift-Tab nest or un-nest them all."}
        {items.length > 0 && !onlyItems ? " Flags apply to the list items." : ""}
      </p>
    </div>
  );
}

/** While picking items: how many, their options, select all, and Done (or Escape). */
function PickBar({ editor, state, onMenu }: { editor: TEditor; state: PickState; onMenu: (m: MenuState) => void }) {
  const n = state.picks.length;
  const done = useCallback(() => editor.view.dispatch(setPicks(editor.state.tr, false)), [editor]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      // An open menu takes Escape first.
      if (e.key === "Escape" && !document.querySelector(".item-menu")) done();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [done]);
  const all = () => {
    const picks: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (ITEM_TYPES.has(node.type.name)) picks.push(pos);
      return true;
    });
    editor.view.dispatch(setPicks(editor.state.tr, true, picks));
  };
  return (
    <div className="capsule pick-bar" role="toolbar" aria-label="Selected items">
      <span className="pick-count" aria-live="polite">
        {n === 0 ? "Tick the items to select" : `${n} ${n === 1 ? "item" : "items"} selected`}
      </span>
      <button
        className="cap-btn pick-text"
        disabled={n === 0}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => onMenu({ pos: state.picks[0], anchor: e.currentTarget.getBoundingClientRect() })}
      >
        Options
      </button>
      <button className="cap-btn pick-text" onMouseDown={(e) => e.preventDefault()} onClick={all}>
        All
      </button>
      <button className="cap-btn pick-text pick-done" onMouseDown={(e) => e.preventDefault()} onClick={done}>
        Done
      </button>
    </div>
  );
}

type TurnInto = "paragraph" | "h2" | "h3" | "bullets" | "tasks";
const TURN_INTO: { to: TurnInto; label: string }[] = [
  { to: "paragraph", label: "Text" },
  { to: "h2", label: "Heading" },
  { to: "h3", label: "Subheading" },
  { to: "bullets", label: "Bulleted List" },
  { to: "tasks", label: "Checklist" },
];

/** Options for a paragraph, heading (with its section) or other block, from its handle. */
function BlockMenu({ editor, pos, anchor, onClose }: MenuState & { editor: TEditor; onClose: () => void }) {
  const { ref, style } = useFloatingMenu(editor, anchor, onClose, 380);
  const doc = editor.state.doc;
  const node = doc.nodeAt(pos);
  const index = indexAtPos(doc, pos);
  if (!node || index < 0) return null;
  const isHeading = node.type.name === "heading";
  const [start, end] = blockSpan(doc, index);
  const section = isHeading && end - start > 1;
  const textblock = node.type.name === "paragraph" || isHeading;
  const kind: TurnInto | null =
    node.type.name === "paragraph" ? "paragraph" : isHeading ? (node.attrs.level === 3 ? "h3" : "h2") : null;
  const run = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const turnInto = (to: TurnInto) => {
    const c = editor.chain().focus().setTextSelection(pos + node.nodeSize - 1);
    if (to === "paragraph") c.setParagraph().run();
    else if (to === "h2") c.setHeading({ level: 2 }).run();
    else if (to === "h3") c.setHeading({ level: 3 }).run();
    else if (to === "bullets") c.setParagraph().toggleBulletList().run();
    else c.setParagraph().toggleTaskList().run();
  };
  const noun = section ? "Section" : isHeading ? "Heading" : "Block";

  return (
    <div className="item-menu" ref={ref} style={style} role="menu" aria-label={`${noun} options`}>
      {textblock && (
        <>
          <div className="menu-caption">Turn into</div>
          <div className="turn-row">
            {TURN_INTO.map(({ to, label }) => (
              <button
                key={to}
                className={"turn-chip" + (kind === to ? " on" : "")}
                aria-pressed={kind === to}
                onClick={run(() => turnInto(to))}
              >
                {label}
              </button>
            ))}
          </div>
        </>
      )}
      <HighlightButton editor={editor} pos={pos} run={run} />
      <button
        role="menuitem"
        disabled={!editor.can().moveBlock("up", pos)}
        onClick={run(() => editor.chain().focus().moveBlock("up", pos).run())}
      >
        Move {section ? "Section " : ""}Up
      </button>
      <button
        role="menuitem"
        disabled={!editor.can().moveBlock("down", pos)}
        onClick={run(() => editor.chain().focus().moveBlock("down", pos).run())}
      >
        Move {section ? "Section " : ""}Down
      </button>
      <button role="menuitem" onClick={run(() => editor.chain().focus().duplicateBlock(pos).run())}>
        Duplicate {noun}
      </button>
      <button
        role="menuitem"
        className="danger"
        onClick={run(() => {
          editor.chain().focus().deleteBlock(pos).run();
          if (section) toast("Section deleted", () => editor.chain().focus().undo().run());
        })}
      >
        Delete {noun}
      </button>
      <p className="menu-hint">
        {section
          ? "Drag the handle to move this heading together with everything under it."
          : "Drag the handle to move this anywhere in the note."}
      </p>
    </div>
  );
}

/** "YYYY-MM-DDTHH:mm" in local time, for <input type="datetime-local">. */
function toLocalInput(ms: number): string {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

function reminderPresets(now = new Date()): { label: string; at: number }[] {
  const at = (days: number, hour: number) => {
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const presets: { label: string; at: number }[] = [];
  const later = new Date(now.getTime() + 3 * 3600_000);
  later.setMinutes(0, 0, 0);
  if (later.getDate() === now.getDate() && later.getHours() <= 21) presets.push({ label: "Later Today", at: later.getTime() });
  presets.push({ label: "Tomorrow Morning", at: at(1, 9) });
  const toMonday = ((8 - now.getDay()) % 7) || 7;
  presets.push({ label: "Next Week", at: at(toMonday, 9) });
  return presets;
}

/** Set, change or remove a note's reminder. */
function ReminderMenu({
  noteId,
  remindAt,
  anchor,
  onClose,
}: {
  noteId: string;
  remindAt: number | null;
  anchor: DOMRect;
  onClose: () => void;
}) {
  const [custom, setCustom] = useState(() => toLocalInput(remindAt && remindAt > Date.now() ? remindAt : Date.now() + 3600_000));
  const customAt = new Date(custom).getTime();

  const set = async (at: number | null) => {
    onClose();
    await setReminder(noteId, at);
    if (at === null) return toast("Reminder removed");
    toast(`Reminder set for ${reminderFmt.format(at)}`);
    if (isNative && !(await ensureNotificationPermission())) {
      void confirmDialog({
        title: "Notifications are off",
        message: "To get reminders, turn on notifications for ProperNotes in the iPhone's Settings app.",
        confirmLabel: "OK",
      });
    }
  };

  return (
    <Menu anchor={anchor} onClose={onClose} label="Reminder" width={272}>
      <div className="menu-caption">Remind me</div>
      {reminderPresets().map((p) => (
        <button key={p.label} role="menuitem" className="menu-item" onClick={() => void set(p.at)}>
          <span className="menu-label">{p.label}</span>
          <span className="menu-meta">{presetFmt.format(p.at)}</span>
        </button>
      ))}
      <div className="menu-sep" />
      <form
        className="reminder-custom"
        onSubmit={(e) => {
          e.preventDefault();
          if (customAt > Date.now()) void set(customAt);
        }}
      >
        <input
          type="datetime-local"
          value={custom}
          min={toLocalInput(Date.now())}
          onChange={(e) => setCustom(e.target.value)}
          aria-label="Reminder date and time"
        />
        <button type="submit" className="text-btn" disabled={!(customAt > Date.now())}>
          Set
        </button>
      </form>
      {remindAt !== null && (
        <>
          <div className="menu-sep" />
          <button role="menuitem" className="menu-item danger" onClick={() => void set(null)}>
            <I.Bell width={16} height={16} />
            <span className="menu-label">Remove Reminder</span>
          </button>
        </>
      )}
      {!isNative && <p className="menu-hint">Reminders appear as notifications on your iPhone.</p>}
    </Menu>
  );
}
