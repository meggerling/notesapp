// ProperNotes for Mac: an Electron window around the same web app the browser and iPhone use.
//
// The bundled web app (./web, built by `npm run build:desktop -w @quill/web`) is served from a
// private app://quill origin, so notes saved offline (IndexedDB) and settings (localStorage)
// survive restarts. Set QUILL_DEV_URL to load the Vite dev server instead, for live reload.
const { app, BrowserWindow, Menu, protocol, net, shell, screen } = require("electron");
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
// The dev build keeps its notes apart from the installed app's, like the iOS live mode does.
app.setPath("userData", path.join(app.getPath("appData"), DEV_URL ? "Quill Notes (Dev)" : "@quill/desktop"));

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
    backgroundColor: "#f5f4f0",
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true },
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

function buildMenu() {
  const template = [
    { role: "appMenu" },
    {
      label: "File",
      submenu: [
        {
          label: "New Window",
          accelerator: "CmdOrCtrl+Shift+N",
          click: () => createWindow(),
        },
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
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
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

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
