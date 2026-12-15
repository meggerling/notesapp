import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { App as CapApp } from "@capacitor/app";
import { startSyncLoop, syncNow } from "./sync";
import { purgeOldTrash } from "./actions";
import { isNative } from "./settings";
import "./styles.css";

if (isNative) {
  document.documentElement.classList.add("native");
  // Sync as soon as the iOS app comes back to the foreground.
  void CapApp.addListener("appStateChange", ({ isActive }) => isActive && void syncNow());
}

void purgeOldTrash();
startSyncLoop();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
