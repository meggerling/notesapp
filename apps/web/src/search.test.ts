import { test } from "node:test";
import assert from "node:assert/strict";
import type { LocalNote } from "./db";
import { applySuggestion, compileSearch, matchRanges, snippetAround, suggest, tokenize } from "./search";

const folders = [
  { id: "f1", name: "Recipes" },
  { id: "f2", name: "Road trips" },
];
let seq = 0;
const note = (body: string, over: Partial<LocalNote> = {}): LocalNote => ({
  id: `n${++seq}`,
  folderId: null,
  body,
  pinned: false,
  createdAt: 0,
  updatedAt: 0,
  trashedAt: null,
  deleted: false,
  dirty: 0,
  ...over,
});
const checklist = (...items: [string, boolean, string?][]) =>
  `<ul data-type="taskList">${items
    .map(([t, done, flag]) => `<li data-type="taskItem" data-checked="${done}"${flag ? ` data-priority="${flag}"` : ""}><p>${t}</p></li>`)
    .join("")}</ul>`;

test("words, quoted words and operators, with where each is", () => {
  const t = tokenize('milk in:"Road trips" "two words" flag:red is:nope', folders);
  assert.deepEqual(
    t.map((x) => (x.kind === "op" ? `${x.op}:${x.value}${x.valid ? "" : "?"}` : x.text)),
    ["milk", "in:Road trips", "two words", "flag:red", "is:nope?"],
  );
  assert.deepEqual([t[1].start, t[1].end], [5, 20]);
  // Not an operator: a time or a link stays a word.
  assert.deepEqual(
    tokenize("10:30 https://x.test", folders).map((x) => x.kind),
    ["word", "word"],
  );
});

test("every word must be there; operators narrow it down", () => {
  const pancakes = note("<h1>Pancakes</h1><p>Flour, milk, eggs.</p>", { folderId: "f1", pinned: true });
  const shopping = note(`<h1>Shopping</h1>${checklist(["Milk", false], ["Eggs", false, "red"])}`);
  const packing = note(`<h1>Packing</h1>${checklist(["Passport", true])}<p><a href="https://x.test">site</a></p>`, { folderId: "f2", remindAt: 5 });
  const all = [pancakes, shopping, packing];
  const find = (q: string) => all.filter(compileSearch(q, folders).test).map((n) => n.id);

  assert.deepEqual(find("MILK eggs"), [pancakes.id, shopping.id]);
  assert.deepEqual(find("milk in:recipes"), [pancakes.id]);
  assert.deepEqual(find('in:"road trips"'), [packing.id]);
  assert.deepEqual(find("in:unfiled"), [shopping.id]);
  assert.deepEqual(find("is:pinned"), [pancakes.id]);
  assert.deepEqual(find("has:checklist"), [shopping.id, packing.id]);
  assert.deepEqual(find("todo:open"), [shopping.id]);
  assert.deepEqual(find("todo:done"), [packing.id]);
  assert.deepEqual(find("flag:red"), [shopping.id]);
  assert.deepEqual(find("flag:any has:link"), []);
  assert.deepEqual(find("has:link has:reminder"), [packing.id]);
  // An operator that isn't known yet (still being typed) doesn't hide everything.
  assert.deepEqual(find("in:Rec"), all.map((n) => n.id));
  assert.deepEqual(compileSearch("milk in:Recipes", folders).terms, ["milk"]);
});

test("due: finds unchecked items due today, overdue, this week or ever", () => {
  const day = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const dated = (offset: number, done = false) =>
    note(`<ul data-type="taskList"><li data-type="taskItem" data-checked="${done}" data-due="${day(offset)}"><p>x</p></li></ul>`);
  const late = dated(-2);
  const today = dated(0);
  const soon = dated(6);
  const later = dated(30);
  const doneLate = dated(-2, true);
  const plain = note(checklist(["y", false]));
  const all = [late, today, soon, later, doneLate, plain];
  const found = (q: string) => all.filter(compileSearch(q, folders).test);
  assert.deepEqual(found("due:overdue"), [late]);
  assert.deepEqual(found("due:today"), [late, today], "today includes what's overdue");
  assert.deepEqual(found("due:week"), [late, today, soon]);
  assert.deepEqual(found("due:any"), [late, today, soon, later], "checked items don't count");
  const [someday] = tokenize("due:someday", folders);
  assert.equal(someday.kind === "op" && someday.valid, false);
});

test("suggestions complete the operator being typed", () => {
  const s = suggest("milk in:r", 9, folders);
  assert.deepEqual(
    s?.items.map((i) => i.text),
    ["in:Recipes", 'in:"Road trips"'],
  );
  assert.deepEqual(applySuggestion("milk in:r", s!, s!.items[1]), { text: 'milk in:"Road trips" ', caret: 21 });
  assert.deepEqual(
    suggest("to", 2, folders)?.items.map((i) => i.text),
    ["todo:open", "todo:done"],
  );
  assert.equal(suggest("m", 1, folders), null, "one letter isn't enough");
  assert.equal(suggest("todo:open", 9, folders), null, "already complete");
  assert.equal(suggest("in:r milk", 4, folders)?.items.length, 2, "in the middle of the search");
});

test("highlight ranges and a preview that starts near the match", () => {
  assert.deepEqual(matchRanges("Milk and more milk", ["milk", "and m"]), [
    [0, 4],
    [5, 10],
    [14, 18],
  ]);
  assert.deepEqual(matchRanges("Milk and more", ["milk", "lk an"]), [[0, 7]], "overlapping matches merge");
  const text = "A long first sentence that goes on and on before the word we searched for appears";
  assert.equal(snippetAround(text, ["searched"]), "…the word we searched for appears");
  assert.equal(snippetAround("short searched", ["searched"]), "short searched");
});

test("#tag and tag: find a tag and the tags under it; unknown ones are marked", () => {
  const tags = ["work", "work/clients", "travel"];
  const a = note("<p>Plan #work</p>");
  const b = note("<p>Call Ann #Work/Clients</p>");
  const c = note("<p>Pack #travel</p>");
  const d = note("<p>Workshop notes #workshop</p>");
  const e = note("<p>Not a tag: <code>#work</code></p>");
  const all = [a, b, c, d, e];
  const found = (q: string) => all.filter(compileSearch(q, folders, tags).test);
  assert.deepEqual(found("#work"), [a, b], "children count, #workshop doesn't");
  assert.deepEqual(found("tag:work/clients"), [b]);
  assert.deepEqual(found("#WORK/clients"), [b], "any case");
  assert.deepEqual(found("tag:#travel"), [c], "tag:#x works too");
  assert.deepEqual(found("#work ann"), [b], "with words");
  const [known, unknown] = tokenize("#work #nope", folders, tags);
  assert.equal(known.kind === "op" && known.op === "tag" && known.valid, true);
  assert.equal(unknown.kind === "op" && unknown.valid, false);
  assert.equal(tokenize("#1", folders, tags)[0].kind, "word", "a tag starts with a letter");
});

test("tags are suggested as #tag and tag:tag", () => {
  const tags = [
    { tag: "work", count: 3 },
    { tag: "travel", count: 1 },
  ];
  assert.deepEqual(
    suggest("#wo", 3, [], tags)?.items.map((s) => s.label),
    ["#work"],
  );
  assert.deepEqual(suggest("tag:t", 5, [], tags)?.items.map((s) => [s.label, s.hint]), [["tag:travel", "Tag · 1 note"]]);
});

test("fields: owner:alice, quoted values, any and none, and suggestions", () => {
  const owner = {
    id: "fo",
    name: "Owner",
    multi: false,
    options: [
      { id: "a", name: "Alice", color: null },
      { id: "b", name: "Ann Lee", color: null },
    ],
    sortOrder: 0,
    updatedAt: 0,
    deleted: false,
  };
  const tag = { ...owner, id: "ft", name: "Tag", options: [{ id: "x", name: "work", color: null }] };
  const fields = [owner, tag];
  const alice = note("<p>launch plan</p>", { fields: { fo: ["a"] } });
  const ann = note("<p>hire</p>", { fields: { fo: ["b"] } });
  const nobody = note("<p>launch party</p>");
  const gone = note("<p>old</p>", { fields: { fo: ["deleted-option"] } });
  const all = [alice, ann, nobody, gone];
  const found = (q: string) => all.filter(compileSearch(q, folders, [], fields).test).map((n) => n.id);
  assert.deepEqual(found("owner:alice"), [alice.id]);
  assert.deepEqual(found('OWNER:"ann lee"'), [ann.id]);
  assert.deepEqual(found("owner:any"), [alice.id, ann.id]);
  assert.deepEqual(found("owner:none"), [nobody.id, gone.id], "a deleted option isn't a value");
  assert.deepEqual(found("launch owner:none"), [nobody.id]);
  const [bad] = tokenize("owner:zed", folders, [], fields);
  assert.equal(bad.kind === "field" && bad.valid, false, "an unknown value is marked");
  assert.equal(tokenize("10:30", folders, [], fields)[0].kind, "word");
  assert.equal(tokenize("tag:work", folders, [], fields)[0].kind, "op", "a built-in operator wins over a field's name");
  assert.deepEqual(
    suggest("owner:a", 7, [], [], fields)?.items.map((s) => s.text),
    ["owner:Alice", 'owner:"Ann Lee"', "owner:any"],
  );
});
