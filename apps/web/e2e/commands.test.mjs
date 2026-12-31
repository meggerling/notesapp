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
  "view.keepOnTop": "the Mac app's View menu and the toolbar of a note's own window; a browser can't keep a window on top",
};
/** Commands whose controls only show when signed in (the test runs signed out), and where they are. */
const SIGNED_IN = {
  "note.copyLink": "the note's ••• and right-click menus",
  "note.history": "the note's ••• and right-click menus",
  "sync.now": "the sync status button at the bottom of the sidebar",
  "sync.offline": "the Work Offline switch in Settings",
};
/** Commands with a mouse path that isn't a control, and what it is. */
const BY_HAND = {
  "edit.undo": "the Undo button on each toast",
  "list.check": "clicking the item's checkbox",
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
      // All six flags, so the item menu shows a button for each.
      { lists: { flagCount: 6 } },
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
/** On a phone, waits for a screen to finish sliding in or out (stack.ts). */
const settled = (page) => page.waitForFunction(() => !document.querySelector(".app > [data-stack]"));
/** A finger on a phone (CDP touch events): `drag` moves it from one point to another in steps. */
async function finger(context, page) {
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  return {
    touch,
    async drag([x0, y0], [x1, y1], steps = 8, pause = 16) {
      await touch("touchStart", x0, y0);
      for (let i = 1; i <= steps; i++) {
        await touch("touchMove", x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
        await page.waitForTimeout(pause);
      }
      await touch("touchEnd");
    },
  };
}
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
  // ••• ▸ Lists: turning a rule on gives the note rules of its own, and Use My Defaults then shows.
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Lists" }).hover();
  await page.waitForSelector('[role="menu"] >> nth=1');
  await collect(page, seen);
  await page.getByRole("menuitemcheckbox", { name: "Flagged Items on Top" }).click();
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Lists" }).hover();
  await page.waitForSelector('[data-command="note.listDefaults"]');
  await collect(page, seen);
  await closeMenus(page);
  await openMenu(page, row(page, "Ideas"), { button: "right" });
  await collect(page, seen);
  await closeMenus(page);

  // A checklist item: its handle's menu and the format bar's item buttons. With an item checked, the
  // checklist shows its "1 completed" row.
  await row(page, "Packing").click();
  await page.locator('.ProseMirror ul[data-type="taskList"] > li', { hasText: "Charger" }).locator("label").click();
  await page.waitForSelector(".li-fold-row");
  await page.locator(".ProseMirror li p", { hasText: "Passport" }).click();
  await collect(page, seen);
  await page.getByRole("button", { name: "Drag to reorder, or click for options" }).first().click();
  await page.waitForSelector(".item-menu");
  await collect(page, seen);
  await page.keyboard.press("Escape");

  // A note with a link and sections: the Aa panel, the slash menu, the find bar, the link's card, the
  // selection toolbar, a paragraph's and a heading's grip menus, the fold chevrons, and the note's •••.
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, '<h1>Guide</h1><p>Read <a href="https://example.com/">the docs</a> first.</p><h2>Setup</h2><p>Install it.</p><h2>Use</h2><p>Run it.</p>');
  });
  await row(page, "Guide").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  await editor.locator("p", { hasText: "Install it." }).click();
  await page.locator('[data-command="format.panel"]').click();
  await page.waitForSelector(".format-panel");
  await collect(page, seen);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".format-panel"));

  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  await page.waitForSelector(".slash-menu");
  await collect(page, seen);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".slash-menu"));

  await page.keyboard.press(`${mod}+f`);
  await page.locator(".find-bar input").fill("it");
  await page.getByRole("button", { name: "Show Replace" }).click();
  await collect(page, seen);
  await page.locator(".find-bar .text-btn", { hasText: "Done" }).click();
  await page.waitForFunction(() => !document.querySelector(".find-bar"));

  await editor.locator("a", { hasText: "the docs" }).click();
  await page.waitForSelector(".link-popover");
  await collect(page, seen);

  await editor.locator("p", { hasText: "Run it." }).dblclick();
  await page.waitForSelector(".sel-toolbar", { state: "visible" });
  await collect(page, seen);

  await editor.locator("p", { hasText: "Run it." }).hover();
  await page.locator(".li-handle").click();
  await page.waitForSelector('[aria-label="Block options"]');
  await collect(page, seen);
  await page.keyboard.press("Escape");

  const use = editor.locator("h2", { hasText: "Use" });
  await editor.locator("p", { hasText: "Install it." }).click();
  await use.hover();
  await use.locator(".fold-chev").click();
  await page.waitForSelector(".fold-chev.folded");
  await collect(page, seen);
  await use.hover();
  await page.locator(".li-handle").click();
  await page.waitForSelector('[aria-label="Block options"]');
  await collect(page, seen);
  await page.keyboard.press("Escape");
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await collect(page, seen);
  await closeMenus(page);

  // An outline: a parent item's fold arrow (shown on hover), its "2 more", its grip menu, and the
  // note's ••• with Collapse/Expand All Items.
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, "<h1>Outline</h1><ul><li><p>Trip</p><ul><li><p>Flights</p></li><li><p>Hotel</p></li></ul></li><li><p>Bank</p></li></ul>");
  });
  await row(page, "Outline").click();
  const trip = editor.locator("li p", { hasText: "Trip" });
  await editor.locator("li p", { hasText: "Bank" }).click();
  await trip.hover();
  await page.locator(".li-fold-btn.visible").click();
  await page.waitForSelector(".li-more");
  await collect(page, seen);
  await trip.hover();
  await page.locator(".li-handle").click();
  await page.waitForSelector(".item-menu");
  await collect(page, seen);
  await page.keyboard.press("Escape");
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await collect(page, seen);
  await closeMenus(page);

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

  // Tags and Smart Folders: a note's Tag submenu, a tag's right-click menu, a Smart Folder's search
  // (with Edit) and menu, and the field's Save as Smart Folder button while there's a search.
  await page.evaluate(async () => {
    const { createNote, createFolder } = await import("/src/actions.ts");
    await createNote(null, "<h1>Plans</h1><p>Call Ann #work</p>");
    await createFolder("Open work", "#work");
  });
  await page.locator('[data-scope="all"]').click();
  await row(page, "Plans").click();
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Tag", exact: true }).hover();
  await page.waitForSelector('[role="menu"] >> nth=1');
  await collect(page, seen);
  await closeMenus(page);
  await openMenu(page, page.locator('.folder-item[data-tag="work"]'), { button: "right" });
  await collect(page, seen);
  await closeMenus(page);
  await page.locator(".folder-item[data-smart]").click();
  await page.waitForSelector(".smart-query");
  await collect(page, seen);
  await openMenu(page, page.locator(".folder-item[data-smart]"), { button: "right" });
  await collect(page, seen);
  await closeMenus(page);
  await page.getByLabel("Search or start a note").fill("call");
  await collect(page, seen);
  await page.getByLabel("Search or start a note").fill("");

  // Templates: the empty view's starters; then a template's banner and menu, and the list's ••• submenu.
  await page.locator('[data-scope="templates"]').click();
  await page.waitForSelector(".list-empty-action");
  await collect(page, seen);
  await page.locator(".list-empty-action").click();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"]').length === 4);
  await row(page, "To-do").click();
  await page.waitForSelector(".template-banner");
  await collect(page, seen);
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await collect(page, seen);
  await closeMenus(page);
  await page.locator('[data-scope="all"]').click();
  await openMenu(page, page.getByRole("button", { name: "View options" }));
  await page.getByRole("menuitem", { name: "New Note from Template" }).hover();
  await page.waitForSelector('[role="menu"] >> nth=1');
  await collect(page, seen);
  await closeMenus(page);

  // A table: the format bar's Table Options opens its menu.
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, "<h1>Budget</h1><table><tbody><tr><th><p>Item</p></th><th><p>Cost</p></th></tr><tr><td><p>Rent</p></td><td><p>1450</p></td></tr></tbody></table>");
  });
  await row(page, "Budget").click();
  await editor.locator("td p", { hasText: "Rent" }).click();
  await page.getByRole("button", { name: "Table options" }).click();
  await page.waitForSelector(".table-menu");
  await collect(page, seen);
  await page.keyboard.press("Escape");

  // Settings (a sheet, which opens a moment after it's asked for).
  await page.locator('[data-command="app.settings"]').click();
  await page.locator(".settings-pane-btn", { hasText: "Keyboard" }).click();
  await page.waitForSelector('.sheet [data-command="app.shortcuts"]');
  await collect(page, seen);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".sheet"));
}

async function tourPhone(page, seen) {
  await collect(page, seen); // the compose button by the search field
  await row(page, "Packing").click();
  await settled(page);
  await page.locator(".ProseMirror li p", { hasText: "Passport" }).click();
  await collect(page, seen); // the format bar's Undo and Redo, for touch screens
  // The note's ••• menu has no room for a submenu: Note Settings… opens a sheet.
  await page.keyboard.press("Escape");
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await collect(page, seen);
  await page.locator('[role="menu"] [data-command="note.listOptions"]').click();
  await page.waitForSelector('.sheet[aria-label="Note Settings"]');
  await collect(page, seen);
  // The list's ••• menu has Select Notes (a phone has no ⌘-click).
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".sheet"));
  await page.getByRole("button", { name: "Back to" }).click();
  await settled(page);
  await openMenu(page, page.getByRole("button", { name: "View options" }));
  await collect(page, seen);
  await page.keyboard.press("Escape");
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

/** The items of the note's first list, as they are in the document. */
const listItems = (page) =>
  page.$$eval(".ProseMirror :is(ul, ol)", (lists) =>
    lists.length
      ? Array.from(lists[0].children)
          .filter((li) => li.tagName === "LI")
          .map((li) => ({
            text: (li.querySelector(":scope > div > p, :scope > p")?.textContent ?? "").trim(),
            checked: li.dataset.checked === "true",
            flag: li.dataset.priority ?? null,
          }))
      : [],
  );
const names = async (page) => (await listItems(page)).map((i) => i.text);
/** Items are moving on screen (the sorting animation; not CSS ones, like a checkmark being drawn). */
const moving = (page) =>
  page.evaluate(() =>
    document
      .getAnimations()
      .some((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition) && a.playState === "running" && a.effect?.target?.closest?.(".ProseMirror")),
  );
const settle = (page) => page.waitForFunction(() => !document.getAnimations().some((a) => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition) && a.playState === "running"), null, { timeout: 3000 });

const mod = process.platform === "darwin" ? "Meta" : "Control";
/** The cursor to the start of the note, then down to item `n` of its list (the title is the first line). */
async function toItem(page, n) {
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
  for (let i = 0; i <= n; i++) await page.keyboard.press("ArrowDown");
}
/** Runs a command from the ⌘K bar by typing its name. */
async function palette(page, text) {
  await page.keyboard.press(`${mod}+k`);
  await page.waitForSelector(".cmd");
  await page.keyboard.type(text);
  await page.waitForTimeout(100);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.querySelector(".cmd"));
  // Editing commands put the cursor back in the note (TipTap does it on the next frame), or Move Item
  // on its handle.
  await page.waitForFunction(() => !!document.activeElement?.closest(".editor-pane"));
}
async function paste(page, text) {
  await page.evaluate((t) => {
    const data = new DataTransfer();
    data.setData("text/plain", t);
    document.querySelector(".editor-pane .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

test("a 20-item shopping list, by keyboard", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    // This note keeps flagged items on top (its ••• ▸ Lists); notes don't, unless asked.
    await createNote(null, "<h1>Shopping</h1><p></p>", { lists: { flagsFirst: true } });
  });
  await row(page, "Shopping").click();
  await page.locator(".editor-pane .ProseMirror p").last().click();

  // ⇧⌘L makes a checklist; 20 lines pasted into it become 20 items, whatever they started with.
  await page.keyboard.press(`${mod}+Shift+l`);
  const lines = ["- [ ] Milk", "- [x] Eggs", "• Bread", "1. Butter", "🔴 Coffee", "[ ] Apples"];
  const plain = ["Bananas", "Rice", "Pasta", "Tomatoes", "Onions", "Garlic", "Cheese", "Yogurt", "Cereal", "Tea", "Juice", "Soap", "Shampoo", "Paper towels"];
  await paste(page, [...lines, ...plain].join("\n"));
  let items = await listItems(page);
  assert.equal(items.length, 20);
  assert.deepEqual(items[0], { text: "Coffee", checked: false, flag: "red" }, "flagged items go to the top");
  assert.deepEqual(items[19], { text: "Eggs", checked: true, flag: null }, "checked items go to the bottom");
  assert.deepEqual(items.slice(1, 5).map((i) => i.text), ["Milk", "Bread", "Butter", "Apples"]);
  await settle(page);

  // ⌥⌘2 flags the item holding the cursor (the last pasted): it rises to the top, and slides there.
  await page.keyboard.press(`${mod}+Alt+2`);
  items = await listItems(page);
  assert.deepEqual(items[1], { text: "Paper towels", checked: false, flag: "yellow" });
  assert.ok(await moving(page), "a flagged item slides to its place");
  await settle(page);

  // ⌥⌘↑ moves an item up one place, at once; ⌥⇧⌘↓ to the bottom of its group.
  await toItem(page, 3); // Bread
  await page.keyboard.press(`${mod}+Alt+ArrowUp`);
  assert.deepEqual((await names(page)).slice(2, 4), ["Bread", "Milk"]);
  assert.ok(!(await moving(page)), "moves from the keyboard are instant");
  await page.keyboard.press(`${mod}+Alt+Shift+ArrowDown`);
  assert.equal((await names(page))[18], "Bread");

  // Several items selected: ⇧⌘U checks them all, and they sink together.
  await toItem(page, 15); // Juice
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press(`${mod}+Shift+u`);
  items = await listItems(page);
  assert.deepEqual(items.slice(16).map((i) => [i.text, i.checked]), [["Juice", true], ["Soap", true], ["Shampoo", true], ["Eggs", true]]);
  assert.ok(await moving(page));
  await settle(page);

  // ⌘Return checks the item holding the cursor.
  await toItem(page, 2); // Milk
  await page.keyboard.press(`${mod}+Enter`);
  items = await listItems(page);
  assert.equal(items.filter((i) => i.checked).length, 5);
  assert.deepEqual(items[15], { text: "Milk", checked: true, flag: null });
  await settle(page);

  // Delete Checked Items, from the ⌘K bar; ⌘Z brings them back; then delete them again.
  await palette(page, "Delete Checked");
  assert.equal((await listItems(page)).length, 15);
  await page.keyboard.press(`${mod}+z`);
  assert.equal((await listItems(page)).length, 20);
  await palette(page, "Delete Checked");
  items = await listItems(page);
  assert.equal(items.length, 15);
  assert.ok(items.every((i) => !i.checked));

  // Check All and Uncheck All; Turn Into keeps flags; ⇧⌘L turns it back.
  await palette(page, "Check All");
  assert.ok((await listItems(page)).every((i) => i.checked));
  await palette(page, "Uncheck All");
  assert.ok((await listItems(page)).every((i) => !i.checked));
  await palette(page, "Turn into Bulleted");
  assert.equal(await page.locator(".editor-pane .ProseMirror > ul:not([data-type])").count(), 1);
  assert.deepEqual((await listItems(page))[0], { text: "Coffee", checked: false, flag: "red" });
  await page.keyboard.press(`${mod}+Shift+l`);
  assert.equal((await listItems(page)).length, 15);
  assert.equal(await page.locator('.editor-pane .ProseMirror > ul[data-type="taskList"]').count(), 1);

  assert.deepEqual(errors, []);
  await context.close();
});


test("a note's list options: flags stay put unless the note asks, Undo, and your defaults", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    const item = (t) => `<li data-type="taskItem" data-checked="false"><p>${t}</p></li>`;
    await createNote(null, `<h1>Groceries</h1><ul data-type="taskList">${["Milk", "Bread", "Eggs"].map(item).join("")}</ul>`);
    await createNote(null, `<h1>Errands</h1><ul data-type="taskList">${["Bank", "Post office", "Pharmacy"].map(item).join("")}</ul>`);
  });
  const stored = (title) =>
    page.evaluate(async (t) => {
      const { db } = await import("/src/db.ts");
      return (await db.notes.toArray()).find((n) => n.body.startsWith(`<h1>${t}`))?.lists ?? null;
    }, title);
  const editor = page.locator(".editor-pane .ProseMirror");
  const lists = async () => {
    // (A menu opened while the last one is still closing would go with it.)
    await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
    await openMenu(page, page.getByRole("button", { name: "Note options" }));
    await page.getByRole("menuitem", { name: "Lists" }).hover();
    await page.waitForSelector('[role="menu"] >> nth=1');
  };
  const toast = (text) => page.locator(".toast", { hasText: text });
  // A change of rules is saved, then the open note sorts to it on the next render: wait for the order.
  const namesAre = async (want, message) => {
    await page
      .waitForFunction(
        (w) =>
          JSON.stringify(
            [...document.querySelector(".ProseMirror :is(ul, ol)").children].filter((li) => li.tagName === "LI").map((li) => li.querySelector("p")?.textContent.trim()),
          ) ===
          JSON.stringify(w),
        want,
        { timeout: 2000 },
      )
      .catch(() => {});
    assert.deepEqual(await names(page), want, message);
  };

  // Flagging an item leaves it where it is: no note keeps flagged items on top until asked to.
  await row(page, "Groceries").click();
  await editor.locator("li p", { hasText: "Eggs" }).click();
  await page.keyboard.press(`${mod}+Alt+1`);
  assert.deepEqual(await listItems(page), [
    { text: "Milk", checked: false, flag: null },
    { text: "Bread", checked: false, flag: null },
    { text: "Eggs", checked: false, flag: "red" },
  ]);
  assert.ok(!(await moving(page)));

  // ••• ▸ Lists ▸ Flagged Items on Top: this note's lists sort at once, and it keeps the rule.
  await lists();
  assert.equal(await page.locator('[role="menu"]').nth(1).locator(".menu-caption").first().textContent(), "Using your defaults");
  await page.getByRole("menuitemcheckbox", { name: "Flagged Items on Top" }).click();
  await toast("Flagged items go to the top").waitFor();
  await namesAre(["Eggs", "Milk", "Bread"]);
  assert.deepEqual(await stored("Groceries"), { flagsFirst: true });
  await settle(page);

  // Its toast's Undo puts the items back, and the note back on your defaults.
  await toast("Flagged items go to the top").locator(".toast-action").click();
  await namesAre(["Milk", "Bread", "Eggs"]);
  assert.equal(await stored("Groceries"), null);

  // Keep Lists Sorted ▸ A → Z: an item added at the end falls into place once the cursor leaves it.
  await lists();
  await page.getByRole("menuitemradio", { name: "A → Z" }).click();
  await namesAre(["Bread", "Eggs", "Milk"]);
  // ⌘Z (the menu gave focus back to its button, not the text) takes it back too; then choose it again.
  await toast("kept sorted A → Z").waitFor();
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Note options");
  await page.keyboard.press(`${mod}+z`);
  await namesAre(["Milk", "Bread", "Eggs"]);
  assert.equal(await stored("Groceries"), null);
  await lists();
  await page.getByRole("menuitemradio", { name: "A → Z" }).click();
  await namesAre(["Bread", "Eggs", "Milk"]);
  await settle(page); // (a click on an item still sliding would land on another)
  await editor.locator("li p", { hasText: "Milk" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Apples");
  assert.deepEqual(await names(page), ["Bread", "Eggs", "Milk", "Apples"], "not while it's typed in");
  await editor.locator("h1").click();
  assert.deepEqual(await names(page), ["Apples", "Bread", "Eggs", "Milk"]);
  await settle(page);
  // The item's Sort List says the note sorts it.
  await editor.locator("li p", { hasText: "Bread" }).hover();
  await page.getByRole("button", { name: "Drag to reorder, or click for options" }).first().click();
  await page.waitForSelector(".item-menu");
  assert.match(await page.locator(".item-menu .menu-sort-state").textContent(), /Note · A → Z/);
  await page.keyboard.press("Escape");

  // Checked Items at Bottom off, for this note: a ticked item stays where it is.
  await lists();
  await page.getByRole("menuitemcheckbox", { name: "Checked Items at Bottom" }).click();
  await toast("Checked items stay where they are").waitFor();
  assert.deepEqual(await stored("Groceries"), { order: "alpha", checkedLast: false });
  await editor.locator("li", { hasText: "Apples" }).locator("label").click();
  await page.waitForTimeout(800);
  assert.deepEqual((await listItems(page)).map((i) => [i.text, i.checked]), [["Apples", true], ["Bread", false], ["Eggs", false], ["Milk", false]]);

  // Another note isn't touched: a flag there stays put too.
  await row(page, "Errands").click();
  await editor.locator("li p", { hasText: "Pharmacy" }).click();
  await page.keyboard.press(`${mod}+Alt+2`);
  assert.deepEqual(await names(page), ["Bank", "Post office", "Pharmacy"]);

  // Settings ▸ Lists & Notes ▸ Flagged Items on Top is the default for notes that haven't chosen: this one sorts.
  await page.locator('[data-command="app.settings"]').click();
  await page.locator(".settings-pane-btn", { hasText: "Lists & Notes" }).click();
  await page.locator(".sheet .opt-row", { hasText: "Flagged Items on Top" }).locator("input").check();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".sheet"));
  await namesAre(["Pharmacy", "Bank", "Post office"]);
  assert.equal(await stored("Errands"), null, "it follows your defaults; it has none of its own");
  // A note that chose for itself keeps what it chose (A → Z, checked items stay put) and follows the
  // defaults in the rest. Opening it moves nothing; its next change sorts it.
  await row(page, "Groceries").click();
  assert.deepEqual(await names(page), ["Apples", "Bread", "Eggs", "Milk"]);

  // Use My Defaults: back to them (flags on top now, checked at the bottom, in your order).
  await lists();
  await page.locator('[role="menu"] [data-command="note.listDefaults"]').click();
  await toast("follows your defaults").waitFor();
  assert.equal(await stored("Groceries"), null);
  await namesAre(["Eggs", "Bread", "Milk", "Apples"], "flagged on top, the checked item sinks");

  assert.deepEqual(errors, []);
  await context.close();
});

test("typing and pasting make lists", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, "<h1>Scratch</h1><p></p>", { lists: { flagsFirst: true } });
  });
  await row(page, "Scratch").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  await editor.locator("p").last().click();

  // "- [ ] " makes a checklist item; Return on an empty item leaves the list.
  await page.keyboard.type("- [ ] Call the bank");
  assert.deepEqual(await listItems(page), [{ text: "Call the bank", checked: false, flag: null }]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  assert.equal(await editor.locator('ul[data-type="taskList"] > li').count(), 1);

  // Markdown pasted outside a list becomes rich text.
  await paste(page, "## Plan\n- [ ] One\n- [x] Two\nSome **bold** words");
  assert.equal(await editor.locator("h2").textContent(), "Plan");
  assert.equal(await editor.locator('ul[data-type="taskList"]').count(), 2);
  assert.equal(await editor.locator('li[data-checked="true"]').count(), 1);
  assert.equal(await editor.locator("p strong").textContent(), "bold");

  // Backspace at the start of an item turns it back into a paragraph.
  await editor.locator("li p", { hasText: "One" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.press("Backspace");
  assert.equal(await editor.locator("li p", { hasText: "One" }).count(), 0);
  assert.equal(await editor.locator(":scope > p", { hasText: "One" }).count(), 1);

  // Outdenting a flagged sub-item takes it to the top of its new list, with the other flagged ones.
  await page.evaluate(() => {
    const ed = window.__quill.currentContext().editor;
    const item = (t, sub = "") => `<li data-type="taskItem" data-checked="false"><p>${t}</p>${sub}</li>`;
    ed.chain().focus("end").insertContent(`<ul data-type="taskList">${item("Rent")}${item("Bills", `<ul data-type="taskList"><li data-type="taskItem" data-checked="false" data-priority="red"><p>Water</p></li></ul>`)}</ul>`).run();
  });
  await editor.locator("li p", { hasText: "Water" }).click();
  await page.keyboard.press("Shift+Tab");
  const last = await page.$$eval(".editor-pane .ProseMirror > ul", (uls) => Array.from(uls.at(-1).children).map((li) => li.querySelector("p").textContent));
  assert.deepEqual(last, ["Water", "Rent", "Bills"]);

  assert.deepEqual(errors, []);
  await context.close();
});

test("a checked item waits with its check showing, then slides down", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    const item = (t) => `<li data-type="taskItem" data-checked="false"><p>${t}</p></li>`;
    await createNote(null, `<h1>Chores</h1><ul data-type="taskList">${["Dishes", "Laundry", "Bins", "Plants"].map(item).join("")}</ul>`);
  });
  await row(page, "Chores").click();
  const li = (t) => page.locator(".editor-pane .ProseMirror ul > li", { hasText: t });
  const top = async (t) => Math.round((await li(t).boundingBox()).y);
  const dishes = await top("Dishes");

  await li("Dishes").locator("label").click();
  await page.waitForTimeout(250);
  assert.equal(await top("Dishes"), dishes, "it stays put at first");
  assert.equal(await li("Dishes").getAttribute("data-checked"), "true", "with its check showing");
  assert.equal((await names(page))[3], "Dishes", "though the note has it at the bottom already");
  await settle(page);
  assert.ok((await top("Dishes")) > (await top("Plants")), "then it's at the bottom");
  assert.equal(await page.locator(".li-fold-row").textContent(), "1 completed", "under a row that can fold it away");

  // Checking two in a row: both wait for the second, then move together.
  await li("Laundry").locator("label").click();
  await page.waitForTimeout(400);
  await li("Bins").locator("label").click();
  await page.waitForTimeout(500); // 900 ms after the first: it would have moved by now on its own
  assert.ok(await moving(page));
  assert.equal(await top("Laundry"), dishes, "the first waits for the second");
  await settle(page);
  // The latest checked goes first among the checked ones, just under the unchecked.
  assert.deepEqual(await names(page), ["Plants", "Bins", "Laundry", "Dishes"]);

  assert.deepEqual(errors, []);
  await context.close();
});

test("pick up with the keyboard, fold completed items, ⌘-click a checkbox", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    const item = (t, c = false) => `<li data-type="taskItem" data-checked="${c}"><p>${t}</p></li>`;
    await createNote(null, `<h1>Trip</h1><ul data-type="taskList">${item("Tickets")}${item("Hotel")}${item("Car")}${item("Visa", true)}${item("Plug", true)}</ul>`);
  });
  await row(page, "Trip").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  await editor.locator("li p", { hasText: "Tickets" }).click();

  // Move Item with Arrow Keys: Space picks up (the command does), ↓↓ moves the drop line, Space drops.
  await palette(page, "Move Item with Arrow");
  await page.waitForFunction(() => document.activeElement?.classList.contains("li-handle"));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown"); // can't pass the checked items
  assert.deepEqual(await names(page), ["Tickets", "Hotel", "Car", "Visa", "Plug"], "nothing moves until it's dropped");
  await page.keyboard.press("Space");
  assert.deepEqual(await names(page), ["Hotel", "Car", "Tickets", "Visa", "Plug"]);
  await page.waitForFunction(() => /Dropped "Tickets", now item 3 of 5/.test(document.querySelector(".editor-pane [role=status]")?.textContent ?? ""));
  // Escape puts a picked-up item back.
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Escape");
  assert.deepEqual(await names(page), ["Hotel", "Car", "Tickets", "Visa", "Plug"]);

  // The "2 completed" row folds the checked items away, and Hide Completed Items does too.
  await page.locator(".li-fold-row button").click();
  assert.equal(await editor.locator("li.li-folded").count(), 2);
  assert.ok(!(await editor.locator("li", { hasText: "Visa" }).isVisible()), "folded items are hidden");
  assert.equal(await page.locator(".li-fold-row").textContent(), "✓ 2 completed");
  await page.locator(".li-fold-row button").click();
  assert.equal(await editor.locator("li.li-folded").count(), 0);

  // ⌘-click (Ctrl-click) on a checkbox checks the whole list; again unchecks it.
  await editor.locator("ul > li", { hasText: "Hotel" }).locator("label").click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] });
  assert.ok((await listItems(page)).every((i) => i.checked));
  await editor.locator("ul > li", { hasText: "Hotel" }).locator("label").click({ modifiers: [process.platform === "darwin" ? "Meta" : "Control"] });
  assert.ok((await listItems(page)).every((i) => !i.checked));

  // Turn Into with two items selected splits the list.
  await editor.locator("li p", { hasText: "Car" }).click();
  await page.keyboard.press("Shift+ArrowDown");
  await palette(page, "Turn into Bulleted");
  assert.equal(await editor.locator(":scope > ul").count(), 3);

  assert.deepEqual(errors, []);
  await context.close();
});

test("drag a grip: a lifted copy, a gap that opens, Escape, several lines at once, the selection menu", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    const item = (t) => `<li data-type="taskItem" data-checked="false"><p>${t}</p></li>`;
    await createNote(null, `<h1>Drag</h1><p>One</p><p>Two</p><p>Three</p><ul data-type="taskList">${["Apples", "Bread", "Cheese", "Dates"].map(item).join("")}</ul>`);
    const long = Array.from({ length: 40 }, (_, i) => `<p>Line ${i + 1}</p>`).join("");
    await createNote(null, `<h1>Long</h1>${long}`);
  });
  await row(page, "Drag").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  const blocks = () => editor.evaluate((el) => [...el.children].map((c) => c.firstElementChild?.tagName === "LI" ? "list" : c.textContent));
  const ghostGone = () => page.locator(".block-ghost-host").waitFor({ state: "detached" });
  /** Hovers a line, takes its grip, and drags it to `y` (without letting go). */
  const pickUp = async (line, y) => {
    await line.hover();
    await page.waitForFunction(() => document.querySelector(".editor-pane .li-handle")?.classList.contains("visible"));
    const grip = await page.locator(".editor-pane .li-handle").boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, y, { steps: 10 });
  };
  const top = async (line) => (await line.boundingBox()).y;

  // A block: it's hidden in place while a copy follows the pointer, and the lines it passes slide aside.
  await editor.locator("p", { hasText: "One" }).click();
  await pickUp(editor.locator("p", { hasText: "Three" }), (await top(editor.locator("p", { hasText: "One" }))) + 2);
  assert.equal(await page.locator(".block-ghost p").textContent(), "Three");
  assert.equal(await editor.locator(".li-lifted").textContent(), "Three");
  assert.deepEqual(await editor.locator(".li-shifted").allTextContents(), ["One", "Two"]);
  await page.mouse.up();
  await ghostGone();
  assert.deepEqual(await blocks(), ["Drag", "Three", "One", "Two", "list", ""]);
  assert.equal(await editor.locator(".li-lifted, .li-shifted").count(), 0);

  // Escape puts it back.
  const dates = editor.locator("li", { hasText: "Dates" });
  await pickUp(editor.locator("li p", { hasText: "Bread" }), (await dates.boundingBox()).y + 30);
  assert.equal(await page.locator(".block-ghost li p").textContent(), "Bread");
  await page.keyboard.press("Escape");
  await ghostGone();
  await page.mouse.up();
  assert.deepEqual(await names(page), ["Apples", "Bread", "Cheese", "Dates"]);
  assert.equal(await page.locator(".item-menu").count(), 0, "letting go after Escape doesn't open the menu");

  // Two items selected: the grip of either moves both.
  await editor.locator("li p", { hasText: "Apples" }).click();
  await page.keyboard.press("Shift+ArrowDown");
  const box = await dates.boundingBox();
  await pickUp(editor.locator("li p", { hasText: "Bread" }), box.y + box.height - 2);
  assert.deepEqual(await page.locator(".block-ghost li p").allTextContents(), ["Apples", "Bread"]);
  await page.mouse.up();
  await ghostGone();
  assert.deepEqual(await names(page), ["Cheese", "Dates", "Apples", "Bread"]);

  // Their grip's menu acts on both: a flag, and a highlight.
  await editor.locator("li p", { hasText: "Apples" }).hover();
  await page.locator(".editor-pane .li-handle").click();
  await page.waitForSelector('[aria-label="Options for 2 items"]');
  assert.equal(await page.locator(".item-menu .menu-caption").textContent(), "2 items selected");
  await page.locator('[aria-label="Red flag on 2 items"]').click();
  assert.deepEqual((await listItems(page)).filter((i) => i.flag === "red").map((i) => i.text).sort(), ["Apples", "Bread"]);
  await editor.locator("li p", { hasText: "Bread" }).hover();
  await page.locator(".editor-pane .li-handle").click();
  await page.locator(".item-menu button", { hasText: "Highlight All" }).click();
  assert.deepEqual(await editor.locator("li mark").allTextContents(), ["Apples", "Bread"]);

  // Something taller than half the note zooms it out while it's dragged, and back in after.
  await row(page, "Long").click();
  await editor.locator("p", { hasText: "Line 1" }).first().click();
  await page.keyboard.press(`${mod}+a`);
  const first = editor.locator("p", { hasText: "Line 2" }).first();
  await pickUp(first, (await top(first)) + 40);
  await page.waitForFunction(() => /scale\(0\./.test(document.querySelector(".editor-pane .note-editor")?.style.transform ?? ""));
  await page.keyboard.press("Escape");
  await ghostGone();
  await page.mouse.up();
  await page.waitForFunction(() => !document.querySelector(".editor-pane .note-editor")?.style.transform);

  assert.deepEqual(errors, []);
  await context.close();
});

test("nesting: Tab and Shift-Tab, bullets under checkboxes, and the item menu", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, `<h1>Nest</h1><ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Milk</p></li></ul><ul><li><p>skim</p></li></ul><p>eggs</p>`);
  });
  await row(page, "Nest").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  /** The note's lists as an outline: each item is "[ ] text" or "- text", followed by its sub-lists. */
  const outline = () =>
    editor.evaluate((root) => {
      const list = (ul) =>
        [...ul.children]
          .filter((li) => li.tagName === "LI")
          .map((li) => {
            const task = ul.dataset.type === "taskList";
            const body = task ? li.querySelector(":scope > div") : li;
            const label = (task ? "[ ] " : "- ") + (body.querySelector(":scope > p")?.textContent ?? "");
            const subs = [...body.children].filter((c) => c.tagName === "UL" || c.tagName === "OL").map(list);
            return subs.length ? [label, ...subs] : label;
          });
      return [...root.children].filter((c) => c.tagName === "UL" || c.tagName === "OL").map(list);
    });
  const inNote = () => page.evaluate(() => !!document.activeElement?.closest(".editor-pane .ProseMirror"));
  const itemMenu = async (text, choice) => {
    await editor.locator("li p", { hasText: text }).hover();
    await page.waitForFunction(() => document.querySelector(".editor-pane .li-handle")?.classList.contains("visible"));
    await page.locator(".editor-pane .li-handle").click();
    await page.locator(".item-menu button", { hasText: choice }).click();
  };

  // A bullet typed under a checkbox is a list of its own: Tab puts it under the checkbox, still a bullet,
  // and Shift-Tab brings it back out beside it, as a checkbox.
  await editor.locator("li p", { hasText: "skim" }).click();
  await page.keyboard.press("Tab");
  assert.deepEqual(await outline(), [[["[ ] Milk", ["- skim"]]]]);
  assert.ok(await inNote(), "Tab stays in the note");
  await page.keyboard.press("Shift+Tab");
  assert.deepEqual(await outline(), [["[ ] Milk", "[ ] skim"]]);
  // "- " at the start of a checkbox makes that one item a bullet.
  await page.keyboard.press("Home");
  await page.keyboard.type("- ");
  assert.deepEqual(await outline(), [["[ ] Milk"], ["- skim"]]);
  // Tab on a plain line right below a list makes it a sub-item of the list's last item.
  await editor.locator("p", { hasText: "eggs" }).click();
  await page.keyboard.press("Tab");
  assert.deepEqual(await outline(), [["[ ] Milk"], [["- skim", ["- eggs"]]]]);
  // With nothing to nest under, Tab does nothing, and still doesn't leave the note.
  await editor.locator("h1").click();
  await page.keyboard.press("Tab");
  assert.ok(await inNote());

  // The item menu: one item into a checkbox (its sub-items stay as they are), then under the item above.
  await itemMenu("skim", "Turn into Checkbox");
  assert.deepEqual(await outline(), [["[ ] Milk"], [["[ ] skim", ["- eggs"]]]]);
  await itemMenu("skim", "Nest Under Item Above");
  assert.deepEqual(await outline(), [[["[ ] Milk", [["[ ] skim", ["- eggs"]]]]]]);

  assert.deepEqual(errors, []);
  await context.close();
});

test("a new item, or a sub-item, doesn't take the flag or highlight of the one above", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(
      null,
      `<h1>Plan</h1><ul data-type="taskList"><li data-type="taskItem" data-checked="false" data-priority="red"><p><mark>Signups</mark></p></li></ul><p>Notes</p>`,
    );
  });
  await row(page, "Plan").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  await editor.locator("li p", { hasText: "Signups" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");

  // Return, then Tab: a sub-item under the red, highlighted item, with neither.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await page.keyboard.type("Company setup");
  // Return again: a sibling sub-item, also plain.
  await page.keyboard.press("Enter");
  await page.keyboard.type("CSV import");
  const items = await editor.evaluate((root) =>
    [...root.querySelectorAll("li")].map((li) => ({
      text: li.querySelector("p").textContent,
      flag: li.dataset.priority ?? null,
      marked: !!li.querySelector(":scope > div > p mark, :scope > p mark"),
    })),
  );
  assert.deepEqual(items, [
    { text: "Signups", flag: "red", marked: true },
    { text: "Company setup", flag: null, marked: false },
    { text: "CSV import", flag: null, marked: false },
  ]);

  // Return at the start of a flagged item makes a new, plain item above it; the flagged one keeps its
  // flag (and, as this note doesn't keep flagged items on top, stays below the new line).
  await editor.locator("li p", { hasText: "Signups" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowLeft" : "Home");
  await page.keyboard.press("Enter");
  const top = await editor.evaluate((root) =>
    [...root.querySelector("ul").children].map((li) => [li.querySelector("p").textContent, li.dataset.priority ?? null]),
  );
  assert.deepEqual(top, [["", null], ["Signups", "red"]]);

  assert.deepEqual(errors, []);
  await context.close();
});

test("Return in a flagged item makes the next one with the same flag, unless that setting is off", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, `<h1>Plan</h1><ul><li data-priority="yellow"><p><mark>Call the printer</mark></p></li></ul><p>Notes</p>`);
  });
  await row(page, "Plan").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  const end = process.platform === "darwin" ? "Meta+ArrowRight" : "End";
  const items = () =>
    editor.evaluate((root) =>
      [...root.querySelectorAll("li")].map((li) => [li.querySelector("p").textContent, li.dataset.priority ?? null, !!li.querySelector("p mark")]),
    );

  await editor.locator("li p", { hasText: "Call the printer" }).click();
  await page.keyboard.press(end);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Order banners");
  assert.deepEqual(await items(), [
    ["Call the printer", "yellow", true],
    ["Order banners", "yellow", false],
  ], "the flag carries over; the highlight doesn't");

  await page.evaluate(async () => (await import("/src/settings.ts")).settings.set({ carryFlags: false }));
  await page.keyboard.press("Enter");
  await page.keyboard.type("Book the booth");
  assert.deepEqual((await items())[2], ["Book the booth", null, false], "with the setting off, a new item starts plain");

  assert.deepEqual(errors, []);
  await context.close();
});

test("with flagged items on top, Return in a flagged item makes the next item with the same flag", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(
      null,
      `<h1>Errands</h1><ul data-type="taskList"><li data-type="taskItem" data-checked="false" data-priority="red"><p>Bank</p></li><li data-type="taskItem" data-checked="false"><p>Laundry</p></li><li data-type="taskItem" data-checked="false"><p>Gym</p></li></ul>`,
      { lists: { flagsFirst: true } },
    );
  });
  await row(page, "Errands").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  const top = () =>
    editor.evaluate((root) =>
      [...root.querySelector("ul").children].map((li) => [li.querySelector("p").textContent, li.dataset.priority ?? null]),
    );

  // Return at the end of the red item, then type: the new item is red too, and stays right under it.
  await editor.locator("li p", { hasText: "Bank" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Post office");
  await page.keyboard.press("ArrowDown"); // leaving the item lets the list sort
  assert.deepEqual(await top(), [["Bank", "red"], ["Post office", "red"], ["Laundry", null], ["Gym", null]]);

  // An unflagged item still makes a plain one.
  await editor.locator("li p", { hasText: "Gym" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Pharmacy");
  assert.deepEqual((await top())[4], ["Pharmacy", null]);

  assert.deepEqual(errors, []);
  await context.close();
});

test("a list kept sorted waits for the line being typed: Return or a click sorts it", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    const item = (t, flag) => `<li data-type="taskItem" data-checked="false"${flag ? ` data-priority="${flag}"` : ""}><p>${t}</p></li>`;
    await createNote(
      null,
      `<h1>Pantry</h1><ul data-type="taskList" data-sort-auto="" data-sort="alpha">${item("Beans", "red")}${item("Apples")}${item("Cherries")}</ul><p>After</p>`,
      { lists: { flagsFirst: true } },
    );
  });
  await row(page, "Pantry").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  const names = () => editor.evaluate((root) => [...root.querySelector("ul").children].map((li) => li.querySelector("p").textContent));
  assert.deepEqual(await names(), ["Beans", "Apples", "Cherries"]);

  // A new line after Apples: "Zucchini" stays where it's typed, though it sorts last.
  await editor.locator("li p", { hasText: "Apples" }).click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Zucchini");
  assert.deepEqual(await names(), ["Beans", "Apples", "Zucchini", "Cherries"]);

  // Return: Zucchini goes to its place; the new, empty line stays where the cursor is.
  await page.keyboard.press("Enter");
  assert.deepEqual(await names(), ["Beans", "Apples", "", "Cherries", "Zucchini"]);
  await page.keyboard.type("Almonds");
  assert.deepEqual(await names(), ["Beans", "Apples", "Almonds", "Cherries", "Zucchini"]);

  // A click outside the list: Almonds sorts too. (A flag still moves its item at once: the red one stayed on top.)
  await editor.locator("p", { hasText: "After" }).click();
  assert.deepEqual(await names(), ["Beans", "Almonds", "Apples", "Cherries", "Zucchini"]);

  // Return in a red item, with another red one below: the new line takes the flag and stays right under
  // it while it's typed, though an empty line sorts last; it sorts once the cursor leaves it.
  await editor.locator("li p", { hasText: "Almonds" }).click();
  await page.keyboard.press(`${mod}+Alt+1`);
  assert.deepEqual(await names(), ["Almonds", "Beans", "Apples", "Cherries", "Zucchini"]);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowRight" : "End");
  await page.keyboard.press("Enter");
  assert.deepEqual(await names(), ["Almonds", "", "Beans", "Apples", "Cherries", "Zucchini"]);
  await page.keyboard.type("Rice");
  assert.deepEqual(await names(), ["Almonds", "Rice", "Beans", "Apples", "Cherries", "Zucchini"]);
  assert.equal(await editor.locator("li", { hasText: "Rice" }).getAttribute("data-priority"), "red");
  await editor.locator("p", { hasText: "After" }).click();
  assert.deepEqual(await names(), ["Almonds", "Beans", "Rice", "Apples", "Cherries", "Zucchini"]);

  assert.deepEqual(errors, []);
  await context.close();
});

test("on a phone: swipe to indent and outdent, long-press a checkbox to drag", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    const item = (t) => `<li data-type="taskItem" data-checked="false"><p>${t}</p></li>`;
    await createNote(null, `<h1>Errands</h1><ul data-type="taskList">${["Post office", "Bank", "Pharmacy", "Hardware"].map(item).join("")}</ul>`);
  });
  await row(page, "Errands").click();
  await settled(page);
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  const box = async (t) => page.locator(".editor-pane .ProseMirror li p").filter({ hasText: new RegExp(`^${t}$`) }).boundingBox();
  const depth = (t) => page.locator(".editor-pane .ProseMirror li", { hasText: t }).last().evaluate((li) => { let d = 0; for (let n = li.parentElement; n && !n.classList.contains("ProseMirror"); n = n.parentElement) if (n.tagName === "LI") d++; return d; });
  async function swipe(t, dx) {
    const b = await box(t);
    const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
    await touch("touchStart", x, y);
    for (let i = 1; i <= 6; i++) {
      await touch("touchMove", x + (dx * i) / 6, y);
      await page.waitForTimeout(16);
    }
    await touch("touchEnd");
    await page.waitForTimeout(100);
  }

  // A swipe right puts Bank under Post office; a swipe left brings it back.
  await swipe("Bank", 90);
  assert.equal(await depth("Bank"), 1, "swiped right: indented");
  await swipe("Bank", -90);
  assert.equal(await depth("Bank"), 0, "swiped left: outdented");
  // A short swipe, or a swipe left at the top level, springs back and changes nothing.
  await swipe("Bank", 30);
  await swipe("Bank", -90);
  assert.equal(await depth("Bank"), 0);
  assert.equal(await page.locator(".editor-pane .ProseMirror > ul > li").count(), 4);

  // Press and hold Hardware's checkbox, then drag it to the top.
  const label = await page.locator(".editor-pane .ProseMirror ul > li", { hasText: "Hardware" }).locator("label").boundingBox();
  const top = await box("Post office");
  const [x, y] = [label.x + label.width / 2, label.y + label.height / 2];
  await touch("touchStart", x, y);
  await page.waitForTimeout(600);
  assert.equal(await page.locator(".editor-pane li.li-lifted p").textContent(), "Hardware", "the hold picks the item up");
  assert.equal(await page.locator(".block-ghost li p").textContent(), "Hardware", "and lifts a copy off the page");
  for (let i = 1; i <= 8; i++) {
    await touch("touchMove", x, y + ((top.y + 2 - y) * i) / 8);
    await page.waitForTimeout(16);
  }
  await touch("touchEnd");
  // The copy glides into place, then the move is made.
  await page.locator(".block-ghost-host").waitFor({ state: "detached" });
  assert.deepEqual(await names(page), ["Hardware", "Post office", "Bank", "Pharmacy"]);
  assert.equal(await page.locator('.editor-pane li[data-checked="true"]').count(), 0, "holding a checkbox doesn't tick it");

  assert.deepEqual(errors, []);
  await context.close();
});

test("every format survives a round trip through Markdown, as the MCP tools send it", async () => {
  const { context, page, errors } = await openApp();
  await row(page, "Ideas").click();
  const result = await page.evaluate(() => {
    const q = window.__quill;
    const e = q.currentContext().editor;
    const flag = 'data-priority="red"';
    e.commands.setContent(
      [
        "<h1>Trip</h1>",
        '<p>Pack <strong>light</strong>, <em>really</em> <s>heavy</s> <code>x*y</code> <u>under</u> <mark>bright</mark> and <a href="https://example.com/a_b">a <strong>link</strong></a>.</p>',
        "<p></p><p>Line one<br>line two</p>",
        "<p>1. not a list, # not a heading, 5 * 3 = 15, snake_case, C:\\path, [x](y), ==no==</p>",
        "<h2>Days</h2><h3>Day one</h3>",
        "<blockquote><p>Said &amp; done</p><ul><li><p>in quote</p></li></ul></blockquote>",
        '<pre><code class="language-js">const a = `b`;\nif (a) { x(); }</code></pre><hr>',
        "<table><tbody><tr><th><p>Item</p></th><th><p>Cost | each</p></th></tr><tr><td><p><strong>Rent</strong></p></td><td><p>1,450</p><p>monthly</p></td></tr><tr><td><p></p></td><td><p>`x`</p></td></tr></tbody></table>",
        `<ol start="3"><li><p>Three</p><p>second para</p></li><li><p>Four</p><ul><li ${flag}><p>sub</p></li></ul></li></ol>`,
        `<ul data-type="taskList"><li data-type="taskItem" data-checked="false"><p>Passport</p><ul data-type="taskList"><li data-type="taskItem" data-checked="true" ${flag}><p>Charger</p></li></ul></li></ul>`,
        "<ul><li><p>[ ] not a box</p></li><li><p>🔴 not a flag</p></li></ul>",
        '<p>See <a href="http://localhost/#/note/abc-123">Other note</a> — done…</p>',
      ].join(""),
      { emitUpdate: false },
    );
    const before = JSON.stringify(e.getJSON());
    const md = q.htmlToMarkdown(e.getHTML());
    e.commands.setContent(q.markdownToHtml(md), { emitUpdate: false });
    return { before, after: JSON.stringify(e.getJSON()), md, again: q.htmlToMarkdown(e.getHTML()) };
  });
  assert.equal(result.after, result.before, "the note reads back the same");
  assert.equal(result.again, result.md, "and its Markdown doesn't change");
  for (const bit of ["**light**", "*really*", "~~heavy~~", "`x*y`", "<u>under</u>", "==bright==", "[a **link**](https://example.com/a_b)", "> Said & done", "```js", "---", "3. Three", "- [ ] Passport", "  - [x] 🔴 Charger", "snake_case", "| Item | Cost \\| each |", "| **Rent** | 1,450<br>monthly |"])
    assert.ok(result.md.includes(bit), `Markdown has ${bit}`);
  assert.deepEqual(errors, []);
  await context.close();
});

test("on a phone: a note slides in, and a swipe from the left edge takes it away", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const view = () => page.$eval(".app", (a) => a.dataset.view);
  const { drag } = await finger(context, page);

  // Opening a note slides it in over the list, which shifts left under a shade.
  await row(page, "Ideas").click();
  const during = await page.evaluate(() => ({
    top: document.querySelector('.editor-pane[data-stack="top"]') !== null,
    under: document.querySelector('.list-pane[data-stack="under"] .stack-shade') !== null,
  }));
  assert.deepEqual(during, { top: true, under: true }, "the note slides in over the list");
  await settled(page);
  assert.equal(await view(), "note");

  // A short pull from the edge springs back.
  await drag([4, 420], [70, 422]);
  await settled(page);
  assert.equal(await view(), "note", "a short swipe changes nothing");
  // Far enough, and it goes back to the list.
  await drag([4, 420], [300, 425]);
  await settled(page);
  assert.equal(await view(), "list", "swiped back to the list");
  assert.equal(await page.locator(".editor-pane:not(.empty)").count(), 0, "the note closed");
  // And again, to the folders.
  await drag([4, 420], [300, 425]);
  await settled(page);
  assert.equal(await view(), "folders", "swiped back to the folders");
  // A swipe that starts away from the edge isn't a back swipe.
  await page.locator('[data-scope="notes"]').click();
  await settled(page);
  await drag([120, 420], [380, 425]);
  await settled(page);
  assert.equal(await view(), "list", "only from the edge");

  assert.deepEqual(errors, []);
  await context.close();
});

test("on a phone: a note's toolbar is Back and ☰, whose menu has its folder and reminder too", async () => {
  // The narrowest iPhone there is.
  const { context, page, errors } = await openApp({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });
  await row(page, "Pancakes").click();
  await settled(page);

  // Nothing runs off the screen's edge.
  const bar = await page.$eval(".editor-pane .toolbar", (t) => ({
    fits: t.scrollWidth <= t.clientWidth,
    buttons: [...t.querySelectorAll("button")].filter((b) => b.checkVisibility()).map((b) => b.getAttribute("aria-label")),
  }));
  assert.ok(bar.fits, "the toolbar fits the screen");
  assert.equal(bar.buttons.length, 2, `only Back and the menu: ${bar.buttons}`);
  assert.match(bar.buttons[0], /^Back to /);
  assert.equal(bar.buttons[1], "Note options");

  // Its menu says which folder the note is in, and has what the toolbar has on a wider screen.
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  assert.match(await page.getByRole("menuitem", { name: /^Folder/ }).textContent(), /Recipes/);
  for (const name of ["Pin Note", "Move Note to Trash"]) await page.getByRole("menuitem", { name }).waitFor();

  // Add Reminder… opens the reminder's menu once this one has gone; then the row says when it's due.
  await page.getByRole("menuitem", { name: "Add Reminder…" }).click();
  await page.locator('.menu[aria-label="Reminder"] [role="menuitem"]').first().click();
  await page.waitForFunction(() => document.querySelector(".reminder-chip")?.textContent?.includes("Remind me"));
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  assert.ok((await page.getByRole("menuitem", { name: /^Reminder/ }).locator(".menu-meta").textContent()).length > 0, "when it's due");
  await closeMenus(page);

  assert.deepEqual(errors, []);
  await context.close();
});

test("on a phone: swipe a note to pin, move or delete it", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const { drag, touch } = await finger(context, page);
  const middle = async (title) => {
    const b = await row(page, title).boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  const note = (title) =>
    page.evaluate(async (title) => {
      const { db } = await import("/src/db.ts");
      const n = (await db.notes.toArray()).find((n) => n.body.includes(`<h1>${title}</h1>`));
      return { pinned: n.pinned, folderId: n.folderId, trashed: n.trashedAt !== null };
    }, title);

  // All the way right pins it.
  let [x, y] = await middle("Ideas");
  await drag([x - 120, y], [x + 160, y]);
  await page.waitForFunction(() => document.querySelector('.shelf [data-title="Ideas"]'));
  assert.equal((await note("Ideas")).pinned, true, "pinned");
  assert.equal(await page.$eval(".app", (a) => a.dataset.view), "list", "and the note didn't open");

  // Part way left shows Move and Delete, and stays open; Move asks which folder, in a sheet.
  [x, y] = await middle("Packing");
  await drag([x + 100, y], [x - 30, y]);
  await page.waitForSelector(".row-actions.trail .row-act.move");
  await page.waitForTimeout(400);
  await page.locator(".row-act.move").tap();
  await page.waitForSelector('.sheet[aria-label="Move to Folder"]');
  await page.locator(".sheet .choice-row", { hasText: "Recipes" }).tap();
  await page.waitForFunction(() => !document.querySelector(".sheet"));
  const recipes = await page.evaluate(async () => (await (await import("/src/db.ts")).db.folders.toArray()).find((f) => f.name === "Recipes").id);
  assert.equal((await note("Packing")).folderId, recipes, "moved to Recipes");

  // A tap elsewhere closes an open row without opening anything.
  [x, y] = await middle("Pancakes");
  await drag([x + 100, y], [x - 30, y]);
  await page.waitForSelector(".row-actions.trail");
  await page.waitForTimeout(400);
  const [bx, by] = await middle("Packing");
  await touch("touchStart", bx, by);
  await touch("touchEnd");
  await page.waitForFunction(() => !document.querySelector(".row-actions"));
  assert.equal(await page.$eval(".app", (a) => a.dataset.view), "list", "the tap only closed the row");

  // A swipe isn't a press: no row is left marked for a menu.
  assert.equal(await page.locator(".pressed").count(), 0, "no row marked by a swipe");

  // A long press opens the note's menu without opening the note; its Move to… asks in a sheet.
  [x, y] = await middle("Bread");
  await touch("touchStart", x, y);
  await page.waitForSelector('[role="menu"]');
  await touch("touchEnd");
  assert.equal(await page.locator('.pressed[data-title="Bread"]').count(), 1, "the pressed row lifts");
  assert.equal(await page.$eval(".app", (a) => a.dataset.view), "list", "the note stays closed");
  await page.locator('[role="menu"] [data-command="note.moveTo"]').tap();
  await page.waitForSelector('.sheet[aria-label="Move to Folder"]');
  assert.equal(await page.locator(".sheet .sheet-sub").textContent(), "“Bread”", "for the pressed note");
  await page.locator(".sheet .choice-row", { hasText: "Unfiled" }).tap();
  await page.waitForFunction(() => !document.querySelector(".sheet"));
  assert.equal((await note("Bread")).folderId, null, "moved out of Recipes");
  assert.equal(await page.locator(".pressed").count(), 0, "and the row settles");

  // All the way left deletes it.
  [x, y] = await middle("Pancakes");
  await drag([x + 120, y], [x - 200, y]);
  await page.waitForFunction(() => !document.querySelector('[data-title="Pancakes"]'));
  assert.equal((await note("Pancakes")).trashed, true, "in the Trash");
  await page.waitForSelector(".toast");

  assert.deepEqual(errors, []);
  await context.close();
});

test("on a phone: pull the list down to sync", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  // A stand-in server, so there's an account to sync with.
  let pulls = 0;
  await page.route("**/api/**", (route) => {
    const req = route.request();
    if (/\/api(\/v2)?\/sync/.test(req.url()) && req.method() === "GET") {
      pulls++;
      return route.fulfill({ json: { folders: [], notes: [], cursor: 1 } });
    }
    if (/\/api(\/v2)?\/sync/.test(req.url())) return route.fulfill({ json: { rejected: { folders: [], notes: [] }, cursor: 1 } });
    return route.fulfill({ json: {} });
  });
  await page.evaluate(async () => (await import("/src/settings.ts")).settings.set({ token: "test", localOnly: false }));
  await page.waitForFunction(() => document.querySelector(".pull-sync")?.dataset.state === "idle");
  await page.waitForTimeout(500);
  const before = pulls;

  const { drag } = await finger(context, page);
  const b = await page.locator(".list-scroll").boundingBox();
  // A short pull does nothing.
  await drag([200, b.y + 40], [200, b.y + 90]);
  await page.waitForTimeout(300);
  assert.equal(pulls, before, "a short pull doesn't sync");
  // A long one syncs, with the icon spinning while it does.
  await drag([200, b.y + 40], [200, b.y + 260], 10);
  await page.waitForFunction(() => document.querySelector(".pull-sync")?.dataset.state === "syncing");
  await page.waitForFunction(() => document.querySelector(".pull-sync")?.dataset.state === "idle");
  assert.ok(pulls > before, "pulled from the server");

  assert.deepEqual(errors, []);
  await context.close();
});

test("a note's reminder: a preset, a time of your own, and removing it", async () => {
  const { page, errors } = await openApp();
  const remindAt = () =>
    page.evaluate(async () => {
      const { db } = await import("/src/db.ts");
      return (await db.notes.toArray()).find((n) => n.body.includes("Ideas"))?.remindAt ?? null;
    });
  await row(page, "Ideas").click();
  const bell = page.locator('.editor-pane .toolbar button[aria-label="Add reminder"]');

  // A preset, picked from the keyboard: the menu's arrow keys work.
  await bell.click();
  await page.waitForFunction(() => document.activeElement?.matches('.menu[aria-label="Reminder"]'));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".reminder-chip")?.textContent?.includes("Remind me"));
  assert.ok((await remindAt()) > Date.now(), "set in the future");

  // A time of your own: its field comes in focused, typing in it doesn't move around the menu, and Set
  // closes the menu.
  await page.locator(".reminder-chip").click();
  await page.getByRole("menuitem", { name: "Pick a Date & Time…" }).click();
  const field = page.locator('.menu input[type="datetime-local"]');
  await field.waitFor();
  assert.ok(await field.evaluate((el) => el === document.activeElement), "the field is focused");
  const at = new Date(Date.now() + 3 * 86400_000);
  at.setHours(14, 30, 0, 0);
  await field.fill(new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16));
  await page.locator('.menu .reminder-custom button[type="submit"]').click();
  await page.waitForSelector('.menu[aria-label="Reminder"]', { state: "detached" });
  await page.waitForFunction(async (t) => {
    const { db } = await import("/src/db.ts");
    return (await db.notes.toArray()).some((n) => n.remindAt === t);
  }, at.getTime());

  // Remove it: the chip goes, and the bell says "Add reminder" again.
  await page.locator('.editor-pane .toolbar button[aria-haspopup="menu"].active').first().click();
  await page.getByRole("menuitem", { name: "Remove Reminder" }).click();
  await page.waitForSelector(".reminder-chip", { state: "detached" });
  assert.equal(await remindAt(), null);
  await bell.waitFor();

  assert.deepEqual(errors, []);
  await page.context().close();
});

test("folders: drag notes into them, put them in order, give them icons; views and panes", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createFolder } = await import("/src/actions.ts");
    await createFolder("Travel");
  });
  const folderNames = () => page.$$eval("[data-folder] .folder-name", (els) => els.map((e) => e.textContent));
  const folder = (name) => page.locator("[data-folder]").filter({ hasText: name });
  await folder("Travel").waitFor();
  assert.deepEqual(await folderNames(), ["Recipes", "Travel"], "never ordered: by name");

  // Drag a note onto a folder: it moves there.
  await row(page, "Ideas").dragTo(folder("Travel"));
  await folder("Travel").click();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"]').length === 1);
  assert.equal(await row(page, "Ideas").count(), 1, "Ideas is in Travel");

  // Drag a folder onto the top half of another: it goes before it.
  await folder("Travel").dragTo(folder("Recipes"), { targetPosition: { x: 30, y: 4 } });
  await page.waitForFunction(() => document.querySelector("[data-folder] .folder-name")?.textContent === "Travel");
  // ⌥⌘↓ in the sidebar moves the folder you're on down again (in a note, it moves a list item).
  await folder("Travel").click();
  await page.keyboard.press(`${mod}+Alt+ArrowDown`);
  await page.waitForFunction(() => document.querySelector("[data-folder] .folder-name")?.textContent === "Recipes");

  // An icon for a folder, from its right-click menu.
  await openMenu(page, folder("Recipes"), { button: "right" });
  await page.getByRole("menuitemradio", { name: "Fork and Knife" }).click();
  await closeMenus(page);
  await folder("Recipes").locator(".folder-symbol").waitFor();

  // Today (everything here was written today) and Open To-dos (Packing has two left).
  await page.locator('[data-scope="today"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"]').length === 4);
  await page.locator('[data-scope="todo"]').click();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"]').length === 1);
  assert.equal(await row(page, "Packing").count(), 1);

  // Compact rows, and folding the pinned notes away.
  await page.locator('[data-scope="all"]').click();
  await openMenu(page, page.getByRole("button", { name: "View options" }));
  await page.getByRole("menuitemcheckbox", { name: "Compact Rows" }).click();
  await page.waitForSelector(".note-list.compact");
  await row(page, "Pancakes").click({ button: "right" });
  await page.waitForSelector('[role="menu"]');
  await page.getByRole("menuitem", { name: "Pin", exact: false }).first().click();
  const toggle = page.locator(".group-toggle");
  await toggle.waitFor();
  await toggle.click();
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await page.waitForFunction(() => !document.querySelector('[role="option"][data-title="Pancakes"]'));

  // Panes: drag or arrow keys widen the sidebar, and it stays that wide.
  const width = () => page.$eval(".sidebar", (s) => Math.round(s.getBoundingClientRect().width));
  const before = await width();
  await page.getByRole("separator", { name: "Resize the sidebar" }).focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  assert.equal(await width(), before + 32);

  await page.reload();
  await page.waitForFunction(() => window.__quill && document.querySelector("[data-folder]"));
  assert.equal(await width(), before + 32, "the width is kept");
  assert.deepEqual(await folderNames(), ["Recipes", "Travel"], "the order is kept");
  await folder("Recipes").locator(".folder-symbol").waitFor();
  await page.waitForSelector(".note-list.compact");

  assert.deepEqual(errors, []);
  await context.close();
});

test("search: operators with suggestions, highlights, the match in the note, recent searches", async () => {
  const { context, page, errors } = await openApp();
  const field = page.getByRole("combobox", { name: "Search or start a note" });
  const titles = () => page.$$eval('[role="option"][data-title]', (rows) => rows.map((r) => r.dataset.title));

  // "in:r" offers the folder; Tab puts it in, as a token.
  await field.click();
  await page.keyboard.type("in:r");
  await page.getByRole("listbox", { name: "Suggestions" }).waitFor();
  await page.keyboard.press("Tab");
  assert.equal(await field.inputValue(), "in:Recipes ");
  assert.equal(await page.locator(".search-mirror .tok").textContent(), "in:Recipes");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 2);

  // A word narrows it further, and shows where it matched.
  await page.keyboard.type("milk");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 1);
  assert.deepEqual(await titles(), ["Pancakes"]);
  assert.equal(await row(page, "Pancakes").locator("mark.hit").first().textContent(), "milk");

  // A folder that doesn't exist is marked (once you've typed past it), and doesn't hide anything.
  await field.fill("in:nowhere");
  assert.equal(await page.locator(".search-mirror .tok.bad").count(), 0, "not while it's being typed");
  await page.keyboard.type(" pancakes");
  await page.locator(".search-mirror .tok.bad").waitFor();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 1);

  // Opening a result shows the match in the note, without taking the focus from the list.
  await field.fill("passport");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 1);
  await row(page, "Packing").click();
  const findInput = page.getByRole("search", { name: "Find in note" }).locator("input").first();
  await findInput.waitFor();
  assert.equal(await findInput.inputValue(), "passport");
  assert.match(await page.locator(".find-bar").textContent(), /1 of 1/);
  assert.equal(await page.evaluate(() => !!document.activeElement?.closest(".find-bar")), false, "the focus stays out of the find bar");

  // Clearing the search closes it again.
  await field.click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".find-bar"));

  // An empty field offers the searches that led somewhere.
  await field.blur();
  await field.click();
  const recents = page.getByRole("listbox", { name: "Recent searches" });
  await recents.waitFor();
  await recents.getByRole("option", { name: /passport/ }).click();
  assert.equal(await field.inputValue(), "passport");
  await field.fill("");
  await page.getByRole("button", { name: "Clear Recent Searches" }).click();
  await page.waitForFunction(() => !document.querySelector(".search-suggest"));

  // Searching a folder can widen to all notes.
  await page.locator("[data-folder]").first().click();
  await field.click();
  await page.keyboard.type("write");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 0);
  await page.getByRole("radio", { name: "All Notes" }).click();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 1);
  assert.deepEqual(await titles(), ["Ideas"]);

  assert.deepEqual(errors, []);
  await context.close();
});

test("note links: [[ and >> list notes, make new ones, and the other note says where it's linked from", async () => {
  const { page, errors } = await openApp();
  const ids = await page.evaluate(async () =>
    Object.fromEntries((await (await import("/src/db.ts")).db.notes.toArray()).map((n) => [/<h1>([^<]*)/.exec(n.body)?.[1], n.id])),
  );
  const menu = page.getByRole("listbox", { name: "Link to note" });
  await row(page, "Ideas").click();
  await page.locator(".tiptap p").first().click();
  await page.keyboard.press(process.platform === "darwin" ? "Meta+ArrowDown" : "Control+End");

  // "[[" lists notes; typing narrows them; Return links the title.
  await page.keyboard.type(" See [[pan");
  await menu.waitFor();
  assert.deepEqual(await menu.getByRole("option").allTextContents(), ["PancakesRecipes", "New Note “pan”"]);
  await page.keyboard.press("Enter");
  await menu.waitFor({ state: "detached" });
  assert.match(await page.locator(`.tiptap a[href$="#/note/${ids.Pancakes}"]`).textContent(), /^Pancakes$/);

  // A whole "[[Title]]" is linked as it's typed.
  await page.keyboard.type("and [[Bread]]");
  await page.locator(`.tiptap a[href$="#/note/${ids.Bread}"]`).waitFor();

  // ">>" works the same; a title with no note makes one, here (Ideas is Unfiled), and links it.
  await page.keyboard.type(" then >>Weekend plans");
  await menu.getByRole("option", { name: "New Note “Weekend plans”" }).waitFor();
  await page.keyboard.press("Enter");
  await row(page, "Weekend plans").waitFor();
  const made = await page.evaluate(async () => (await (await import("/src/db.ts")).db.notes.toArray()).find((n) => n.body.includes("Weekend plans</h1>")));
  assert.equal(made.folderId, null);
  await page.locator(`.tiptap a[href$="#/note/${made.id}"]`).waitFor();
  assert.equal(await page.locator(".tiptap").evaluate((e) => e.textContent.includes(">>") || e.textContent.includes("[[")), false);

  // The linked note shows where it's linked from, and that goes back.
  await row(page, "Pancakes").click();
  const from = page.getByRole("navigation", { name: "Linked from" });
  await from.waitFor();
  await from.getByRole("link", { name: "Ideas" }).click();
  await page.waitForFunction(() => document.querySelector(".tiptap h1")?.textContent === "Ideas");
  assert.equal(await page.getByRole("navigation", { name: "Linked from" }).count(), 0, "nothing links to Ideas");

  assert.deepEqual(errors, []);
  await page.context().close();
});

test("due dates: typed in words, a chip on the item, in Today and in search", async () => {
  const { page, errors } = await openApp();
  const day = (offset) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const passport = page.locator(".tiptap li", { hasText: "Passport" });
  const chip = passport.locator(".due-chip");
  const picker = page.getByRole("dialog", { name: "Due date" });
  await row(page, "Packing").click();
  await page.getByText("Passport", { exact: true }).click();

  // ⇧⌘D opens the picker with its field focused; words are read as a date, previewed, set with Return.
  await page.keyboard.press(`${mod}+Shift+d`);
  await picker.waitFor();
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Due date, in words");
  await page.keyboard.type("someday");
  assert.equal(await page.locator(".due-preview").textContent(), "Not a date ProperNotes knows");
  await page.keyboard.press("Enter");
  assert.equal(await picker.count(), 1, "Return does nothing until it's a date");
  await page.getByLabel("Due date, in words").fill("in 2 days");
  await page.keyboard.press("Enter");
  await picker.waitFor({ state: "detached" });
  assert.equal(await passport.getAttribute("data-due"), day(2));
  assert.equal(await chip.getAttribute("data-state"), "soon");
  await page.waitForFunction(() => document.activeElement?.classList.contains("ProseMirror")); // back to writing

  // The chip opens it again; a preset changes it.
  await chip.click();
  await picker.getByRole("button", { name: /^Today/ }).click();
  await page.waitForFunction(() => document.querySelector(".due-chip")?.textContent === "Today");
  assert.equal(await passport.getAttribute("data-due"), day(0));
  assert.equal(await row(page, "Packing").locator(".fact-due").textContent(), "Today");
  // A new item from Return isn't due too.
  await passport.locator("p").first().click({ position: { x: 4, y: 8 } });
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Socks");
  assert.equal(await page.locator(".tiptap li", { hasText: "Socks" }).getAttribute("data-due"), null);

  // Searching due: finds it.
  const field = page.getByRole("combobox", { name: "Search or start a note" });
  await field.fill("due:today");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 1);
  await field.fill("due:overdue");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 0);
  await field.fill("");

  // Today lists notes with items due, even ones not edited today.
  await page.evaluate(async () => {
    const { db } = await import("/src/db.ts");
    await db.notes.toCollection().modify({ updatedAt: Date.now() - 3 * 86_400_000 });
  });
  await page.keyboard.press("Escape");
  await page.keyboard.press("g");
  await page.keyboard.press("d");
  await page.waitForFunction(() => document.querySelector(".list-title h1")?.textContent === "Today");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 1);
  assert.equal(await page.locator('[role="option"][data-title]').getAttribute("data-title"), "Packing");

  // Remove Due Date takes it away.
  await row(page, "Packing").click();
  await chip.click();
  await picker.getByRole("button", { name: "Remove Due Date" }).click();
  await chip.waitFor({ state: "detached" });
  assert.equal(await passport.getAttribute("data-due"), null);

  assert.deepEqual(errors, []);
  await page.context().close();
});

test("tags: typed and completed in a note, listed in the sidebar; ⌘-click, search, drop, rename and delete", async () => {
  const { page, errors } = await openApp();
  const editor = page.locator(".editor-pane .ProseMirror");
  const tagRow = (tag) => page.locator(`.folder-item[data-tag="${tag}"]`);
  const titles = () => page.$$eval('[role="option"][data-title]', (els) => els.map((e) => e.dataset.title).sort());
  const bodyOf = (title) =>
    page.evaluate(async (t) => {
      const { db } = await import("/src/db.ts");
      return (await db.notes.toArray()).find((n) => n.body.includes(`<h1>${t}</h1>`))?.body;
    }, title);
  const toast = (text) => page.locator(".toast", { hasText: text });

  // Typed: drawn as a tag, and listed under Tags with its count.
  await row(page, "Ideas").click();
  await editor.locator("p", { hasText: "Write more." }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" #work");
  await editor.locator('.tag[data-hashtag="work"]').waitFor();
  await tagRow("work").waitFor();
  assert.equal(await tagRow("work").locator(".count").textContent(), "1");

  // Completed: "#wo" offers #work; Tab puts it in.
  await row(page, "Pancakes").click();
  await editor.locator("p", { hasText: "Flour" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" #wo");
  await page.locator('#tag-menu [data-tag-item="work"]').waitFor();
  await page.keyboard.press("Tab");
  await page.locator("#tag-menu").waitFor({ state: "detached" });
  await page.waitForFunction(() => document.querySelector('.folder-item[data-tag="work"] .count')?.textContent === "2");
  assert.match(await editor.locator("p", { hasText: "Flour" }).textContent(), /milk\. #work\s*$/);
  // "# " at the start of a line still makes a heading (nothing to complete, so no menu).
  await page.keyboard.press("Enter");
  await page.keyboard.type("## Steps");
  await editor.locator("h2", { hasText: "Steps" }).waitFor();

  // ⌘-click a tag shows its notes.
  await editor.locator('.tag[data-hashtag="work"]').click({ modifiers: [mod] });
  await page.waitForFunction(() => document.querySelector(".list-title h1")?.textContent === "#work");
  assert.deepEqual(await titles(), ["Ideas", "Pancakes"]);

  // Search: #tag and tag:, with words.
  const field = page.getByRole("combobox", { name: "Search or start a note" });
  await page.locator('[data-scope="all"]').click();
  await field.fill("#work");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 2);
  await field.fill("tag:work flour");
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 1);
  assert.deepEqual(await titles(), ["Pancakes"]);
  await field.fill("");

  // A note dropped on a tag gets it.
  await row(page, "Bread").dragTo(tagRow("work"));
  await page.waitForFunction(() => document.querySelector('.folder-item[data-tag="work"] .count')?.textContent === "3");
  assert.match(await bodyOf("Bread"), /<p>#work<\/p>$/);

  // Rename it, in every note; Undo puts it back.
  await openMenu(page, tagRow("work"), { button: "right" });
  await page.getByRole("menuitem", { name: "Rename Tag" }).click();
  await page.getByLabel("Tag name").fill("job/now");
  await page.keyboard.press("Enter");
  await tagRow("job/now").waitFor();
  await page.waitForFunction(() => document.querySelector(".list-title h1")?.textContent === "#job/now");
  await toast("Renamed #work to #job/now in 3 notes").waitFor();
  assert.equal(await tagRow("job").count(), 1, "its parent is listed too");
  assert.match(await bodyOf("Pancakes"), /#job\/now/);
  // Leaving the open note doesn't put its old text back (it had been typed in, then changed from outside).
  await row(page, "Ideas").click();
  await page.waitForTimeout(100);
  assert.match(await bodyOf("Pancakes"), /#job\/now <\/p><h2>Steps<\/h2>/, "the rename, and what was typed just before it");
  await toast("Renamed #work").locator(".toast-action").click();
  await tagRow("work").waitFor();
  await tagRow("job/now").waitFor({ state: "detached" });

  // Delete it: out of the notes' text (the notes stay); Undo puts it back.
  await openMenu(page, tagRow("work"), { button: "right" });
  await page.getByRole("menuitem", { name: "Delete Tag" }).click();
  await tagRow("work").waitFor({ state: "detached" });
  await toast("Deleted #work from 3 notes").waitFor();
  assert.doesNotMatch(await bodyOf("Ideas"), /#work/);
  assert.match(await bodyOf("Ideas"), /Write more\./);
  await toast("Deleted #work").locator(".toast-action").click();
  await tagRow("work").waitFor();

  assert.deepEqual(errors, []);
  await page.context().close();
});

test("Smart Folders: save a search, rename it, change its search; it holds no notes itself", async () => {
  const { page, errors } = await openApp();
  const smartRow = page.locator(".folder-item[data-smart]");
  const titles = () => page.$$eval('[role="option"][data-title]', (els) => els.map((e) => e.dataset.title).sort());
  const field = page.getByRole("combobox", { name: "Search or start a note" });

  // Save a search: it's in the sidebar with the folders, named in place.
  await field.fill("flour");
  await page.getByRole("button", { name: "Save as Smart Folder" }).click();
  await smartRow.waitFor();
  await page.getByLabel("Folder name").fill("Baking");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".list-title h1")?.textContent === "Baking");
  assert.deepEqual(await titles(), ["Pancakes"]);
  assert.equal(await smartRow.locator(".count").textContent(), "1");
  assert.equal(await page.locator(".smart-query code").textContent(), "flour");

  // Change its search: Edit puts it in the field; Return saves it.
  await page.locator(".smart-query").getByRole("button", { name: "Edit" }).click();
  await page.locator(".smart-editing").waitFor();
  assert.equal(await field.inputValue(), "flour");
  await field.fill("in:Recipes");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".list-title h1")?.textContent === "Baking");
  // (Saved, then shown: the name is already "Baking", so wait for the search itself.)
  await page.locator(".smart-query code", { hasText: "in:Recipes" }).waitFor();
  assert.equal(await page.locator(".smart-query code").textContent(), "in:Recipes");
  assert.deepEqual(await titles(), ["Bread", "Pancakes"]);
  assert.equal(await smartRow.locator(".count").textContent(), "2");

  // Notes can't be moved into it, and a new note in it goes to the folder its search names.
  await row(page, "Bread").click();
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Move to" }).hover();
  await page.waitForSelector('[role="menu"] >> nth=1');
  const places = await page.locator('[role="menu"]').nth(1).getByRole("menuitem").allTextContents();
  assert.ok(!places.some((p) => p.includes("Baking")), `Move to lists ${places}`);
  await closeMenus(page);
  await page.locator('.list-pane [data-command="note.new"]').first().click();
  await page.waitForFunction(() => document.activeElement?.classList.contains("ProseMirror"));
  await page.keyboard.type("Scones");
  await row(page, "Scones").waitFor(); // saved
  await page.locator(".editor-pane .ProseMirror h1", { hasText: "Scones" }).waitFor(); // typed in its title
  const scones = await page.evaluate(async () => {
    const { db } = await import("/src/db.ts");
    const all = await db.notes.toArray();
    const folders = await db.folders.toArray();
    const n = all.find((x) => x.body.includes("Scones"));
    return folders.find((f) => f.id === n?.folderId)?.name;
  });
  assert.equal(scones, "Recipes");

  // Deleting it leaves the notes where they are.
  await openMenu(page, smartRow, { button: "right" });
  await page.getByRole("menuitem", { name: "Delete Smart Folder" }).click();
  await smartRow.waitFor({ state: "detached" });
  await page.locator("[data-folder]").filter({ hasText: "Recipes" }).click();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"][data-title]').length === 3);

  assert.deepEqual(errors, []);
  await page.context().close();
});

test("fields: add one to a note, pick and add values, see them in the list and find them in search", async () => {
  const { page, errors } = await openApp();
  const chip = (name) => page.locator(".field-chip", { hasText: name });
  const search = page.getByRole("combobox", { name: "Search or start a note" });
  const titles = () => page.$$eval('[role="option"][data-title]', (els) => els.map((e) => e.dataset.title).sort());

  // A new field from the note's menu; its first value typed in.
  await row(page, "Ideas").click();
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Add Field…" }).click();
  await page.getByRole("combobox", { name: "Field name" }).fill("Owner");
  await page.keyboard.press("Enter");
  await page.getByRole("combobox", { name: "Owner value" }).fill("Alice");
  await page.keyboard.press("Enter");
  await chip("Owner").locator(".field-pill", { hasText: "Alice" }).waitFor();
  await row(page, "Ideas").locator(".field-pill", { hasText: "Alice" }).waitFor();

  // Another note picks from the same list; one value replaces the other.
  await row(page, "Pancakes").click();
  await page.locator(".field-add").waitFor({ state: "detached" });
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Add Field…" }).click();
  await page.locator(".field-popover").getByRole("option", { name: "Owner" }).click();
  await page.getByRole("combobox", { name: "Owner value" }).fill("bo");
  await page.keyboard.press("Enter");
  await chip("Owner").locator(".field-pill", { hasText: "bo" }).waitFor();
  await chip("Owner").click();
  await page.locator(".field-popover").getByRole("option", { name: "Alice" }).click();
  await chip("Owner").locator(".field-pill", { hasText: "Alice" }).waitFor();
  assert.equal(await chip("Owner").locator(".field-pill").count(), 1, "one value at a time");

  // Several values, once the field allows them.
  await chip("Owner").click();
  await page.getByLabel("Several values").check();
  await page.locator(".field-popover").getByRole("option", { name: "bo" }).click();
  await chip("Owner").locator(".field-pill", { hasText: "bo" }).waitFor();
  assert.equal(await chip("Owner").locator(".field-pill").count(), 2);
  await page.keyboard.press("Escape");

  // Search: by value, any and none; suggested as it's typed.
  await search.fill("owner:alice");
  assert.deepEqual(await titles(), ["Ideas", "Pancakes"]);
  await search.fill("owner:bo");
  assert.deepEqual(await titles(), ["Pancakes"]);
  await search.fill("owner:none");
  assert.ok(!(await titles()).includes("Ideas"));
  await search.fill("");

  // Removed from a note: its chip goes, the field stays for other notes.
  await chip("Owner").click();
  await page.getByRole("button", { name: "Remove from Note" }).click();
  await chip("Owner").waitFor({ state: "detached" });
  await row(page, "Ideas").click();
  await chip("Owner").waitFor();
  assert.deepEqual(errors, []);
});

test("tables: insert one, Tab through its cells, change it from its menu, and save it as Markdown", async () => {
  const { context, page, errors } = await openApp();
  await row(page, "Ideas").click();
  const editor = page.locator(".editor-pane .ProseMirror");
  const cells = () => page.$$eval(".editor-pane table tr", (trs) => trs.map((tr) => [...tr.children].map((c) => c.tagName + ":" + c.textContent)));
  const markdown = () => page.evaluate(() => window.__quill.htmlToMarkdown(window.__quill.currentContext().editor.getHTML()));

  // ⌥⌘T on an empty line: a table with a header row, and the cursor in its first cell.
  await editor.locator("p", { hasText: "Write more." }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.press(`${mod}+Alt+t`);
  await editor.locator("table").waitFor();
  for (const [i, text] of ["Item", "Cost", "", "Rent", "1450"].entries()) {
    if (i) await page.keyboard.press("Tab");
    await page.keyboard.type(text);
  }
  // Tab in the last cell adds a row.
  for (let i = 0; i < 5; i++) await page.keyboard.press("Tab");
  await page.keyboard.type("Food");
  assert.deepEqual(await cells(), [
    ["TH:Item", "TH:Cost", "TH:"],
    ["TD:Rent", "TD:1450", "TD:"],
    ["TD:", "TD:", "TD:"],
    ["TD:Food", "TD:", "TD:"],
  ]);
  // Shift-Tab goes back a cell, not out of the table.
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.type("Fees");
  assert.equal((await cells())[2][2], "TD:Fees");

  // The format bar's Table Options: a column, no header row, and the Markdown it saves.
  await page.getByRole("button", { name: "Table options" }).click();
  await page.waitForSelector(".table-menu");
  assert.equal(await page.getByRole("menuitemcheckbox", { name: "Header Row" }).getAttribute("aria-checked"), "true");
  await page.getByRole("menuitem", { name: "Add Column Right" }).click();
  assert.equal((await cells())[0].length, 4);
  await page.getByRole("button", { name: "Table options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Header Row" }).click();
  assert.equal((await cells())[0][0], "TD:Item");
  await page.getByRole("button", { name: "Table options" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Header Row" }).click();
  await page.getByRole("button", { name: "Table options" }).click();
  await page.getByRole("menuitem", { name: "Delete Row" }).click();
  const md = await markdown();
  assert.ok(md.includes("| Item | Cost |  |  |\n| --- | --- | --- | --- |\n| Rent | 1450 |  |  |"), md);

  // Delete Table takes it all away; the text around it stays.
  await page.getByRole("button", { name: "Table options" }).click();
  await page.getByRole("menuitem", { name: "Delete Table" }).click();
  assert.equal(await editor.locator("table").count(), 0);
  assert.ok((await markdown()).startsWith("# Ideas\n\nWrite more."));
  assert.deepEqual(errors, []);
  await context.close();
});

test("gallery: notes as cards with their first lines, arrow keys across the grid, open one and come back", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 900, height: 800 } });
  const focused = () => page.evaluate(() => document.activeElement?.dataset.title ?? document.activeElement?.className);
  const layout = () => page.evaluate(() => document.querySelector(".app").dataset.gallery);
  await openMenu(page, page.getByRole("button", { name: "View options" }));
  await page.getByRole("menuitemradio", { name: "Gallery" }).click();
  await page.waitForSelector(".gallery-card");
  assert.equal(await layout(), "grid");
  // A card shows the note's first lines: Packing's checklist, as boxes.
  assert.equal(await row(page, "Packing").locator(".pv-task").count(), 2);
  assert.equal(await row(page, "Ideas").locator(".pv-text").last().textContent(), "Write more.");

  // Three across: Packing, Ideas, Bread, then Pancakes below.
  await row(page, "Packing").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "Ideas");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), "Pancakes");
  await page.keyboard.press("ArrowUp");
  assert.equal(await focused(), "Packing");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  assert.equal(await focused(), "Bread");
  // Return opens it in the room of the cards; Escape goes back to them.
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".app").dataset.gallery === "note");
  await page.waitForFunction(() => document.activeElement?.classList.contains("ProseMirror"));
  assert.equal(await page.locator(".editor-pane .ProseMirror h1").textContent(), "Bread");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector(".app").dataset.gallery === "grid");
  await page.waitForFunction(() => document.activeElement?.dataset.title === "Bread");
  // So does the Back button, after a click on a card.
  await row(page, "Ideas").click();
  assert.equal(await layout(), "note");
  await page.locator(".editor-pane .back").click();
  assert.equal(await layout(), "grid");

  // Each view keeps its own: Recipes is still a list. Back to a list here.
  await page.locator("[data-folder]").first().click();
  assert.equal(await page.locator(".gallery-card").count(), 0);
  await page.locator('[data-scope="all"]').click();
  await openMenu(page, page.getByRole("button", { name: "View options" }));
  await page.getByRole("menuitemradio", { name: "List" }).click();
  assert.equal(await page.locator(".gallery-card").count(), 0);
  assert.equal(await layout(), undefined);
  assert.deepEqual(errors, []);
  await context.close();
});

test("templates: starters, a note from one with its date filled in and the cursor placed, kept apart from notes", async () => {
  const { context, page, errors } = await openApp();
  const titles = () => page.$$eval('[role="option"][data-title]', (els) => els.map((e) => e.dataset.title));
  const templatesCount = () => page.locator('[data-scope="templates"] .count').textContent();
  const h1 = () => page.locator(".editor-pane .ProseMirror h1").textContent();

  // The empty view offers some to start with; they're listed by name.
  await page.locator('[data-scope="templates"]').click();
  await page.locator(".list-empty-action").click();
  await page.waitForFunction(() => document.querySelectorAll('[role="option"]').length === 4);
  assert.deepEqual(await titles(), ["Journal · {{date}}", "Meeting Notes · {{date}}", "Project Plan", "To-do"]);
  assert.equal(await page.locator(".list-title .muted").textContent(), "4 templates");

  // They're in no other view, and no search.
  await page.locator('[data-scope="all"]').click();
  assert.deepEqual((await titles()).sort(), ["Bread", "Ideas", "Packing", "Pancakes"]);
  await page.getByLabel("Search or start a note").fill("meeting");
  assert.deepEqual(await titles(), []);
  await page.getByLabel("Search or start a note").fill("");

  // A note from one (the list's ••• menu): today's date in its title, and typing starts at {{cursor}}.
  await openMenu(page, page.getByRole("button", { name: "View options" }));
  await page.getByRole("menuitem", { name: "New Note from Template" }).hover();
  await page.getByRole("menuitem", { name: "Meeting Notes · {{date}}" }).click();
  await page.waitForFunction(() => document.querySelector(".editor-pane .ProseMirror h1")?.textContent.startsWith("Meeting Notes"));
  const today = await page.evaluate(() => new Intl.DateTimeFormat(undefined, { dateStyle: "full" }).format(new Date()));
  assert.equal(await h1(), `Meeting Notes · ${today}`);
  await page.keyboard.type("Ana and Ben");
  assert.equal(await page.locator(".editor-pane .ProseMirror p", { hasText: "Who:" }).textContent(), "Who: Ana and Ben");
  assert.ok(!(await page.locator(".editor-pane .ProseMirror").textContent()).includes("{{"));
  assert.ok((await titles()).includes(`Meeting Notes · ${today}`), "it's an ordinary note, in Everything");

  // Save as Template makes a copy that's a template.
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Save as Template" }).click();
  await page.waitForFunction(() => document.querySelector('[data-scope="templates"] .count')?.textContent === "5");

  // A template says so, and its Use Template button starts a note from it.
  await page.locator('[data-scope="templates"]').click();
  await row(page, "To-do").click();
  assert.equal(await page.locator(".editor-pane .move-btn").count(), 0, "a template is in no folder");
  await page.locator(".template-banner button").click();
  await page.waitForFunction(
    () => document.querySelector(".list-title h1")?.textContent === "Everything" && !document.querySelector(".template-banner") && document.activeElement?.classList.contains("ProseMirror"),
  );
  await page.keyboard.type("milk");
  assert.deepEqual(await page.$$eval('.editor-pane ul[data-type="taskList"] > li > div', (items) => items.map((d) => d.textContent)), ["milk", "", ""]);
  assert.equal(await templatesCount(), "5");
  assert.deepEqual(errors, []);
  await context.close();
});

test("an open note that goes away in a sync doesn't leave a phone on an empty screen", async () => {
  // What a sync does when the owner stops sharing a note: the note is deleted from this device.
  const lose = (page, title) =>
    page.evaluate(async (title) => {
      const { db } = await import("/src/db.ts");
      const note = (await db.notes.toArray()).find((n) => n.body.includes(`<h1>${title}</h1>`));
      await db.notes.delete(note.id);
    }, title);
  const share = (page, title) =>
    page.evaluate(async (title) => {
      const { db } = await import("/src/db.ts");
      const note = (await db.notes.toArray()).find((n) => n.body.includes(`<h1>${title}</h1>`));
      await db.notes.update(note.id, { role: "viewer" });
    }, title);

  const phone = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await share(phone.page, "Bread");
  await row(phone.page, "Bread").tap();
  await phone.page.waitForSelector(".editor-pane .ProseMirror h1");
  await lose(phone.page, "Bread");
  await phone.page.waitForSelector(".app[data-view=list]", { timeout: 5000 });
  await phone.page.getByText("“Bread” is no longer shared with you").waitFor();
  assert.equal(await row(phone.page, "Ideas").isVisible(), true);
  assert.deepEqual(phone.errors, []);
  await phone.context.close();

  // On a wide screen another note opens.
  const wide = await openApp();
  await row(wide.page, "Bread").click();
  await wide.page.waitForFunction(() => document.querySelector(".editor-pane .ProseMirror h1")?.textContent === "Bread");
  await lose(wide.page, "Bread");
  await wide.page.waitForFunction(() => ["Pancakes", "Ideas", "Packing"].includes(document.querySelector(".editor-pane .ProseMirror h1")?.textContent));
  assert.deepEqual(wide.errors, []);
  await wide.context.close();
});

test("settings: panes and search, the theme, and a note's own settings row by row", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, `<h1>Wide table</h1><p>Some text</p>`);
  });
  const stored = () =>
    page.evaluate(async () => {
      const { db } = await import("/src/db.ts");
      return (await db.notes.toArray()).find((n) => n.body.startsWith("<h1>Wide table"))?.lists ?? null;
    });
  const closed = () => page.waitForFunction(() => !document.querySelector(".sheet"));
  await row(page, "Wide table").click();

  // Settings opens on Account the first time; the panes are down the side, each saying what it follows.
  await page.locator('[data-command="app.settings"]').click();
  await page.waitForSelector(".sheet.settings");
  assert.equal(await page.locator(".settings-title h2").textContent(), "Account");

  // Search finds a setting by another word for it, and opens its pane.
  await page.getByRole("searchbox", { name: "Search settings" }).fill("dark");
  await page.locator(".settings-found .settings-pane-btn", { hasText: "Theme" }).click();
  assert.equal(await page.locator(".settings-title h2").textContent(), "Appearance");

  // Midnight and Paper hold whatever the device says; System follows it again.
  const paper = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--paper").trim());
  const light = await paper();
  await page.getByRole("radio", { name: "Midnight" }).click();
  await page.waitForFunction((l) => getComputedStyle(document.documentElement).getPropertyValue("--paper").trim() !== l, light);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await page.getByRole("radio", { name: "Paper" }).click();
  await page.waitForFunction((l) => getComputedStyle(document.documentElement).getPropertyValue("--paper").trim() === l, light);
  await page.getByRole("radio", { name: "System" }).click();

  // Text size reaches the note.
  await page.locator('[data-setting="textSize"] select').selectOption("18");
  assert.equal(await page.locator(".editor-pane .ProseMirror").evaluate((el) => getComputedStyle(el).fontSize), "18px");
  await page.locator('[data-setting="textSize"] select').selectOption("16");
  await page.keyboard.press("Escape");
  await closed();

  // It reopens where you left it.
  await page.locator('[data-command="app.settings"]').click();
  assert.equal(await page.locator(".settings-title h2").textContent(), "Appearance");
  await page.keyboard.press("Escape");
  await closed();

  // Note Settings: every row says where its value comes from. Changing one makes it the note's own.
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.getByRole("menuitem", { name: "Lists" }).hover();
  await page.locator('[role="menu"] [data-command="note.listOptions"]').click();
  const sheet = page.locator('.sheet[aria-label="Note Settings"]');
  await sheet.waitFor();
  const full = sheet.locator('[data-setting="fullWidth"]');
  assert.equal(await full.locator("small").textContent(), "Your default");
  await full.locator("input").click(); // (saved, then shown: not .check(), which looks at once)
  await full.locator(".opt-back").waitFor();
  assert.deepEqual(await stored(), { fullWidth: true });
  assert.ok(await page.locator(".editor-pane.full-width").count(), "the note uses the whole width");
  const order = sheet.locator('[data-setting="order"]');
  await order.locator("select").selectOption("alpha");
  await order.locator(".opt-back").waitFor();
  assert.deepEqual(await stored(), { fullWidth: true, order: "alpha" });

  // "Use your default" puts one row back and leaves the other.
  await full.locator(".opt-back").click();
  await full.locator("small", { hasText: "Your default" }).waitFor();
  assert.deepEqual(await stored(), { order: "alpha" });
  assert.equal(await page.locator(".editor-pane.full-width").count(), 0);
  await page.keyboard.press("Escape");
  await closed();

  // The note's ••• wears a dot, and Settings lists the note; × there puts it back on your defaults.
  await page.locator(".note-menu-btn.has-own").waitFor();
  await page.locator('[data-command="app.settings"]').click();
  await page.locator(".settings-pane-btn", { hasText: "Lists & Notes" }).click();
  const own = page.locator(".own-row", { hasText: "Wide table" });
  assert.match(await own.locator("small").textContent(), /A → Z|sorted/i);
  await own.locator(".own-reset").click();
  await own.waitFor({ state: "detached" });
  assert.equal(await stored(), null);
  await page.keyboard.press("Escape");
  await closed();
  assert.equal(await page.locator(".note-menu-btn.has-own").count(), 0);

  // Full Width is in the note's menu too.
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.locator('[role="menu"] [data-command="note.fullWidth"]').click();
  await page.locator(".editor-pane.full-width").waitFor();
  assert.deepEqual(await stored(), { fullWidth: true });

  // So is Visible to Claude & ChatGPT: off, the note says so in its settings (the server does the hiding).
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.locator('[role="menu"] [data-command="note.assistants"]').click();
  await page.locator(".toast", { hasText: "hidden from Claude and ChatGPT" }).waitFor();
  assert.deepEqual(await stored(), { fullWidth: true, assistants: false });

  // New Notes Start From: your default is a template, and a folder can start blank all the same.
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, "<h1>Daily</h1><p>Top three today</p>", { template: true, open: false });
  });
  await page.locator('[data-command="app.settings"]').click();
  await page.locator(".settings-pane-btn", { hasText: "Lists & Notes" }).click();
  await page.locator('[data-setting="template"] select').selectOption({ label: "Daily" });
  await page.keyboard.press("Escape");
  await closed();
  await page.locator('.sidebar [role="treeitem"]', { hasText: "Everything" }).click();
  await page.locator('[data-command="note.new"]:visible').first().click();
  await page.waitForFunction(() => document.querySelector(".editor-pane .ProseMirror")?.textContent.includes("Top three today"));
  const recipes = page.locator('.sidebar [role="treeitem"]', { hasText: "Recipes" });
  await recipes.click({ button: "right" });
  await page.locator('[role="menu"] [data-command="folder.listOptions"]').click();
  const folderSheet = page.locator('.sheet[aria-label="Folder Settings"]');
  assert.equal(await folderSheet.locator('[data-setting="template"] small').textContent(), "Your default");
  await folderSheet.locator('[data-setting="template"] select').selectOption({ label: "Blank Note" });
  await folderSheet.locator('[data-setting="template"] .opt-back').waitFor();
  await page.keyboard.press("Escape");
  await closed();
  await recipes.click();
  await page.locator('[data-command="note.new"]:visible').first().click();
  await page.waitForFunction(() => document.querySelector(".editor-pane .ProseMirror")?.textContent.trim() === "");

  assert.deepEqual(errors, []);
  await context.close();
});

test("settings on a phone: a list of panes, then the pane", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await page.getByRole("button", { name: "Folders" }).click();
  await settled(page);
  await page.locator('[data-command="app.settings"]').click();
  await page.waitForSelector(".sheet.settings");
  assert.equal(await page.locator(".settings-body").count(), 0, "the list first");
  assert.equal((await page.locator(".settings-pane-btn", { hasText: "Appearance" }).locator(".settings-pane-value").textContent()).trim(), "System");
  await page.locator(".settings-pane-btn", { hasText: "Lists & Notes" }).click();
  await page.locator('.settings-body [data-setting="flagsFirst"]').waitFor();
  assert.ok(!(await page.locator(".settings-nav").isVisible()));
  await page.getByRole("button", { name: "Back to Settings" }).click();
  await page.locator(".settings-pane-btn", { hasText: "Appearance" }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test("on a phone: the folders screen, and Select mode in the note list", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  // The folders are a screen on paper, with Settings at the top and search at the bottom.
  await page.getByRole("button", { name: "Folders" }).click();
  await settled(page);
  const desk = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--desk").trim());
  assert.equal(await page.locator(".sidebar").evaluate((el) => getComputedStyle(el).getPropertyValue("--text").trim()), await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--text").trim()), "paper, not the cover");
  assert.ok(desk);
  assert.ok(await page.locator(".sidebar-header [data-command='app.settings']").isVisible());
  await page.locator(".folders-search").tap();
  await settled(page);
  await page.waitForFunction(() => document.activeElement?.closest(".list-bottom .search"));
  assert.equal(await page.locator(".large-title-text").textContent(), "Everything");

  // ••• ▸ Select Notes: taps tick notes instead of opening them, and the bar acts on the ticked ones.
  await openMenu(page, page.getByRole("button", { name: "View options" }));
  await page.locator('[role="menu"] [data-command="view.select"]').tap();
  const bar = page.locator(".select-bar");
  await bar.waitFor();
  assert.equal(await bar.locator(".select-count").textContent(), "Select notes");
  await row(page, "Ideas").tap();
  await row(page, "Bread").tap();
  assert.equal(await bar.locator(".select-count").textContent(), "2 selected");
  assert.equal(await page.locator(".app").getAttribute("data-view"), "list", "no note opened");
  await row(page, "Bread").tap();
  assert.equal(await bar.locator(".select-count").textContent(), "1 selected");
  await row(page, "Pancakes").tap();
  await bar.locator('[data-command="note.trash"]').tap();
  await page.waitForFunction(() => document.querySelectorAll('.note-list [role="option"]').length === 2);
  assert.deepEqual(await page.$$eval('.note-list [role="option"]', (els) => els.map((e) => e.dataset.title).sort()), ["Bread", "Packing"]);
  await bar.getByRole("button", { name: "Done" }).tap();
  await bar.waitFor({ state: "detached" });
  await page.locator(".list-bottom .search").waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test("the info panel (outline, about, settings) and focus mode", async () => {
  const { context, page, errors } = await openApp();
  await page.evaluate(async () => {
    const { createNote } = await import("/src/actions.ts");
    await createNote(null, "<h1>Trip</h1><p>one two three</p><h2>Flights</h2><p>four five</p><h3>Seats</h3><p>six</p><h2>Hotel</h2><p>seven</p>", { open: false });
  });
  await row(page, "Trip").click();
  await page.locator(".editor-pane .ProseMirror").click();

  // ⌥⌘I, or ⓘ in the toolbar: the headings (not the title), and how long the note is.
  await page.keyboard.press(`${mod}+Alt+i`);
  const panel = page.locator(".info-panel");
  await panel.waitFor();
  assert.deepEqual(await panel.locator(".info-outline").first().locator("button").allTextContents(), ["Flights", "Seats", "Hotel"]);
  assert.equal(await panel.locator(".info-facts dd").first().textContent(), "11", "words, with the title and headings");
  // A heading there scrolls the note to it.
  await panel.locator(".info-outline button", { hasText: "Hotel" }).click();
  // Its Settings tab is the note's settings, the same rows as Note Settings.
  await panel.getByRole("tab", { name: "Settings" }).click();
  await panel.locator('[data-setting="fullWidth"] input').click();
  await page.locator(".editor-pane.full-width").waitFor();
  await panel.locator('[data-setting="fullWidth"] .opt-back').click();
  await page.waitForFunction(() => !document.querySelector(".editor-pane.full-width"));
  // It stays open from note to note, and closes from its button.
  await row(page, "Ideas").click();
  await panel.waitFor();
  await page.locator('.toolbar [data-command="note.info"]').click();
  await panel.waitFor({ state: "detached" });

  // Focus mode (⌘.): the note alone; Exit Focus, in the toolbar, brings the panes back.
  await page.locator(".editor-pane .ProseMirror").click();
  await page.keyboard.press(`${mod}+.`);
  await page.waitForFunction(() => document.querySelector(".app").hasAttribute("data-focus"));
  assert.ok(!(await page.locator(".sidebar").isVisible()) && !(await page.locator(".list-pane").isVisible()));
  await page.locator(".toolbar").hover();
  await page.locator(".focus-exit").click();
  await page.locator(".list-pane").waitFor();
  assert.deepEqual(errors, []);
  await context.close();
});

test("first run: Meet ProperNotes, a folder of notes to try things in", async () => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  // The sign-in screen: using the app without an account starts with the folder, not an empty app.
  await page.getByRole("button", { name: "Use without an account" }).click();
  const folder = page.locator('.sidebar [role="treeitem"]', { hasText: "Meet ProperNotes" });
  await folder.waitFor();
  await folder.click();
  await page.waitForFunction(() => document.querySelectorAll('.note-list [role="option"]').length === 3);
  assert.deepEqual(await page.$$eval('.note-list [role="option"]', (els) => els.map((e) => e.dataset.title)), ["Start here", "Make it yours", "Bring Claude or ChatGPT"]);
  // Once: deleting it and coming back doesn't bring it again.
  await page.evaluate(async () => {
    const { welcome } = await import("/src/welcome.ts");
    const { db } = await import("/src/db.ts");
    await db.notes.clear();
    await db.folders.clear();
    await welcome();
  });
  assert.equal(await page.evaluate(async () => (await import("/src/db.ts")).db.folders.count()), 0);
  assert.deepEqual(errors, []);
  await context.close();
});

test("a note in a window of its own, and settings followed from one window to another", async () => {
  const { context, page, errors } = await openApp();
  await row(page, "Ideas").click();
  // The note's ••• menu ▸ Open in New Window: that note alone, with no way "back" to a list.
  await page.locator(".editor-pane .note-menu-btn").click();
  const [solo] = await Promise.all([context.waitForEvent("page"), page.getByRole("menuitem", { name: "Open in New Window" }).click()]);
  await solo.locator(".app[data-solo] .ProseMirror h1").waitFor();
  assert.equal(await solo.locator(".ProseMirror h1").textContent(), "Ideas");
  assert.ok(!(await solo.locator(".list-pane").isVisible()) && !(await solo.locator(".focus-exit").isVisible()));
  // A browser can't keep a window on top: no button for it.
  assert.equal(await solo.locator(".keep-on-top").count(), 0);
  // What's typed there is in the first window's note.
  await solo.locator(".ProseMirror").click();
  await solo.keyboard.press(`${mod}+ArrowDown`);
  await solo.keyboard.type(" from the other window");
  await page.locator(".editor-pane .ProseMirror", { hasText: "from the other window" }).waitFor();
  // A setting changed in one window is the setting in the other (the Mac app's Settings window relies on it).
  await solo.evaluate(async () => (await import("/src/settings.ts")).settings.set({ spellcheck: false }));
  await page.waitForFunction(async () => (await import("/src/settings.ts")).settings.get().spellcheck === false);
  assert.deepEqual(errors, []);
  await context.close();
});

test("on a phone: a tall sheet opens at half the screen, a drag up takes it to full height, and it swipes away", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const f = await finger(context, page);
  await row(page, "Packing").click();
  await settled(page);
  await openMenu(page, page.getByRole("button", { name: "Note options" }));
  await page.locator('[role="menu"] [data-command="note.listOptions"]').click();
  const sheet = page.locator('.sheet[aria-label="Note Settings"]');
  await sheet.waitFor();
  const top = async () => {
    await page.waitForTimeout(500); // the sheet's own slide
    return (await sheet.boundingBox()).y;
  };
  const expanded = () => sheet.evaluate((el) => el.hasAttribute("data-expanded"));
  // Medium: its top edge is half way down, and its contents wait for the sheet to be full height.
  const medium = await top();
  assert.ok(Math.abs(medium - 422) < 12, `opens at half the screen (top at ${medium})`);
  assert.equal(await expanded(), false);
  assert.equal(await sheet.evaluate((el) => getComputedStyle(el).overflowY), "hidden", "nothing scrolls at half height");
  // A drag up: full height, where it scrolls.
  await f.drag([195, medium + 60], [195, medium - 300]);
  const large = await top();
  assert.ok(large < 80, `dragged up to full height (top at ${large})`);
  assert.equal(await expanded(), true);
  assert.equal(await sheet.evaluate((el) => getComputedStyle(el).overflowY), "auto", "it scrolls at full height");
  // A slow drag down by the header brings it back to half; another puts it away.
  await f.drag([195, large + 14], [195, large + 330], 16, 30);
  assert.ok(Math.abs((await top()) - medium) < 12, "dragged back down to half");
  await f.drag([195, medium + 14], [195, medium + 380], 16, 30);
  await page.waitForFunction(() => !document.querySelector(".sheet"));
  assert.deepEqual(errors, []);
  await context.close();
});

test("on a phone: the format bar follows the selection", async () => {
  const { context, page, errors } = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await row(page, "Ideas").click();
  await settled(page);
  const bar = page.locator(".capsule");
  const first = (n) => bar.evaluate((el, n) => [...el.querySelectorAll(".cap-track > *")].filter((b) => b.getClientRects().length).slice(0, n).map((b) => b.getAttribute("data-command") ?? b.getAttribute("aria-label") ?? "|"), n);
  // The cursor in a paragraph: the usual order.
  await page.locator(".ProseMirror p", { hasText: "Write more." }).click();
  assert.deepEqual(await first(3), ["format.panel", "format.bold", "format.italic"]);
  assert.equal(await bar.getAttribute("data-lead"), null);
  // Text selected: its styles and Link come first, and they work.
  await page.keyboard.press("Shift+ArrowLeft");
  await page.keyboard.press("Shift+ArrowLeft");
  await page.waitForSelector('.capsule[data-lead="text"]');
  assert.deepEqual(await first(6), ["format.bold", "format.italic", "format.underline", "format.highlight", "format.link", "|"]);
  await bar.locator('[data-command="format.highlight"]').tap();
  assert.equal(await page.locator(".ProseMirror p mark").count(), 1, "highlighted from the bar");
  await bar.locator('[data-command="format.link"]').tap();
  await page.waitForSelector(".link-popover input");
  await page.keyboard.press("Escape");
  await context.close();

  // In a list item: indent, outdent, flag and move come first.
  const b = await openApp({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await row(b.page, "Packing").click();
  await settled(b.page);
  await b.page.locator(".ProseMirror li p", { hasText: "Charger" }).click();
  await b.page.waitForSelector('.capsule[data-lead="item"]');
  const bar2 = b.page.locator(".capsule");
  assert.deepEqual(
    await bar2.evaluate((el) => [...el.querySelectorAll(".cap-track > *")].slice(0, 6).map((x) => x.getAttribute("data-command") ?? x.getAttribute("aria-label") ?? "|")),
    ["list.outdent", "list.indent", "Flag item", "list.move.up", "list.move.down", "|"],
  );
  await bar2.locator('[data-command="list.indent"]').tap();
  assert.equal(await b.page.locator(".ProseMirror li li", { hasText: "Charger" }).count(), 1, "indented from the bar");
  assert.deepEqual([...errors, ...b.errors], []);
  await b.context.close();
});
