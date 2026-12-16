import { test } from "node:test";
import assert from "node:assert/strict";
import { folderInk, FOLDER_INKS, htmlToText, markdownToHtml, noteStats } from "@quill/shared";

test("flagged checklist items round-trip through Markdown", () => {
  const md = "- [ ] 🔴 Call the bank\n- [x] 🟢 Buy milk\n- [ ] Plain";
  const html = markdownToHtml(md);
  assert.match(html, /<li data-type="taskItem" data-checked="false" data-priority="red">/);
  assert.match(html, /data-checked="true" data-priority="green"/);
  assert.ok(!html.includes("🔴"), "emoji becomes an attribute, not text");
  assert.equal(htmlToText(html), md);
});

test("flagged bullet and numbered items round-trip", () => {
  const html = markdownToHtml("- 🟡 Soon\n- Later");
  assert.equal(html, '<ul><li data-priority="yellow"><p>Soon</p></li><li><p>Later</p></li></ul>');
  assert.equal(htmlToText(html), "- 🟡 Soon\n- Later");
  assert.match(markdownToHtml("1. 🔴 First"), /<ol><li data-priority="red"><p>First<\/p><\/li><\/ol>/);
});

test("editor HTML with attributes in any order converts to text", () => {
  const html =
    '<ul data-type="taskList"><li data-priority="red" data-checked="true" data-type="taskItem"><label><input type="checkbox" checked><span></span></label><div><p>Done</p></div></li></ul>';
  assert.equal(htmlToText(html), "- [x] 🔴 Done");
});

test("noteStats counts checklist progress, open flags and words", () => {
  const html =
    "<h1>Packing</h1>" +
    markdownToHtml("- [ ] 🔴 Passport\n- [x] 🔴 Tickets\n- [ ] 🟡 Adapters\n- [x] Shoes\n\nOne bag each.\n\n- 🟢 Ask about the flat");
  const s = noteStats(html);
  assert.equal(s.tasks, 4);
  assert.equal(s.done, 2);
  assert.deepEqual(s.flags, { red: 1, yellow: 1, green: 1 }, "checked items don't count as open flags");
  assert.equal(s.words, 12);
  assert.deepEqual(noteStats("<h1></h1>"), { tasks: 0, done: 0, flags: { red: 0, yellow: 0, green: 0 }, words: 0 });
});

test("folderInk keeps a chosen ink and otherwise picks a stable one from the id", () => {
  assert.equal(folderInk({ id: "abc", color: "teal" }), "teal");
  const picked = folderInk({ id: "1f6d0c8e-2b1e-4b8a-9c39-3f8e7d2a9b10" });
  assert.ok(FOLDER_INKS.includes(picked));
  assert.equal(folderInk({ id: "1f6d0c8e-2b1e-4b8a-9c39-3f8e7d2a9b10", color: null }), picked);
  assert.equal(folderInk({ id: "x", color: "neon" as never }), folderInk({ id: "x" }), "unknown inks fall back");
});
