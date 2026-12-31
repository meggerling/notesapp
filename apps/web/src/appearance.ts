/**
 * Appearance (Settings ▸ Appearance, on this device): the theme, and a note's text size, typeface and
 * column width (docs/ux-update-plan.md §2.4).
 *
 * The theme: the stylesheets say Midnight inside `@media (prefers-color-scheme: dark)`. To show Paper or
 * Midnight whatever the system uses, those rules' queries are rewritten to one that's always or never
 * true, and put back for "System". That keeps one copy of every dark rule, wherever it's written.
 */
import { settings, type LineWidth, type NoteFont, type Theme } from "./settings";

const DARK = /\(\s*prefers-color-scheme\s*:\s*dark\s*\)/g;
const LIGHT = /\(\s*prefers-color-scheme\s*:\s*light\s*\)/g;
const ALWAYS = "(min-width: 0px)";
const NEVER = "(max-width: 0px)";
const system = window.matchMedia("(prefers-color-scheme: dark)");

/** Each theme rule's query as written, so "System" can put it back. */
const written = new WeakMap<CSSMediaRule, string>();
const writtenMeta = new WeakMap<Element, string>();

const forced = (query: string, theme: Theme) =>
  theme === "system"
    ? query
    : query.replace(DARK, theme === "dark" ? ALWAYS : NEVER).replace(LIGHT, theme === "light" ? ALWAYS : NEVER);

function eachMediaRule(rules: CSSRuleList, fn: (r: CSSMediaRule) => void) {
  for (const rule of rules) {
    if (rule instanceof CSSMediaRule) fn(rule);
    if ("cssRules" in rule) eachMediaRule((rule as CSSGroupingRule).cssRules, fn);
  }
}

function applyTheme(theme: Theme) {
  for (const sheet of document.styleSheets) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // another origin's stylesheet: not ours
    }
    eachMediaRule(rules, (rule) => {
      const query = written.get(rule) ?? rule.media.mediaText;
      if (!written.has(rule)) {
        if (!DARK.test(query) && !LIGHT.test(query)) return;
        written.set(rule, query);
      }
      DARK.lastIndex = LIGHT.lastIndex = 0;
      const next = forced(query, theme);
      if (rule.media.mediaText !== next) rule.media.mediaText = next;
    });
  }
  // The browser's own bars (theme-color) follow too.
  for (const meta of document.querySelectorAll('meta[name="theme-color"][media]')) {
    if (!writtenMeta.has(meta)) writtenMeta.set(meta, meta.getAttribute("media")!);
    meta.setAttribute("media", forced(writtenMeta.get(meta)!, theme));
  }
  document.documentElement.dataset.theme = theme;
}

const FONTS: Record<NoteFont, string> = {
  sans: "inherit",
  serif: 'var(--serif)',
  mono: 'var(--mono)',
};
const WIDTHS: Record<LineWidth, string> = { narrow: "600px", medium: "720px", wide: "880px" };

let applied = "";
function apply() {
  const s = settings.get();
  const key = [s.theme, s.textSize, s.noteFont, s.lineWidth].join();
  if (key === applied) return;
  const themeChanged = applied.split(",")[0] !== s.theme;
  applied = key;
  if (themeChanged) {
    applyTheme(s.theme);
    listeners.forEach((l) => l());
  }
  const root = document.documentElement.style;
  root.setProperty("--note-size", `${s.textSize}px`);
  root.setProperty("--note-font", FONTS[s.noteFont]);
  root.setProperty("--note-width", WIDTHS[s.lineWidth]);
}

const listeners = new Set<() => void>();

/** Whether the app is showing Midnight now. */
export const isDark = () => {
  const { theme } = settings.get();
  return theme === "system" ? system.matches : theme === "dark";
};
export function onDarkChange(fn: () => void) {
  listeners.add(fn);
  system.addEventListener("change", fn);
  return () => {
    listeners.delete(fn);
    system.removeEventListener("change", fn);
  };
}

/** Call once at launch: applies the settings, and keeps applying them as they change. */
export function startAppearance() {
  apply();
  settings.subscribe(apply);
  // Stylesheets that arrive later (a lazy chunk's, or the dev server replacing one) get the theme too.
  new MutationObserver(() => applyTheme(settings.get().theme)).observe(document.head, { childList: true, subtree: true, characterData: true });
}
