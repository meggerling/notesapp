import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, getHTMLFromFragment, useEditor, useEditorState, type Editor as TEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Placeholder } from "@tiptap/extensions";
import type { LocalFolder, LocalNote } from "./db";
import { deleteForever, moveNote, restoreNote, saveNoteBody, setPinned, trashNote } from "./actions";
import * as I from "./icons";
import { ListTools, currentItemPriority, type Priority } from "./listTools";
import { settings } from "./settings";

interface MenuState {
  pos: number;
  anchor: DOMRect;
}
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const key = (mac: string, other: string) => (isMac ? mac : other);

interface Props {
  note: LocalNote;
  folders: LocalFolder[];
  onBack: () => void;
  onDeleted: () => void;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "long", timeStyle: "short" });

export function Editor({ note, folders, onBack, onDeleted }: Props) {
  const trashed = note.trashedAt !== null;
  const lastSaved = useRef(note.body);
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flush = useRef<() => void>(() => {});
  const [menu, setMenu] = useState<MenuState | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      ListTools.configure({
        sinkChecked: () => settings.get().sinkChecked,
        onOpenMenu: (pos, anchor) => setMenu({ pos, anchor }),
      }),
      Placeholder.configure({
        placeholder: ({ node, pos }) => (pos === 0 && node.type.name === "heading" ? "Title" : "Start writing…"),
      }),
    ],
    content: note.body,
    editable: !trashed,
    autofocus: note.body === "<h1></h1>" ? "start" : false,
    onUpdate: ({ editor }) => {
      clearTimeout(pending.current);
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
  });

  // Save immediately when leaving the note.
  useEffect(
    () => () => {
      clearTimeout(pending.current);
      flush.current();
    },
    [],
  );

  // A newer version arrived via sync (another device, Claude, ChatGPT).
  useEffect(() => {
    if (!editor || note.body === lastSaved.current) return;
    if (editor.isFocused && pending.current) return; // user is mid-edit; their save will win
    lastSaved.current = note.body;
    editor.commands.setContent(note.body, { emitUpdate: false });
  }, [editor, note.body]);

  useEffect(() => editor?.setEditable(!trashed), [editor, trashed]);

  return (
    <section className="editor-pane">
      <header className="toolbar">
        <button className="icon-btn mobile-only back" onClick={onBack} aria-label="Back">
          <I.Back /> <span>Notes</span>
        </button>
        {trashed ? (
          <div className="toolbar-group">
            <button className="text-btn" onClick={() => void restoreNote(note.id)}>
              <I.Restore /> Recover
            </button>
            <button
              className="text-btn danger"
              onClick={() => {
                if (confirm("Delete this note permanently? This can't be undone.")) {
                  void deleteForever(note.id);
                  onDeleted();
                }
              }}
            >
              Delete
            </button>
          </div>
        ) : (
          <>
            {editor && <FormatBar editor={editor} onFlagMenu={setMenu} />}
            <div className="toolbar-group">
              <select
                className="folder-select"
                value={note.folderId ?? ""}
                onChange={(e) => void moveNote(note.id, e.target.value || null)}
                aria-label="Folder"
              >
                <option value="">Notes</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <button
                className={"icon-btn" + (note.pinned ? " active" : "")}
                onClick={() => void setPinned(note.id, !note.pinned)}
                aria-label={note.pinned ? "Unpin" : "Pin"}
                title={note.pinned ? "Unpin" : "Pin"}
              >
                <I.Pin />
              </button>
              <button
                className="icon-btn"
                onClick={() => {
                  void trashNote(note.id);
                  onDeleted();
                }}
                aria-label="Delete"
                title="Delete"
              >
                <I.Trash />
              </button>
            </div>
          </>
        )}
      </header>
      <div className="editor-scroll">
        <p className="note-date">{dateFmt.format(note.updatedAt)}</p>
        {trashed && <p className="trash-banner">This note is in Recently Deleted. Recover it to edit.</p>}
        <EditorContent editor={editor} className="note-editor" />
      </div>
      {editor && menu && <ItemMenu editor={editor} {...menu} onClose={closeMenu} />}
    </section>
  );
}

function FormatBar({ editor, onFlagMenu }: { editor: TEditor; onFlagMenu: (m: MenuState) => void }) {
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
  const btn = (label: string, on: boolean, run: () => void, child: React.ReactNode, cls = "") => (
    <button
      className={`icon-btn ${cls}${on ? " active" : ""}`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
      aria-label={label}
      title={label}
      aria-pressed={on}
    >
      {child}
    </button>
  );
  return (
    <div className="toolbar-group format">
      {btn("Title", s.title, () => c().toggleHeading({ level: 1 }).run(), <b className="glyph">Aa</b>)}
      {btn("Heading", s.heading, () => c().toggleHeading({ level: 2 }).run(), <b className="glyph sm">H</b>, "hide-narrow")}
      {btn("Bold", s.bold, () => c().toggleBold().run(), <b className="glyph">B</b>)}
      {btn("Italic", s.italic, () => c().toggleItalic().run(), <i className="glyph">I</i>, "hide-narrow")}
      {btn("Strikethrough", s.strike, () => c().toggleStrike().run(), <s className="glyph">S</s>, "hide-narrow")}
      {btn("Bulleted list", s.bullets, () => c().toggleBulletList().run(), <I.ListIcon />)}
      {btn("Checklist", s.tasks, () => c().toggleTaskList().run(), <I.Checklist />)}
      {s.priority !== undefined && (
        <button
          className={"icon-btn flag-btn" + (s.priority ? ` flag-${s.priority}` : "")}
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

/** Options for one list item: flag colour, move to top/bottom, delete. */
function ItemMenu({ editor, pos, anchor, onClose }: MenuState & { editor: TEditor; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const node = editor.state.doc.nodeAt(pos);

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
  const below = anchor.bottom + 260 < window.innerHeight;
  const style = below ? { left, top: anchor.bottom + 4 } : { left, bottom: window.innerHeight - anchor.top + 4 };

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
      <button
        role="menuitem"
        disabled={!editor.can().moveListItem("top", pos)}
        onClick={run(() => editor.chain().focus().moveListItem("top", pos).run())}
      >
        Move to Top <kbd>{key("⌥⇧⌘↑", "Ctrl+Shift+Alt+↑")}</kbd>
      </button>
      <button
        role="menuitem"
        disabled={!editor.can().moveListItem("bottom", pos)}
        onClick={run(() => editor.chain().focus().moveListItem("bottom", pos).run())}
      >
        Move to Bottom <kbd>{key("⌥⇧⌘↓", "Ctrl+Shift+Alt+↓")}</kbd>
      </button>
      <button role="menuitem" className="danger" onClick={run(() => editor.chain().focus().deleteListItem(pos).run())}>
        Delete Item
      </button>
      <p className="menu-hint">
        Drag the handle to reorder · {key("⇧⌘↑/↓", "Ctrl+Shift+↑/↓")} moves one place · type <code>!!!</code>,{" "}
        <code>!!</code> or <code>!</code> at the start of an item to flag it
      </p>
    </div>
  );
}
