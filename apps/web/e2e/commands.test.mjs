/**
 * Every command can be reached both ways (docs/ux-plan.md, Phase 2 "done when"):
 *  - by keyboard: a shortcut, a single key, or the ⌘K bar;
 *  - by mouse (or touch): a button or menu item somewhere in the app.
 *
 * It runs the dev server, opens the app in Chrome (desktop, then a phone), goes through its screens
 * and menus, and collects the `data-command` of every control it sees. A command no control runs
 * must be listed below with the reason.
 *
 * Run with `npm run e2e` (in apps/web). It uses the Chrome installed on this computer; set
 * QUILL_CHROME to the path of another Chrome or Chromium to use that.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium } from "playwright-core";

/** Commands whose mouse path is the ⌘K bar (its button is in the search field), and why. */
const VIA_COMMAND_BAR = {
  "app.goToNote": "clicking a note in the list is the mouse version",
  "nav.back": "the Mac app's Go menu; in a browser, the toolbar has no Back",
  "nav.forward": "the Mac app's Go menu; in a browser, the toolbar has no Forward",
  "format.subheading": "the Mac app's Format menu (a style picker is Phase 3)",
  "format.body": "the Mac app's Format menu (a style picker is Phase 3)",
  "format.quote": "the Mac app's Format menu (a style picker is Phase 3)",
};
/** Commands whose controls only show when signed in (the test runs signed out), and where they are. */
const SIGNED_IN = {
  "note.copyLink": "the note's ••• and right-click menus",
  "sync.now": "the sync status button at the bottom of the sidebar",
  "sync.offline": "the Work Offline switch in Settings",
};
/** Commands with a mouse path that isn't a control, and what it is. */
const BY_HAND = {
  "edit.undo": "the Undo button on each toast",
  "list.check": "clicking the item's checkbox",
  "list.move.up": "dragging the item by its handle",
  "list.move.down": "dragging the item by its handle",
  "editor.leave": "clicking the note list",
};

const root = fileURLToPath(new URL("..", import.meta.url));
let server;
let browser;
let url;

before(async () => {
  server = await createServer({ root, configFile: `${root}/vite.config.ts`, logLevel: "error", server: { port: 5290, strictPort: false } });
  await server.listen();
  url = server.resolvedUrls.local[0];
  browser = await chromium.launch(process.env.QUILL_CHROME ? { executablePath: process.env.QUILL_CHROME } : { channel: "chrome" });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

/** Opens the app in a new browser profile with a folder and a few notes in it. */
async function openApp(options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  // Signed out, using Quill on this device only (the sign-in screen's "Use Without an Account").
  await context.addInitScript(() => {
    if (!localStorage.getItem("quill.settings")) localStorage.setItem("quill.settings", JSON.stringify({ localOnly: true }));
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__quill);
  await page.evaluate(async () => {
    const { createNote, createFolder } = await import("/src/actions.ts");
    const recipes = await createFolder("Recipes");
    await createNote(recipes, "<h1>Pancakes</h1><p>Flour, eggs, milk.</p>");
    await createNote(recipes, "<h1>Bread</h1><p>Some text.</p>");
    await createNote(null, "<h1>Ideas</h1><p>Write more.</p>");
    await createNote(
      null,
      '<h1>Packing</h1><ul data-type="taskList"><li data-checked="false" data-type="taskItem"><p>Passport</p></li><li data-checked="false" data-type="taskItem"><p>Charger</p></li></ul>',
    );
  });
  await page.reload();
  await page.waitForFunction(() => window.__quill && document.querySelectorAll('[role="option"]').length === 4);
  return { context, page, errors };
}

/** Adds the commands of every control on screen now (hidden ones don't count). */
async function collect(page, seen) {
  const ids = await page.$$eval("[data-command]", (els) =>
    els.filter((e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: false })).map((e) => e.dataset.command),
  );
  for (const id of ids) seen.add(id);
}

const row = (page, title) => page.locator(`[role="option"][data-title="${title}"]`);
/** Clicks something that opens a menu, and waits for the menu. */
const openMenu = async (page, target, options) => {
  await target.click(options);
  await page.waitForSelector('[role="menu"]');
};
/** Escape closes one level (a submenu, then its menu), as on a Mac. */
const closeMenus = async (page) => {
  for (let i = 0; i < 3 && (await page.locator('[role="menu"]').count()); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
};

async function tourDesktop(page, seen) {
  await row(page, "Pancakes").click();
  await collect(page, seen); // sidebar, list header, search, note toolbar, format bar

  // The list's ••• menu (a folder's, then Everything's), the note's ••• and right-click menus.
  await page.locator('[data-folder]').first().click();
  await openMenu(page, page.getByRole("button", { name: "Folder and view options" }));
  await collect(page, seen);
  await closeMenus(page);
  await openMenu(page, page.locator("[data-folder]").first(), { button: "right" });
  await collect(page, seen);
  await closeMenus(page);
  await page.locator('[data-scope="all"]').click();
  await openMenu(page, page.getByRole("button", { name: "View options" }));
  await collect(page, seen);
  await closeMenus(page);
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Move to" }).hover();
  await page.waitForSelector('[role="menu"] >> nth=1');
  await collect(page, seen);
  await closeMenus(page);
  await openMenu(page, row(page, "Ideas"), { button: "right" });
  await collect(page, seen);
  await closeMenus(page);

  // A checklist item: its handle's menu and the format bar's item buttons.
  await row(page, "Packing").click();
  await page.locator(".ProseMirror li p", { hasText: "Passport" }).click();
  await collect(page, seen);
  await page.getByRole("button", { name: "Drag to reorder, or click for options" }).first().click();
  await page.waitForSelector(".item-menu");
  await collect(page, seen);
  await page.keyboard.press("Escape");

  // Several notes selected.
  await row(page, "Ideas").click();
  await row(page, "Pancakes").click({ modifiers: ["Shift"] });
  await page.waitForSelector(".summary-card");
  await collect(page, seen);
  await page.keyboard.press("Escape");

  // The Trash.
  await row(page, "Ideas").click();
  await page.locator('.editor-pane [data-command="note.trash"]').click();
  await page.locator('[data-scope="trash"]').click();
  await row(page, "Ideas").click();
  await collect(page, seen);
  await openMenu(page, row(page, "Ideas"), { button: "right" });
  await collect(page, seen);
  await closeMenus(page);

  // Settings.
  await page.locator('[data-command="app.settings"]').click();
  await collect(page, seen);
  await page.keyboard.press("Escape");
}

async function tourPhone(page, seen) {
  await row(page, "Packing").click();
  await page.locator(".ProseMirror li p", { hasText: "Passport" }).click();
  await collect(page, seen); // the format bar's Undo and Redo, for touch screens
}

test("every command has a keyboard path and a mouse path", async () => {
  const seen = new Set();

  const desktop = await openApp();
  const commands = await desktop.page.evaluate(() =>
    window.__quill.commands().map((c) => ({
      id: c.id,
      key: window.__quill.primaryKey(c) ?? null,
      single: window.__quill.singleKeys(c).length,
      palette: c.palette !== false,
    })),
  );
  const conflicts = await desktop.page.evaluate(() => window.__quill.keyConflicts());
  await tourDesktop(desktop.page, seen);
  assert.deepEqual(desktop.errors, [], "errors on the page (desktop)");
  await desktop.context.close();

  const phone = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await tourPhone(phone.page, seen);
  assert.deepEqual(phone.errors, [], "errors on the page (phone)");
  await phone.context.close();

  assert.deepEqual(conflicts, [], "keys bound to two commands");

  const ids = new Set(commands.map((c) => c.id));
  const unknown = [...seen].filter((id) => !ids.has(id));
  assert.deepEqual(unknown, [], "controls tagged with a command that doesn't exist");

  const noKeyboard = commands.filter((c) => !c.key && !c.single && !c.palette).map((c) => c.id);
  assert.deepEqual(noKeyboard, [], "commands with no shortcut and not in the ⌘K bar");

  const noMouse = commands
    .filter((c) => !seen.has(c.id) && !BY_HAND[c.id] && !((VIA_COMMAND_BAR[c.id] || SIGNED_IN[c.id]) && c.palette))
    .map((c) => c.id);
  assert.deepEqual(noMouse, [], "commands no button or menu item runs");

  // Keep the lists honest: drop a command from them once a control runs it.
  const stale = Object.keys({ ...VIA_COMMAND_BAR, ...BY_HAND, ...SIGNED_IN }).filter((id) => seen.has(id) || !ids.has(id));
  assert.deepEqual(stale, [], "commands listed above that no longer need to be");
});

test("the note list works from the keyboard", async () => {
  const { context, page, errors } = await openApp();
  const open = () => page.locator(".editor-pane .ProseMirror h1").textContent();
  const picked = () => page.$$eval('[role="option"][aria-selected="true"]', (rows) => rows.map((r) => r.dataset.title));
  const focused = () => page.evaluate(() => document.activeElement?.dataset.title ?? document.activeElement?.className);

  // ↓ and J move through the notes, opening each; Return goes into it, Escape comes back.
  await row(page, "Packing").click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("j");
  const third = await focused();
  assert.equal(await open(), third);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !!document.activeElement?.closest(".ProseMirror"), null, { timeout: 2000 }); // Return goes into the note
  await page.keyboard.press("Escape");
  assert.equal(await focused(), third, "Escape goes back to the list");

  // ⇧↑ selects several; Escape leaves the focused one open.
  await page.keyboard.press("Shift+ArrowUp");
  await page.keyboard.press("Shift+ArrowUp");
  assert.equal((await picked()).length, 3);
  await page.waitForSelector(".summary-card");
  await page.keyboard.press("Escape");
  assert.deepEqual(await picked(), ["Packing"]);
  assert.equal(await open(), "Packing");

  // G then F goes to Flagged; / goes to search; ? shows the shortcuts.
  await page.keyboard.press("g");
  await page.keyboard.press("f");
  await page.waitForFunction(() => document.querySelector(".list-title h1")?.textContent === "Flagged");
  await page.keyboard.press("g");
  await page.keyboard.press("e");
  await page.waitForFunction(() => document.querySelector(".list-title h1")?.textContent === "Everything");
  await row(page, "Ideas").focus();
  await page.keyboard.press("/");
  await page.waitForFunction(() => document.activeElement?.matches('input[type="search"]'));
  await page.keyboard.press("Escape");
  await page.keyboard.press("?");
  await page.waitForSelector(".shortcuts");
  await page.keyboard.press("Escape");

  // ⌘P finds a note, or makes one with the name typed.
  await page.keyboard.press("Meta+p");
  await page.keyboard.type("Groceries");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".editor-pane .ProseMirror h1")?.textContent === "Groceries");

  assert.deepEqual(errors, []);
  await context.close();
});
