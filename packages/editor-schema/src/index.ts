// The note editor's document schema: every node, mark and attribute a note can hold, and nothing
// that needs a browser. The web editor adds its behaviour (list tools, sections, folds, find, slash
// menu, note links, tags, due-date chips, placeholder) on top; the server uses this alone to turn
// notes into Yjs documents and back (docs/sharing-plan.md §5.2). Two sides with different schemas
// would silently drop what the other one writes, so anything that adds a node, a mark or an
// attribute to a note belongs here, not in the web app.
import { Extension, getSchema, type AnyExtension } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import HighlightMark from "@tiptap/extension-highlight";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { PRIORITIES, isIsoDay, isListSort } from "@quill/shared";

/**
 * The version of this schema. Raise it whenever a node, mark or attribute is added or changed: an editor
 * removes what its schema doesn't know from a live note's Yjs document, for everyone in it. So the
 * server only lets an app edit live if its schema is between OLDEST_LIVE_SCHEMA and SCHEMA_VERSION;
 * raise OLDEST_LIVE_SCHEMA too unless older apps can safely edit notes that use the new parts.
 */
export const SCHEMA_VERSION = 1;
export const OLDEST_LIVE_SCHEMA = 1;

export const ITEM_TYPES = ["listItem", "taskItem"] as const;
export const LIST_TYPES = ["bulletList", "orderedList", "taskList"] as const;

/**
 * A marker highlight, saved as <mark>. Its own ⇧⌘H would be Heading: the web app's command registry
 * gives it ⇧⌘E instead. Return after highlighted text starts the next line or item plain: only what
 * you highlight is highlighted.
 */
export const Highlight = HighlightMark.extend({ addKeyboardShortcuts: () => ({}), keepOnSplit: false });

/**
 * Tables (docs/ux-plan.md, Phase 7c): TipTap's table, with a header row and columns whose width can be
 * dragged. The web app's tables.ts adds the commands.
 */
export const TableNodes: AnyExtension[] = [
  Table.configure({ resizable: true, cellMinWidth: 64, lastColumnResizable: false, allowTableNodeSelection: false }),
  TableRow,
  TableHeader,
  TableCell,
];

/**
 * What list items and lists carry besides their text: an item's flag, when it was made and last
 * changed, a checklist item's due day; a list's own sort.
 */
export const NoteAttributes = Extension.create({
  name: "noteAttributes",
  addGlobalAttributes() {
    const time = (name: string) => ({
      default: null,
      keepOnSplit: false, // the new item from Enter is new
      parseHTML: (el: { getAttribute(name: string): string | null }) => {
        const n = Number(el.getAttribute(`data-${name}`));
        return Number.isFinite(n) && n > 0 ? n : null;
      },
      renderHTML: (attrs: Record<string, unknown>) => (attrs[name] ? { [`data-${name}`]: String(attrs[name]) } : {}),
    });
    return [
      { types: [...ITEM_TYPES], attributes: { created: time("created"), updated: time("updated") } },
      {
        types: [...LIST_TYPES],
        attributes: {
          sortBy: {
            default: null,
            parseHTML: (el) => {
              const v = el.getAttribute("data-sort");
              return isListSort(v) ? v : null;
            },
            renderHTML: (attrs) => (attrs.sortBy ? { "data-sort": attrs.sortBy } : {}),
          },
          autoSort: {
            default: false,
            parseHTML: (el) => el.hasAttribute("data-sort-auto"),
            renderHTML: (attrs) => (attrs.autoSort ? { "data-sort-auto": "" } : {}),
          },
        },
      },
      {
        types: [...ITEM_TYPES],
        attributes: {
          priority: {
            default: null,
            keepOnSplit: false, // a new item from Enter starts unflagged (unless flagged items stay on top: see carryFlag)
            parseHTML: (el) => {
              const v = el.getAttribute("data-priority");
              return (PRIORITIES as readonly string[]).includes(v ?? "") ? v : null;
            },
            renderHTML: (attrs) => (attrs.priority ? { "data-priority": attrs.priority } : {}),
          },
        },
      },
      {
        // Checklist items can be due on a day (the web app's dueDates.ts shows it; docs/ux-plan.md §10).
        types: ["taskItem"],
        attributes: {
          due: {
            default: null,
            keepOnSplit: false, // the next item isn't due then too
            parseHTML: (el) => {
              const v = el.getAttribute("data-due");
              return isIsoDay(v) ? v : null;
            },
            renderHTML: (attrs) => (attrs.due ? { "data-due": attrs.due } : {}),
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
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      // A click puts the cursor in a link (its popover has Open); ⌘-click opens it.
      link: { openOnClick: false, autolink: true, linkOnPaste: true, defaultProtocol: "https" },
      ...(undoRedo ? {} : { undoRedo: false }),
    }),
    Highlight,
    TaskList,
    TaskItem.configure({ nested: true }),
    ...TableNodes,
    NoteAttributes,
  ];
}

/** The ProseMirror schema for notes. */
export const noteSchema = () => getSchema(noteExtensions());
