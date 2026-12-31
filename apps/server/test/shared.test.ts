import { test } from "node:test";
import assert from "node:assert/strict";
import {
  dueLabel,
  folderInk,
  FOLDER_INKS,
  htmlToMarkdown,
  htmlToText,
  linkNoteTitles,
  markdownToHtml,
  noteStats,
  parseDue,
  replaceTag,
  sortFolders,
  tagRanges,
  BUILT_IN_LIST_RULES,
  cleanListRules,
  colourName,
  flagColor,
  flagName,
  itemGroup,
  noteListRules,
  parseListRules,
  rulesForList,
  sortedIndices,
} from "@quill/shared";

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

test("blue, purple and gray flags round-trip too", () => {
  const md = "- [ ] 🔵 Later\n- [ ] 🟣 Someday\n\n- ⚪ Maybe";
  const html = markdownToHtml(md);
  assert.match(html, /data-priority="blue"/);
  assert.match(html, /data-priority="purple"/);
  assert.match(html, /<li data-priority="gray"><p>Maybe<\/p>/);
  assert.equal(htmlToMarkdown(html).trim(), md);
  assert.match(htmlToText(html), /^- \[ \] 🔵 Later\n- \[ \] 🟣 Someday\n+- ⚪ Maybe$/);
});

test("editor HTML with attributes in any order converts to text", () => {
  const html =
    '<ul data-type="taskList"><li data-priority="red" data-checked="true" data-type="taskItem"><label><input type="checkbox" checked><span></span></label><div><p>Done</p></div></li></ul>';
  assert.equal(htmlToText(html), "- [x] 🔴 Done");
});

test("noteStats counts checklist progress, open flags and words", () => {
  const html =
    "<h1>Packing</h1>" +
    markdownToHtml("- [ ] 🔴 Passport\n- [x] 🔴 Tickets\n- [ ] 🟡 Adapters\n- [x] Shoes\n\nOne bag each.\n\n- 🟢 Ask about the flat\n- 🔵 Book a cab");
  const s = noteStats(html);
  assert.equal(s.tasks, 4);
  assert.equal(s.done, 2);
  assert.deepEqual(s.flags, { red: 1, yellow: 1, green: 1, blue: 1, purple: 0, gray: 0 }, "checked items don't count as open flags");
  assert.equal(s.words, 15);
  assert.deepEqual(noteStats("<h1></h1>"), { tasks: 0, done: 0, flags: { red: 0, yellow: 0, green: 0, blue: 0, purple: 0, gray: 0 }, due: [], tags: [], words: 0 });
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

import { appendMarkdown, composeBody } from "@quill/shared";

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

test("dates typed in plain words", () => {
  // Wednesday, December 16, 2026.
  const now = new Date(2026, 11, 16, 15, 30);
  const due = (s: string) => parseDue(s, now, { dayFirst: false });
  assert.equal(due("today"), "2026-12-16");
  assert.equal(due("Tomorrow"), "2026-12-17");
  assert.equal(due("tmrw"), "2026-12-17");
  assert.equal(due("in 3 days"), "2026-12-19");
  assert.equal(due("2 weeks"), "2026-12-30");
  assert.equal(due("in a month"), "2027-01-16");
  assert.equal(due("fri"), "2026-12-18", "the coming Friday");
  assert.equal(due("wed"), "2026-12-16", "today is Wednesday");
  assert.equal(due("next fri"), "2026-12-25", "Friday of next week");
  assert.equal(due("next week"), "2026-12-21", "next Monday");
  assert.equal(due("weekend"), "2026-12-19");
  assert.equal(due("end of month"), "2026-12-31");
  assert.equal(due("Dec 20"), "2026-12-20");
  assert.equal(due("december 20th"), "2026-12-20");
  assert.equal(due("20 Dec"), "2026-12-20");
  assert.equal(due("jan 3"), "2027-01-03", "a day that's passed this year is next year's");
  assert.equal(due("Dec 1"), "2027-12-01");
  assert.equal(due("march 5 2028"), "2028-03-05");
  assert.equal(due("12/20"), "2026-12-20");
  assert.equal(parseDue("20/12", now, { dayFirst: true }), "2026-12-20");
  assert.equal(due("25/12"), "2026-12-25", "a first number over 12 is the day");
  assert.equal(due("the 20th"), "2026-12-20");
  assert.equal(due("the 3rd"), "2027-01-03");
  assert.equal(due("2027-02-14"), "2027-02-14");
  assert.equal(due("feb 30"), null);
  assert.equal(due("2026-02-30"), null);
  assert.equal(due("someday"), null);
  assert.equal(due("m"), null);
});

test("how a due date reads", () => {
  const now = new Date(2026, 11, 16, 9);
  assert.deepEqual(dueLabel("2026-12-16", now), { text: "Today", state: "today" });
  assert.deepEqual(dueLabel("2026-12-17", now), { text: "Tomorrow", state: "soon" });
  assert.equal(dueLabel("2026-12-18", now).state, "soon");
  assert.deepEqual(dueLabel("2026-12-15", now), { text: "Yesterday", state: "overdue" });
  assert.equal(dueLabel("2026-12-01", now).state, "overdue");
  assert.equal(dueLabel("2027-01-20", now).state, "later");
});

test("due dates round-trip through Markdown, as Obsidian's Tasks plugin writes them", () => {
  const md = "- [ ] 🔴 Call the bank 📅 2026-12-20\n- [x] Buy milk 📅 2026-12-01\n- [ ] No date";
  const html = markdownToHtml(md);
  assert.match(html, /data-checked="false" data-priority="red" data-due="2026-12-20"><p>Call the bank<\/p>/);
  assert.match(html, /data-checked="true" data-due="2026-12-01"><p>Buy milk<\/p>/);
  assert.equal(htmlToMarkdown(html), md);
  // Only checklist items have dates; elsewhere it's text. An impossible date stays text too.
  assert.match(markdownToHtml("- Plain 📅 2026-12-20"), /<li><p>Plain 📅 2026-12-20<\/p><\/li>/);
  assert.match(markdownToHtml("- [ ] Odd 📅 2026-02-30"), /<p>Odd 📅 2026-02-30<\/p>/);
  // An item that's only a date.
  assert.equal(htmlToMarkdown(markdownToHtml("- [ ] 📅 2026-12-20")), "- [ ] 📅 2026-12-20");
  // Open items' dates, earliest first, for the note list.
  assert.deepEqual(noteStats(markdownToHtml("- [ ] a 📅 2026-12-24\n- [ ] b 📅 2026-12-18\n- [x] c 📅 2026-12-01")).due, ["2026-12-18", "2026-12-24"]);
});

test("[[Note title]] from an assistant links to that note", () => {
  const notes: Record<string, string> = { pancakes: "n1", "road trip ideas": "n2" };
  const href = (t: string) => (notes[t.toLowerCase()] ? `https://q.test/#/note/${notes[t.toLowerCase()]}` : null);
  assert.equal(
    linkNoteTitles("See [[Pancakes]] and [[Road trip ideas]], not [[Nowhere]].", href),
    "See [Pancakes](https://q.test/#/note/n1) and [Road trip ideas](https://q.test/#/note/n2), not [[Nowhere]].",
  );
  assert.equal(linkNoteTitles("`[[Pancakes]]` stays code", href), "`[[Pancakes]]` stays code");
  assert.equal(linkNoteTitles("```\n[[Pancakes]]\n```", href), "```\n[[Pancakes]]\n```");
  assert.match(markdownToHtml(linkNoteTitles("- [[Pancakes]]", href)), /<a href="https:\/\/q.test\/#\/note\/n1">Pancakes<\/a>/);
});

test("#tags: where they start and end, and what isn't one", () => {
  const tags = (html: string) => noteStats(html).tags;
  assert.deepEqual(tags("<h1>Trip</h1><p>Packing for #travel and #Work/clients, (#errands).</p>"), ["travel", "Work/clients", "errands"]);
  assert.deepEqual(tags("<p>#work and #WORK and #work</p>"), ["work"], "one tag whatever its case");
  assert.deepEqual(tags("<p>C# a#b #1 #2026 # heading example.com/#top &amp;#x</p>"), [], "not after a letter, a slash or an &; must start with a letter");
  assert.deepEqual(tags("<p>#to-do/ #a//b #café #日本</p>"), ["to-do", "a/b", "café", "日本"]);
  assert.deepEqual(tags('<pre><code>#include</code></pre><p><code>#notatag</code> <a href="x">#nope</a></p>'), [], "not in code or links");
  assert.deepEqual(tags("<p>end of one</p><p>#next line</p>"), ["next"], "a new paragraph starts a word");
  assert.deepEqual(tags("<p><b>bold</b>#glued <b>#bold</b> <mark>#lit</mark></p>"), ["bold", "lit"], "formatting doesn't split words");
  assert.deepEqual(tags('<p><a href="x">link</a>#glued <a href="x">link</a> #free</p>'), ["free"]);
  assert.deepEqual(tags('<ul data-type="taskList"><li data-checked="false"><p>Call Sam #errand</p></li></ul>'), ["errand"]);
  assert.deepEqual(
    tagRanges("a #b c"),
    [{ from: 2, to: 4, tag: "b" }],
  );
});

test("renaming and removing a tag changes whole tags only", () => {
  assert.equal(replaceTag("#work and #workshop and #Work/clients", "work", "job"), "#job and #workshop and #job/clients");
  assert.equal(replaceTag("#work/clients and #work", "work/clients", "clients"), "#clients and #work");
  assert.equal(replaceTag("buy milk #errand today", "errand", null), "buy milk today");
  assert.equal(replaceTag("#errand buy milk", "errand", null), "buy milk");
  assert.equal(replaceTag("buy milk #errand", "errand", null), "buy milk");
  assert.equal(replaceTag("(#errand)", "errand", null), "()");
});

test("list rules: a note's own over your defaults, and a list's own Keep Sorted over the note's", () => {
  assert.deepEqual(BUILT_IN_LIST_RULES, { flagsFirst: false, checkedLast: true, order: "manual", flagCount: 3, flags: {}, fullWidth: false, assistants: true, template: null }, "nothing moves but checked items; three flag colours");
  const defaults = { flagsFirst: false, checkedLast: true, order: "manual" as const, flagCount: 3, flags: {}, fullWidth: false, assistants: true, template: null };
  assert.deepEqual(noteListRules(defaults, null), defaults);
  assert.deepEqual(noteListRules(defaults, { flagsFirst: true }), { ...defaults, flagsFirst: true });
  assert.deepEqual(noteListRules(defaults, { flagCount: 5 }), { ...defaults, flagCount: 5 }, "a note can offer more colours than your default");
  const note = noteListRules(defaults, { order: "alpha" });
  assert.deepEqual(rulesForList(note, null), note, "a list follows its note");
  assert.deepEqual(rulesForList(note, "manual"), { ...note, order: "manual" }, "or stays in its own order");
  assert.deepEqual(rulesForList(note, "priority"), { ...note, flagsFirst: true, order: "manual" }, "Priority: flags on top in this list");
});

test("list rules: only known rules with valid values are kept", () => {
  assert.deepEqual(cleanListRules({ flagsFirst: true, checkedLast: "yes", order: "sideways", extra: 1 }), { flagsFirst: true });
  assert.deepEqual(cleanListRules({ flagCount: 6 }), { flagCount: 6 });
  for (const bad of [2, 7, 4.5, "4"]) assert.equal(cleanListRules({ flagCount: bad }), null, `flagCount ${bad}`);
  assert.equal(cleanListRules({}), null);
  assert.equal(cleanListRules([true]), null);
  assert.equal(cleanListRules("alpha"), null);
  assert.deepEqual(parseListRules('{"order":"newest","checkedLast":false}'), { order: "newest", checkedLast: false });
  assert.equal(parseListRules("not json"), null);
  assert.equal(parseListRules(null), null);
});

test("sorting a list: flags first only when asked, checked last when asked, then the order", () => {
  const item = (text: string, priority: string | null = null, checked = false, created = 0) => ({ text, priority, checked, created, updated: 0 });
  const items = [item("Milk"), item("Bread", "yellow"), item("Apples", null, true), item("Coffee", "red"), item("Eggs")];
  const names = (rules: Parameters<typeof sortedIndices>[1]) => sortedIndices(items, rules).map((i) => items[i].text);
  const base = { flagsFirst: false, checkedLast: true, order: "manual" as const, flagCount: 3, flags: {}, fullWidth: false, assistants: true, template: null };
  assert.deepEqual(names(base), ["Milk", "Bread", "Coffee", "Eggs", "Apples"], "flags stay put; the checked item sinks");
  assert.deepEqual(names({ ...base, flagsFirst: true }), ["Coffee", "Bread", "Milk", "Eggs", "Apples"]);
  assert.deepEqual(names({ ...base, checkedLast: false }), ["Milk", "Bread", "Apples", "Coffee", "Eggs"], "nothing moves");
  assert.deepEqual(names({ ...base, order: "alpha" }), ["Bread", "Coffee", "Eggs", "Milk", "Apples"]);
  assert.deepEqual(names({ ...base, flagsFirst: true, checkedLast: false, order: "alpha-desc" }), ["Coffee", "Bread", "Milk", "Eggs", "Apples"]);
  assert.equal(itemGroup({ priority: "red" }, base), itemGroup({ priority: null }, base), "without flags first, a flag is no group");
  assert.ok(itemGroup({ priority: "red" }, { ...base, flagsFirst: true }) < itemGroup({ priority: "green" }, { ...base, flagsFirst: true }));
  const on = { ...base, flagsFirst: true };
  const ladder = ["red", "yellow", "green", "blue", "purple", "gray", null].map((p) => itemGroup({ priority: p }, on));
  assert.deepEqual([...ladder].sort((x, y) => x - y), ladder, "red, yellow, green, blue, purple, gray, then unflagged");
  assert.ok(itemGroup({ priority: "gray", checked: true }, on) > itemGroup({ priority: null }, on), "checked items below every flag");
});

test("flag looks: your colours and names, then a folder's, then a note's, slot by slot", () => {
  const defaults = { ...BUILT_IN_LIST_RULES, flags: { red: { color: "#ff8800", name: "Urgent" }, yellow: { name: "Soon" } } };
  const folder = { flags: { red: { color: "#0055ff" } } };
  const note = { flags: { red: { name: "Today" }, green: { color: "#777777" } } };
  const r = noteListRules(defaults, folder, note);
  assert.deepEqual(r.flags.red, { color: "#0055ff", name: "Today" }, "the folder's colour, the note's name");
  assert.deepEqual(r.flags.yellow, { name: "Soon" }, "untouched slots follow the defaults");
  assert.equal(flagName(r, "red"), "Today");
  assert.equal(flagName(r, "green"), "Gray", "recoloured but unnamed: the colour's name");
  assert.equal(flagName(r, "blue"), "Blue", "untouched: the built-in name");
  assert.equal(flagColor(r, "blue"), null, "untouched: the theme's colour");
  assert.equal(noteListRules(defaults, null, null), defaults);
  assert.deepEqual(defaults.flags.red, { color: "#ff8800", name: "Urgent" }, "merging doesn't change the defaults");
});

test("flag looks from outside are cleaned", () => {
  assert.deepEqual(
    cleanListRules({ flags: { red: { color: "#FF0000", name: "  Do   now " }, pink: { name: "x" }, green: { color: "red", name: "" }, blue: "x" } }),
    { flags: { red: { color: "#ff0000", name: "Do now" } } },
  );
  assert.equal(cleanListRules({ flags: { green: { color: "javascript:" } } }), null);
  assert.equal(cleanListRules({ flags: { red: { name: "x".repeat(100) } } })!.flags!.red!.name!.length, 40);
});

test("colour names", () => {
  assert.equal(colourName("#f28c28"), "Orange");
  assert.equal(colourName("#1f6feb"), "Blue");
  assert.equal(colourName("#2ea043"), "Green");
  assert.equal(colourName("#d63384"), "Pink");
});
