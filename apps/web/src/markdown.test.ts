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

test("tables: a pipe table, header first, and back again", async () => {
  const { markdownToHtml } = await import("@quill/shared");
  // As the editor writes it: column widths, then rows of header and data cells holding paragraphs.
  const html =
    '<table style="min-width: 75px"><colgroup><col style="min-width: 25px"><col style="min-width: 25px"></colgroup><tbody>' +
    '<tr><th colspan="1" rowspan="1"><p>Item</p></th><th colspan="1" rowspan="1"><p>Qty</p></th></tr>' +
    '<tr><td colspan="1" rowspan="1"><p><strong>Apples</strong></p></td><td colspan="1" rowspan="1"><p>3</p></td></tr></tbody></table>';
  assert.equal(htmlToMarkdown(html), "| Item | Qty |\n| --- | --- |\n| **Apples** | 3 |");
  assert.equal(
    markdownToHtml("| Item | Qty |\n|---|--:|\n| Apples | 3 |"),
    '<table><tbody><tr><th><p>Item</p></th><th style="text-align: right"><p>Qty</p></th></tr>' +
      '<tr><td><p>Apples</p></td><td style="text-align: right"><p>3</p></td></tr></tbody></table>',
  );

  // Pipes in text and in code, two lines in a cell, an empty cell, alignment: all survive.
  for (const md of [
    "| A \\| B | `x\\|y` |\n| :---: | --- |\n| one<br>two |  |",
    "| Name | Note |\n| --- | --- |\n| C:\\ \\| D | *it* |",
  ]) {
    assert.equal(htmlToMarkdown(markdownToHtml(md)), md);
  }
  // A backslash right before a pipe.
  const slash = "<table><tbody><tr><th><p>a\\|b</p></th></tr><tr><td><p>c</p></td></tr></tbody></table>";
  assert.equal(htmlToMarkdown(slash), "| a\\\\\\|b |\n| --- |\n| c |");
  assert.equal(markdownToHtml(htmlToMarkdown(slash)), slash);
  assert.match(markdownToHtml("| A \\| B | `x\\|y` |\n| --- | --- |\n| 1 | 2 |"), /<th><p>A \| B<\/p><\/th><th><p><code>x\|y<\/code><\/p><\/th>/);

  // A table without a header row has an empty one in Markdown, which reads back as none.
  const plain = "<table><tbody><tr><td><p>a</p></td><td><p>b</p></td></tr></tbody></table>";
  assert.equal(htmlToMarkdown(plain), "|  |  |\n| --- | --- |\n| a | b |");
  assert.equal(markdownToHtml(htmlToMarkdown(plain)), plain);
  // Rows can be short or long: the header says how many columns.
  assert.equal(markdownToHtml("| a | b |\n| - | - |\n| 1 |\n| 1 | 2 | 3 |"), "<table><tbody><tr><th><p>a</p></th><th><p>b</p></th></tr><tr><td><p>1</p></td><td><p></p></td></tr><tr><td><p>1</p></td><td><p>2</p></td></tr></tbody></table>");
});

test("tables: text with pipes isn't mistaken for one", async () => {
  const { markdownToHtml } = await import("@quill/shared");
  // A line with a pipe, then a divider: not a table (the rule row has to match the columns).
  assert.equal(markdownToHtml("a | b\n---"), "<p>a | b</p><hr>");
  // Lines of a paragraph that read as a rule row have their pipes escaped, so nothing becomes a table.
  for (const html of ["<p>| not | a table |</p><p>| --- | --- |</p>", "<p>a | b<br>--- | ---</p>"]) {
    assert.equal(markdownToHtml(htmlToMarkdown(html)), html);
  }
  assert.equal(htmlToMarkdown("<p>a | b<br>--- | ---</p>"), "a | b\\\n--- \\| ---");
});
