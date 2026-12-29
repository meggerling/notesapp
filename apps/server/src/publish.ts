// Publish to web (docs/sharing-plan.md §6.3): a note as a read-only public page at /p/<token>.
//
// Note HTML comes from devices and AI tools, so nothing in it is trusted. Three layers keep a page from
// doing harm:
//   1. The body is rebuilt from an allow-list of the editor's own tags and attributes (sanitizeNoteHtml).
//   2. The page is sent with a CSP that allows no scripts and sandboxes it into an opaque origin, so
//      even markup that got through couldn't read the app's storage.
//   3. With PUBLISH_URL set, pages are served from their own domain, and that domain serves nothing else.
import type { Express, RequestHandler, Response } from "express";
import { noteTitle } from "@quill/shared";
import type { NotesDB } from "./db.ts";
import { RateLimiter, newSecret } from "./auth.ts";

export const APP_NAME = "Quill Notes";

export interface PublishOptions {
  db: NotesDB;
  requireSession: RequestHandler;
  /** Where pages are served from: PUBLISH_URL, or the app's own URL. */
  publishUrl: string;
  /** Shown as "Report this page" on every page, when set. */
  reportEmail?: string;
}

// ---- sanitising -------------------------------------------------------------

/** Tags the editor writes, and the attributes each may keep (checked again by value below). */
const ALLOWED: Record<string, readonly string[]> = {
  p: [], br: [], hr: [], h1: [], h2: [], h3: [], h4: [], h5: [], h6: [],
  strong: [], b: [], em: [], i: [], s: [], u: [], code: [], pre: [], blockquote: [], mark: [],
  ul: ["data-type"], ol: ["start"], li: ["data-type", "data-checked", "data-priority"],
  a: ["href"], label: [], div: [], span: [], input: ["type", "checked"],
};
const VOID = new Set(["br", "hr", "input"]);
/** Dropped along with everything inside them. */
const SKIP_CONTENT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "template", "noscript", "textarea",
  "select", "svg", "math", "title", "head", "noembed", "noframes", "xmp", "plaintext", "applet",
]);

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntities(s: string): string {
  return s.replace(/&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);?/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const escapeText = (s: string) =>
  s.replace(/&(?!(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);)/gi, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escapeAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The attribute's value if it's allowed on this tag, else null. */
function allowedValue(tag: string, name: string, raw: string): string | null {
  const v = decodeEntities(raw);
  switch (name) {
    case "href": {
      // Strip what browsers ignore inside a URL scheme ("java\tscript:"), then allow web and mail links only.
      const url = v.replace(/[\u0000- \u007f-\u009f]/g, "");
      return /^(https?:|mailto:)/i.test(url) ? url : null;
    }
    case "data-type":
      return (tag === "ul" && v === "taskList") || (tag === "li" && v === "taskItem") ? v : null;
    case "data-checked":
      return v === "true" || v === "false" ? v : null;
    case "data-priority":
      return /^[a-z]{1,12}$/.test(v) ? v : null;
    case "start":
      return /^\d{1,6}$/.test(v) ? v : null;
    case "type":
      return v === "checkbox" ? v : null;
    case "checked":
      return "";
    default:
      return null;
  }
}

/**
 * Rebuilds note HTML from an allow-list: only the editor's tags and attributes survive, every tag is
 * closed, and text is escaped. Anything it doesn't recognise is dropped (or, for unknown tags, unwrapped).
 */
export function sanitizeNoteHtml(html: string): string {
  const out: string[] = [];
  const open: string[] = [];
  let skip: string | null = null;
  const token = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<[!?][^>]*>?|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>?|<|[^<]+/g;
  for (const m of html.matchAll(token)) {
    const [whole, slash, rawName, attrs] = m;
    if (rawName === undefined) {
      // Text (or a comment, doctype or stray "<", which are dropped).
      if (!skip && whole[0] !== "<") out.push(escapeText(whole));
      continue;
    }
    const tag = rawName.toLowerCase();
    if (skip) {
      if (slash && tag === skip) skip = null;
      continue;
    }
    if (SKIP_CONTENT.has(tag)) {
      if (!slash && !/\/\s*$/.test(attrs ?? "")) skip = tag;
      continue;
    }
    const allowed = ALLOWED[tag];
    if (!allowed) continue; // unknown tag: keep its text, drop the tag
    if (slash) {
      const at = open.lastIndexOf(tag);
      if (at === -1) continue;
      while (open.length > at) out.push(`</${open.pop()}>`);
      continue;
    }
    let kept = "";
    const seen = new Set<string>();
    for (const a of (attrs ?? "").matchAll(/([^\s"'>\/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g)) {
      const name = a[1].toLowerCase();
      if (!allowed.includes(name) || seen.has(name)) continue;
      seen.add(name);
      const raw = a[2] ? a[2].replace(/^["']|["']$/g, "") : "";
      const value = allowedValue(tag, name, raw);
      if (value === null) continue;
      kept += value === "" && name === "checked" ? " checked" : ` ${name}="${escapeAttr(value)}"`;
    }
    if (tag === "input") {
      if (!seen.has("type") || !kept.includes('type="checkbox"')) continue;
      out.push(`<input${kept} disabled>`);
      continue;
    }
    if (tag === "a") kept += ' rel="nofollow noopener noreferrer ugc"';
    out.push(`<${tag}${kept}>`);
    if (!VOID.has(tag)) open.push(tag);
  }
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join("");
}

// ---- the page -----------------------------------------------------------------

/** No scripts, no outside requests, and an opaque origin: the page can't reach anything of the app's. */
export const PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox";

// Lists are shown the way the app shows them: flagged items first, checked items last, without the
// note itself being reordered (docs/yjs-spike.md). Numbered lists keep their order, so numbers stay right.
const PAGE_STYLE = `
:root{color-scheme:light dark;--fg:#1b1d28;--muted:#6b6f7e;--bg:#faf9f6;--line:#e4e2dc;--accent:#2f49d1;--mark:#fff1a8}
@media (prefers-color-scheme:dark){:root{--fg:#e9e9ee;--muted:#9a9cab;--bg:#15161c;--line:#2c2e38;--accent:#8ea2ff;--mark:#5c4f12}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:17px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;-webkit-text-size-adjust:100%}
main{max-width:720px;margin:0 auto;padding:56px 24px 32px}
h1,h2,h3,h4{font-family:Georgia,"Iowan Old Style","Times New Roman",serif;line-height:1.2;margin:1.4em 0 .5em}
main>article>:first-child{margin-top:0}
h1{font-size:2.1em}h2{font-size:1.5em}h3{font-size:1.2em}
p{margin:.5em 0}a{color:var(--accent)}
mark{background:var(--mark);color:inherit;border-radius:2px;padding:0 1px}
code{font:.9em ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--line);border-radius:4px;padding:.1em .3em}
pre{background:var(--line);border-radius:8px;padding:12px 14px;overflow-x:auto}pre code{background:none;padding:0}
blockquote{margin:.8em 0;padding-left:14px;border-left:3px solid var(--line);color:var(--muted)}
hr{border:0;border-top:1px solid var(--line);margin:1.6em 0}
ul,ol{padding-left:1.5em}
ul[data-type=taskList]{list-style:none;padding-left:0}
ul[data-type=taskList] ul[data-type=taskList]{padding-left:1.6em}
li[data-type=taskItem]{display:flex;gap:.55em;align-items:flex-start}
li[data-type=taskItem]>label{flex:none;padding-top:.2em}
li[data-type=taskItem]>div{flex:1;min-width:0}
li[data-checked=true]>div{color:var(--muted);text-decoration:line-through}
li>div>p,li>p{margin:.15em 0}
li[data-priority=red]{color:#d4351c}li[data-priority=yellow]{color:#a87a00}li[data-priority=green]{color:#2f8a4a}
ul{display:flex;flex-direction:column}ul>li{order:3}
ul>li[data-priority=red]{order:0}ul>li[data-priority=yellow]{order:1}ul>li[data-priority=green]{order:2}
ul>li[data-checked=true]{order:7}ul>li[data-checked=true][data-priority=red]{order:4}
ul>li[data-checked=true][data-priority=yellow]{order:5}ul>li[data-checked=true][data-priority=green]{order:6}
footer{max-width:720px;margin:0 auto;padding:24px 24px 48px;color:var(--muted);font-size:13px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;gap:6px 16px}
footer a{color:var(--muted)}
`;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderPublishedPage(body: string, updatedAt: number, reportEmail: string | undefined, pageUrl: string): string {
  const title = noteTitle(body) || "Untitled note";
  const updated = new Date(updatedAt).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
  const report = reportEmail
    ? `<a href="mailto:${escapeHtml(reportEmail)}?subject=${encodeURIComponent(`Report: ${pageUrl}`)}">Report this page</a>`
    : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main><article>${sanitizeNoteHtml(body)}</article></main>
<footer><span>Updated ${updated}</span><span>Published with ${APP_NAME}</span>${report}</footer>
</body>
</html>`;
}

const notFoundPage = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Page not found</title><style>body{font:17px/1.6 -apple-system,system-ui,sans-serif;max-width:560px;margin:80px auto;padding:0 24px;color:#555}</style></head><body><h1>This page isn't available</h1><p>The link may be wrong, or the note is no longer published.</p></body></html>`;

/** Headers every public page gets, including "not found". */
function pageHeaders(res: Response) {
  res.setHeader("Content-Security-Policy", PAGE_CSP);
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  // Unpublishing has to take effect at once: nothing may keep a copy.
  res.setHeader("Cache-Control", "no-store");
  res.type("html");
}

// ---- routes -------------------------------------------------------------------

/** 43 URL-safe characters from 256 random bits: unguessable. */
const newPageToken = () => newSecret("");

export function publishRoutes(app: Express, { db, requireSession, publishUrl, reportEmail }: PublishOptions) {
  const fail = (res: Response, status: number, message: string) => void res.status(status).json({ error: message });
  // Each publish is a new public URL: enough for real use, not for spinning up pages in bulk.
  const perUser = new RateLimiter(30, 86_400_000);
  const pageUrl = (token: string) => `${publishUrl}/p/${token}`;

  /** What the share sheet shows about the note's page. */
  const info = (noteId: string) => {
    const link = db.publishedLink(noteId);
    return {
      published: link ? { url: pageUrl(link.token), createdAt: link.createdAt, views: link.views } : null,
      takenDown: !link && db.publishTakenDown(noteId),
    };
  };
  const ownerOnly = (noteId: string, userId: string, res: Response) => {
    const role = db.roleOf(noteId, userId);
    if (!role) return fail(res, 404, "Note not found."), false;
    if (role !== "owner") return fail(res, 403, "Only the note's owner can publish it."), false;
    return true;
  };

  app.get("/api/notes/:id/publish", requireSession, (req, res) => {
    const noteId = String(req.params.id);
    if (ownerOnly(noteId, res.locals.userId, res)) res.json(info(noteId));
  });

  app.post("/api/notes/:id/publish", requireSession, (req, res) => {
    const noteId = String(req.params.id);
    const me: string = res.locals.userId;
    if (!ownerOnly(noteId, me, res)) return;
    if (db.publishedLink(noteId)) return void res.json(info(noteId));
    if (db.publishTakenDown(noteId)) return fail(res, 403, "This note's page was taken down, so it can't be published again.");
    if (db.getNote(me, noteId)?.trashedAt) return fail(res, 400, "Restore the note from the trash to publish it.");
    const wait = perUser.hit(me);
    if (wait) return fail(res, 429, "You've published a lot of pages today. Try again tomorrow.");
    db.publish(noteId, me, newPageToken());
    res.json(info(noteId));
  });

  app.delete("/api/notes/:id/publish", requireSession, (req, res) => {
    const noteId = String(req.params.id);
    if (!ownerOnly(noteId, res.locals.userId, res)) return;
    db.unpublish(noteId);
    res.json(info(noteId));
  });

  app.get("/p/:token", (req, res) => {
    pageHeaders(res);
    const token = String(req.params.token);
    const page = /^[\w-]{16,64}$/.test(token) ? db.viewPublished(token, req.method === "GET") : undefined;
    if (!page) return void res.status(404).send(notFoundPage);
    res.send(renderPublishedPage(page.body, page.updatedAt, reportEmail, pageUrl(token)));
  });
}

/**
 * With pages on their own domain: that domain serves pages and nothing else (not the app, not the
 * API), and a page link on the app's domain moves to it. Without one, a no-op.
 */
export function publishHostGuard(publicUrl: string, publishUrl: string): RequestHandler {
  const pageHost = new URL(publishUrl).host;
  const appHost = new URL(publicUrl).host;
  if (pageHost === appHost) return (_req, _res, next) => next();
  return (req, res, next) => {
    const host = req.get("x-forwarded-host") ?? req.get("host") ?? "";
    const isPage = req.path.startsWith("/p/");
    if (host === pageHost) {
      if (isPage && (req.method === "GET" || req.method === "HEAD")) return next();
      return void res.status(404).type("text").send("Not found");
    }
    if (isPage) return void res.redirect(308, `${publishUrl}${req.originalUrl}`);
    next();
  };
}
