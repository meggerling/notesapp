/**
 * Live editing with two people, as they'd use it: the real server, the real app, two browsers. Sharing for
 * editing, typing at once, who's here, edits made offline, version history, and losing access mid-edit.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = 21_000 + Math.floor(Math.random() * 20_000);
const api = `http://localhost:${port}`;
const dir = mkdtempSync(join(tmpdir(), "quill-live-"));
let backend, vite, browser, url;

before(async () => {
  backend = spawn(process.execPath, ["--import", "tsx", "apps/server/src/index.ts"], {
    cwd: join(root, "../.."),
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), PUBLIC_URL: api, LIVE_EDITING: "1" },
    stdio: "ignore",
  });
  vite = await createServer({ root, configFile: `${root}/vite.config.ts`, logLevel: "error", server: { port: 5490, strictPort: false } });
  await vite.listen();
  url = vite.resolvedUrls.local[0];
  browser = await chromium.launch(process.env.QUILL_CHROME ? { executablePath: process.env.QUILL_CHROME } : { channel: "chrome" });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${api}/api/health`).then((r) => r.ok, () => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail("the server didn't start");
});
after(async () => {
  await browser?.close();
  await vite?.close();
  backend?.kill();
  rmSync(dir, { recursive: true, force: true });
});

const post = async (path, body, token) => {
  const r = await fetch(api + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  assert.ok(r.ok, `${path}: ${r.status}`);
  return r.status === 204 ? undefined : r.json();
};

/** Someone with an account, and the app signed in as them in a browser of their own. */
async function person(username, options = {}) {
  const { user, token } = await post("/api/auth/signup", { username, password: "correct horse battery" });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  await context.addInitScript(
    (s) => localStorage.getItem("quill.settings") || localStorage.setItem("quill.settings", s),
    JSON.stringify({ serverUrl: api, token, userId: user.id, username, localOnly: false }),
  );
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__quill);
  return { id: user.id, token, context, page, errors };
}
/** Another device of the same person: the app signed in to their account in a browser of its own. */
async function device(who, username) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(
    (s) => localStorage.getItem("quill.settings") || localStorage.setItem("quill.settings", s),
    JSON.stringify({ serverUrl: api, token: who.token, userId: who.id, username, localOnly: false }),
  );
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.__quill);
  return { ...who, context, page };
}
const text = (page) => page.locator(".editor-pane .ProseMirror");
const sync = (page) => page.evaluate(async () => (await import("/src/sync.ts")).syncNow());
const has = (page, s) => page.waitForFunction((s) => document.querySelector(".editor-pane .ProseMirror")?.textContent.includes(s), s, { timeout: 15_000 });
const typeAtEndOf = async (page, line, s) => {
  await text(page).locator("p", { hasText: line }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(s, { delay: 15 });
};

test("two people edit one note", async () => {
  const ann = await person("ann");
  const ben = await person("ben", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const id = await ann.page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    const n = await createNote(null, "<h1>Picnic</h1><p>bread</p><p>cheese</p>");
    return typeof n === "string" ? n : n.id;
  });
  await ann.page.locator('[role="option"][data-title="Picnic"]').click();
  await sync(ann.page);
  await post(`/api/notes/${id}/sharing`, { to: "ben", role: "editor" }, ann.token);
  await sync(ann.page);
  await sync(ben.page);
  await ben.page.locator('[role="option"][data-title="Picnic"]').tap();
  await has(ben.page, "cheese");

  // Each sees the other is there: Ann in the toolbar, Ben (a phone) under it.
  await ann.page.locator('.toolbar > .presence[aria-label="Here now: ben"]').waitFor();
  await ben.page.locator('.presence-row .presence[aria-label="Here now: ann"]').waitFor();

  // Typing at the same time.
  await Promise.all([typeAtEndOf(ann.page, "bread", " (two loaves)"), typeAtEndOf(ben.page, "cheese", " (a big one)")]);
  for (const p of [ann.page, ben.page]) {
    await has(p, "bread (two loaves)");
    await has(p, "cheese (a big one)");
  }

  // Ben goes offline; both go on; it merges when he's back, and he's gone from Ann's toolbar meanwhile.
  await ben.context.setOffline(true);
  await ben.page.evaluate(async () => {
    const { acquire } = await import("/src/localDocs.ts");
    const id = (await (await import("/src/db.ts")).db.notes.toArray())[0].id;
    (await acquire(id)).provider.configuration.websocketProvider.webSocket?.close(); // setOffline leaves open sockets open
  });
  await ann.page.locator(".toolbar > .presence").waitFor({ state: "detached", timeout: 45_000 });
  await typeAtEndOf(ben.page, "cheese", " OFFLINE-BEN");
  await typeAtEndOf(ann.page, "bread", " ONLINE-ANN");
  assert.ok(!(await text(ann.page).textContent()).includes("OFFLINE-BEN"));
  await ben.context.setOffline(false);
  for (const p of [ann.page, ben.page]) {
    await has(p, "OFFLINE-BEN");
    await has(p, "ONLINE-ANN");
  }

  // Version history: Ann opens the first version, sees it, and restores it, in both editors.
  await ann.page.locator(".editor-pane").getByRole("button", { name: "Note options" }).click();
  await ann.page.getByRole("menuitem", { name: "Version History…" }).click();
  await ann.page.locator(".history-list button").last().click();
  await ann.page.locator(".history-text .ProseMirror", { hasText: "cheese" }).waitFor();
  assert.ok(!(await ann.page.locator(".history-text").textContent()).includes("loaves"));
  await ann.page.getByRole("button", { name: "Restore", exact: true }).click();
  for (const p of [ann.page, ben.page]) {
    await p.waitForFunction(() => {
      const t = document.querySelector(".editor-pane .ProseMirror")?.textContent;
      return t?.includes("cheese") && !/loaves|OFFLINE|ONLINE/.test(t);
    }, null, { timeout: 8000 });
  }

  // Ann removes Ben while he's typing: he's back on his list, and nothing more of his arrives.
  await text(ben.page).locator("p", { hasText: "cheese" }).click();
  const typing = ben.page.keyboard.type(" and then some more words from ben", { delay: 40 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  const r = await fetch(`${api}/api/notes/${id}/members/${ben.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${ann.token}` } });
  assert.equal(r.status, 200);
  await ben.page.waitForSelector(".app[data-view=list]", { timeout: 10_000 });
  await typing;
  // What he typed that never reached the server may be kept as a note of his own; nothing else is made by
  // the rest of the sentence landing on the list, where letters are commands.
  const own = await ben.page.evaluate(async () => (await (await import("/src/db.ts")).db.notes.toArray()).map((n) => n.body));
  assert.ok(own.length <= 1 && own.every((b) => b.startsWith("<h1>Picnic (no longer shared)</h1>")), JSON.stringify(own));
  await ann.page.locator(".toolbar > .presence").waitFor({ state: "detached" });
  const left = await text(ann.page).textContent();
  await sync(ann.page);
  assert.equal(await text(ann.page).textContent(), left);

  assert.deepEqual(ann.errors, []);
  assert.deepEqual(ben.errors, []);
  await ann.context.close();
  await ben.context.close();
});

test("your defaults follow the account from one device to another", async () => {
  const mac = await person("cara");
  const prefs = (page) =>
    page.evaluate(async () => {
      const s = (await import("/src/settings.ts")).settings.get();
      return { flagsFirst: s.listDefaults.flagsFirst, order: s.listDefaults.order, carryFlags: s.carryFlags, waiting: s.prefsDirty.length };
    });
  // On the Mac: Settings ▸ Lists & Notes ▸ Flagged Items on Top. It says where it applies.
  await mac.page.locator('[data-command="app.settings"]').click();
  await mac.page.locator(".settings-pane-btn", { hasText: "Lists & Notes" }).click();
  assert.equal(await mac.page.locator(".settings-title small").textContent(), "All your devices");
  await mac.page.locator('.sheet [data-setting="flagsFirst"] input').check();
  await mac.page.keyboard.press("Escape");
  await sync(mac.page);
  assert.equal((await prefs(mac.page)).waiting, 0, "uploaded");

  // A phone signing in later starts with the account's defaults.
  const phone = await device(mac, "cara");
  await sync(phone.page);
  assert.deepEqual(await prefs(phone.page), { flagsFirst: true, order: "manual", carryFlags: true, waiting: 0 });

  // Each changes a different setting before syncing: both changes are kept, on both.
  await phone.page.evaluate(async () => (await import("/src/settings.ts")).settings.set({ carryFlags: false }));
  await mac.page.evaluate(async () => {
    const { settings } = await import("/src/settings.ts");
    settings.set({ listDefaults: { ...settings.get().listDefaults, order: "alpha" } });
  });
  await sync(phone.page);
  await sync(mac.page);
  await sync(phone.page);
  for (const p of [mac.page, phone.page]) assert.deepEqual(await prefs(p), { flagsFirst: true, order: "alpha", carryFlags: false, waiting: 0 });

  assert.deepEqual(mac.errors, []);
  await Promise.all([mac.context.close(), phone.context.close()]);
});
