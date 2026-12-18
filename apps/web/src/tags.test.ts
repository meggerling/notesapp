import { test } from "node:test";
import assert from "node:assert/strict";
import type { LocalNote } from "./db";
import { hasTag, scopeTag, tagList, tagScope } from "./tags";

let seq = 0;
const note = (body: string, over: Partial<LocalNote> = {}): LocalNote => ({
  id: `t${++seq}`,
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

test("the tag list: counts, nesting under parents, and not the Trash", () => {
  const notes = [
    note("<p>#Work #travel</p>"),
    note("<p>#work/clients and #work-trips</p>"),
    note("<p>#books/fiction</p>"),
    note("<p>#gone</p>", { trashedAt: 1 }),
  ];
  assert.deepEqual(
    tagList(notes).map((t) => [t.tag, t.count, t.depth, t.implied]),
    [
      ["books", 1, 0, true],
      ["books/fiction", 1, 1, false],
      ["travel", 1, 0, false],
      ["Work", 2, 0, false],
      ["work/clients", 1, 1, false],
      ["work-trips", 1, 0, false],
    ],
    "#work/clients right after #work, which counts the note under it too; #books is only implied",
  );
});

test("tag scopes", () => {
  assert.equal(tagScope("Work/Clients"), "#work/clients");
  assert.equal(scopeTag("#work"), "work");
  assert.equal(scopeTag("all"), null);
  assert.equal(hasTag(note("<p>#work/clients</p>"), "work"), true);
  assert.equal(hasTag(note("<p>#workshop</p>"), "work"), false);
});
