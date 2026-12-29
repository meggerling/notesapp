/**
 * #tags in the editor (docs/ux-plan.md, Phase 7b): drawn as tags wherever they're typed (not in code or
 * links), ⌘-click (Ctrl-click) on one shows its notes, and typing "#" and a letter or two offers the
 * tags already in use (↑↓, then Tab or Return). The tag is plain text in the note: nothing to sync
 * but the words, and assistants read and write it as it is.
 */
import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import Suggestion from "@tiptap/suggestion";
import { tagKey, tagRanges } from "@quill/shared";
import { currentContext } from "./commands";
import { editorUi } from "./editorUi";
import { isMac } from "./platform";
import { tagScope } from "./tags";

/** The tags in a text block, with where each is in the document. */
function blockTags(node: PMNode, pos: number) {
  if (node.type.spec.code) return [];
  // Leaves (hard breaks) count as one character, as they take one position.
  const text = node.textBetween(0, node.content.size, undefined, " ");
  if (!text.includes("#")) return [];
  return tagRanges(text).flatMap(({ from, to, tag }) => {
    const start = pos + 1 + from;
    const end = pos + 1 + to;
    // Not when any of it is code or a link.
    let skip = false;
    node.nodesBetween(from, to, (child) => {
      if (child.marks.some((m) => m.type.spec.code || m.type.name === "link")) skip = true;
    });
    return skip ? [] : [{ from: start, to: end, tag }];
  });
}

function decorate(state: EditorState): DecorationSet {
  const hint = `${isMac ? "⌘" : "Ctrl"}-click to see the notes tagged`;
  const decos: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    for (const t of blockTags(node, pos)) {
      decos.push(Decoration.inline(t.from, t.to, { class: "tag", "data-hashtag": tagKey(t.tag), title: `${hint} #${t.tag}` }));
    }
    return false;
  });
  return DecorationSet.create(state.doc, decos);
}

/** The tag at a document position, if there's one. */
function tagAt(state: EditorState, pos: number): string | null {
  const $p = state.doc.resolve(pos);
  const block = $p.parent;
  if (!block.isTextblock) return null;
  const hit = blockTags(block, $p.before()).find((t) => pos >= t.from && pos <= t.to);
  return hit?.tag ?? null;
}

export interface TagMenuItem {
  tag: string;
  count: number;
}

/** Tags in use that start with what's been typed (or have a part that does), most used first. */
export function tagItems(query: string): TagMenuItem[] {
  const q = tagKey(query);
  if (!q) return [];
  return currentContext()
    .tags.filter((t) => !t.implied && (t.key.startsWith(q) || t.key.split("/").some((part) => part.startsWith(q))))
    .sort((a, b) => Number(!b.key.startsWith(q)) - Number(!a.key.startsWith(q)) || b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, 6)
    .map((t) => ({ tag: t.tag, count: t.count }));
}

const tagMenuKey = new PluginKey("tagMenu");
const tagsKey = new PluginKey<DecorationSet>("tags");

function suggestion(editor: Editor) {
  // Whether the menu was open before this change (allow is asked just before shouldShow).
  let wasOpen = false;
  return Suggestion<TagMenuItem, TagMenuItem>({
    editor,
    pluginKey: tagMenuKey,
    char: "#",
    allowedPrefixes: [" ", "(", "[", "{", '"', "'", "“", "‘", ",", ";", ":"],
    allow: ({ state, range, isActive }) => {
      wasOpen = !!isActive;
      const $from = state.doc.resolve(range.from);
      return editor.isEditable && !$from.parent.type.spec.code && !$from.marks().some((m) => m.type.spec.code || m.type.name === "link");
    },
    // It opens as a tag is typed, not when the cursor is put in one that's there already.
    shouldShow: ({ transaction }) => wasOpen || transaction.docChanged,
    // Nothing until a letter's typed, so "# " still makes a heading without a list flashing up.
    items: ({ query }) => tagItems(query),
    command: ({ editor: e, range, props: item }) => {
      e.chain().focus().insertContentAt(range, `#${item.tag} `).run();
    },
    render: () => {
      let pick: (item: TagMenuItem) => void = () => {};
      const show = (p: { items: TagMenuItem[]; query: string; clientRect?: (() => DOMRect | null) | null; command: (item: TagMenuItem) => void }) => {
        pick = p.command;
        const prev = editorUi.get().tagMenu;
        const index = prev && prev.query === p.query ? Math.min(prev.index, Math.max(0, p.items.length - 1)) : 0;
        editorUi.set({ tagMenu: { items: p.items, query: p.query, index, rect: p.clientRect?.() ?? null, pick: (i) => pick(i) } });
      };
      return {
        onStart: show,
        onUpdate: show,
        onExit: () => editorUi.set({ tagMenu: null }),
        onKeyDown: ({ event }) => {
          const s = editorUi.get().tagMenu;
          if (!s || !s.items.length) return false;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const n = s.items.length;
            editorUi.set({ tagMenu: { ...s, index: (s.index + (event.key === "ArrowDown" ? 1 : -1) + n) % n } });
            return true;
          }
          const item = s.items[s.index];
          // Return on a tag that's already typed out in full is a new line, not a pick.
          if (event.key === "Tab" || (event.key === "Enter" && tagKey(item.tag) !== tagKey(s.query))) {
            s.pick(item);
            return true;
          }
          if (event.key === "Escape") {
            editorUi.set({ tagMenu: null });
            return true;
          }
          return false;
        },
      };
    },
  });
}

export const Tags = Extension.create({
  name: "tags",
  // Ahead of the list keys, like the slash menu, so Return and Tab pick a tag.
  priority: 1100,

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin<DecorationSet>({
        key: tagsKey,
        state: {
          init: (_, state) => decorate(state),
          apply: (tr, prev, _old, state) => (tr.docChanged ? decorate(state) : prev),
        },
        props: {
          decorations: (state) => tagsKey.getState(state),
          // ⌘-click a tag (or any click, where the note can't be edited) shows its notes.
          handleClick: (view, pos, event) => {
            if (!(event.metaKey || event.ctrlKey) && view.editable) return false;
            const tag = tagAt(view.state, pos);
            if (!tag) return false;
            event.preventDefault();
            currentContext().app.goTo(tagScope(tag));
            return true;
          },
        },
      }),
      suggestion(editor),
    ];
  },
});
