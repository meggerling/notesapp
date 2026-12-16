import { test } from "node:test";
import assert from "node:assert/strict";
import { folderInk, FOLDER_INKS, htmlToText, markdownToHtml, noteStats, sortFolders } from "@quill/shared";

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

test("sortFolders: placed folders in their order, then the rest by name", () => {
  const order = sortFolders([
    { name: "beta", sortOrder: null },
    { name: "Zed", sortOrder: 2 },
    { name: "alpha" },
    { name: "Middle", sortOrder: 0.5 },
    { name: "Folder 10" },
    { name: "Folder 9" },
  ]).map((f) => f.name);
  assert.deepEqual(order, ["Middle", "Zed", "alpha", "beta", "Folder 9", "Folder 10"]);
});

// ---- Markdown round trips (docs/ux-plan.md §10): what an assistant reads, edits and sends back ----

import { appendMarkdown, composeBody, htmlToMarkdown } from "@quill/shared";

/** The editor's own HTML for a note with every kind of content. */
const RICH =
  "<h1>Trip</h1>" +
  '<p>Pack <strong>light</strong>, <em>really</em> <s>heavy</s> <code>x*y</code> <u>under</u> <mark>bright</mark> and <a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com/a_b">a <strong>link</strong></a>.</p>' +
  "<p></p>" +
  "<p>Line one<br>line two</p>" +
  "<p><strong><em>both</em></strong> and <strong>bold </strong>then</p>" +
  "<p>1. not a list, # not a heading, 5 * 3 = 15, snake_case, C:\\path, a*b*c, [x](y), ==no==</p>" +
  "<h2>Days</h2><h3>Day one</h3>" +
  "<blockquote><p>Said &amp; done</p><ul><li><p>in quote</p></li></ul></blockquote>" +
  '<pre><code class="language-js">const a = `b`;\nif (a) { x(); }</code></pre>' +
  "<hr>" +
  '<ol start="3"><li><p>Three</p><p>second para</p></li><li><p>Four</p><ul><li data-priority="red"><p>sub</p></li></ul></li></ol>' +
  '<ul data-type="taskList"><li data-checked="false" data-type="taskItem"><label><input type="checkbox"><span></span></label><div><p>Passport</p>' +
  '<ul data-type="taskList"><li data-checked="true" data-priority="red" data-type="taskItem"><label><input type="checkbox" checked><span></span></label><div><p>Charger</p></div></li></ul></div></li></ul>' +
  "<ul><li><p>[ ] not a box</p></li><li><p>🔴 not a flag</p></li></ul>";

test("every format survives Markdown and back", () => {
  const md = htmlToMarkdown(RICH);
  const back = markdownToHtml(md);
  // Reading it again gives the same Markdown: nothing was lost or changed on the way.
  assert.equal(htmlToMarkdown(back), md);
  for (const part of [
    "<h1>Trip</h1>",
    "<strong>light</strong>",
    "<em>really</em>",
    "<s>heavy</s>",
    "<code>x*y</code>",
    "<u>under</u>",
    "<mark>bright</mark>",
    '<a href="https://example.com/a_b">a <strong>link</strong></a>',
    "<p></p>",
    "<p>Line one<br>line two</p>",
    "<strong><em>both</em></strong> and <strong>bold</strong> then",
    "<p>1. not a list, # not a heading, 5 * 3 = 15, snake_case, C:\\path, a*b*c, [x](y), ==no==</p>",
    "<h2>Days</h2><h3>Day one</h3>",
    "<blockquote><p>Said &amp; done</p><ul><li><p>in quote</p></li></ul></blockquote>",
    '<pre><code class="language-js">const a = `b`;\nif (a) { x(); }</code></pre>',
    "<hr>",
    '<ol start="3"><li><p>Three</p><p>second para</p></li><li><p>Four</p><ul><li data-priority="red"><p>sub</p></li></ul></li></ol>',
    '<li data-type="taskItem" data-checked="false"><p>Passport</p><ul data-type="taskList"><li data-type="taskItem" data-checked="true" data-priority="red"><p>Charger</p></li></ul></li>',
    "<ul><li><p>[ ] not a box</p></li><li><p>🔴 not a flag</p></li></ul>",
  ])
    assert.ok(back.includes(part), `missing ${part} in\n${back}`);
});

test("Markdown is what an assistant would write", () => {
  assert.equal(
    htmlToMarkdown(RICH).split("\n").slice(0, 3).join("\n"),
    "# Trip\n\nPack **light**, *really* ~~heavy~~ `x*y` <u>under</u> ==bright== and [a **link**](https://example.com/a_b).",
  );
  assert.match(htmlToMarkdown(RICH), /\n- \[ \] Passport\n {2}- \[x\] 🔴 Charger\n/);
  assert.match(htmlToMarkdown(RICH), /\n```js\nconst a = `b`;\nif \(a\) \{ x\(\); \}\n```\n/);
});

test("Markdown as assistants write it", () => {
  const md = [
    "## Plan",
    "**Goal:** ship it — see [the doc](https://example.com/doc?a=1&b=2) or <https://example.com>.",
    "* first",
    "    * nested with four spaces",
    "* second",
    "1) one",
    "2) two",
    "",
    "#### Deep heading",
    "> quoted *line*",
    "> and more",
    "",
    "~~~",
    "plain fence",
    "~~~",
    "***",
    "Visit www.example.com today.",
  ].join("\n");
  const html = markdownToHtml(md);
  assert.ok(html.startsWith("<h2>Plan</h2>"));
  assert.ok(html.includes('<strong>Goal:</strong> ship it — see <a href="https://example.com/doc?a=1&amp;b=2">the doc</a> or <a href="https://example.com">https://example.com</a>.'));
  assert.ok(html.includes("<ul><li><p>first</p><ul><li><p>nested with four spaces</p></li></ul></li><li><p>second</p></li></ul>"));
  assert.ok(html.includes("<ol><li><p>one</p></li><li><p>two</p></li></ol>"));
  assert.ok(html.includes("<h3>Deep heading</h3>"), "headings below ### become subheadings");
  assert.ok(html.includes("<blockquote><p>quoted <em>line</em></p><p>and more</p></blockquote>"));
  assert.ok(html.includes("<pre><code>plain fence</code></pre><hr>"));
  assert.ok(html.includes('Visit <a href="https://www.example.com">www.example.com</a> today.'));
});

test("links only to the web, mail and phone", () => {
  assert.equal(markdownToHtml("[click](javascript:alert(1))"), "<p>click</p>");
  assert.equal(markdownToHtml("[mail](mailto:a@b.c)"), '<p><a href="mailto:a@b.c">mail</a></p>');
  assert.equal(markdownToHtml("<b onclick=x>hi</b>"), "<p>&lt;b onclick=x&gt;hi&lt;/b&gt;</p>");
});

test("a title sent back as a heading isn't doubled", () => {
  assert.equal(composeBody("Trip", "# Trip\n\nGo"), "<h1>Trip</h1><p>Go</p>");
  assert.equal(composeBody("Trip", "Go"), "<h1>Trip</h1><p>Go</p>");
  assert.equal(composeBody("New name", "# Trip\n\nGo"), "<h1>New name</h1><h1>Trip</h1><p>Go</p>");
});

test("appended items continue the list the note ends with", () => {
  const body = markdownToHtml("# Shop\n\n- [ ] milk");
  assert.equal(appendMarkdown(body, "- [ ] eggs"), '<h1>Shop</h1><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>milk</p></li><li data-type="taskItem" data-checked="false"><p>eggs</p></li></ul>');
  assert.equal(appendMarkdown(body, "- plain"), body + "<ul><li><p>plain</p></li></ul>", "another kind of list stays separate");
  assert.equal(appendMarkdown(body, "Note"), body + "<p>Note</p>");
});

test("plain text shows dividers as breaks", () => {
  assert.equal(htmlToText("<p>a</p><hr><p>b</p>"), "a\nb");
});
