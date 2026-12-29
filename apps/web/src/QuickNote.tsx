/**
 * The Mac app's Quick Note (docs/ux-plan.md, Phase 7d): a small window over any app, opened by a shortcut
 * that works everywhere (⌃⌥⌘N unless changed in Settings). It's this web app at #quick-note, in the
 * same session as the main window, so the note it adds is in the list there at once and syncs like any other.
 *
 * What's typed is kept until it's added (⌘Return): closing the window (Esc) only hides it.
 */
import { useEffect, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { Placeholder } from "@tiptap/extensions";
import { Extension } from "@tiptap/core";
import { useLiveQuery } from "dexie-react-hooks";
import { noteTitle, sortFolders } from "@quill/shared";
import { createNote } from "./actions";
import { db } from "./db";
import { quickNoteBody } from "./captureText";

const DRAFT = "quill.quickNote.draft";
const FOLDER = "quill.quickNote.folder";

/** Hides the window: the Mac app keeps it, for next time. (A tab the page didn't open stays open.) */
const dismiss = () => {
  const hide = window.quillDesktop?.quickNote?.hide;
  if (hide) hide();
  else window.close();
};

export function QuickNote() {
  const folders = useLiveQuery(async () => sortFolders(await db.folders.filter((f) => !f.deleted && !f.query).toArray()), []);
  const [folderId, setFolderId] = useState<string>(() => localStorage.getItem(FOLDER) ?? "");
  const [added, setAdded] = useState<string | null>(null);
  const save = useRef<() => void>(() => {});
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Placeholder.configure({
        placeholder: ({ pos, editor }) => (pos === 0 ? "Title" : editor.state.doc.childCount <= 2 ? "Jot it down…" : ""),
      }),
      Extension.create({
        name: "quickNoteKeys",
        addKeyboardShortcuts: () => ({
          "Mod-Enter": () => (save.current(), true),
          Escape: () => (dismiss(), true),
        }),
      }),
    ],
    content: localStorage.getItem(DRAFT) || "",
    autofocus: "end",
    onUpdate: ({ editor }) => {
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => {
        if (editor.isEmpty) localStorage.removeItem(DRAFT);
        else localStorage.setItem(DRAFT, editor.getHTML());
      }, 300);
    },
  });

  // A folder that's gone (deleted on another device) means Unfiled.
  const place = folders?.some((f) => f.id === folderId) ? folderId : "";

  save.current = () => {
    if (!editor || added) return;
    if (editor.isEmpty) return dismiss();
    const body = quickNoteBody(editor.getHTML());
    clearTimeout(saveTimer.current);
    void createNote(place || null, body, { open: false }).then(() => {
      localStorage.removeItem(DRAFT);
      setAdded(noteTitle(body) || "New Note");
      // A moment to see it went in, then away, empty for next time.
      setTimeout(() => {
        editor.commands.clearContent();
        setAdded(null);
        dismiss();
      }, 650);
    });
  };

  // Each time the window is shown: ready to type.
  useEffect(() => {
    const onFocus = () => editor?.commands.focus("end");
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [editor]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) dismiss();
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.defaultPrevented) {
        e.preventDefault();
        save.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="quick-note">
      <header className="qn-bar">
        <span className="qn-name">Quick Note</span>
        <label className="qn-folder">
          <span className="sr-only">Folder</span>
          <select
            value={place}
            onChange={(e) => {
              setFolderId(e.target.value);
              localStorage.setItem(FOLDER, e.target.value);
              editor?.commands.focus();
            }}
          >
            <option value="">Unfiled</option>
            {folders?.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
      </header>
      <EditorContent editor={editor} className="qn-editor" />
      <footer className="qn-foot">
        {added ? (
          <span className="qn-added" role="status">
            Added “{added}”
          </span>
        ) : (
          <span className="muted">Esc hides it; what you typed stays here.</span>
        )}
        <button className="primary-btn small" onClick={() => save.current()} disabled={!!added}>
          Add Note <kbd>⌘↩</kbd>
        </button>
      </footer>
    </div>
  );
}
