// The Yjs spike (docs/sharing-plan.md §5.3): real editors (the app's own list and block tools, in a
// headless DOM) on Yjs documents, offline and merging. Each test answers one of the spike's questions;
// docs/yjs-spike.md has the findings.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import * as Y from "yjs";
import type { Editor as TEditor } from "@tiptap/core";
import { applyHtml, decodeState, encodeState, htmlToDoc, htmlToYDoc, yDocToHtml, FIELD } from "../src/ydoc.ts";

let Editor: typeof import("@tiptap/core").Editor;
let Collaboration: typeof import("@tiptap/extension-collaboration").default;
let ListTools: typeof import("../../web/src/listTools.ts").ListTools;
let BlockTools: typeof import("../../web/src/blockTools.ts").BlockTools;
let noteExtensions: typeof import("@quill/editor-schema").noteExtensions;

before(async () => {
  GlobalRegistrator.register();
  ({ Editor } = await import("@tiptap/core"));
  Collaboration = (await import("@tiptap/extension-collaboration")).default;
  ({ ListTools } = await import("../../web/src/listTools.ts"));
  ({ BlockTools } = await import("../../web/src/blockTools.ts"));
  ({ noteExtensions } = await import("@quill/editor-schema"));
});

// ---- helpers -------------------------------------------------------------------------

/** An editor like the app's, bound to `doc`. `sinkChecked` turns on the automatic sort. */
function client(doc: Y.Doc, sinkChecked = false): TEditor {
  return new Editor({
    element: document.createElement("div"),
    extensions: [
      ...noteExtensions({ undoRedo: false }),
      BlockTools,
      ListTools.configure({ sinkChecked: () => sinkChecked }),
      Collaboration.configure({ document: doc, field: FIELD }),
    ],
  });
}

/** Two devices exchange everything they have (what the server relays when both are online). */
function sync(a: Y.Doc, b: Y.Doc) {
  const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, toB, "remote");
  Y.applyUpdate(a, toA, "remote");
}

/** Devices that start from the server's converted copy of a note (never converting it themselves). */
function devices(html: string, n = 2, sinkChecked = false) {
  const state = encodeState(htmlToYDoc(html));
  return Array.from({ length: n }, () => {
    const doc = decodeState(state);
    return { doc, ed: client(doc, sinkChecked) };
  });
}

/** Where the text `needle` starts in the editor's document. */
function posOf(ed: TEditor, needle: string): number {
  let found = -1;
  ed.state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isText && node.text!.includes(needle)) found = pos + node.text!.indexOf(needle);
    return true;
  });
  assert.ok(found >= 0, `"${needle}" not found in ${ed.getText()}`);
  return found;
}

/** Types `text` one character at a time, as a person does. */
function type(ed: TEditor, at: number, text: string) {
  for (let i = 0; i < text.length; i++) ed.commands.insertContentAt(at + i, text[i]);
}

/** Ticks the checklist item holding `needle`, the way its checkbox does. */
function check(ed: TEditor, needle: string, checked = true) {
  const $pos = ed.state.doc.resolve(posOf(ed, needle));
  for (let d = $pos.depth; d > 0; d--) {
    if ($pos.node(d).type.name === "taskItem") {
      const at = $pos.before(d);
      ed.view.dispatch(ed.state.tr.setNodeMarkup(at, undefined, { ...$pos.node(d).attrs, checked }));
      return;
    }
  }
  assert.fail(`"${needle}" isn't in a checklist item`);
}

/** The checklist's items, top level, as text (with ✓ for checked). */
function items(ed: TEditor): string[] {
  const out: string[] = [];
  ed.state.doc.descendants((node) => {
    if (node.type.name === "taskItem") {
      out.push((node.attrs.checked ? "✓ " : "") + node.firstChild!.textContent);
      return false;
    }
    return true;
  });
  return out;
}

const taskItem = (text: string, checked = false) =>
  `<li data-type="taskItem" data-checked="${checked}"><label><input type="checkbox"${checked ? ' checked="checked"' : ""}><span></span></label><div><p>${text}</p></div></li>`;
const checklist = (...texts: string[]) => `<ul data-type="taskList">${texts.map((t) => taskItem(t)).join("")}</ul>`;
const GROCERIES = `<h1>Groceries</h1>${checklist("milk", "bread", "apples", "coffee")}`;

/** Same document, whatever the HTML's attribute order: compare the parsed documents. */
const sameDoc = (a: string, b: string) => assert.deepEqual(htmlToDoc(a).toJSON(), htmlToDoc(b).toJSON());

// ---- 1. converting notes --------------------------------------------------------------

describe("1. converting HTML notes to Yjs on the server", () => {
  const corpus: Record<string, string> = {
    empty: "",
    "title only": "<h1>Untitled</h1>",
    "plain text": "<h1>Note</h1><p>First line</p><p>Second, with <strong>bold</strong>, <em>italic</em>, <s>struck</s>, <u>underlined</u>, <code>code</code> and <mark>highlight</mark>.</p>",
    headings: "<h1>T</h1><h2>Section</h2><p>a</p><h3>Sub</h3><p>b</p>",
    "bullets and numbers": "<h1>T</h1><ul><li><p>one</p><ul><li><p>nested</p></li></ul></li><li><p>two</p></li></ul><ol start=\"3\"><li><p>three</p></li></ol>",
    "checklist with flags": `<h1>T</h1><ul data-type="taskList"><li data-type="taskItem" data-checked="true" data-priority="red"><label><input type="checkbox" checked="checked"><span></span></label><div><p>done and red</p></div></li>${taskItem("open")}</ul>`,
    "nested checklist with bullets": `<h1>T</h1><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>parent</p><ul data-type="taskList">${taskItem("child")}</ul><ul><li><p>a bullet under it</p></li></ul></div></li></ul>`,
    "quote, code, rule, break": "<h1>T</h1><blockquote><p>quoted</p></blockquote><pre><code>let x = 1;\nx++;</code></pre><hr><p>line<br>break</p>",
    links: '<h1>T</h1><p><a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com">link</a></p>',
    "written by an assistant (markup the editor doesn't have)": "<h1>From Claude</h1><div><p>wrapped</p></div><table><tr><td>cell</td></tr></table><p>after</p>",
  };

  for (const [name, html] of Object.entries(corpus)) {
    test(`round trip: ${name}`, () => {
      const back = yDocToHtml(htmlToYDoc(html));
      sameDoc(back, html); // the editor sees the same document before and after
      assert.equal(yDocToHtml(htmlToYDoc(back)), back, "converting again changes nothing");
    });
  }

  test("two independent conversions of one note double it when merged: convert once, on the server", () => {
    const a = htmlToYDoc(GROCERIES);
    const b = htmlToYDoc(GROCERIES);
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
    assert.equal((yDocToHtml(a).match(/milk/g) ?? []).length, 2, "the note is there twice");
  });
});

// ---- 2. two offline devices on one checklist -------------------------------------------

describe("2. two devices editing the same checklist offline, then merging", () => {
  test("different items: every change survives, and both end up identical", () => {
    const [a, b] = devices(GROCERIES);
    type(a.ed, posOf(a.ed, "milk") + 4, " (oat)");
    a.ed.commands.insertContentAt(a.ed.state.doc.content.size - 2, taskItem("eggs"));
    type(b.ed, posOf(b.ed, "bread") + 5, " x2");
    check(b.ed, "coffee");

    sync(a.doc, b.doc);
    assert.equal(a.ed.getHTML(), b.ed.getHTML());
    const merged = items(a.ed).join(" | ");
    for (const s of ["milk (oat)", "bread x2", "✓ coffee", "eggs"]) assert.ok(merged.includes(s), `${s} in ${merged}`);
  });

  test("the same item: both people's typing is kept, character by character", () => {
    const [a, b] = devices(GROCERIES);
    type(a.ed, posOf(a.ed, "apples") + 6, " (green)");
    type(b.ed, posOf(b.ed, "apples"), "6 ");
    sync(a.doc, b.doc);
    assert.equal(a.ed.getHTML(), b.ed.getHTML());
    assert.ok(items(a.ed).includes("6 apples (green)"), items(a.ed).join(" | "));
  });

  test("one deletes an item the other is typing in: the typing goes with it (no zombie item)", () => {
    const [a, b] = devices(GROCERIES);
    const p = posOf(a.ed, "bread");
    const $p = a.ed.state.doc.resolve(p);
    a.ed.commands.deleteRange({ from: $p.before($p.depth - 1), to: $p.after($p.depth - 1) });
    type(b.ed, posOf(b.ed, "bread") + 5, " rolls");
    sync(a.doc, b.doc);
    assert.equal(a.ed.getHTML(), b.ed.getHTML());
    assert.deepEqual(items(a.ed), ["milk", "apples", "coffee"]);
  });
});

// ---- 3. the automatic sort with two devices -----------------------------------------------

describe("3. the automatic sort (checked items sink) with two devices", () => {
  test("one device: checking an item moves it to the bottom", () => {
    const [a] = devices(GROCERIES, 1, true);
    check(a.ed, "milk");
    assert.deepEqual(items(a.ed), ["bread", "apples", "coffee", "✓ milk"]);
  });

  test("FINDING: someone typing in an item while the other device checks it loses their typing", () => {
    const [a, b] = devices(GROCERIES, 2, true);
    check(a.ed, "bread"); // the sort rebuilds the list: "bread" is a new copy at the bottom
    type(b.ed, posOf(b.ed, "bread") + 5, " rolls");
    sync(a.doc, b.doc);
    assert.equal(a.ed.getHTML(), b.ed.getHTML());
    const merged = items(a.ed).join(" | ");
    assert.ok(!merged.includes("rolls"), `typing was kept: ${merged}`);
    finding("typing-into-moved-item", merged);
  });

  test("FINDING: two devices checking the same item offline", () => {
    const [a, b] = devices(GROCERIES, 2, true);
    check(a.ed, "milk");
    check(b.ed, "milk");
    sync(a.doc, b.doc);
    sync(a.doc, b.doc); // and again, for any sort the merge set off
    assert.equal(a.ed.getHTML(), b.ed.getHTML());
    finding("both-check-same-item", items(a.ed).join(" | "));
  });

  test("FINDING: two devices checking different items offline", () => {
    const [a, b] = devices(GROCERIES, 2, true);
    check(a.ed, "milk");
    check(b.ed, "apples");
    sync(a.doc, b.doc);
    sync(a.doc, b.doc);
    assert.equal(a.ed.getHTML(), b.ed.getHTML());
    finding("check-different-items", items(a.ed).join(" | "));
  });

  test("online, one at a time: checks on both devices stay correct", () => {
    const [a, b] = devices(GROCERIES, 2, true);
    check(a.ed, "milk");
    sync(a.doc, b.doc);
    check(b.ed, "apples");
    sync(a.doc, b.doc);
    assert.equal(a.ed.getHTML(), b.ed.getHTML());
    // The sort is stable by position in the list, so apples (above milk) stays above it.
    assert.deepEqual(items(a.ed), ["bread", "coffee", "✓ apples", "✓ milk"]);
  });
});

// ---- 4. an assistant's write merging with an offline phone edit ------------------------

describe("4. an AI update_note merging with an offline phone edit", () => {
  test("applied as the smallest change, both the assistant's and the phone's edits survive", () => {
    const server = htmlToYDoc(GROCERIES);
    const phone = decodeState(encodeState(server));
    const phoneEd = client(phone);
    type(phoneEd, posOf(phoneEd, "coffee") + 6, " beans");

    // The assistant read the note before the phone's edit and writes it back with two changes.
    applyHtml(server, `<h1>Groceries</h1>${checklist("milk", "sourdough bread", "apples", "coffee", "tea")}`);

    sync(server, phone);
    const merged = items(phoneEd);
    assert.deepEqual(merged, ["milk", "sourdough bread", "apples", "coffee beans", "tea"]);
    assert.equal(yDocToHtml(server), phoneEd.getHTML());
  });

  test("FINDING: replacing the whole note instead doubles or loses the phone's edit", () => {
    const server = htmlToYDoc(GROCERIES);
    const phone = decodeState(encodeState(server));
    const phoneEd = client(phone);
    type(phoneEd, posOf(phoneEd, "coffee") + 6, " beans");
    // Naive: clear the document and insert the assistant's version.
    const fresh = htmlToYDoc(`<h1>Groceries</h1>${checklist("milk", "sourdough bread", "apples", "coffee", "tea")}`);
    server.transact(() => {
      const f = server.getXmlFragment(FIELD);
      f.delete(0, f.length);
      Y.applyUpdate(server, Y.encodeStateAsUpdate(fresh)); // a second copy of the content, from another "client"
    });
    sync(server, phone);
    finding("naive-replace", items(phoneEd).join(" | "));
  });

  test("the assistant and the phone change the same item: Yjs keeps both edits", () => {
    const server = htmlToYDoc(GROCERIES);
    const phone = decodeState(encodeState(server));
    const phoneEd = client(phone);
    type(phoneEd, posOf(phoneEd, "apples") + 6, " x6");
    applyHtml(server, `<h1>Groceries</h1>${checklist("milk", "bread", "green apples", "coffee")}`);
    sync(server, phone);
    finding("same-item-ai-and-phone", items(phoneEd).join(" | "));
    assert.ok(items(phoneEd).some((t) => t.includes("green") && t.includes("x6")), items(phoneEd).join(" | "));
  });
});

// ---- 5. document size after a month of grocery-list churn --------------------------------

describe("5. document size after a month of grocery-list churn", () => {
  test("a month of adding, checking and clearing items", () => {
    const words = ["milk", "bread", "eggs", "butter", "coffee", "apples", "pasta", "rice", "onions", "tomatoes", "cheese", "yogurt"];
    for (const gc of [true, false]) {
      let state = encodeState(htmlToYDoc(GROCERIES));
      let html = "";
      let edits = 0;
      for (let day = 0; day < 30; day++) {
        // Each day is a new session (a new Yjs client id), as when the phone reopens the note.
        const doc = new Y.Doc({ gc });
        Y.applyUpdate(doc, state);
        const ed = client(doc, true);
        for (let k = 0; k < 8; k++) {
          addItem(ed);
          type(ed, lastItemTextPos(ed), `${words[(day * 8 + k) % words.length]} ${day}`);
          edits++;
        }
        for (const t of items(ed).filter((x) => !x.startsWith("✓")).slice(0, 6)) check(ed, t);
        // "Clear checked": the shopping is done.
        clearChecked(ed);
        html = ed.getHTML();
        state = Y.encodeStateAsUpdate(doc);
        ed.destroy();
      }
      sizes.push({ gc, html: html.length, state: state.length, items: edits });
    }
    finding("size", sizes.map((s) => `gc ${s.gc ? "on" : "off"}: Yjs ${kb(s.state)} for ${kb(s.html)} of HTML (${s.items} items typed)`).join("; "));
    const on = sizes.find((s) => s.gc)!;
    assert.ok(on.state < 64 * 1024, `a month of churn stays small with GC on (${kb(on.state)})`);
  });
});

const sizes: { gc: boolean; html: number; state: number; items: number }[] = [];
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;

/** Adds an empty item at the end of the checklist (making one if clearing it removed it). */
function addItem(ed: TEditor) {
  let end = -1;
  ed.state.doc.descendants((node, pos) => {
    if (node.type.name === "taskList") {
      end = pos + node.nodeSize - 1;
      return false;
    }
    return true;
  });
  if (end < 0) ed.commands.insertContentAt(ed.state.doc.content.size, `<ul data-type="taskList">${taskItem("")}</ul>`);
  else ed.commands.insertContentAt(end, taskItem(""));
}

/** Inside the new, empty checklist item (taskItem > paragraph > text). */
function lastItemTextPos(ed: TEditor): number {
  let at = -1;
  ed.state.doc.descendants((node, pos) => {
    if (node.type.name === "taskItem" && node.textContent === "") at = pos + 2;
    return true;
  });
  assert.ok(at > 0, "no empty item");
  return at;
}

function clearChecked(ed: TEditor) {
  const ranges: [number, number][] = [];
  ed.state.doc.descendants((node, pos) => {
    if (node.type.name === "taskItem" && node.attrs.checked) {
      ranges.push([pos, pos + node.nodeSize]);
      return false;
    }
    return true;
  });
  const tr = ed.state.tr;
  for (const [from, to] of ranges.reverse()) tr.delete(from, to);
  ed.view.dispatch(tr);
}

/** Findings are printed so the spike write-up can quote them; set SPIKE_QUIET=1 to hide. */
function finding(name: string, detail: string) {
  if (!process.env.SPIKE_QUIET) console.log(`  [finding] ${name}: ${detail}`);
}
