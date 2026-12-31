// The bridge between the web app and the Mac app's shell: the web app describes the menu bar and the
// right-click menus (from its command registry), and gets back the commands chosen from them. It's also
// told the window has no title bar, so it makes room for the window's buttons, and it can change the
// Quick Note shortcut, open a note in a window of its own, keep its window over other apps', and open the
// Settings window. Nothing else is exposed.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("quillDesktop", {
  // The Settings window has an ordinary title bar.
  titleBar: process.platform === "darwin" && location.hash !== "#settings" ? "inset" : undefined,
  openNote: (id) => ipcRenderer.send("quill:openNote", id),
  openSettings: () => ipcRenderer.send("quill:settings"),
  keepOnTop: {
    get: () => ipcRenderer.invoke("quill:keepOnTop"),
    set: (on) => ipcRenderer.invoke("quill:keepOnTop:set", on),
  },
  setMenu: (model) => ipcRenderer.send("quill:menu", model),
  popup: (entries) => ipcRenderer.invoke("quill:popup", entries),
  /** The Quick Note shortcut (main.cjs): what it is, whether it works, and the ones to choose from. */
  quickNote: {
    get: () => ipcRenderer.invoke("quill:quickNote"),
    set: (keys) => ipcRenderer.invoke("quill:quickNote:set", keys),
    /** Hides the Quick Note window (from its page). */
    hide: () => ipcRenderer.send("quill:quickNote:hide"),
  },
  onCommand: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("quill:command", listener);
    return () => ipcRenderer.removeListener("quill:command", listener);
  },
});
