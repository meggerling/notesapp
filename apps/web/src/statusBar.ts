/**
 * The iPhone's status bar follows the screen under it (docs/ux-plan.md §4.2, Phase 5): light text over
 * the dark cover of the Folders screen and in dark mode, dark text over paper. Elsewhere this does
 * nothing. The plugin loads on first use.
 */
import { isNative } from "./settings";

type Plugin = typeof import("@capacitor/status-bar");
let plugin: Promise<Plugin> | null = null;
let shown: boolean | null = null;

/** `dark`: what's under the status bar is dark, so its text should be light. */
export function setStatusBarDark(dark: boolean) {
  if (!isNative || shown === dark) return;
  shown = dark;
  plugin ??= import("@capacitor/status-bar");
  plugin
    .then(({ StatusBar, Style }) => StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }))
    .catch(() => {
      /* no status bar to style */
    });
}
