import { test } from "node:test";
import assert from "node:assert/strict";
import { captureBody, parseAppLink, quickNoteBody } from "./captureText";

test("a shared page: its title, then the link", () => {
  assert.equal(
    captureBody({ title: "  Sourdough   basics ", url: "https://example.com/bread?a=1&b=2" }),
    '<h1>Sourdough basics</h1><p><a href="https://example.com/bread?a=1&amp;b=2">https://example.com/bread?a=1&amp;b=2</a></p>',
  );
  // Safari often sends the link as the text too: it's written once.
  assert.equal(
    captureBody({ title: "Bread", text: "https://example.com/bread", url: "https://example.com/bread" }),
    '<h1>Bread</h1><p><a href="https://example.com/bread">https://example.com/bread</a></p>',
  );
  // No title: the site's name.
  assert.equal(captureBody({ url: "https://www.example.com/x" }), '<h1>example.com</h1><p><a href="https://www.example.com/x">https://www.example.com/x</a></p>');
});

test("shared text: the first line is the title, the rest paragraphs, one blank line kept between them", () => {
  assert.equal(
    captureBody({ text: "\n\nGroceries\nmilk & eggs\n\n\n\n<b>bread</b>\n\n" }),
    "<h1>Groceries</h1><p>milk &amp; eggs</p><p></p><p>&lt;b&gt;bread&lt;/b&gt;</p>",
  );
  assert.equal(captureBody({ text: "Just this" }), "<h1>Just this</h1><p></p>");
  // A link that's in the text already isn't added again; one that isn't, is.
  assert.equal(captureBody({ text: "Read https://a.example/x today", url: "https://a.example/x" }), "<h1>Read https://a.example/x today</h1><p></p>");
  // Only web links become links.
  assert.equal(captureBody({ text: "Hi", url: "javascript:alert(1)" }), "<h1>Hi</h1><p></p>");
});

test("propernotes:// links", () => {
  assert.deepEqual(parseAppLink("propernotes://new"), { kind: "new" });
  assert.deepEqual(parseAppLink("propernotes://new?checklist=1"), { kind: "new", checklist: true });
  assert.deepEqual(parseAppLink("propernotes://checklist"), { kind: "new", checklist: true });
  assert.deepEqual(parseAppLink("propernotes://note/3f2a-bc_9"), { kind: "open", id: "3f2a-bc_9" });
  assert.deepEqual(parseAppLink("propernotes://search"), { kind: "search" });
  assert.equal(parseAppLink("propernotes://note/"), null);
  assert.equal(parseAppLink("propernotes://note/a%22b"), null);
  assert.equal(parseAppLink("propernotes://delete-everything"), null);
  assert.equal(parseAppLink("https://example.com/new"), null);
  assert.equal(parseAppLink("not a link"), null);
});

test("a Quick Note's first line becomes its title", () => {
  assert.equal(quickNoteBody("<p>Call <strong>Ann</strong></p><p>about Friday</p>"), "<h1>Call <strong>Ann</strong></h1><p>about Friday</p>");
  assert.equal(quickNoteBody("<p>Only a title</p>"), "<h1>Only a title</h1><p></p>");
  assert.equal(quickNoteBody("<h2>Plan</h2><p>x</p>"), "<h1>Plan</h1><p>x</p>");
  assert.equal(quickNoteBody('<ul data-type="taskList"><li>x</li></ul>'), '<h1></h1><ul data-type="taskList"><li>x</li></ul>');
});

test("a new checklist left empty is blank, and its title is New Note", async () => {
  const { isBlankBody, noteTitle } = await import("@quill/shared");
  const { CHECKLIST_BODY } = await import("./captureText");
  const empty = CHECKLIST_BODY.replace("{{cursor}}", "");
  assert.equal(isBlankBody(empty), true);
  assert.equal(noteTitle(empty), "New Note");
  assert.equal(isBlankBody("<h1></h1><ul><li><p></p></li></ul><ol><li><p></p></li></ol>"), true);
  const written = empty.replace("<p></p>", "<p>Milk</p>");
  assert.equal(isBlankBody(written), false);
  assert.equal(noteTitle(written), "Milk");
  assert.equal(noteTitle("<h1>Groceries</h1>" + written.slice("<h1></h1>".length)), "Groceries");
  assert.equal(isBlankBody("<h1></h1><p>- [ ] is how you type one</p>"), false);
});
