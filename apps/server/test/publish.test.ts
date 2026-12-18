// Publish to web: the sanitiser, the public page and its headers, and who can publish.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { Note } from "@quill/shared";
import { NotesDB } from "../src/db.ts";
import { createApp, type AppOptions } from "../src/app.ts";
import { sanitizeNoteHtml } from "../src/publish.ts";

describe("sanitizeNoteHtml", () => {
  const clean = sanitizeNoteHtml;

  test("keeps what the editor writes", () => {
    const html =
      '<h1>Trip</h1><p>Pack <strong>light</strong>, <em>really</em> <mark>light</mark> <s>no</s> <code>x</code></p>' +
      '<ul data-type="taskList"><li data-type="taskItem" data-checked="true" data-priority="red"><label><input type="checkbox" checked="checked"><span></span></label><div><p>Passport</p></div></li></ul>' +
      '<ol start="3"><li><p>three</p></li></ol><blockquote><p>q</p></blockquote><hr><p>a<br>b</p>' +
      '<p><a target="_blank" rel="noopener" href="https://example.com/a?b=1&amp;c=2">link</a></p>';
    assert.equal(
      clean(html),
      '<h1>Trip</h1><p>Pack <strong>light</strong>, <em>really</em> <mark>light</mark> <s>no</s> <code>x</code></p>' +
        '<ul data-type="taskList"><li data-type="taskItem" data-checked="true" data-priority="red"><label><input type="checkbox" checked disabled><span></span></label><div><p>Passport</p></div></li></ul>' +
        '<ol start="3"><li><p>three</p></li></ol><blockquote><p>q</p></blockquote><hr><p>a<br>b</p>' +
        '<p><a href="https://example.com/a?b=1&amp;c=2" rel="nofollow noopener noreferrer ugc">link</a></p>',
    );
  });

  test("drops scripts, event handlers, styles, frames and their contents", () => {
    assert.equal(clean('<p>a<script>alert(1)</script>b</p>'), "<p>ab</p>");
    assert.equal(clean('<p onclick="x()" style="color:red" class="c" id="i">a</p>'), "<p>a</p>");
    assert.equal(clean('<img src=x onerror=alert(1)><p>a</p>'), "<p>a</p>");
    assert.equal(clean('<style>body{display:none}</style><p>a</p>'), "<p>a</p>");
    assert.equal(clean('<iframe src="https://evil"></iframe><svg><script>x</script></svg><p>a</p>'), "<p>a</p>");
    assert.equal(clean('<SCRIPT>x</SCRIPT ><p>a</p>'), "<p>a</p>");
    assert.equal(clean('<!-- <script>x</script> --><p>a</p>'), "<p>a</p>");
    assert.equal(clean('<form action="https://evil"><input type="text" name="pw"><button>Go</button></form>'), "Go");
  });

  test("allows only web and mail links, however the scheme is disguised", () => {
    for (const href of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "java\tscript:alert(1)",
      "&#106;avascript:alert(1)",
      "jav&#x61;script:alert(1)",
      " javascript:alert(1)",
      "data:text/html,<script>x</script>",
      "vbscript:x",
      "/relative",
    ]) {
      assert.equal(clean(`<a href="${href}">x</a>`), '<a rel="nofollow noopener noreferrer ugc">x</a>', href);
    }
    assert.match(clean('<a href="mailto:a@b.c">m</a>'), /href="mailto:a@b.c"/);
  });

  test("can't be broken out of: attributes are re-quoted, text is escaped, every tag is closed", () => {
    assert.equal(clean(`<a href='https://x.test/"><script>alert(1)</script>'>x</a>`), '<a href="https://x.test/&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;" rel="nofollow noopener noreferrer ugc">x</a>');
    assert.equal(clean('<p>1 < 2 & 3 > 2</p>'), "<p>1  2 &amp; 3 &gt; 2</p>");
    assert.equal(clean("<ul><li><p>open"), "<ul><li><p>open</p></li></ul>");
    assert.equal(clean("<p>a</div></p>"), "<p>a</p>");
    assert.equal(clean('<li data-type="x" data-checked="maybe" data-priority="red;x">a</li>'), "<li>a</li>");
    assert.equal(clean('<custom-el data-x="1"><p>kept</p></custom-el>'), "<p>kept</p>");
  });
});

async function start(opts: Partial<AppOptions> = {}) {
  const db = new NotesDB(":memory:");
  const server: Server = createApp({
    db,
    publicUrl: "http://notes.test",
    rateLimits: { perIp: 10_000, perUsername: 10 },
    reportEmail: "abuse@notes.test",
    ...opts,
  }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call = async (method: string, path: string, body?: unknown, token?: string, headers: Record<string, string> = {}) => {
    const r = await fetch(`${base}${path}`, {
      method,
      redirect: "manual",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: any;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      /* a page */
    }
    return { status: r.status, body: json, text, headers: r.headers };
  };
  const person = async (username: string) => {
    const r = await call("POST", "/api/auth/signup", { username, password: "correct horse battery" });
    assert.equal(r.status, 201);
    return { id: r.body.user.id as string, token: r.body.token as string };
  };
  const push = (who: { token: string }, n: Note, base: number | null) =>
    call("POST", "/api/v2/sync", { folders: [], notes: [{ ...n, baseUpdatedAt: base }] }, who.token);
  const newNote = async (owner: { token: string }, body = "<h1>Garden</h1><p>Tomatoes</p>") => {
    const n: Note = { id: crypto.randomUUID(), folderId: null, body, pinned: false, createdAt: 1000, updatedAt: 1000, trashedAt: null, deleted: false };
    await push(owner, n, null);
    return n;
  };
  /** The page's path, from the URL the API returns. */
  const pathOf = (url: string) => new URL(url).pathname;
  return { server, db, call, person, push, newNote, pathOf };
}

describe("publishing a note", () => {
  let s: Awaited<ReturnType<typeof start>>;
  before(async () => (s = await start()));
  after(() => s.server.close());

  test("the owner publishes; anyone with the link reads a sanitised page that can't run anything", async () => {
    const ann = await s.person("ann.p");
    const n = await s.newNote(ann, '<h1>Garden</h1><p>Tomatoes<img src=x onerror="alert(1)"></p><script>steal()</script>');

    assert.deepEqual((await s.call("GET", `/api/notes/${n.id}/publish`, undefined, ann.token)).body, { published: null, takenDown: false });
    const r = await s.call("POST", `/api/notes/${n.id}/publish`, {}, ann.token);
    assert.equal(r.status, 200);
    const url: string = r.body.published.url;
    assert.match(url, /^http:\/\/notes\.test\/p\/[\w-]{43}$/);
    assert.equal(r.body.published.views, 0);
    const again = await s.call("POST", `/api/notes/${n.id}/publish`, {}, ann.token);
    assert.equal(again.body.published.url, url, "publishing twice keeps the link");

    const page = await s.call("GET", s.pathOf(url));
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-type")!, /text\/html/);
    const csp = page.headers.get("content-security-policy")!;
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /\bsandbox\b/);
    assert.doesNotMatch(csp, /script-src/);
    assert.equal(page.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal(page.headers.get("cache-control"), "no-store");
    assert.match(page.text, /<title>Garden<\/title>/);
    assert.match(page.text, /<h1>Garden<\/h1><p>Tomatoes<\/p>/);
    assert.doesNotMatch(page.text, /onerror|steal|<script/);
    assert.match(page.text, /Report this page/);

    const sheet = await s.call("GET", `/api/notes/${n.id}/publish`, undefined, ann.token);
    assert.equal(sheet.body.published.views, 1);
  });

  test("edits show on the page straight away; trashing, unpublishing or deleting takes it down", async () => {
    const bo = await s.person("bo.p");
    const n = await s.newNote(bo);
    const url = (await s.call("POST", `/api/notes/${n.id}/publish`, {}, bo.token)).body.published.url;
    const path = s.pathOf(url);

    await s.push(bo, { ...n, body: "<h1>Garden</h1><p>Basil too</p>", updatedAt: 2000 }, 1000);
    assert.match((await s.call("GET", path)).text, /Basil too/);

    await s.push(bo, { ...n, body: "<h1>Garden</h1><p>Basil too</p>", updatedAt: 3000, trashedAt: 3000 }, 2000);
    assert.equal((await s.call("GET", path)).status, 404, "in the owner's trash");
    assert.equal((await s.call("POST", `/api/notes/${n.id}/publish`, {}, bo.token)).status, 200, "still published, just hidden");
    await s.push(bo, { ...n, body: "<h1>Garden</h1><p>Basil too</p>", updatedAt: 4000, trashedAt: null }, 3000);
    assert.equal((await s.call("GET", path)).status, 200, "restored");

    const off = await s.call("DELETE", `/api/notes/${n.id}/publish`, undefined, bo.token);
    assert.deepEqual(off.body, { published: null, takenDown: false });
    const gone = await s.call("GET", path);
    assert.equal(gone.status, 404);
    assert.match(gone.headers.get("content-security-policy")!, /sandbox/);

    const url2 = (await s.call("POST", `/api/notes/${n.id}/publish`, {}, bo.token)).body.published.url;
    assert.notEqual(url2, url, "publishing again makes a new link");
    assert.equal((await s.call("GET", path)).status, 404, "the old link stays dead");

    // Trash and restore don't change the text, so the note's version is still the edit's (2000).
    await s.push(bo, { ...n, body: "", updatedAt: 5000, deleted: true }, 2000);
    assert.equal((await s.call("GET", s.pathOf(url2))).status, 404, "deleted");
  });

  test("only the owner publishes; members and strangers can't, or can't tell the note exists", async () => {
    const cy = await s.person("cy.p");
    const di = await s.person("di.p");
    const ed = await s.person("ed.p");
    const n = await s.newNote(cy);
    await s.call("POST", `/api/notes/${n.id}/sharing`, { to: "di.p" }, cy.token);
    assert.equal((await s.call("POST", `/api/notes/${n.id}/publish`, {}, di.token)).status, 403);
    assert.equal((await s.call("GET", `/api/notes/${n.id}/publish`, undefined, di.token)).status, 403);
    assert.equal((await s.call("POST", `/api/notes/${n.id}/publish`, {}, ed.token)).status, 404);
    assert.equal((await s.call("DELETE", `/api/notes/${n.id}/publish`, undefined, ed.token)).status, 404);
    assert.equal((await s.call("POST", `/api/notes/${n.id}/publish`, {})).status, 401);
    assert.equal((await s.call("GET", "/p/not-a-real-token-at-all-000000")).status, 404);
    assert.equal((await s.call("GET", "/p/x")).status, 404);
  });

  test("a page taken down for abuse is gone, and the note can't be published again", async () => {
    const fi = await s.person("fi.p");
    const n = await s.newNote(fi);
    const url = (await s.call("POST", `/api/notes/${n.id}/publish`, {}, fi.token)).body.published.url;
    const token = url.split("/").pop();
    assert.equal(s.db.takeDown(token)!.ownerId, fi.id);
    assert.equal((await s.call("GET", s.pathOf(url))).status, 404);
    assert.deepEqual((await s.call("GET", `/api/notes/${n.id}/publish`, undefined, fi.token)).body, { published: null, takenDown: true });
    const r = await s.call("POST", `/api/notes/${n.id}/publish`, {}, fi.token);
    assert.equal(r.status, 403);
    assert.match(r.body.error, /taken down/);
  });
});

describe("pages on a domain of their own", () => {
  let s: Awaited<ReturnType<typeof start>>;
  before(async () => (s = await start({ publishUrl: "https://pages.test" })));
  after(() => s.server.close());

  test("links use that domain, which serves pages and nothing else; the app's domain sends pages there", async () => {
    const gil = await s.person("gil.p");
    const n = await s.newNote(gil);
    const url: string = (await s.call("POST", `/api/notes/${n.id}/publish`, {}, gil.token)).body.published.url;
    assert.match(url, /^https:\/\/pages\.test\/p\//);
    const path = s.pathOf(url);
    const onPages = { "X-Forwarded-Host": "pages.test" };

    assert.equal((await s.call("GET", path, undefined, undefined, onPages)).status, 200);
    assert.equal((await s.call("GET", "/api/me", undefined, gil.token, onPages)).status, 404, "no API on the pages domain");
    assert.equal((await s.call("GET", "/", undefined, undefined, onPages)).status, 404, "no app on the pages domain");
    assert.equal((await s.call("POST", path, {}, undefined, onPages)).status, 404);

    const moved = await s.call("GET", path, undefined, undefined, { "X-Forwarded-Host": "notes.test" });
    assert.equal(moved.status, 308);
    assert.equal(moved.headers.get("location"), url);
    assert.equal((await s.call("GET", "/api/me", undefined, gil.token, { "X-Forwarded-Host": "notes.test" })).status, 200);
  });
});
