import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type Note, htmlToText, markdownToHtml, noteTitle } from "@quill/shared";
import { NotesDB } from "../src/db.ts";
import { createApp } from "../src/app.ts";

// Shaped like a Render-generated token: base64 with "/", "+" and "=".
const TOKEN = "u/fnXCTk+zaKP61/cw==";
let server: Server;
let base: string;

before(async () => {
  const app = createApp({ db: new NotesDB(":memory:"), token: TOKEN, publicUrl: "http://notes.test" });
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const auth = { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" };
const note = (over: Partial<Note>): Note => ({
  id: crypto.randomUUID(),
  folderId: null,
  body: "<p>Hello</p>",
  pinned: false,
  createdAt: 1000,
  updatedAt: 1000,
  trashedAt: null,
  deleted: false,
  ...over,
});
const push = (body: object) => fetch(`${base}/api/sync`, { method: "POST", headers: auth, body: JSON.stringify(body) }).then((r) => r.json() as Promise<any>);
const pull = (since: number) => fetch(`${base}/api/sync?since=${since}`, { headers: auth }).then((r) => r.json() as Promise<any>);

test("rejects requests without the token", async () => {
  assert.equal((await fetch(`${base}/api/sync`)).status, 401);
  assert.equal((await fetch(`${base}/api/sync`, { headers: { Authorization: "Bearer nope" } })).status, 401);
});

test("sync: push then pull from another device", async () => {
  const start = (await pull(0)).cursor;
  const n = note({ body: "<h1>Groceries</h1><p>milk</p>" });
  const res = await push({ folders: [], notes: [n] });
  assert.equal(res.rejected.notes.length, 0);
  const changes = await pull(start);
  assert.equal(changes.notes.length, 1);
  assert.equal(changes.notes[0].body, n.body);
  assert.equal((await pull(changes.cursor)).notes.length, 0, "nothing new after cursor");
});

test("sync: last writer wins, stale writes are rejected with the server copy", async () => {
  const n = note({ updatedAt: 5000, body: "<p>newer</p>" });
  await push({ folders: [], notes: [n] });
  const stale = await push({ folders: [], notes: [{ ...n, updatedAt: 4000, body: "<p>older</p>" }] });
  assert.equal(stale.rejected.notes.length, 1);
  assert.equal(stale.rejected.notes[0].body, "<p>newer</p>");
  const fresh = await push({ folders: [], notes: [{ ...n, updatedAt: 6000, body: "<p>newest</p>" }] });
  assert.equal(fresh.rejected.notes.length, 0);
});

test("markdown <-> text helpers", () => {
  const html = markdownToHtml("# Trip\n- [ ] passport\n- [x] tickets\n\nSome **bold** text");
  assert.match(html, /data-type="taskList"/);
  assert.equal(htmlToText(html), "Trip\n- [ ] passport\n- [x] tickets\nSome bold text");
  assert.equal(noteTitle(html), "Trip");
  assert.equal(noteTitle(""), "New Note");
});

async function mcpClient(url: string, headers?: Record<string, string>) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }));
  return client;
}
const parse = (r: any) => JSON.parse(r.content[0].text);

test("MCP: full tool flow over header auth", async () => {
  const client = await mcpClient(`${base}/mcp`, { Authorization: `Bearer ${TOKEN}` });
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, [
    "create_folder", "create_note", "delete_note", "fetch", "get_note",
    "list_folders", "list_notes", "search", "search_notes", "update_note",
  ]);

  const folder = parse(await client.callTool({ name: "create_folder", arguments: { name: "Recipes" } }));
  const created = parse(
    await client.callTool({
      name: "create_note",
      arguments: { title: "Pancakes", content: "- [ ] flour\n- [ ] eggs", folder: "recipes" },
    }),
  );
  assert.equal(created.created.title, "Pancakes");
  assert.equal(created.created.folder, "Recipes");

  await client.callTool({ name: "update_note", arguments: { id: created.created.id, content: "- [ ] buttermilk" } });
  const read = parse(await client.callTool({ name: "get_note", arguments: { id: created.created.id } }));
  assert.equal(read.content, "Pancakes\n- [ ] flour\n- [ ] eggs\n- [ ] buttermilk");

  const found = parse(await client.callTool({ name: "search", arguments: { query: "buttermilk eggs" } }));
  assert.equal(found.results[0].id, created.created.id);
  assert.equal(found.results[0].url, `http://notes.test/#/note/${created.created.id}`);

  const inFolder = parse(await client.callTool({ name: "list_notes", arguments: { folder: folder.id } }));
  assert.equal(inFolder.length, 1);

  await client.callTool({ name: "delete_note", arguments: { id: created.created.id } });
  const after = parse(await client.callTool({ name: "search_notes", arguments: { query: "buttermilk" } }));
  assert.equal(after.length, 0, "trashed notes are hidden from search");

  // The edits made through MCP sync down to devices like any other change.
  const synced = (await pull(0)).notes.find((n: Note) => n.id === created.created.id);
  assert.ok(synced.trashedAt);
  await client.close();
});

test("MCP: token-in-URL auth (for Claude.ai and ChatGPT connectors)", async () => {
  for (const url of [`${base}/mcp/${encodeURIComponent(TOKEN)}`, `${base}/mcp/${TOKEN}`]) {
    const client = await mcpClient(url);
    const folders = parse(await client.callTool({ name: "list_folders", arguments: {} }));
    assert.equal(folders[0].name, "Notes");
    await client.close();
  }
  await assert.rejects(mcpClient(`${base}/mcp/wrong-token`));
});
