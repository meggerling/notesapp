import { NodeSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { EditorContent, getHTMLFromFragment, useEditor, useEditorState, type Editor as TEditor } from "@tiptap/react";
import { Placeholder } from "@tiptap/extensions";
import { noteExtensions } from "@quill/editor-schema";
import Collaboration from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { colorFor, useLiveDoc } from "./live";
import type { LiveDoc } from "./liveDoc";
import { ShareSheet } from "./ShareSheet";
import { Presence, useOthers } from "./Presence";
import Typography from "@tiptap/extension-typography";
import type { Slice } from "@tiptap/pm/model";
import { ASSISTANT_NAMES, LIST_ORDER_NAMES, flagName, folderInk, htmlToMarkdown, type ListRules } from "@quill/shared";
import { editedTogether, ownerName, sharedByMe, sharedWithMe, viewOnly, type LocalFolder, type LocalNote } from "./db";
import { FieldsBar } from "./FieldsBar";
import { useFields } from "./noteFields";
import { justCreated, saveNoteBody, setLiveBody, setOpenNoteSaver, setReminder } from "./actions";
import { CURSOR } from "./templates";
import * as I from "./icons";
import {
  LIST_KINDS,
  LIST_KIND_NAMES,
  ListTools,
  KEEP_SORTED_MODES,
  LIST_RULES_CHANGED,
  SORT_MODES,
  fixedOrder,
  listAutoSort,
  listRules,
  REMOTE,
  checklistAt,
  checklistCounts,
  completedFold,
  currentItemPriority,
  editorRules,
  findItem,
  flagChoices,
  ITEM_TYPES,
  listKindOf,
  type ListKind,
  type Priority,
} from "./listTools";
import { EditorKeys, currentItemType } from "./editorKeys";
import { pickState, setPicks, togglePick, type PickState } from "./multiSelect";
import { command, currentContext, isEnabled, keysOf, run, setActiveEditor } from "./commands";
import { CommandButton, type ButtonState } from "./CommandButton";
import { flagVars, isNative, listRulesOf, settings } from "./settings";
import { soloNote, viewState } from "./viewState";
import { InfoPanel } from "./InfoPanel";
import { ensureNotificationPermission } from "./notifications";
import { Ring, statsOf } from "./NoteList";
import { Menu, MenuGroup, MenuItem, MenuSeparator, Tip, confirmDialog, toast } from "./ui";
import { NoteMenuItems } from "./menus";
import { isMobile, setEditorFocus } from "./panes";
import { byTouch } from "./motion";
import { haptic } from "./haptics";
import { Sections } from "./sections";
import { ItemFolds, foldableAt, isItemFolded } from "./itemFolds";
import { FindInNote, getFind } from "./findInNote";
import { SlashMenu } from "./slash";
import { NoteLinks } from "./noteLinks";
import { DueDates, openDuePicker } from "./dueDates";
import { editorUi, useEditorUi } from "./editorUi";
import {
  BlockMenu,
  DuePicker,
  FindBar,
  FormatPanel,
  LinkPopover,
  NoteLinkMenuView,
  SelectionToolbar,
  SlashMenuView,
  TagMenuView,
  usePopup,
} from "./EditorPopovers";
import { Tags } from "./tagMarks";
import { blockAtPos, duplicateAt, linesHighlighted, selectedLines, toggleLinesHighlight } from "./blocks";
import { tableAt } from "./tables";
import { noteHref, openLink } from "./links";
import { isMac } from "./platform";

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
  /** The note was found by searching all notes for this: its matches show in the find bar. */
  searchTerm?: string | null;
  /** Notes with links to this one, for "Linked from" under it. */
  linkedFrom?: { id: string; title: string }[];
  onBack: () => void;
  /** The note went away from here: this account left it (see ShareSheet). */
  onDeleted?: () => void;
}

const presetFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const reminderFmt = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * The note editor. A live note (live.ts) edits its Yjs document, from this device's copy or the server's;
 * any other note, or one whose first document can't be had, edits the note's HTML as before.
 */
export function Editor(props: Props) {
  // Shared for editing makes the note live: the editor starts afresh when it first is (its HTML editor
  // saves as it goes). Once live it stays live, so no restart when the last editor goes.
  const [together, setTogether] = useState(() => editedTogether(props.note));
  const nowTogether = editedTogether(props.note);
  useEffect(() => {
    if (nowTogether) setTogether(true);
  }, [nowTogether]);
  // The share sheet lives out here, so it stays open while the editor restarts (someone joins with
  // the link while the owner watches).
  const [sharing, setSharing] = useState(false);
  return (
    <>
      <EditorFor key={together ? "together" : "alone"} {...props} together={together} onShare={() => setSharing(true)} />
      {sharing && (
        <ShareSheet
          note={props.note}
          onClose={() => setSharing(false)}
          onLeft={() => {
            setSharing(false);
            props.onDeleted?.();
          }}
        />
      )}
    </>
  );
}

function EditorFor({ together, ...props }: Props & { together: boolean; onShare: () => void }) {
  const live = useLiveDoc(props.note.id, props.note.trashedAt === null && !props.note.deleted, together);
  if (live.kind === "connecting") return <div className="editor editor-connecting" aria-busy="true" />;
  return <NoteEditor {...props} live={live.kind === "ready" ? live.doc : null} />;
}

function NoteEditor({
  note,
  folders,
  backLabel,
  reveal,
  searchTerm = null,
  linkedFrom = [],
  onBack,
  onShare,
  live: liveNote,
}: Props & { live: LiveDoc | null; onShare: () => void }) {
  const liveDoc: HocuspocusProvider | null = liveNote?.provider ?? null;
  // Changes made here that the server hasn't confirmed (offline, live).
  const unsent = useSyncExternalStore(
    useCallback((l: () => void) => liveNote?.onPendingChange(l) ?? (() => {}), [liveNote]),
    () => liveNote?.pending ?? false,
  );
  const { info, onTop } = useSyncExternalStore(viewState.subscribe, viewState.get);
  const trashed = note.trashedAt !== null;
  // Live, the server says what this connection may do (it reconnects if that changes).
  const [liveReadOnly, setLiveReadOnly] = useState(liveDoc?.authorizedScope === "readonly");
  // The server says this app is too old to edit the note live (packages/editor-schema, SCHEMA_VERSION).
  const [outdated, setOutdated] = useState(false);
  useEffect(() => {
    if (!liveDoc) return;
    const onAuth = ({ scope }: { scope: string }) => {
      setLiveReadOnly(scope === "readonly");
      setOutdated(false);
    };
    const onDenied = ({ reason }: { reason: string }) => {
      setLiveReadOnly(true); // no access any more: nothing typed would be kept
      setOutdated(reason === "update_app");
    };
    liveDoc.on("authenticated", onAuth);
    liveDoc.on("authenticationFailed", onDenied);
    return () => {
      liveDoc.off("authenticated", onAuth);
      liveDoc.off("authenticationFailed", onDenied);
    };
  }, [liveDoc]);
  const readOnly = viewOnly(note) || liveReadOnly;
  const others = useOthers(liveDoc, settings.get().userId);
  const { token } = useSyncExternalStore(settings.subscribe, settings.get);
  const fields = useFields();
  const lastSaved = useRef(note.body);
  const pending = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flush = useRef<() => Promise<void> | void>(() => {});
  const scrollRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [moveMenu, setMoveMenu] = useState<DOMRect | null>(null);
  const [noteMenu, setNoteMenu] = useState<DOMRect | null>(null);
  const [reminderMenu, setReminderMenu] = useState<DOMRect | null>(null);
  // What to open once the note's menu has closed (a menu opened from it, on a phone).
  const afterNoteMenu = useRef<(() => void) | null>(null);
  const remindAt = note.remindAt ?? null;
  const now = useNow(30_000);
  const reminderSet = remindAt !== null && remindAt > now;
  // The format capsule fades while typing, and comes back on pointer movement or a selection.
  const [typing, setTyping] = useState(false);
  // Checkmarks animate only once the note has loaded, not for items that were already checked.
  const [live, setLive] = useState(false);
  const [glow, setGlow] = useState<{ top: number; left: number; width: number; height: number; at: number } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [focusAtEnd] = useState(() => justCreated.delete(note.id));
  // How this note's lists keep order and what its flags look like: its own rules, then its folder's, then
  // your defaults. Read by the list tools on every change.
  useSyncExternalStore(settings.subscribe, settings.get);
  const rules = listRulesOf(note);
  const rulesRef = useRef(rules);
  rulesRef.current = rules;

  const editor = useEditor({
    extensions: [
      // The note's schema (shared with the server). Live, Yjs keeps the document, and its own undo,
      // which only undoes your changes.
      ...noteExtensions({ undoRedo: !liveDoc }),
      ...(liveDoc
        ? [
            Collaboration.configure({ document: liveDoc.document, field: "default" }),
            CollaborationCaret.configure({
              provider: liveDoc,
              user: { id: settings.get().userId, name: settings.get().username || "Someone", color: colorFor(settings.get().userId || "me") },
            }),
          ]
        : []),
      // Smart punctuation: curly quotes, — and …, arrows. Not (c) → © and the like.
      // Settings ▸ Writing can turn it off (for the next note opened).
      ...(settings.get().smartPunctuation ? [Typography.configure({
        copyright: false,
        trademark: false,
        servicemark: false,
        registeredTrademark: false,
        oneHalf: false,
        oneQuarter: false,
        threeQuarters: false,
        plusMinus: false,
        notEqual: false,
        laquo: false,
        raquo: false,
        multiplication: false,
        superscriptTwo: false,
        superscriptThree: false,
      })] : []),
      Sections.configure({ noteId: note.id }),
      ItemFolds.configure({ noteId: note.id }),
      FindInNote,
      SlashMenu,
      NoteLinks,
      Tags,
      DueDates,
      ListTools.configure({
        rules: () => rulesRef.current,
        onOpenMenu: (pos, anchor) => setMenu({ pos, anchor }),
        noteId: note.id,
        carryFlags: () => settings.get().carryFlags,
        // Edited live: ticks and flags reorder lists on screen only (moving items would merge badly).
        screenOrder: !!liveDoc,
      }),
      EditorKeys,
      Placeholder.configure({
        // "Start writing…" only in a note that's no more than a title, not on every empty line.
        placeholder: ({ editor, node, pos }) =>
          pos === 0 && node.type.name === "heading" ? "Title" : editor.state.doc.childCount <= 2 ? "Start writing…" : "",
      }),
    ],
    // Live, the content comes from the Yjs document: setting it here too would add it a second time.
    content: liveDoc ? undefined : note.body,
    editable: !trashed && !readOnly,
    editorProps: {
      attributes: { spellcheck: String(settings.get().spellcheck) },
      // ⌘-click (or any click in a note that can't be edited) opens a link.
      handleClick: (view, _pos, event) => {
        const a = (event.target as HTMLElement).closest?.("a[href]");
        if (!a || !view.dom.contains(a)) return false;
        if (view.editable && !(isMac ? event.metaKey : event.ctrlKey)) return false;
        event.preventDefault();
        openLink(a.getAttribute("href")!);
        return true;
      },
      // Copied text, for apps that only take plain text: a few words as they are, several lines (a
      // list, a heading and its paragraphs) as Markdown, so lists and checkboxes survive.
      clipboardTextSerializer: (slice: Slice) => {
        let blocks = 0;
        slice.content.descendants((n) => {
          if (n.isTextblock) blocks++;
          return !n.isTextblock;
        });
        if (blocks <= 1) return slice.content.textBetween(0, slice.content.size, "\n\n", "\n");
        const schema = slice.content.firstChild!.type.schema;
        return htmlToMarkdown(getHTMLFromFragment(slice.content, schema));
      },
    },
    // A new note opens with the cursor at its end. Not TipTap's autofocus: on phones that focuses the
    // page part-way through its own transaction, whose focus event then makes the transaction fail.
    onCreate: ({ editor }) => {
      if (!focusAtEnd) return;
      // Started from a template: the cursor goes where its {{cursor}} was.
      if (placeCursorMark(editor)) return;
      editor.view.focus();
      // In its title while that's empty (the editor adds an empty line after it, which is the end); a
      // note started from a search has its title already, and goes on below it.
      const first = editor.state.doc.firstChild;
      if (first?.type.name === "heading" && first.content.size === 0) editor.commands.focus(1);
      else editor.commands.focus("end");
    },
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
      const save = async () => {
        pending.current = undefined;
        const html = getHTMLFromFragment(doc.content, doc.type.schema);
        if (html === lastSaved.current) return;
        lastSaved.current = html;
        // Live, the server stores the text from the Yjs document; this copy is for the note list.
        if (liveDoc) await setLiveBody(note.id, html);
        else await saveNoteBody(note.id, html);
      };
      flush.current = save;
      pending.current = setTimeout(save, 350);
    },
    onSelectionUpdate: ({ editor }) => {
      if (!editor.state.selection.empty) setTyping(false);
    },
  });

  // Select Multiple (multiSelect.ts): while picking, a bar takes the format capsule's place.
  const picking = useEditorState({
    editor,
    selector: ({ editor: e }) => (e ? pickState(e.state) : null),
    equalityFn: (a, b) => a === b,
  });
  const group = editor && menu ? groupAt(editor, menu.pos) : null;

  // Save immediately when leaving the note, or when something else is about to change notes' text.
  useEffect(() => {
    const stop = setOpenNoteSaver(async () => {
      if (!pending.current) return;
      clearTimeout(pending.current);
      await flush.current();
    });
    return () => {
      stop();
      clearTimeout(pending.current);
      void flush.current();
    };
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setLive(true), 400);
    return () => clearTimeout(t);
  }, []);

  // A newer version arrived via sync (another device, Claude, ChatGPT).
  useEffect(() => {
    if (liveDoc) return; // live, other people's changes arrive through Yjs, in place
    if (!editor || note.body === lastSaved.current) return;
    if (pending.current) return; // an edit here is about to be saved; it wins
    lastSaved.current = note.body;
    // Marked as someone else's version, so lists in it aren't re-sorted as if this device changed them.
    editor.chain().setMeta(REMOTE, true).setContent(note.body, { emitUpdate: false }).run();
    // Nothing of this device's is waiting to be saved now. (The last save still held the document as
    // it was before, and leaving the note would have written that back over the newer version.)
    flush.current = () => {};
  }, [editor, note.body]);

  // The note's rules changed (its ••• ▸ Lists, or Settings): sort its lists to them now. Turning a rule off
  // moves nothing: the lists are already in an order the looser rules allow.
  const rulesKey = `${rules.flagsFirst} ${rules.checkedLast} ${rules.order}`;
  const lastRules = useRef(rulesKey);
  useEffect(() => {
    if (!editor || editor.isDestroyed || lastRules.current === rulesKey) return;
    lastRules.current = rulesKey;
    editor.view.dispatch(editor.state.tr.setMeta(LIST_RULES_CHANGED, true));
  }, [editor, rulesKey]);

  useEffect(() => editor?.setEditable(!trashed && !readOnly, false), [editor, trashed, readOnly]);

  // Popovers belong to this note: leaving it closes them.
  const ui = useEditorUi();
  useEffect(() => () => editorUi.set({ panel: false, linkEditing: false, slash: null, noteLink: null, due: null, tagMenu: null }), []);

  // Editing commands (keys, ⌘K, the format bar) act on this editor while it's open, and Return in
  // the note list (or → from it) puts the cursor back where it was.
  useEffect(() => {
    if (!editor) return;
    setActiveEditor(editor);
    setEditorFocus(() => {
      if (editor.isDestroyed) return false;
      if (editor.isEditable) editor.commands.focus(undefined, { scrollIntoView: false });
      else editor.view.dom.closest<HTMLElement>(".editor-pane")?.querySelector<HTMLElement>("button")?.focus();
      return true;
    });
    return () => {
      setActiveEditor(null);
      setEditorFocus(null);
    };
  }, [editor]);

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

  // Found by a search of all notes: show where it matched (the find bar, without the focus), so ⌘G
  // steps through the matches. Clearing the search closes it again, unless it's been used since.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const f = getFind(editor.state);
    if (searchTerm) {
      if (f.open && !f.fromSearch) return; // in use for something else
      if (!(f.open && f.query === searchTerm)) editor.commands.openFind({ query: searchTerm, fromSearch: true });
    } else if (f.open && f.fromSearch) {
      editor.commands.closeFind();
    }
  }, [editor, searchTerm]);

  const folderOf = (id: string | null) => (id ? folders.find((f) => f.id === id) : undefined);
  const current = folderOf(note.folderId);

  return (
    <section className={"editor-pane" + (rules.fullWidth ? " full-width" : "") + (info ? " with-info" : "")} style={flagVars(rules)} onPointerMove={(e) => e.pointerType === "mouse" && setTyping(false)}>
      <header className="toolbar">
        <button className="icon-btn mobile-only back" onClick={onBack} aria-label={`Back to ${backLabel}`}>
          <I.Back /> <span>{backLabel}</span>
        </button>
        {editor && <ChecklistProgress editor={editor} />}
        <span className="toolbar-spacer" />
        <Presence people={others} />
        {trashed ? (
          <div className="toolbar-group">
            <button className="text-btn" onClick={() => run("note.restore")} data-command="note.restore">
              <I.Restore /> Recover
            </button>
            {/* On a phone it's in the menu (☰), which leaves room for the name to go back to. */}
            <button className="text-btn danger desktop-only" onClick={() => run("note.deleteForever")} data-command="note.deleteForever">
              Delete
            </button>
            <NoteMenuButton open={!!noteMenu} onOpen={setNoteMenu} />
          </div>
        ) : (
          <div className="toolbar-group">
            {/* A template is in no folder, and reminds of nothing: its notes are. */}
            {!note.template && (
            <>
            <Tip label="Move to Folder" side="bottom">
              <button
                className="move-btn desktop-only"
                aria-haspopup="menu"
                aria-expanded={!!moveMenu}
                aria-label={`Folder: ${current?.name ?? "Unfiled"}. Move to another folder`}
                data-command="note.moveTo"
                // By touch, a sheet of folders (a phone has little room for a menu); otherwise a menu.
                onClick={(e) => (isMobile() || byTouch() ? run("note.moveTo") : setMoveMenu(e.currentTarget.getBoundingClientRect()))}
              >
                <i className={"dot" + (current ? "" : " hollow")} data-ink={current ? folderInk(current) : undefined} />
                <span>{current?.name ?? "Unfiled"}</span>
                <I.Chevron width={14} height={14} />
              </button>
            </Tip>
            <Tip label={reminderSet ? `Reminder: ${reminderFmt.format(remindAt)}` : "Add Reminder"} side="bottom">
              <button
                className={"icon-btn desktop-only" + (reminderSet ? " active" : "")}
                onClick={(e) => setReminderMenu(e.currentTarget.getBoundingClientRect())}
                aria-haspopup="menu"
                aria-expanded={!!reminderMenu}
                aria-label={reminderSet ? `Reminder: ${reminderFmt.format(remindAt)}` : "Add reminder"}
              >
                <I.Bell />
              </button>
            </Tip>
            </>
            )}
            {token && !note.template && (
              <Tip label={sharedWithMe(note) ? `Shared by ${ownerName(note)}` : sharedByMe(note) ? "Manage Sharing" : "Share"} side="bottom">
                <button
                  className={"icon-btn" + (sharedByMe(note) || sharedWithMe(note) ? " active" : "")}
                  onClick={onShare}
                  aria-haspopup="dialog"
                  aria-label={sharedWithMe(note) ? `Shared by ${ownerName(note)}` : sharedByMe(note) ? "Shared. Manage sharing" : "Share"}
                >
                  {sharedByMe(note) || sharedWithMe(note) ? <I.People /> : <I.Share />}
                </button>
              </Tip>
            )}
            <Tip label={note.pinned ? "Unpin Note" : "Pin Note"} keys={keysOf("note.pin")} side="bottom">
              <button
                className={"icon-btn desktop-only" + (note.pinned ? " active" : "")}
                data-command="note.pin"
                onClick={() => run("note.pin")}
                aria-label={note.pinned ? "Unpin" : "Pin"}
                aria-pressed={note.pinned}
              >
                <I.Pin />
              </button>
            </Tip>
            <Tip label="Move to Trash" keys={keysOf("note.trash")} side="bottom">
              <button className="icon-btn desktop-only" onClick={() => run("note.trash")} aria-label="Move to Trash" data-command="note.trash">
                <I.Trash />
              </button>
            </Tip>
            <Tip label={info ? "Hide Note Info" : "Note Info"} keys={keysOf("note.info")} side="bottom">
              <button
                className={"icon-btn desktop-only" + (info ? " active" : "")}
                data-command="note.info"
                onClick={() => run("note.info")}
                aria-label="Note info"
                aria-pressed={info}
              >
                <I.Info />
              </button>
            </Tip>
            <NoteMenuButton open={!!noteMenu} onOpen={setNoteMenu} own={!!note.lists} />
          </div>
        )}
        {window.quillDesktop?.keepOnTop && soloNote && (
          <Tip label={onTop ? "Don't Keep on Top" : "Keep on Top"} side="bottom">
            <button className={"icon-btn keep-on-top" + (onTop ? " active" : "")} data-command="view.keepOnTop" onClick={() => run("view.keepOnTop")} aria-label="Keep on top" aria-pressed={onTop}>
              <I.Pin />
            </button>
          </Tip>
        )}
        {/* Focus mode: the way back, since the other panes (and their buttons) are away. */}
        <button className="text-btn focus-exit" onClick={() => run("view.focus")} data-command="view.focus">
          Exit Focus
        </button>
      </header>
      {info && <InfoPanel note={note} folder={current ?? null} linkedFrom={linkedFrom} onOpenNote={(id) => openLink(noteHref(id))} onClose={() => viewState.setInfo(false)} />}
      {editor && <FindBar editor={editor} />}
      <div className="editor-scroll" ref={scrollRef}>
        {trashed && <p className="trash-banner">This note is in the Trash. Recover it to edit.</p>}
        {/* A phone's toolbar has no room for them. */}
        {others.length > 0 && (
          <p className="presence-row mobile-only">
            <Presence people={others} /> Here now
          </p>
        )}
        {outdated && <p className="trash-banner">Update ProperNotes to edit this shared note. Until then you can read it.</p>}
        {!trashed && sharedWithMe(note) && (
          <button className="shared-banner" onClick={onShare}>
            <I.People width={15} height={15} /> Shared with you by {ownerName(note)}
            {readOnly ? " · View only" : note.role === "editor" ? " · You can edit" : ""}
          </button>
        )}
        {note.template && !trashed && (
          <div className="template-banner">
            <I.Template width={15} height={15} aria-hidden="true" />
            <span>
              Template <span className="muted">· a note from it gets {"{{date}}"} and {"{{time}}"} filled in</span>
            </span>
            <button className="text-btn accent" onClick={() => run("template.use")} data-command="template.use">
              Use Template
            </button>
          </div>
        )}
        {remindAt !== null && !trashed && (
          <button
            className={"reminder-chip" + (reminderSet ? "" : " past")}
            onClick={(e) => setReminderMenu(e.currentTarget.getBoundingClientRect())}
            aria-haspopup="menu"
          >
            <I.Bell width={14} height={14} /> {reminderSet ? "Remind me" : "Reminded"} {reminderFmt.format(remindAt)}
          </button>
        )}
        <FieldsBar note={note} fields={fields} readOnly={trashed || readOnly} />
        <EditorContent editor={editor} className={"note-editor" + (live ? " live" : "")} />
        <NoteFooter note={note} linkedFrom={linkedFrom} unsent={unsent} />
        {glow && (
          <div
            key={glow.at}
            className="reveal-glow"
            style={{ top: glow.top, left: glow.left, width: glow.width, height: glow.height }}
            onAnimationEnd={() => setGlow(null)}
          />
        )}
      </div>
      {editor &&
        !trashed &&
        !readOnly &&
        (picking?.active ? (
          <PickBar editor={editor} state={picking} onMenu={setMenu} />
        ) : (
          <FormatCapsule editor={editor} faded={typing && !ui.panel} onFlagMenu={setMenu} />
        ))}
      {editor && !trashed && !readOnly && ui.panel && <FormatPanel editor={editor} />}
      {editor && !trashed && !readOnly && <SelectionToolbar editor={editor} hidden={!!menu} />}
      {editor && <LinkPopover editor={editor} hidden={!!menu} />}
      <SlashMenuView />
      <NoteLinkMenuView />
      <TagMenuView />
      {editor && !trashed && <DuePicker editor={editor} />}
      {editor &&
        menu &&
        (group ? (
          <GroupMenu editor={editor} {...menu} {...group} onClose={closeMenu} />
        ) : findItem(editor.state.doc, 0, menu.pos) ? (
          <ItemMenu editor={editor} {...menu} rules={rules} onClose={closeMenu} />
        ) : (
          blockAtPos(editor.state.doc, menu.pos) && <BlockMenu editor={editor} {...menu} onClose={closeMenu} />
        ))}
      {reminderMenu && <ReminderMenu noteId={note.id} remindAt={remindAt} anchor={reminderMenu} onClose={() => setReminderMenu(null)} />}
      {noteMenu && (
        <Menu
          anchor={noteMenu}
          onClose={() => {
            setNoteMenu(null);
            afterNoteMenu.current?.();
            afterNoteMenu.current = null;
          }}
          label="Note options"
          // A phone's menu has the folder and reminder too, with what they are at the right.
          width={isMobile() ? 272 : 248}
        >
          <NoteMenuItems
            inEditor
            reminder={{
              due: reminderSet ? reminderFmt.format(remindAt) : null,
              // Once this menu has gone, so the reminder's menu opens from the same button.
              onOpen: () => (afterNoteMenu.current = () => setReminderMenu(noteMenu)),
            }}
          />
        </Menu>
      )}
      {moveMenu && (
        <Menu anchor={moveMenu} onClose={() => setMoveMenu(null)} label="Move to folder" width={232}>
          <MenuGroup label="Move to">
            {[null, ...folders].map((f) => {
              const id = f?.id ?? null;
              return (
                <MenuItem
                  key={id ?? "unfiled"}
                  icon={<i className={"dot" + (f ? "" : " hollow")} data-ink={f ? folderInk(f) : undefined} />}
                  checked={id === note.folderId}
                  command="note.moveTo"
                  onClick={() => run("note.moveTo", id)}
                >
                  {f?.name ?? "Unfiled"}
                </MenuItem>
              );
            })}
          </MenuGroup>
        </Menu>
      )}
    </section>
  );
}

/**
 * The note's ••• menu: everything else you can do to it (Duplicate, Copy Link, Copy as Markdown…).
 * On a phone it's ☰, the toolbar's only button, and the menu has the folder, reminder, pin and trash too.
 */
function NoteMenuButton({ open, onOpen, own = false }: { open: boolean; onOpen: (anchor: DOMRect) => void; own?: boolean }) {
  return (
    <Tip label="More" side="bottom">
      <button
        className={"icon-btn note-menu-btn" + (own ? " has-own" : "")}
        aria-label="Note options"
        title={own ? "This note has settings of its own" : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => onOpen(e.currentTarget.getBoundingClientRect())}
      >
        <I.More className="desktop-only" />
        <I.Hamburger className="mobile-only" />
      </button>
    </Tip>
  );
}

/** "3 of 7 done" for the checklist holding the cursor. */
function ChecklistProgress({ editor }: { editor: TEditor }) {
  const c = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const list = checklistAt(e.state);
      return list ? checklistCounts(list.node) : null;
    },
  });
  if (!c?.total) return null;
  return (
    <span className="toolbar-progress" title={`${c.done} of ${c.total} items in this checklist are checked`}>
      <Ring p={c.done / c.total} />
      <span className="wide-only">
        {c.done} of {c.total} done
      </span>
      <span className="narrow-only">
        {c.done}/{c.total}
        <span className="sr-only"> done</span>
      </span>
    </span>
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
function NoteFooter({ note, linkedFrom, unsent }: { note: LocalNote; linkedFrom: { id: string; title: string }[]; unsent: boolean }) {
  const now = useNow(60_000);
  const { token, userId } = useSyncExternalStore(settings.subscribe, settings.get);
  const words = statsOf(note).words;
  const sync = !token ? "On this device" : note.dirty || unsent ? "Waiting to sync" : "Synced";
  // Someone else changed the text last (on a shared note).
  const editor = note.lastEditorId && note.lastEditorId !== userId ? note.members?.find((m) => m.userId === note.lastEditorId)?.name : undefined;
  return (
    <footer className="note-footer">
      {linkedFrom.length > 0 && (
        <nav className="linked-from" aria-label="Linked from">
          <span className="linked-from-label">Linked from</span>
          {linkedFrom.map((n) => (
            <a
              key={n.id}
              className="linked-from-note"
              href={noteHref(n.id)}
              onClick={(e) => {
                e.preventDefault();
                openLink(noteHref(n.id));
              }}
            >
              <I.Pages width={13} height={13} aria-hidden="true" />
              {n.title}
            </a>
          ))}
        </nav>
      )}
      {note.editedBy && (
        <p className="by">
          <I.Spark width={13} height={13} /> {ASSISTANT_NAMES[note.editedBy]} changed this note {ago(note.updatedAt, now)}
        </p>
      )}
      {editor && !note.editedBy && (
        <p className="by">
          <I.People width={13} height={13} /> {editor} changed this note {ago(note.updatedAt, now)}
        </p>
      )}
      <p>
        Edited {edited(note.updatedAt)} · {words} {words === 1 ? "word" : "words"} · {sync}
      </p>
    </footer>
  );
}

// ---------- Format capsule ---------------------------------------------------

/** The format bar's buttons, by command id. */
const CAPSULE = [
  "format.panel",
  "format.title",
  "format.heading",
  "format.bold",
  "format.italic",
  "format.strike",
  "format.underline",
  "format.highlight",
  "format.link",
  "list.bullets",
  "list.numbered",
  "list.checklist",
  "table.insert",
  "list.outdent",
  "list.indent",
  "list.move.up",
  "list.move.down",
  "text.undo",
  "text.redo",
];

const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)");

function FormatCapsule({ editor, faded, onFlagMenu }: { editor: TEditor; faded: boolean; onFlagMenu: (m: MenuState) => void }) {
  const s = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const ctx = { ...currentContext(), editor: e };
      const buttons: Record<string, ButtonState> = {};
      for (const id of CAPSULE) {
        const c = command(id);
        buttons[id] = { on: c.checked?.(ctx), enabled: isEnabled(c, ctx) };
      }
      const { selection } = e.state;
      return {
        buttons,
        priority: currentItemPriority(e.state),
        item: currentItemType(e.state),
        table: tableAt(e.state)?.pos ?? null,
        // Text is selected (not a picture or a whole table), outside a code block.
        text: !selection.empty && !(selection instanceof NodeSelection) && !e.isActive("codeBlock"),
        touch: !finePointer.matches,
      };
    },
  });
  // On a phone the buttons can be wider than the screen: fade the edge that has more to scroll to.
  const track = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ start: false, end: false });
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    const update = () =>
      setMore({ start: el.scrollLeft > 1, end: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [s.item, s.priority === undefined, s.text]);
  // On a touch screen the bar follows the selection: selected text brings its styles and Link to the
  // front, and a list item its indent, flag and move buttons. Everything else is a scroll away.
  const lead: "text" | "item" | null = s.touch ? (s.text ? "text" : s.item ? "item" : null) : null;
  useEffect(() => {
    track.current?.scrollTo({ left: 0 });
  }, [lead]);
  const btn = (id: string, child: React.ReactNode, cls?: string) => (
    <CommandButton key={id} id={id} state={s.buttons[id]} className={cls}>
      {child}
    </CommandButton>
  );
  const sep = (key: string, cls = "") => <span key={key} className={"cap-sep" + (cls ? ` ${cls}` : "")} aria-hidden="true" />;
  const aa = btn("format.panel", <span className="glyph aa">Aa</span>);
  // Phones: a new note starts with a title, and ⇧⌘T works with a keyboard.
  const headings = [btn("format.title", <span className="glyph serif">T</span>, "hide-narrow"), btn("format.heading", <span className="glyph serif sm">H</span>, "hide-narrow")];
  const bold = btn("format.bold", <b className="glyph">B</b>);
  const italic = btn("format.italic", <i className="glyph">I</i>);
  const strike = btn("format.strike", <s className="glyph">S</s>, "hide-narrow");
  const lists = [btn("list.bullets", <I.ListIcon />), btn("list.numbered", <I.NumberedList />), btn("list.checklist", <I.Checklist />)];
  const flag = s.priority !== undefined && (
    <Tip key="flag" label="Flag Item" keys={flagChoices(editorRules(editor)).map((p) => keysOf(`list.flag.${p}`)).join(" ")}>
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
        aria-haspopup="menu"
      >
        <I.Flag />
      </button>
    </Tip>
  );
  // In a table, its options (rows, columns, header); elsewhere, Insert Table.
  const table =
    s.table === null ? (
      !s.item && btn("table.insert", <I.Table />, "hide-narrow")
    ) : (
      <Tip key="table" label="Table Options">
        <button
          className="cap-btn active"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => onFlagMenu({ pos: s.table!, anchor: e.currentTarget.getBoundingClientRect() })}
          aria-label="Table options"
          aria-haspopup="menu"
        >
          <I.Table />
        </button>
      </Tip>
    );
  const dents = [btn("list.outdent", <I.Outdent />), btn("list.indent", <I.Indent />)];
  // Phones have no ⌃⌘↑/↓, and dragging is fiddly with the keyboard up.
  const moves = [btn("list.move.up", <I.ArrowUp />, "touch-only"), btn("list.move.down", <I.ArrowDown />, "touch-only")];
  // Phones and tablets have no ⌘Z; desktops do, and have Edit menus.
  const undo = [sep("s-undo", "touch-only"), btn("text.undo", <I.Undo />, "touch-only"), btn("text.redo", <I.Redo />, "touch-only")];
  const order =
    lead === "text"
      ? [
          bold,
          italic,
          btn("format.underline", <u className="glyph">U</u>),
          btn("format.highlight", <span className="glyph hl">H</span>),
          btn("format.link", <I.Link />),
          sep("s-lead"),
          aa,
          headings,
          strike,
          sep("s-lists"),
          lists,
          flag,
          table,
          s.item && [sep("s-item"), dents, moves],
          undo,
        ]
      : lead === "item"
        ? [dents, flag, moves, sep("s-lead"), aa, headings, bold, italic, strike, sep("s-lists"), lists, table, undo]
        : [aa, headings, bold, italic, strike, sep("s-lists"), lists, flag, table, s.item && [sep("s-item"), dents, moves], undo];
  return (
    <div className={"capsule" + (faded ? " faded" : "")} role="toolbar" aria-label="Formatting" data-lead={lead ?? undefined}>
      <div ref={track} className={"cap-track" + (more.start ? " more-start" : "") + (more.end ? " more-end" : "")}>
        {order}
      </div>
    </div>
  );
}

const withKeys = (label: string, keys?: string) => (keys ? `${label} (${keys})` : label);

/** With several lines selected and a menu opened on one of them, all of them; otherwise none. */
function menuLines(editor: TEditor, pos: number): number[] {
  const { state } = editor;
  const lines = selectedLines(state);
  const node = state.doc.nodeAt(pos);
  if (!node || !lines.length) return [];
  const { from, to } = state.selection;
  return pos < to && pos + node.nodeSize > from ? lines : [];
}

/** The items a menu opened at `pos` acts on together, if several: the picked ones, or a selection's lines. */
function groupAt(editor: TEditor, pos: number): { lines: number[]; picking: boolean } | null {
  const { active, picks } = pickState(editor.state);
  if (active && picks.length > 1 && picks.includes(pos)) return { lines: picks, picking: true };
  const lines = menuLines(editor, pos);
  return lines.length ? { lines, picking: false } : null;
}

/**
 * Options for several lines at once, from the grip (or right-click) of one of them: the picked items
 * (Select Multiple), or the lines a selection spans. Flag, highlight, nest, move out, change kind or
 * delete them all. Dragging the grip moves them together.
 */
function GroupMenu({
  editor,
  anchor,
  lines,
  picking,
  onClose,
}: MenuState & { editor: TEditor; lines: number[]; picking: boolean; onClose: () => void }) {
  const { ref, style } = usePopup(anchor, onClose, editor);
  const doc = editor.state.doc;
  const items = lines.filter((p) => ITEM_TYPES.has(doc.nodeAt(p)?.type.name ?? ""));
  const flags = items.map((p) => (doc.nodeAt(p)!.attrs.priority as Priority | null) ?? null);
  const shared = flags.length && flags.every((f) => f === flags[0]) ? flags[0] : undefined;
  const kinds = new Set(items.map((p) => doc.nodeAt(p)!.type.name));
  const lit = linesHighlighted(doc, lines);
  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const ch = () => editor.chain().focus(undefined, { scrollIntoView: false });
  const onlyItems = items.length === lines.length;
  const what = onlyItems ? `${lines.length} items` : `${lines.length} lines`;

  return (
    <div className="item-menu editor-popup" ref={ref} style={style} role="menu" aria-label={`Options for ${what}`}>
      <div className="menu-caption">{what} selected</div>
      {items.length > 0 && (
        <div className="flag-row">
          {flagChoices(editorRules(editor), flags).map((p) => (
            <button
              key={p}
              className={`flag-swatch flag-${p}` + (shared === p ? " on" : "")}
              onClick={act(() => ch().setItemsPriority(shared === p ? null : p, items).run())}
              aria-label={`${flagName(editorRules(editor), p)} flag on ${items.length} items`}
              aria-pressed={shared === p}
              title={withKeys(`${flagName(editorRules(editor), p)} flag`, keysOf(`list.flag.${p}`))}
            >
              <I.Flag width={16} height={16} />
            </button>
          ))}
          <button
            className="flag-swatch flag-none"
            disabled={flags.every((f) => !f)}
            onClick={act(() => ch().setItemsPriority(null, items).run())}
            aria-label="Clear flags"
            title={withKeys("Clear flags", keysOf("list.flag.clear"))}
          >
            ✕
          </button>
        </div>
      )}
      <button role="menuitemcheckbox" aria-checked={lit} onClick={act(() => ch().command(({ tr }) => toggleLinesHighlight(tr, lines)).run())}>
        <span className="menu-with-swatch">
          <i className={"highlight-swatch" + (lit ? " on" : "")} aria-hidden="true" />
          {lit ? "Remove Highlight" : "Highlight All"}
        </span>
      </button>
      {items.length > 0 && (
        <>
          <button role="menuitem" disabled={!editor.can().shiftItems("in", items)} onClick={act(() => ch().shiftItems("in", items).run())}>
            Nest Under Item Above <kbd className="hide-touch">⇥</kbd>
          </button>
          <button role="menuitem" onClick={act(() => ch().shiftItems("out", items).run())}>
            Move Out a Level <kbd className="hide-touch">⇧⇥</kbd>
          </button>
          {kinds.has("listItem") && (
            <button role="menuitem" onClick={act(() => ch().setItemsKind("task", items).run())}>
              Turn into Checkboxes
            </button>
          )}
          {kinds.has("taskItem") && (
            <button role="menuitem" onClick={act(() => ch().setItemsKind("bullet", items).run())}>
              Turn into Bullets
            </button>
          )}
        </>
      )}
      {picking ? (
        <button role="menuitem" onClick={act(() => editor.view.dispatch(setPicks(editor.state.tr, false)))}>
          Done Selecting
        </button>
      ) : (
        items.length > 1 && (
          <button role="menuitem" onClick={act(() => editor.view.dispatch(setPicks(editor.state.tr, true, items)))}>
            <span className="menu-with-swatch">
              <i className="ms-swatch on" aria-hidden="true" />
              Select These Items
            </span>
          </button>
        )
      )}
      {items.length > 0 && (picking || onlyItems) && (
        <>
          <div className="menu-sep" role="separator" />
          <button
            role="menuitem"
            className="danger"
            onClick={act(() => {
              ch()
                .deleteItems(items)
                .command(({ tr }) => {
                  setPicks(tr, false);
                  return true;
                })
                .run();
              haptic.warning();
              toast(`${items.length} items deleted`, () => editor.chain().focus().undo().run());
            })}
          >
            Delete {items.length} Items
          </button>
        </>
      )}
      <p className="menu-hint">
        {picking
          ? "Drag the grip of any selected item to move them all; they land together where you drop them."
          : "Drag the grip to move them together. Tab and Shift-Tab nest or un-nest them all."}
        {items.length > 0 && !onlyItems ? " Flags go on the list items." : ""}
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

const KIND_ICONS: Record<ListKind, (p: React.SVGProps<SVGSVGElement>) => React.ReactElement> = {
  bullets: I.ListIcon,
  numbered: I.NumberedList,
  checklist: I.Checklist,
  plain: I.TextLines,
};

/**
 * Options for one list item and its list: flag colour, Turn Into, move, and for a checklist Check All,
 * Uncheck All, Hide Completed and Delete Checked Items. (Not a Base UI menu: on a phone, it mustn't take
 * the focus, or the keyboard would close.)
 */
/** What the Sort List panel says applies to a list: which items are kept apart, and where that's set. */
function sortHint(r: ListRules, checklist: boolean): string {
  const apart = [r.flagsFirst && "flagged items stay on top", r.checkedLast && checklist && "checked items at the bottom"].filter(Boolean).join(" and ");
  const groups = apart ? `${apart[0].toUpperCase()}${apart.slice(1)}; the rest sort within.` : "Flagged and checked items sort with the rest.";
  return `${groups} Sub-items move with their item. The note's ••• menu ▸ Lists sets this for all its lists.`;
}

function ItemMenu({ editor, pos, anchor, rules, onClose }: MenuState & { editor: TEditor; rules: ListRules; onClose: () => void }) {
  const { ref, style } = usePopup(anchor, onClose, editor);
  const [sorting, setSorting] = useState(false);

  const node = editor.state.doc.nodeAt(pos);
  const item = node ? findItem(editor.state.doc, 0, pos) : null;
  if (!node || !item) return null;
  const priority = node.attrs.priority as Priority | null;
  const kind = listKindOf(item.list);
  const checklist = checklistAt(editor.state, pos);
  const counts = checklist ? checklistCounts(checklist.node) : null;
  // Hide/Show Completed goes by the cursor's checklist; offer it when that's this one.
  const fold = checklist && checklistAt(editor.state)?.pos === checklist.pos ? completedFold(editor.state) : null;
  const foldable = foldableAt(editor.state.doc, pos);
  const subItems = foldable && { count: foldable.count, folded: isItemFolded(editor.state, pos) };
  const act = (fn: () => void) => () => {
    onClose();
    fn();
  };
  const ch = () => editor.chain().focus();
  const auto = listAutoSort(item.list);
  const own = listRules(item.list, rules);
  // A list kept in an order (not just grouped by flag or check) can't be rearranged by hand.
  const fixed = fixedOrder(own);
  // Its note keeps its lists in an order, and this list follows it.
  const byNote = !auto && fixedOrder(rules);

  if (sorting) {
    const last = item.list.attrs.sortBy as string | null;
    return (
      <div className="item-menu editor-popup" ref={ref} style={style} role="menu" aria-label="Sort list">
        <button role="menuitem" className="menu-back" onClick={() => setSorting(false)}>
          <span className="menu-with-swatch">
            <I.Chevron width={16} height={16} style={{ transform: "rotate(90deg)" }} />
            Sort List
          </span>
        </button>
        <button
          role="menuitemcheckbox"
          aria-checked={!!auto}
          onClick={act(() => ch().setListAutoSort(!auto, pos).run())}
          title="Keep this list in an order of its own as items are added, edited, flagged or checked, whatever the note does"
        >
          Keep Sorted
          <i className={"switch" + (auto ? " on" : "")} aria-hidden="true" />
        </button>
        <div className="menu-caption">
          {auto ? "Keep sorted by" : byNote ? `This note keeps its lists sorted ${LIST_ORDER_NAMES[rules.order]}` : "Sort once by"}
        </div>
        {(auto ? KEEP_SORTED_MODES : byNote ? [] : SORT_MODES).map(({ mode, label }) => {
          const on = auto ? auto === mode : last === mode;
          return (
            <button
              key={mode}
              role={auto ? "menuitemradio" : "menuitem"}
              aria-checked={auto ? on : undefined}
              onClick={act(() => (auto ? ch().setListAutoSort(true, pos, mode).run() : ch().sortList(mode, pos).run()))}
            >
              {label}
              {on && <I.Check className="menu-check" width={16} height={16} />}
            </button>
          );
        })}
        {!auto && !byNote && (
          <button role="menuitem" disabled={!editor.can().reverseList(pos)} onClick={act(() => ch().reverseList(pos).run())}>
            Reverse Order
          </button>
        )}
        <p className="menu-hint">{sortHint(own, kind === "checklist")}</p>
      </div>
    );
  }

  return (
    <div className="item-menu editor-popup" ref={ref} style={style} role="menu" aria-label="Item options">
      <div className="flag-row">
        {flagChoices(rules, [priority]).map((p) => (
          <button
            key={p}
            className={`flag-swatch flag-${p}` + (priority === p ? " on" : "")}
            onClick={act(() => ch().setItemPriority(priority === p ? null : p, pos).run())}
            aria-label={`${flagName(rules, p)} flag`}
            aria-pressed={priority === p}
            data-command={`list.flag.${p}`}
            title={withKeys(`${flagName(rules, p)} flag`, keysOf(`list.flag.${p}`))}
          >
            <I.Flag width={16} height={16} />
          </button>
        ))}
        <button
          className="flag-swatch flag-none"
          disabled={!priority}
          onClick={act(() => ch().setItemPriority(null, pos).run())}
          aria-label="Clear flag"
          data-command="list.flag.clear"
          title={withKeys("Clear flag", keysOf("list.flag.clear"))}
        >
          ✕
        </button>
      </div>
      <div className="kind-row" role="group" aria-label="Turn list into">
        {LIST_KINDS.map((k) => {
          const Icon = KIND_ICONS[k];
          return (
            <button
              key={k}
              className={"kind-btn" + (kind === k ? " on" : "")}
              aria-pressed={kind === k}
              disabled={kind === k}
              aria-label={`Turn into ${LIST_KIND_NAMES[k]}`}
              title={`Turn into ${LIST_KIND_NAMES[k]}`}
              data-command="list.turnInto"
              onClick={act(() => ch().turnListInto(k, pos).run())}
            >
              <Icon width={18} height={18} />
            </button>
          );
        })}
      </div>
      {node.type.name === "taskItem" && (
        <button
          role="menuitem"
          data-command="list.due"
          onClick={() => {
            onClose();
            openDuePicker(editor, pos, anchor);
          }}
        >
          {node.attrs.due ? "Change Due Date…" : "Due Date…"} <kbd className="hide-touch">{keysOf("list.due")}</kbd>
        </button>
      )}
      <button
        role="menuitem"
        disabled={fixed || !editor.can().moveListItem("top", pos)}
        data-command="list.move.top"
        onClick={act(() => ch().moveListItem("top", pos).run())}
      >
        Move to Top <kbd className="hide-touch">{keysOf("list.move.top")}</kbd>
      </button>
      <button
        role="menuitem"
        disabled={fixed || !editor.can().moveListItem("bottom", pos)}
        data-command="list.move.bottom"
        onClick={act(() => ch().moveListItem("bottom", pos).run())}
      >
        Move to Bottom <kbd className="hide-touch">{keysOf("list.move.bottom")}</kbd>
      </button>
      <button role="menuitem" disabled={!editor.can().indentItem(pos)} data-command="list.indent" onClick={act(() => ch().indentItem(pos).run())}>
        Nest Under Item Above <kbd className="hide-touch">⇥</kbd>
      </button>
      <button role="menuitem" disabled={!editor.can().outdentListItem(pos)} data-command="list.outdent" onClick={act(() => ch().outdentListItem(pos).run())}>
        Move Out a Level <kbd className="hide-touch">⇧⇥</kbd>
      </button>
      <button
        role="menuitem"
        data-command="list.itemKind"
        onClick={act(() => ch().setItemKind(node.type.name === "taskItem" ? "bullet" : "task", pos).run())}
      >
        {node.type.name === "taskItem" ? "Turn into Bullet" : "Turn into Checkbox"}
      </button>
      <button role="menuitem" aria-haspopup="menu" onClick={() => setSorting(true)}>
        Sort List…
        <span className="menu-sort-state">
          {auto
            ? `Auto · ${KEEP_SORTED_MODES.find((m) => m.mode === auto)?.label}`
            : byNote
              ? `Note · ${LIST_ORDER_NAMES[rules.order]}`
              : ""}
          <I.Chevron width={14} height={14} style={{ transform: "rotate(-90deg)" }} />
        </span>
      </button>
      <button
        role="menuitem"
        data-command="block.duplicate"
        onClick={act(() =>
          ch()
            .command(({ tr }) => duplicateAt(tr, pos))
            .run(),
        )}
      >
        Duplicate Item
      </button>
      <SelectMultipleButton editor={editor} pos={pos} onClose={onClose} />
      <button
        role="menuitem"
        className="hide-touch"
        data-command="list.pickUp"
        onClick={act(() => {
          editor.chain().setTextSelection(pos + 2).run();
          run("list.pickUp");
        })}
      >
        Move with Arrow Keys <kbd>Space</kbd>
      </button>
      {subItems && (
        <button
          role="menuitem"
          data-command={subItems.folded ? "section.expand" : "section.collapse"}
          onClick={act(() => editor.chain().focus(undefined, { scrollIntoView: false }).toggleItemFold(pos).run())}
        >
          {subItems.folded ? `Expand ${subItems.count} ${subItems.count === 1 ? "Item" : "Items"}` : `Collapse ${subItems.count} ${subItems.count === 1 ? "Item" : "Items"}`}{" "}
          <kbd className="hide-touch">{keysOf(subItems.folded ? "section.expand" : "section.collapse")}</kbd>
        </button>
      )}
      {counts && (
        <>
          <div className="menu-sep" role="separator" />
          <button role="menuitem" disabled={counts.done === counts.total} data-command="list.checkAll" onClick={act(() => ch().setChecklistChecked(true, pos).run())}>
            Check All
          </button>
          <button role="menuitem" disabled={!counts.done} data-command="list.uncheckAll" onClick={act(() => ch().setChecklistChecked(false, pos).run())}>
            Uncheck All
          </button>
          {fold && (
            <button role="menuitem" data-command="list.foldCompleted" onClick={act(() => ch().toggleCompletedFold(pos).run())}>
              {fold.folded ? "Show Completed Items" : "Hide Completed Items"}
            </button>
          )}
          <button
            role="menuitem"
            className="danger"
            disabled={!counts.done}
            data-command="list.deleteChecked"
            onClick={act(() => {
              if (ch().deleteCheckedItems(pos).run()) haptic.warning();
            })}
          >
            Delete Checked Items
          </button>
        </>
      )}
      <div className="menu-sep" role="separator" />
      <button role="menuitem" className="danger" data-command="list.delete" onClick={act(() => ch().deleteListItem(pos).run())}>
        Delete Item <kbd className="hide-touch">{keysOf("list.delete")}</kbd>
      </button>
      <p className="menu-hint">
        Drag the handle to reorder ·{" "}
        <span className="hide-touch">{keysOf("list.move.up")?.slice(0, -1)}↑/↓ moves one place · </span>type <code>!!!</code>,{" "}
        <code>!!</code> or <code>!</code> at the start of an item to flag it, <code>-</code> or <code>[ ]</code> to
        make it a bullet or a checkbox
      </p>
    </div>
  );
}

/** Starts picking several items with this one, or adds it to (or takes it out of) the picked ones. */
function SelectMultipleButton({ editor, pos, onClose }: { editor: TEditor; pos: number; onClose: () => void }) {
  const { active, picks } = pickState(editor.state);
  const picked = picks.includes(pos);
  return (
    <button
      role="menuitem"
      onClick={() => {
        onClose();
        editor.view.dispatch(togglePick(editor.state, pos));
      }}
    >
      <span className="menu-with-swatch">
        <i className={"ms-swatch" + (picked ? " on" : "")} aria-hidden="true" />
        {!active ? "Select Multiple" : picked ? "Remove from Selection" : "Add to Selection"}
      </span>
    </button>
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
  const toMonday = (8 - now.getDay()) % 7 || 7;
  presets.push({ label: "Next Week", at: at(toMonday, 9) });
  return presets;
}

/** Set, change or remove a note's reminder. Each iPhone shows it as a notification. */
function ReminderMenu({ noteId, remindAt, anchor, onClose }: { noteId: string; remindAt: number | null; anchor: DOMRect; onClose: () => void }) {
  // A time of your own: its field shows in place of "Pick a Date & Time…". (Not from the start: the menu
  // would open with the field focused, so the arrow keys would change the date rather than the item.)
  const [picking, setPicking] = useState(false);
  const [custom, setCustom] = useState(() => toLocalInput(remindAt && remindAt > Date.now() ? remindAt : Date.now() + 3600_000));
  const customAt = new Date(custom).getTime();

  const set = async (at: number | null) => {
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
      <MenuGroup label="Remind me">
        {reminderPresets().map((p) => (
          <MenuItem key={p.label} meta={presetFmt.format(p.at)} onClick={() => void set(p.at)}>
            {p.label}
          </MenuItem>
        ))}
      </MenuGroup>
      {!picking ? (
        <MenuItem keepOpen onClick={() => setPicking(true)}>
          Pick a Date &amp; Time…
        </MenuItem>
      ) : (
        <form
          className="reminder-custom"
          // Keys typed here are the date's, not the menu's (arrows, typing a letter to jump to an item).
          onKeyDown={(e) => e.key !== "Escape" && e.key !== "Tab" && e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            if (!(customAt > Date.now())) return;
            onClose();
            void set(customAt);
          }}
        >
          <input
            type="datetime-local"
            autoFocus
            value={custom}
            min={toLocalInput(Date.now())}
            onChange={(e) => setCustom(e.target.value)}
            aria-label="Reminder date and time"
          />
          <button type="submit" className="text-btn" disabled={!(customAt > Date.now())}>
            Set
          </button>
        </form>
      )}
      {remindAt !== null && (
        <>
          <MenuSeparator />
          <MenuItem danger icon={<I.Bell width={16} height={16} />} onClick={() => void set(null)}>
            Remove Reminder
          </MenuItem>
        </>
      )}
      {!isNative && <p className="menu-hint">Reminders appear as notifications on your iPhone.</p>}
    </Menu>
  );
}

/** Takes a template's {{cursor}} out of a new note and puts the cursor there. False if there's none. */
function placeCursorMark(editor: TEditor): boolean {
  let at = -1;
  editor.state.doc.descendants((node, pos) => {
    if (at >= 0) return false;
    if (node.isText && node.text!.includes(CURSOR)) at = pos + node.text!.indexOf(CURSOR);
  });
  if (at < 0) return false;
  editor.view.dispatch(editor.state.tr.delete(at, at + CURSOR.length).setMeta("addToHistory", false));
  editor.view.focus();
  editor.commands.setTextSelection(at);
  return true;
}
