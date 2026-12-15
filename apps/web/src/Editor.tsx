import { useEffect, useRef } from "react";
import { EditorContent, useEditor, useEditorState, type Editor as TEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Placeholder } from "@tiptap/extensions";
import type { LocalFolder, LocalNote } from "./db";
import { deleteForever, moveNote, restoreNote, saveNoteBody, setPinned, trashNote } from "./actions";
import * as I from "./icons";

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

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({
        placeholder: ({ node, pos }) => (pos === 0 && node.type.name === "heading" ? "Title" : "Start writing…"),
      }),
    ],
    content: note.body,
    editable: !trashed,
    autofocus: note.body === "<h1></h1>" ? "start" : false,
    onUpdate: ({ editor }) => {
      clearTimeout(pending.current);
      const save = () => {
        pending.current = undefined;
        const html = editor.getHTML();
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
            {editor && <FormatBar editor={editor} />}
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
    </section>
  );
}

function FormatBar({ editor }: { editor: TEditor }) {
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
    </div>
  );
}
