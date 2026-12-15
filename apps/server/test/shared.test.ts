import { test } from "node:test";
import assert from "node:assert/strict";
import { htmlToText, markdownToHtml } from "@quill/shared";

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
