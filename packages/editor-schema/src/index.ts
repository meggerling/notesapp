// The note editor's document schema: every node, mark and attribute a note can hold, and nothing
// that needs a browser. The web editor adds its behaviour (block and list tools, placeholder) on top;
// the server uses this alone to turn notes into Yjs documents and back (docs/sharing-plan.md §5.2).
// Two sides with different schemas would silently drop what the other one writes.
import { Extension, Mark, getSchema, mergeAttributes, type AnyExtension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import { PRIORITIES } from "@quill/shared";

/** A yellow marker highlight, saved as <mark>. */
export const Highlight = Mark.create({
  name: "highlight",
  parseHTML: () => [{ tag: "mark" }],
  renderHTML: ({ HTMLAttributes }) => ["mark", mergeAttributes(HTMLAttributes), 0],
  addKeyboardShortcuts() {
    return { "Mod-Shift-e": () => this.editor.commands.toggleMark(this.name) };
  },
});

export const ITEM_TYPES = ["listItem", "taskItem"] as const;

/** A list item's flag (red, yellow, green), saved as data-priority. */
export const ItemPriority = Extension.create({
  name: "itemPriority",
  addGlobalAttributes() {
    return [
      {
        types: [...ITEM_TYPES],
        attributes: {
          priority: {
            default: null,
            keepOnSplit: true, // Enter after a red item makes another red item
            parseHTML: (el) => {
              const v = el.getAttribute("data-priority");
              return (PRIORITIES as readonly string[]).includes(v ?? "") ? v : null;
            },
            renderHTML: (attrs) => (attrs.priority ? { "data-priority": attrs.priority } : {}),
          },
        },
      },
    ];
  },
});

export interface NoteSchemaOptions {
  /**
   * Keep StarterKit's undo history. Off for collaborative editing, where Yjs's own undo replaces it
   * (and only undoes your own changes).
   */
  undoRedo?: boolean;
}

/** The extensions that define a note's document. */
export function noteExtensions({ undoRedo = true }: NoteSchemaOptions = {}): AnyExtension[] {
  return [
    StarterKit.configure({ heading: { levels: [1, 2, 3] }, ...(undoRedo ? {} : { undoRedo: false }) }),
    TaskList,
    TaskItem.configure({ nested: true }),
    Highlight,
    ItemPriority,
  ];
}

/** The ProseMirror schema for notes. */
export const noteSchema = () => getSchema(noteExtensions());
