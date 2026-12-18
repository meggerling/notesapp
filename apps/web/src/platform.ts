import { isNative } from "./settings";

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

/** The Mac/iPhone label or the Windows/Linux one. */
export const keyLabel = (mac: string, other: string) => (isMac ? mac : other);

/**
 * Running in an ordinary browser tab, which keeps some shortcuts for itself (⌘N, ⌘T, ⇧⌘T, ⌘W…) and
 * never passes them to the page. The iPhone app, the Mac app and an installed web app get them all.
 */
export const inBrowserTab =
  !isNative && !/Electron\//.test(navigator.userAgent) && !window.matchMedia("(display-mode: standalone)").matches;
