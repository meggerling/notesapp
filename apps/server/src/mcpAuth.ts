// OAuth 2.1 for AI connectors: how ChatGPT apps and Claude connectors sign in to ProperNotes.
//
// The MCP SDK's router does the protocol: metadata discovery, dynamic client registration, PKCE checks and
// the token endpoint. This file is what it can't know: where clients, codes and tokens are kept, and how a
// person signs in and says yes. The flow:
//
//   1. The app registers itself (POST /register) and sends the person to GET /authorize.
//   2. authorize() parks the request and redirects to /oauth/consent, a small page on this server.
//   3. The page signs the person in (or uses their web-app session) and asks: allow this app?
//   4. "Allow" turns the parked request into a one-time code and sends the browser back to the app,
//      which swaps the code for an access token and a refresh token at POST /token.
//   5. Calls to /mcp carry the access token; it lasts an hour, then the app refreshes it.

import express, { type NextFunction, type Request, type Response, type Router } from "express";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { InvalidGrantError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { Assistant } from "@quill/shared";
import { newSecret, sha256 } from "./auth.ts";
import type { NotesDB } from "./db.ts";

export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 90 * 86_400_000;
const REQUEST_TTL_MS = 10 * 60_000;
const CODE_TTL_MS = 5 * 60_000;
/** The one scope there is: read and write the person's notes. */
export const SCOPE = "notes";

/** What a parked authorize request or a code remembers. */
interface Pending {
  state?: string;
  scopes: string[];
  codeChallenge: string;
  redirectUri: string;
  resource: string | null;
}

/** Which assistant an app is, from the name it registered with, so its edits are credited to it. */
export function assistantFromClientName(name: string | undefined): Assistant | undefined {
  const s = (name ?? "").toLowerCase();
  if (s.includes("chatgpt") || s.includes("openai")) return "chatgpt";
  if (s.includes("claude") || s.includes("anthropic")) return "claude";
  return undefined;
}

/** Same URL, give or take a trailing slash or fragment. */
const sameResource = (a: string, b: string) => {
  const norm = (u: string) => {
    const x = new URL(u);
    x.hash = "";
    return x.href.replace(/\/$/, "");
  };
  try {
    return norm(a) === norm(b);
  } catch {
    return false;
  }
};

export class NotesOAuthProvider implements OAuthServerProvider {
  constructor(
    private db: NotesDB,
    /** The MCP endpoint's URL. Tokens asked for a different resource are refused. */
    private resourceUrl: string,
  ) {}

  get clientsStore(): OAuthRegisteredClientsStore {
    return {
      getClient: (clientId) => this.db.getOAuthClient(clientId) as OAuthClientInformationFull | undefined,
      registerClient: (client) => {
        const full = client as OAuthClientInformationFull;
        this.db.putOAuthClient(full.client_id, full);
        return full;
      },
    };
  }

  client(clientId: string): OAuthClientInformationFull | undefined {
    return this.db.getOAuthClient(clientId) as OAuthClientInformationFull | undefined;
  }

  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    if (params.resource && !sameResource(params.resource.href, this.resourceUrl)) {
      const back = new URL(params.redirectUri);
      back.searchParams.set("error", "invalid_target");
      back.searchParams.set("error_description", "This server only grants access to its own MCP endpoint.");
      if (params.state) back.searchParams.set("state", params.state);
      return void res.redirect(302, back.href);
    }
    const id = newSecret("pnq_");
    const pending: Pending = {
      state: params.state,
      scopes: params.scopes?.length ? params.scopes : [SCOPE],
      codeChallenge: params.codeChallenge,
      redirectUri: params.redirectUri,
      resource: params.resource?.href ?? null,
    };
    this.db.putOAuthRequest(sha256(id), client.client_id, pending, Date.now() + REQUEST_TTL_MS);
    res.redirect(302, `/oauth/consent?request=${encodeURIComponent(id)}`);
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    const c = this.db.oauthCode(sha256(code));
    if (!c || c.clientId !== client.client_id) throw new InvalidGrantError("Invalid or expired authorization code");
    return (c.params as Pending).codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    // Used up whatever happens next, so a code can never be tried twice.
    const c = this.db.oauthCode(sha256(code), true);
    if (!c || c.clientId !== client.client_id) throw new InvalidGrantError("Invalid or expired authorization code");
    const p = c.params as Pending;
    if (redirectUri !== undefined && redirectUri !== p.redirectUri) throw new InvalidGrantError("redirect_uri doesn't match");
    if (resource && p.resource && !sameResource(resource.href, p.resource)) throw new InvalidGrantError("resource doesn't match");
    return this.issue(newSecret("g_"), client.client_id, c.userId, p.scopes, p.resource);
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const r = this.db.oauthToken(sha256(refreshToken), "refresh");
    if (!r || r.clientId !== client.client_id) throw new InvalidGrantError("Invalid or expired refresh token");
    if (resource && r.resource && !sameResource(resource.href, r.resource)) throw new InvalidGrantError("resource doesn't match");
    // Narrowing is allowed; widening isn't.
    const granted = scopes?.length ? scopes.filter((s) => r.scopes.includes(s)) : r.scopes;
    // Rotate: the old refresh token and any access tokens from it stop working.
    this.db.revokeOAuthGrant(r.grantId);
    return this.issue(r.grantId, client.client_id, r.userId, granted.length ? granted : r.scopes, r.resource);
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const t = this.db.oauthToken(sha256(token), "access");
    if (!t) throw new InvalidTokenError("Invalid or expired access token");
    if (t.resource && !sameResource(t.resource, this.resourceUrl)) throw new InvalidTokenError("Token is for another resource");
    return {
      token,
      clientId: t.clientId,
      scopes: t.scopes,
      expiresAt: Math.floor(t.expiresAt / 1000),
      resource: t.resource ? new URL(t.resource) : undefined,
      extra: { userId: t.userId, assistant: assistantFromClientName(this.client(t.clientId)?.client_name) },
    };
  }

  async revokeToken(client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const hash = sha256(request.token);
    const t = this.db.oauthToken(hash, "refresh") ?? this.db.oauthToken(hash, "access");
    if (t && t.clientId === client.client_id) this.db.revokeOAuthGrant(t.grantId);
  }

  private issue(grantId: string, clientId: string, userId: string, scopes: string[], resource: string | null): OAuthTokens {
    const access = newSecret("pna_");
    const refresh = newSecret("pnr_");
    const now = Date.now();
    const base = { grantId, clientId, userId, scopes, resource };
    this.db.putOAuthToken({ ...base, tokenHash: sha256(access), kind: "access", expiresAt: now + ACCESS_TTL_MS });
    this.db.putOAuthToken({ ...base, tokenHash: sha256(refresh), kind: "refresh", expiresAt: now + REFRESH_TTL_MS });
    return {
      access_token: access,
      token_type: "bearer",
      expires_in: ACCESS_TTL_MS / 1000,
      refresh_token: refresh,
      scope: scopes.join(" "),
    };
  }

  /** "Allow": turns a parked request into a code and says where to send the browser. */
  approve(requestId: string, userId: string): string | undefined {
    const req = this.db.oauthRequest(sha256(requestId), true);
    if (!req || !this.client(req.clientId)) return undefined;
    const p = req.params as Pending;
    const code = newSecret("pnc_");
    this.db.putOAuthCode(sha256(code), req.clientId, userId, p, Date.now() + CODE_TTL_MS);
    const back = new URL(p.redirectUri);
    back.searchParams.set("code", code);
    if (p.state) back.searchParams.set("state", p.state);
    return back.href;
  }

  /** "Don't allow": tells the app no. */
  deny(requestId: string): string | undefined {
    const req = this.db.oauthRequest(sha256(requestId), true);
    if (!req) return undefined;
    const p = req.params as Pending;
    const back = new URL(p.redirectUri);
    back.searchParams.set("error", "access_denied");
    back.searchParams.set("error_description", "The person declined to connect ProperNotes.");
    if (p.state) back.searchParams.set("state", p.state);
    return back.href;
  }

  /** What the consent page shows about a parked request. */
  describe(requestId: string): { app: string; site: string } | undefined {
    const req = this.db.oauthRequest(sha256(requestId));
    const client = req && this.client(req.clientId);
    if (!req || !client) return undefined;
    return { app: client.client_name?.trim() || "An app", site: new URL((req.params as Pending).redirectUri).host };
  }
}

/**
 * The consent page and the calls it makes. Answering needs a ProperNotes session (the same bearer token
 * the web app uses), so nothing here works from a cookie and there's no cross-site request to forge.
 */
export function consentRoutes(
  provider: NotesOAuthProvider,
  requireSession: (req: Request, res: Response, next: NextFunction) => void,
): Router {
  const r = express.Router();
  const noStore = (res: Response) => res.setHeader("Cache-Control", "no-store");

  r.get("/oauth/consent", (_req, res) => {
    noStore(res);
    // The request id is in the URL: never send it on as a referrer, and never show this page in a frame.
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    );
    res.type("html").send(CONSENT_PAGE);
  });

  r.get("/oauth/consent/info", (req, res) => {
    noStore(res);
    const info = typeof req.query.request === "string" ? provider.describe(req.query.request) : undefined;
    if (!info) return void res.status(404).json({ error: "expired" });
    res.json(info);
  });

  r.post("/oauth/consent/answer", requireSession, (req, res) => {
    noStore(res);
    const { request, allow } = req.body ?? {};
    if (typeof request !== "string" || typeof allow !== "boolean") return void res.status(400).json({ error: "bad_request" });
    const redirect = allow ? provider.approve(request, res.locals.userId) : provider.deny(request);
    if (!redirect) return void res.status(404).json({ error: "expired" });
    res.json({ redirect });
  });

  return r;
}

// The page is self-contained: no build step, no web-app bundle, so it loads fast in the browser tab or
// popup the assistant opens. If the person already uses ProperNotes on the web in this browser, it reuses
// that session; otherwise it signs in for this one answer without signing the browser in.
const CONSENT_PAGE = /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Connect to ProperNotes</title>
<style>
  :root { --paper: #f7f4ee; --card: #fffdf9; --ink: #1f2328; --muted: #6b6f76; --line: #e4ded3; --accent: #2c6870; --danger: #a23b2f; }
  @media (prefers-color-scheme: dark) {
    :root { --paper: #15181b; --card: #1d2125; --ink: #ecebe7; --muted: #a2a6ad; --line: #30353a; --accent: #6cc3c9; --danger: #e0806f; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    background: var(--paper); color: var(--ink); font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
  main { width: 100%; max-width: 400px; background: var(--card); border: 1px solid var(--line); border-radius: 16px; padding: 28px; }
  .brand { font-weight: 650; color: var(--accent); letter-spacing: -0.01em; margin-bottom: 18px; }
  h1 { font-size: 21px; line-height: 1.3; margin: 0 0 8px; letter-spacing: -0.01em; }
  p { margin: 0 0 14px; color: var(--muted); }
  ul { margin: 0 0 20px; padding-left: 20px; color: var(--muted); }
  label { display: block; font-size: 14px; font-weight: 550; margin: 12px 0 6px; }
  input { width: 100%; font: inherit; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--line); background: var(--paper); color: var(--ink); }
  input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  button { font: inherit; font-weight: 600; width: 100%; padding: 11px 14px; border-radius: 10px; border: 1px solid transparent; cursor: pointer; margin-top: 10px; }
  .primary { background: var(--accent); color: var(--card); }
  .secondary { background: transparent; color: var(--ink); border-color: var(--line); }
  .link { background: none; border: none; color: var(--accent); width: auto; padding: 0; margin: 14px 0 0; font-weight: 500; }
  button:disabled { opacity: 0.6; cursor: default; }
  .error { color: var(--danger); font-size: 14px; margin-top: 12px; }
  .who { font-size: 14px; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<main>
  <div class="brand">ProperNotes</div>

  <section id="loading"><p>Loading…</p></section>

  <section id="gone" hidden>
    <h1>This link has expired</h1>
    <p>Go back to the app you were connecting and try again.</p>
  </section>

  <section id="signin" hidden>
    <h1><span class="app-name">An app</span> wants to connect to ProperNotes</h1>
    <p>Sign in to choose whether to allow it.</p>
    <form id="signin-form">
      <label for="username">Email or username</label>
      <input id="username" autocomplete="username" required autofocus>
      <label for="password">Password</label>
      <input id="password" type="password" autocomplete="current-password" required>
      <button class="primary" type="submit">Continue</button>
    </form>
    <p class="who" style="margin-top:14px">Signed up with Apple or Google? Sign in to ProperNotes on the web in this browser first, then come back to this page.</p>
  </section>

  <section id="consent" hidden>
    <h1>Allow <span class="app-name">this app</span> to use your notes?</h1>
    <p>It will be able to:</p>
    <ul>
      <li>search and read your notes and folders</li>
      <li>create, change and move notes, and move them to the Trash</li>
    </ul>
    <p class="who">Signed in as <strong id="who"></strong>. After allowing, you'll go back to <strong id="site"></strong>.</p>
    <button class="primary" id="allow">Allow</button>
    <button class="secondary" id="deny">Don't allow</button>
    <button class="link" id="switch">Use a different account</button>
  </section>

  <div class="error" id="error" role="alert" hidden></div>
</main>
<script>
(() => {
  const request = new URLSearchParams(location.search).get("request") || "";
  const $ = (id) => document.getElementById(id);
  const show = (id) => { for (const s of ["loading", "gone", "signin", "consent"]) $(s).hidden = s !== id; };
  const error = (msg) => { $("error").textContent = msg || ""; $("error").hidden = !msg; };
  let token = "";

  // The web app's session, if this browser is signed in to ProperNotes on this server.
  try {
    const saved = JSON.parse(localStorage.getItem("quill.settings") || "{}");
    const sameServer = !saved.serverUrl || new URL(saved.serverUrl, location.href).origin === location.origin;
    if (saved.token && sameServer) token = saved.token;
  } catch {}

  const api = async (path, opts = {}) => {
    const headers = { "Content-Type": "application/json" };
    if (opts.auth && token) headers.Authorization = "Bearer " + token;
    const res = await fetch(path, { method: opts.body ? "POST" : "GET", headers, body: opts.body && JSON.stringify(opts.body) });
    let data = {};
    try { data = await res.json(); } catch {}
    return { ok: res.ok, status: res.status, data };
  };

  async function askOrSignIn() {
    if (token) {
      const me = await api("/api/me", { auth: true });
      if (me.ok) {
        $("who").textContent = me.data.user.email || me.data.user.username;
        return show("consent");
      }
      token = "";
    }
    show("signin");
  }

  async function start() {
    const info = await api("/oauth/consent/info?request=" + encodeURIComponent(request));
    if (!info.ok) return show("gone");
    for (const el of document.querySelectorAll(".app-name")) el.textContent = info.data.app;
    $("site").textContent = info.data.site;
    await askOrSignIn();
  }

  $("signin-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    error("");
    const button = e.target.querySelector("button");
    button.disabled = true;
    const r = await api("/api/auth/login", { body: { username: $("username").value, password: $("password").value } });
    button.disabled = false;
    if (!r.ok) return error(r.data.error || "Couldn't sign in. Please try again.");
    token = r.data.token;
    $("password").value = "";
    await askOrSignIn();
  });

  async function answer(allow) {
    error("");
    $("allow").disabled = $("deny").disabled = true;
    const r = await api("/oauth/consent/answer", { auth: true, body: { request, allow } });
    if (r.ok) return location.replace(r.data.redirect);
    $("allow").disabled = $("deny").disabled = false;
    if (r.status === 404) return show("gone");
    if (r.status === 401) { token = ""; return show("signin"); }
    error("Something went wrong. Please try again.");
  }
  $("allow").addEventListener("click", () => answer(true));
  $("deny").addEventListener("click", () => answer(false));
  $("switch").addEventListener("click", () => { token = ""; error(""); show("signin"); });

  start().catch(() => error("Couldn't reach ProperNotes. Check your connection and reload."));
})();
</script>
</body>
</html>`;
