// The bridge between the web app and the Mac app's shell: the web app describes the menu bar and the
// right-click menus (from its command registry), and gets back the commands chosen from them. It's also
// told the window has no title bar, so it makes room for the window's buttons. Nothing else is exposed.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("quillDesktop", {
  titleBar: process.platform === "darwin" ? "inset" : undefined,
  setMenu: (model) => ipcRenderer.send("quill:menu", model),
  popup: (entries) => ipcRenderer.invoke("quill:popup", entries),
  onCommand: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("quill:command", listener);
    return () => ipcRenderer.removeListener("quill:command", listener);
  },
});
