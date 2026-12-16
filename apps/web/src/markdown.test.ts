import { test } from "node:test";
import assert from "node:assert/strict";
import { htmlToMarkdown } from "@quill/shared";

test("headings, paragraphs and inline styles", () => {
  assert.equal(
    htmlToMarkdown("<h1>Trip</h1><p>Pack <strong>light</strong>, <em>really</em> <s>heavy</s> <code>x</code></p><p></p><h2>Days</h2>"),
    // The empty paragraph is a blank line in the note, so it's kept as an extra one.
    "# Trip\n\nPack **light**, *really* ~~heavy~~ `x`\n\n\n\n## Days",
  );
});

test("checklists keep their state, flags and nesting", () => {
  const html =
    '<ul data-type="taskList"><li data-checked="false" data-type="taskItem"><label><input type="checkbox"><span></span></label>' +
    '<div><p>Passport</p><ul data-type="taskList"><li data-checked="true" data-priority="red" data-type="taskItem"><label><input type="checkbox" checked><span></span></label><div><p>Charger</p></div></li></ul></div></li></ul>';
  assert.equal(htmlToMarkdown(html), "- [ ] Passport\n  - [x] 🔴 Charger");
});

test("bullets, numbers and quotes", () => {
  assert.equal(htmlToMarkdown("<ol><li><p>One</p></li><li><p>Two</p></li></ol><p>After</p>"), "1. One\n2. Two\n\nAfter");
  assert.equal(htmlToMarkdown("<blockquote><p>Said &amp; done</p></blockquote>"), "> Said & done");
  assert.equal(htmlToMarkdown("<ul><li><p>a</p></li></ul>"), "- a");
});
