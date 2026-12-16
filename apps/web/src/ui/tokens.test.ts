/**
 * Contrast can't regress: every colour pair Quill uses for text must reach 4.5:1 (WCAG AA), and every
 * control or focus indicator 3:1, in Paper and Midnight, on the cover (sidebar) as well as the page.
 * Run: npm test -w @quill/web
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

type Tokens = Record<string, string>;

/** Custom properties declared in the block whose selector is `selector`, inside the at-rule `media` (or at the top level). */
function block(selector: string, media?: string): Tokens {
  const scope = media ? inner(css, media) : css;
  const out: Tokens = {};
  // Only top-level blocks of this scope: skip anything nested in an at-rule.
  let depth = 0;
  let start = 0;
  for (let i = 0; i < scope.length; i++) {
    const ch = scope[i];
    if (ch === "{") {
      if (depth === 0) {
        const prelude = scope.slice(start, i).trim();
        const end = matching(scope, i);
        if (prelude === selector) {
          for (const m of scope.slice(i + 1, end).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
        }
        i = end;
        start = end + 1;
        continue;
      }
      depth++;
    }
  }
  assert.ok(Object.keys(out).length, `no tokens found for ${media ?? ""} ${selector}`);
  return out;
}

function inner(text: string, prelude: string): string {
  const at = text.indexOf(prelude + " {");
  assert.ok(at >= 0, `missing ${prelude}`);
  const open = text.indexOf("{", at);
  return text.slice(open + 1, matching(text, open));
}

function matching(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) return i;
  }
  throw new Error("unbalanced braces");
}

type RGBA = [number, number, number, number];

function color(tokens: Tokens, name: string, seen = new Set<string>()): RGBA {
  const value = tokens[name];
  assert.ok(value, `missing token ${name}`);
  const ref = value.match(/^var\((--[\w-]+)\)$/);
  if (ref) {
    assert.ok(!seen.has(name), `circular token ${name}`);
    return color(tokens, ref[1], seen.add(name));
  }
  const hex = value.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as RGBA;
  }
  const rgba = value.match(/^rgba?\(([^)]+)\)$/);
  if (rgba) {
    const [r, g, b, a = 1] = rgba[1].split(",").map(Number);
    return [r, g, b, a];
  }
  throw new Error(`can't read colour ${name}: ${value}`);
}

/** A translucent colour as it appears over an opaque one. */
const over = ([r, g, b, a]: RGBA, [R, G, B]: RGBA): RGBA => [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a), 1];

function luminance([r, g, b]: RGBA): number {
  const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function ratio(tokens: Tokens, fg: string, bg: string, base = "--paper"): number {
  const back = over(color(tokens, bg), color(tokens, base));
  const front = over(color(tokens, fg), back);
  const [a, b] = [luminance(front), luminance(back)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

const paper = block(":root");
const midnight = { ...paper, ...block(":root", "@media (prefers-color-scheme: dark)") };
const sidebar = block(".sidebar");
const nativeSidebar = block("html.native .sidebar", "@media (max-width: 767px) and (prefers-color-scheme: light)");

const INKS = ["ultramarine", "oxblood", "teal", "plum", "moss", "sepia", "slate", "rose"].map((i) => `--ink-${i}`);
const PAGES = ["--paper", "--desk", "--surface"];

/** [foreground, background, minimum ratio] */
type Pair = [string, string, number];
const TEXT = 4.5;
const UI = 3;

const pagePairs: Pair[] = [
  ...PAGES.flatMap((bg): Pair[] => [
    ["--text", bg, TEXT],
    ["--muted", bg, TEXT],
    ["--accent", bg, TEXT],
    ["--danger", bg, TEXT],
    ["--focus-ring", bg, UI],
  ]),
  ["--ok-text", "--paper", TEXT],
  ["--ok-text", "--desk", TEXT],
  ["--text", "--wash", TEXT], // highlighted menu and palette rows
  ["--on-accent", "--accent", TEXT],
  ["--toast-text", "--toast-bg", TEXT],
  ["--toast-action", "--toast-bg", TEXT],
  ["--selection-text-muted", "--paper", TEXT], // the selected note row is paper
  ...INKS.flatMap((ink): Pair[] => [
    [ink, "--paper", TEXT],
    [ink, "--desk", TEXT],
  ]),
  ...["--flag-red", "--flag-yellow", "--flag-green"].flatMap((f): Pair[] => [
    [f, "--paper", UI],
    [f, "--desk", UI],
  ]),
];

const coverPairs: Pair[] = [
  ["--text", "--cover", TEXT],
  ["--muted", "--cover", TEXT],
  ["--accent", "--cover", TEXT],
  ["--focus-ring", "--cover", UI],
  ["--text", "--select", TEXT], // the selected folder
  ...INKS.map((ink): Pair => [ink, "--cover", UI]), // folder dots
];

const nativePairs: Pair[] = [
  ["--text", "--desk", TEXT],
  ["--muted", "--desk", TEXT],
  ["--accent", "--desk", TEXT],
  ["--focus-ring", "--desk", UI],
  ["--text", "--select", TEXT],
];

function check(name: string, tokens: Tokens, pairs: Pair[], base?: string) {
  test(name, () => {
    const failures = pairs
      .map(([fg, bg, min]) => ({ fg, bg, min, got: ratio(tokens, fg, bg, base) }))
      .filter((p) => p.got < p.min)
      .map((p) => `${p.fg} on ${p.bg}: ${p.got.toFixed(2)}:1, needs ${p.min}:1`);
    assert.deepEqual(failures, []);
  });
}

check("Paper: page colours", paper, pagePairs);
check("Midnight: page colours", midnight, pagePairs);
check("Paper: sidebar cover", { ...paper, ...sidebar }, coverPairs, "--cover");
check("Midnight: sidebar cover", { ...midnight, ...sidebar }, coverPairs, "--cover");
check("iPhone, light: folders screen", { ...paper, ...nativeSidebar, "--select": paper["--wash"] }, nativePairs, "--desk");

test("every token block declares the same colours in Paper and Midnight", () => {
  const dark = block(":root", "@media (prefers-color-scheme: dark)");
  const colourNames = Object.keys(paper).filter((k) => /^(#|rgba?\()/.test(paper[k]) && !k.startsWith("--shadow"));
  const missing = colourNames.filter((k) => !(k in dark));
  assert.deepEqual(missing, [], "colours without a Midnight value");
});
