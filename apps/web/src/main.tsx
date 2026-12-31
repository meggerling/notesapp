import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { QuickNote } from "./QuickNote";
import { UIProvider } from "./ui";
import { App as CapApp } from "@capacitor/app";
import { startSyncLoop, syncNow } from "./sync";
import { purgeOldTrash } from "./actions";
import { isNative } from "./settings";
import { startNotifications } from "./notifications";
import { startLiveDocs } from "./live";
import { startQuickCapture } from "./capture";
import "./ui/tokens.css";
import "./styles.css";
import { startAppearance } from "./appearance";

startAppearance();

if (isNative) {
  document.documentElement.classList.add("native");
  // Sync as soon as the iOS app comes back to the foreground.
  void CapApp.addListener("appStateChange", ({ isActive }) => isActive && void syncNow());
}

// Mac app: sync when its window comes back to the front (switching apps doesn't hide the page).
if (import.meta.env.VITE_DESKTOP) window.addEventListener("focus", () => void syncNow());
// Its window has no title bar: make room for the traffic lights, and let the sidebar show the desktop through.
if (window.quillDesktop?.titleBar) document.documentElement.dataset.titlebar = window.quillDesktop.titleBar;

// Browsers may clear site storage under pressure; notes written offline live only there until they sync.
if (!isNative) void navigator.storage?.persist?.().catch(() => {});

// The Mac app's Quick Note window (QuickNote.tsx): only its editor. Its note syncs when it's added; the
// main window does the rest.
const quickNote = location.hash === "#quick-note";

if (!quickNote) {
  void purgeOldTrash();
  startLiveDocs();
  startSyncLoop();
  startNotifications();
  startQuickCapture();
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <UIProvider>{quickNote ? <QuickNote /> : <App />}</UIProvider>
  </StrictMode>,
);
