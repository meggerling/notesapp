/**
 * Lists in a note edited live are sorted on screen only (docs/sharing-plan.md §10, decision 7): ticking
 * or flagging an item never moves it in the note, because a move is a delete and an insert, and merged
 * with another device's edits that doubles the item or loses what was typed in it (docs/yjs-spike.md).
 * The app's real list tools, on two devices sharing one Yjs document.
 */
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as Y from "yjs";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor as TEditor } from "@tiptap/core";
import { BUILT_IN_LIST_RULES, type ListRules } from "@quill/shared";

let Editor: typeof import("@tiptap/core").Editor;
let Collaboration: typeof import("@tiptap/extension-collaboration").default;
let noteExtensions: typeof import("@quill/editor-schema").noteExtensions;
let lt: typeof import("./listTools");
let docHtml: typeof import("./docHtml");

before(async () => {
  GlobalRegistrator.register();
  ({ Editor } = await import("@tiptap/core"));
  Collaboration = (await import("@tiptap/extension-collaboration")).default;
  ({ noteExtensions } = await import("@quill/editor-schema"));
  lt = await import("./listTools");
  docHtml = await import("./docHtml");
});

const GROCERIES =
  '<h1>Groceries</h1><ul data-type="taskList">' +
  ["milk", "bread", "apples", "coffee"].map((t) => `<li data-type="taskItem" data-checked="false"><p>${t}</p></li>`).join("") +
  "</ul>";

function client(doc: Y.Doc, screenOrder: boolean, rules: ListRules = BUILT_IN_LIST_RULES): TEditor {
  const el = document.createElement("div");
  document.body.append(el);
  return new Editor({
    element: el,
    extensions: [
      ...noteExtensions({ undoRedo: false }),
      Collaboration.configure({ document: doc, field: docHtml.FIELD }),
      lt.ListTools.configure({ rules: () => rules, onOpenMenu: () => {}, noteId: null, carryFlags: () => false, screenOrder }),
    ],
  });
}

/** Devices that start from one copy of the note. */
function devices(html: string, screenOrder = true, rules?: ListRules) {
  const start = new Y.Doc();
  docHtml.applyHtmlTo(start, html);
  const state = Y.encodeStateAsUpdate(start);
  return [0, 1].map(() => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, state);
    return { doc, ed: client(doc, screenOrder, rules) };
  });
}

function sync(a: Y.Doc, b: Y.Doc) {
  const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, toB, "remote");
  Y.applyUpdate(a, toA, "remote");
}

/** The items in the note's order, "✓ " before checked ones. */
function items(ed: TEditor): string[] {
  const out: string[] = [];
  ed.state.doc.descendants((n) => {
    if (n.type.name === "taskItem") out.push((n.attrs.checked ? "✓ " : "") + n.firstChild!.textContent);
    return true;
  });
  return out;
}

/** The items in the order they're drawn: the editor's DOM, placed by each item's CSS `order`. */
function shown(ed: TEditor): string[] {
  const list = ed.view.dom.querySelector('ul[data-type="taskList"]')!;
  const lis = [...list.children].filter((c) => c.tagName === "LI") as HTMLElement[];
  const order = (li: HTMLElement) => Number(li.style.order || 0);
  return lis
    .map((li, i) => ({ li, i }))
    .sort((a, b) => order(a.li) - order(b.li) || a.i - b.i)
    .map(({ li }) => (li.dataset.checked === "true" ? "✓ " : "") + li.querySelector("p")!.textContent);
}

function posOf(ed: TEditor, text: string): number {
  let at = -1;
  ed.state.doc.descendants((n, pos) => {
    if (at < 0 && n.type.name === "taskItem" && n.firstChild!.textContent === text) at = pos;
    return at < 0;
  });
  assert.ok(at >= 0, text);
  return at;
}

const check = (ed: TEditor, text: string) => ed.view.dispatch(ed.state.tr.setNodeAttribute(posOf(ed, text), "checked", true));

test("a tick reorders the list on screen only: the note keeps its order", () => {
  const [{ ed }] = devices(GROCERIES);
  check(ed, "milk");
  assert.deepEqual(items(ed), ["✓ milk", "bread", "apples", "coffee"]);
  assert.deepEqual(shown(ed), ["bread", "apples", "coffee", "✓ milk"]);
});

test("outside a live note, the tick still moves the item in the note (main's sort)", () => {
  const [{ ed }] = devices(GROCERIES, false);
  check(ed, "milk");
  assert.deepEqual(items(ed), ["bread", "apples", "coffee", "✓ milk"]);
});

test("two devices checking the same item offline: it stays one item", () => {
  const [a, b] = devices(GROCERIES);
  check(a.ed, "milk");
  check(b.ed, "milk");
  sync(a.doc, b.doc);
  assert.deepEqual(items(a.ed), ["✓ milk", "bread", "apples", "coffee"]);
  assert.deepEqual(items(a.ed), items(b.ed));
  assert.deepEqual(shown(b.ed), ["bread", "apples", "coffee", "✓ milk"]);
});

test("typing in an item while another device checks it: the typing is kept", () => {
  const [a, b] = devices(GROCERIES);
  const at = posOf(a.ed, "bread") + 2 + "bread".length;
  a.ed.view.dispatch(a.ed.state.tr.insertText(" (rye)", at));
  check(b.ed, "bread");
  sync(a.doc, b.doc);
  assert.deepEqual(items(a.ed), ["milk", "✓ bread (rye)", "apples", "coffee"]);
  assert.deepEqual(items(a.ed), items(b.ed));
});

test("the item being typed in stays where it is until the cursor leaves it", () => {
  const [{ ed }] = devices(GROCERIES, true, { ...BUILT_IN_LIST_RULES, order: "alpha" });
  assert.deepEqual(shown(ed), ["apples", "bread", "coffee", "milk"]);
  // Typing "z" before "apples" would sort it last: it stays first while the cursor is in it...
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, posOf(ed, "apples") + 2)));
  ed.view.dispatch(ed.state.tr.insertText("z"));
  assert.deepEqual(shown(ed), ["zapples", "bread", "coffee", "milk"]);
  // ...and falls into place once it leaves.
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, posOf(ed, "bread") + 2)));
  assert.deepEqual(shown(ed), ["bread", "coffee", "milk", "zapples"]);
  assert.deepEqual(items(ed), ["milk", "bread", "zapples", "coffee"]);
});

test("a drag or a move first puts the list in its screen order", () => {
  const [{ ed }] = devices(GROCERIES);
  check(ed, "milk");
  // Move Item Up on coffee (shown third, above ✓ milk): it goes above apples, as on screen.
  ed.commands.moveListItem("up", posOf(ed, "coffee"));
  assert.deepEqual(items(ed), ["bread", "coffee", "apples", "✓ milk"]);
  assert.deepEqual(shown(ed), items(ed));
});

test("Backspace at the start of a line joins it to the line shown above it", () => {
  const [{ ed }] = devices('<ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>milk</p></li><li data-type="taskItem" data-checked="false"><p>bread</p></li></ul><p>eggs</p>');
  assert.deepEqual(shown(ed), ["bread", "✓ milk"]);
  // The paragraph below the list: Backspace at its start joins it to "✓ milk", the line shown above it.
  let para = -1;
  ed.state.doc.forEach((n, off) => {
    if (n.type.name === "paragraph") para = off;
  });
  ed.view.dispatch(ed.state.tr.setSelection(TextSelection.create(ed.state.doc, para + 1)));
  ed.view.someProp("handleKeyDown", (f) => f(ed.view, new KeyboardEvent("keydown", { key: "Backspace" })));
  // In the note "✓ milk" comes first: joined there, eggs would have gone onto bread.
  assert.deepEqual(items(ed), ["bread", "✓ milkeggs"]);
});

test("Tab nests an item under the one shown above it", () => {
  const [{ ed }] = devices(GROCERIES);
  check(ed, "milk");
  // Shown first, bread has nothing above it to go under (in the note, "✓ milk" is above it).
  ed.commands.indentItem(posOf(ed, "bread"));
  assert.equal(ed.state.doc.child(1).childCount, 4);
  // Apples goes under bread, the item shown above it.
  ed.commands.indentItem(posOf(ed, "apples"));
  const bread = ed.state.doc.child(1).child(0);
  assert.equal(bread.firstChild!.textContent, "bread");
  assert.equal(bread.lastChild!.firstChild!.firstChild!.textContent, "apples");
});
