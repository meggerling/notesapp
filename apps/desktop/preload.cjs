// The bridge between the web app and the Mac app's shell: the web app describes the menu bar (from its
// command registry), and gets back the commands chosen from it. Nothing else is exposed to the page.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("quillDesktop", {
  setMenu: (model) => ipcRenderer.send("quill:menu", model),
  onCommand: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on("quill:command", listener);
    return () => ipcRenderer.removeListener("quill:command", listener);
  },
});
