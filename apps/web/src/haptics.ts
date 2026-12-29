/**
 * Haptic feedback in the iPhone app (docs/ux-plan.md §6.8): a light tap when an item is picked up, a
 * tick for each place it passes and for a swipe that will indent, a success buzz on checking an item,
 * a warning on deleting. Elsewhere these do nothing. The plugin loads on first use.
 */
import { isNative } from "./settings";

type Plugin = typeof import("@capacitor/haptics");
let plugin: Promise<Plugin> | null = null;

function use(fn: (p: Plugin) => Promise<void>) {
  if (!isNative) return;
  plugin ??= import("@capacitor/haptics");
  plugin.then(fn).catch(() => {
    /* no haptics on this device */
  });
}

export const haptic = {
  /** An item was picked up. */
  lift: () => use((p) => p.Haptics.impact({ style: p.ImpactStyle.Light })),
  /** A dragged item passed a place, or a swipe crossed the point where it will act. */
  tick: () => use((p) => p.Haptics.selectionChanged()),
  /** Items were checked. */
  success: () => use((p) => p.Haptics.notification({ type: p.NotificationType.Success })),
  /** Items were deleted. */
  warning: () => use((p) => p.Haptics.notification({ type: p.NotificationType.Warning })),
};
