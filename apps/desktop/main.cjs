// ProperNotes for Mac: an Electron window around the same web app the browser and iPhone use.
//
// The bundled web app (./web, built by `npm run build:desktop -w @quill/web`) is served from a
// private app://quill origin, so notes saved offline (IndexedDB) and settings (localStorage)
// survive restarts. Set QUILL_DEV_URL to load the Vite dev server instead, for live reload, and
// QUILL_USER_DATA to keep notes and settings in another folder (for tests).
const { app, BrowserWindow, Menu, ipcMain, protocol, net, shell, screen } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const { pathToFileURL } = require("node:url");

const DEV_URL = process.env.QUILL_DEV_URL;
const WEB_DIR = path.join(__dirname, "web");
const APP_URL = "app://quill/";

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

// Saved notes and settings live in ~/Library/Application Support/@quill/desktop: Electron's default,
// named after this package's "name" (not the app's display name). Pin it, so renaming the app or the
// package never starts it with no offline notes and signed out.
// The dev build keeps its notes apart from the installed app's, like the iOS live mode does, and a test
// run can put them anywhere with QUILL_USER_DATA.
if (process.env.QUILL_USER_DATA) app.setPath("userData", process.env.QUILL_USER_DATA);
else app.setPath("userData", path.join(app.getPath("appData"), DEV_URL ? "Quill Notes (Dev)" : "@quill/desktop"));

// ---- window size and position, remembered between launches ----
const stateFile = () => path.join(app.getPath("userData"), "window-state.json");
function loadBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    // Ignore a saved position that's now off-screen (e.g. an unplugged display).
    const visible = screen.getAllDisplays().some(({ workArea: w }) =>
      b.x >= w.x - 50 && b.y >= w.y - 50 && b.x < w.x + w.width - 100 && b.y < w.y + w.height - 100);
    return visible ? b : { width: b.width, height: b.height };
  } catch {
    return { width: 1100, height: 760 };
  }
}
function saveBounds(win) {
  try {
    fs.writeFileSync(stateFile(), JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
  } catch { /* not worth failing over */ }
}

let mainWindow = null;

function createWindow() {
  const bounds = loadBounds();
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 380,
    minHeight: 420,
    title: "ProperNotes",
    // No title bar: the traffic lights sit over the sidebar, which lets the desktop show through a
    // little (the page makes room for them and paints everything else: apps/web/src/styles.css).
    ...(process.platform === "darwin"
      ? {
          titleBarStyle: "hiddenInset",
          trafficLightPosition: { x: 18, y: 22 },
          vibrancy: "sidebar",
          visualEffectState: "followWindow",
          backgroundColor: "#00000000",
        }
      : { backgroundColor: "#f5f4f0" }),
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true, preload: path.join(__dirname, "preload.cjs") },
  });
  if (bounds.maximized) win.maximize();
  win.once("ready-to-show", () => win.show());
  win.on("close", () => saveBounds(win));
  win.on("closed", () => { if (mainWindow === win) mainWindow = null; });

  // Links to other sites open in the default browser, never inside the app.
  const isOwn = (url) => url.startsWith(APP_URL) || (DEV_URL && url.startsWith(DEV_URL));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, url) => {
    if (!isOwn(url)) {
      e.preventDefault();
      if (/^https?:|^mailto:/.test(url)) void shell.openExternal(url);
    }
  });

  // In live mode the dev server may still be starting: keep trying until it answers.
  if (DEV_URL) win.webContents.on("did-fail-load", (_e, _code, _desc, url, isMainFrame) => {
    if (isMainFrame && url.startsWith(DEV_URL)) setTimeout(() => !win.isDestroyed() && void win.loadURL(DEV_URL), 500);
  });
  void win.loadURL(DEV_URL || APP_URL);
  mainWindow = win;
  return win;
}

// ---- The menu bar --------------------------------------------------------------------------
// The web app describes its menus (from its command registry: the same names and shortcuts as its ⌘K
// bar) and sends them here; choosing an item sends the command back to that window. Each window
// keeps its own menus (what's enabled depends on what it shows), and the focused window's are shown.

const menuModels = new Map(); // webContents id → model

const str = (v, max = 120) => (typeof v === "string" ? v.slice(0, max) : "");
const ACCELERATOR = /^[\w+\[\]\/',.;=`\\-]+$/;

/** The default for menu bar items: the command goes to the window it's for. */
const sendToWindow = (id, arg, win, event) => {
  const target = win ?? BrowserWindow.getFocusedWindow();
  target?.webContents.send("quill:command", { id, arg, byKey: !!event?.triggeredByAccelerator });
};

/**
 * Turns the web app's menu entries into Electron's, accepting only what's expected. `pick` is called
 * with what's chosen; `keys: false` leaves the shortcuts out (right-click menus don't show them).
 */
function toItems(entries, depth = 0, opts = {}) {
  const { pick = sendToWindow, keys = true } = opts;
  if (!Array.isArray(entries) || depth > 2) return [];
  return entries.slice(0, 80).map((e) => {
    if (!e || typeof e !== "object") return { type: "separator" };
    if (e.separator) return { type: "separator" };
    if (Array.isArray(e.submenu)) return { label: str(e.label), enabled: e.enabled !== false, submenu: toItems(e.submenu, depth + 1, opts) };
    const id = str(e.id, 60);
    const arg = e.arg === null || ["string", "number", "boolean"].includes(typeof e.arg) ? e.arg : undefined;
    const accelerator = keys && typeof e.accelerator === "string" && ACCELERATOR.test(e.accelerator) ? e.accelerator : undefined;
    return {
      label: str(e.label),
      enabled: e.enabled !== false,
      ...(accelerator ? { accelerator } : {}),
      ...(typeof e.checked === "boolean" ? { type: "checkbox", checked: e.checked } : {}),
      click: (_item, win, event) => pick(id, arg, win, event),
    };
  });
}

function buildMenu(model) {
  const menus = Array.isArray(model?.menus) ? model.menus.slice(0, 10) : [];
  const ours = (label) => toItems(menus.find((m) => m.label === label)?.items);
  const template = [
    {
      label: app.name,
      submenu: [
        { role: "about" },
        { type: "separator" },
        ...toItems(model?.app),
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        ...ours("File"),
        { type: "separator" },
        // ⇧⌘N is New Folder (as in Apple Notes), so a new window has no shortcut.
        { label: "New Window", click: () => createWindow() },
        { role: "close" },
      ],
    },
    {
      // Undo and Redo come from the app, so they also undo Move to Trash and the like.
      label: "Edit",
      submenu: [
        ...ours("Edit"),
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "pasteAndMatchStyle" },
        { role: "delete" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Substitutions",
          submenu: [{ role: "showSubstitutions" }, { type: "separator" }, { role: "toggleSmartQuotes" }, { role: "toggleSmartDashes" }, { role: "toggleTextReplacement" }],
        },
        { label: "Speech", submenu: [{ role: "startSpeaking" }, { role: "stopSpeaking" }] },
      ],
    },
    ...["Format", "Note"].map((label) => ({ label, submenu: ours(label) })),
    {
      label: "View",
      submenu: [
        ...ours("View"),
        { type: "separator" },
        { role: "reload" },
        ...(DEV_URL || !app.isPackaged ? [{ role: "toggleDevTools" }] : []),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { label: "Go", submenu: ours("Go") },
    { role: "windowMenu" },
    { role: "help", submenu: ours("Help") },
  ];
  try {
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  } catch (err) {
    console.error("Couldn't build the menu bar", err);
  }
}

ipcMain.on("quill:menu", (event, model) => {
  menuModels.set(event.sender.id, model);
  const focused = BrowserWindow.getFocusedWindow();
  if (!focused || focused.webContents.id === event.sender.id) buildMenu(model);
});

app.on("browser-window-focus", (_event, win) => buildMenu(menuModels.get(win.webContents.id)));

// ---- Right-click menus ---------------------------------------------------------------------
// The web app describes the menu for what was right-clicked (a note, a folder); the native one shows at
// the pointer, and what's chosen goes back as the answer, so the page runs it while that's the target.
ipcMain.handle("quill:popup", (event, entries) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  return new Promise((resolve) => {
    let chosen = null;
    const items = toItems(entries, 0, { keys: false, pick: (id, arg) => (chosen = { id, arg }) });
    try {
      // The item's click comes before the menu's close callback; the extra turn is to be sure of it.
      Menu.buildFromTemplate(items).popup({ window: win ?? undefined, callback: () => setImmediate(() => resolve(chosen)) });
    } catch (err) {
      console.error("Couldn't show the menu", err);
      resolve(null);
    }
  });
});
app.on("web-contents-created", (_event, contents) => {
  const id = contents.id;
  contents.on("destroyed", () => menuModels.delete(id));
});

app.whenReady().then(() => {
  // Serve the bundled web app. Unknown paths fall back to index.html (single-page app).
  protocol.handle("app", (req) => {
    const { pathname } = new URL(req.url);
    let file = path.normalize(path.join(WEB_DIR, decodeURIComponent(pathname)));
    if (!file.startsWith(WEB_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(WEB_DIR, "index.html");
    }
    return net.fetch(pathToFileURL(file).toString());
  });

  if (!DEV_URL && !fs.existsSync(path.join(WEB_DIR, "index.html"))) {
    console.error("No web build found. Run `npm run desktop` from the repo root (it builds the web app first).");
  }

  buildMenu();
  createWindow();

  // Clicking the Dock icon with no windows open brings one back, as Mac apps do.
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
