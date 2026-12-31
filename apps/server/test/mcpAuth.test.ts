// OAuth for AI connectors, driven the way ChatGPT and Claude drive it: the MCP SDK's own client-side
// helpers do discovery, registration, PKCE and the token calls; the test plays the person on the consent page.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  discoverAuthorizationServerMetadata,
  discoverOAuthProtectedResourceMetadata,
  exchangeAuthorization,
  refreshAuthorization,
  registerClient,
  startAuthorization,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type { AuthorizationServerMetadata, OAuthClientInformationFull } from "@modelcontextprotocol/sdk/shared/auth.js";
import { NotesDB } from "../src/db.ts";
import { createApp } from "../src/app.ts";
import { sha256 } from "../src/auth.ts";
import { ROTATION_GRACE_MS } from "../src/mcpAuth.ts";
import type { OAuthProvider, ProviderProfile } from "../src/oauth.ts";

/** Stands in for Google: the "code" handed to the callback is the profile Google would return, as JSON. */
const fakeGoogle: OAuthProvider = {
  id: "google",
  name: "Google",
  autoLinkByEmail: true,
  authorizationUrl(state, codeVerifier, nonce) {
    const u = new URL("https://google.test/authorize");
    u.searchParams.set("state", state);
    u.searchParams.set("nonce", nonce);
    u.searchParams.set("verifier", codeVerifier);
    return u;
  },
  async profile(code, codeVerifier, nonce) {
    const { profile, nonce: n, verifier } = JSON.parse(code);
    if (n !== nonce || verifier !== codeVerifier) throw new Error("nonce or verifier mismatch");
    return profile as ProviderProfile;
  },
};

const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";

let server: Server;
let base = "";
let mcpUrl = "";
let metadata: AuthorizationServerMetadata;
const db = new NotesDB(":memory:");
const lines: string[] = [];

before(async () => {
  // OAuth needs publicUrl to be the address clients really reach, so listen first, then build the app.
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  mcpUrl = `${base}/mcp`;
  const app = createApp({
    db,
    publicUrl: base,
    mcpLog: (l) => lines.push(l),
    rateLimits: { perIp: 10_000, perUsername: 10 },
    oauth: { rateLimits: false },
    oauthProviders: [fakeGoogle],
  });
  server.on("request", app);
});
after(() => server.close());

const call = async (path: string, init: { method?: string; body?: unknown; token?: string } = {}) => {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const res = await fetch(base + path, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers,
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, data: res.status === 204 ? null : ((await res.json()) as any) };
};

const signup = async (username: string) =>
  (await call("/api/auth/signup", { body: { username, password: "longenough" } })).data.token as string;

const register = (name = "ChatGPT") =>
  registerClient(base, {
    metadata,
    clientMetadata: {
      client_name: name,
      redirect_uris: [REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "client_secret_post",
    },
  });

/** Starts authorizing like an assistant would, and returns the consent page's request id. */
async function begin(client: OAuthClientInformationFull, state = "st-123") {
  const { authorizationUrl, codeVerifier } = await startAuthorization(base, {
    metadata,
    clientInformation: client,
    redirectUrl: REDIRECT,
    scope: "notes",
    state,
    resource: mcpUrl,
  });
  const res = await fetch(authorizationUrl, { redirect: "manual" });
  assert.equal(res.status, 302);
  const consent = new URL(res.headers.get("location")!, base);
  assert.equal(consent.pathname, "/oauth/consent");
  return { request: consent.searchParams.get("request")!, codeVerifier };
}

/** Plays the person: answers on the consent page, returns where the browser is sent back to. */
async function answer(request: string, session: string, allow: boolean) {
  const r = await call("/oauth/consent/answer", { body: { request, allow }, token: session });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return new URL(r.data.redirect);
}

/** The whole dance: register, authorize, allow, swap the code. */
async function connect(session: string, name = "ChatGPT") {
  const client = await register(name);
  const { request, codeVerifier } = await begin(client);
  const back = await answer(request, session, true);
  const tokens = await exchangeAuthorization(base, {
    metadata,
    clientInformation: client,
    authorizationCode: back.searchParams.get("code")!,
    codeVerifier,
    redirectUri: REDIRECT,
    resource: mcpUrl,
  });
  return { client, tokens, codeVerifier, code: back.searchParams.get("code")! };
}

async function mcp(token: string) {
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }),
  );
  return client;
}
const parse = (r: any) => JSON.parse(r.content[0].text);

describe("OAuth for AI connectors", () => {
  test("discovery: /mcp points unauthenticated clients at the authorization server", async () => {
    const res = await fetch(mcpUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401);
    assert.equal(
      res.headers.get("www-authenticate"),
      `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
    );

    const resource = await discoverOAuthProtectedResourceMetadata(mcpUrl);
    assert.equal(resource.resource, mcpUrl);
    assert.deepEqual(resource.authorization_servers, [`${base}/`]);

    metadata = (await discoverAuthorizationServerMetadata(base))!;
    assert.equal(metadata.registration_endpoint, `${base}/register`);
    assert.ok(metadata.code_challenge_methods_supported?.includes("S256"));
    assert.deepEqual(metadata.scopes_supported, ["notes"]);
  });

  test("the consent page is locked down and names the app and where it goes back to", async () => {
    const client = await register();
    const { request } = await begin(client);
    const page = await fetch(`${base}/oauth/consent?request=${request}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.match(await page.text(), /Allow <span class="app-name">/);

    assert.deepEqual((await call(`/oauth/consent/info?request=${request}`)).data, { app: "ChatGPT", site: "chatgpt.com" });
    assert.equal((await call("/oauth/consent/info?request=nope")).status, 404);
    // Answering needs a ProperNotes session.
    assert.equal((await call("/oauth/consent/answer", { body: { request, allow: true } })).status, 401);
  });

  test("allow → code → tokens → MCP calls, credited to the app", async () => {
    const session = await signup("olga");
    const { tokens } = await connect(session);
    assert.match(tokens.access_token, /^pna_/);
    assert.match(tokens.refresh_token!, /^pnr_/);
    assert.equal(tokens.expires_in, 3600);
    assert.equal(tokens.scope, "notes");

    const client = await mcp(tokens.access_token);
    const made = parse(await client.callTool({ name: "create_note", arguments: { title: "From ChatGPT", content: "hi" } }));
    await client.close();
    // The note is the person's, and marked as written by ChatGPT (from the name the app registered with).
    const pulled = (await call("/api/sync?since=0", { token: session })).data;
    const note = pulled.notes.find((n: any) => n.id === made.created.id);
    assert.equal(note.editedBy, "chatgpt");
  });

  test("the browser goes back with the code and the app's state", async () => {
    const session = await signup("pavel");
    const client = await register();
    const { request } = await begin(client, "state-xyz");
    const back = await answer(request, session, true);
    assert.equal(back.origin + back.pathname, REDIRECT);
    assert.equal(back.searchParams.get("state"), "state-xyz");
    assert.match(back.searchParams.get("code")!, /^pnc_/);
    // A request can be answered only once.
    assert.equal((await call("/oauth/consent/answer", { body: { request, allow: true }, token: session })).status, 404);
  });

  test("don't allow: the app is told access_denied", async () => {
    const session = await signup("quinn");
    const client = await register();
    const { request } = await begin(client, "s1");
    const back = await answer(request, session, false);
    assert.equal(back.searchParams.get("error"), "access_denied");
    assert.equal(back.searchParams.get("state"), "s1");
    assert.equal(back.searchParams.get("code"), null);
  });

  test("codes are single-use and need the right PKCE verifier and client", async () => {
    const session = await signup("rosa");
    const { client, code, codeVerifier } = await connect(session);
    // Used once already by connect().
    await assert.rejects(
      exchangeAuthorization(base, { metadata, clientInformation: client, authorizationCode: code, codeVerifier, redirectUri: REDIRECT }),
    );

    const client2 = await register();
    const { request, codeVerifier: verifier2 } = await begin(client2);
    const code2 = (await answer(request, session, true)).searchParams.get("code")!;
    await assert.rejects(
      exchangeAuthorization(base, {
        metadata,
        clientInformation: client2,
        authorizationCode: code2,
        codeVerifier: verifier2 + "x",
        redirectUri: REDIRECT,
      }),
    );
    // Another app can't use this app's code.
    const other = await register("Someone else");
    await assert.rejects(
      exchangeAuthorization(base, {
        metadata,
        clientInformation: other,
        authorizationCode: code2,
        codeVerifier: verifier2,
        redirectUri: REDIRECT,
      }),
    );
  });

  /** Makes a token look as if it was issued a while ago. */
  const age = (token: string, ms: number) =>
    (db as any).db.prepare("UPDATE oauth_tokens SET created_at = created_at - ? WHERE token_hash = ?").run(ms, sha256(token));
  const expiry = (token: string) =>
    (db as any).db.prepare("SELECT expires_at FROM oauth_tokens WHERE token_hash = ?").get(sha256(token))?.expires_at as number;

  test("refreshing rotates both tokens; the old ones end once a new one is used", async () => {
    const session = await signup("sam");
    const { client, tokens } = await connect(session);
    age(tokens.access_token, 30 * 60_000);
    age(tokens.refresh_token!, 30 * 60_000);
    const refresh = (refreshToken: string) => refreshAuthorization(base, { metadata, clientInformation: client, refreshToken });

    // The answer got lost: the app still has the old token, and can use it again, whenever that is.
    const lost = await refresh(tokens.refresh_token!);
    const fresh = await refresh(tokens.refresh_token!);
    assert.notEqual(fresh.access_token, tokens.access_token);
    assert.notEqual(fresh.refresh_token, tokens.refresh_token);
    assert.ok(expiry(tokens.refresh_token!) > Date.now() + 86_400_000);

    // Using a new token retires the old ones, after a minute for calls already under way.
    await (await mcp(fresh.access_token)).close();
    for (const old of [tokens.access_token, tokens.refresh_token!]) assert.ok(expiry(old) <= Date.now() + ROTATION_GRACE_MS);
    (db as any).db.prepare("UPDATE oauth_tokens SET expires_at = ? WHERE token_hash IN (?, ?)").run(Date.now() - 1, sha256(tokens.access_token), sha256(tokens.refresh_token!));
    await assert.rejects(mcp(tokens.access_token));
    await assert.rejects(refresh(tokens.refresh_token!));

    // Of two refreshes made at the same moment, the app may have kept either.
    await refresh(lost.refresh_token!);
    await refresh(fresh.refresh_token!);
    assert.equal((await call("/api/connected-apps", { token: session })).data.length, 1);
  });

  test("connected apps can be listed and disconnected", async () => {
    const session = await signup("tara");
    const { tokens } = await connect(session, "Claude");
    const apps = (await call("/api/connected-apps", { token: session })).data;
    assert.equal(apps.length, 1);
    assert.equal(apps[0].name, "Claude");

    // Someone else can't disconnect it.
    const mallory = await signup("mallory");
    assert.equal((await call(`/api/connected-apps/${apps[0].id}`, { method: "DELETE", token: mallory })).status, 404);

    assert.equal((await call(`/api/connected-apps/${apps[0].id}`, { method: "DELETE", token: session })).status, 204);
    await assert.rejects(mcp(tokens.access_token));
    assert.deepEqual((await call("/api/connected-apps", { token: session })).data, []);
  });

  test("deleting the account revokes its apps", async () => {
    const session = await signup("uma");
    const { tokens } = await connect(session);
    assert.equal((await call("/api/me", { method: "DELETE", body: { password: "longenough" }, token: session })).status, 204);
    await assert.rejects(mcp(tokens.access_token));
  });

  test("connector links keep working, and a wrong one isn't treated as a sign-in prompt", async () => {
    const session = await signup("vera");
    const { key } = (await call("/api/connector-key", { body: {}, token: session })).data;
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${mcpUrl}/${key}`)));
    await client.close();

    const res = await fetch(`${mcpUrl}/wrong-key`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("www-authenticate"), null);
  });

  test("the bearer scheme is case-insensitive", async () => {
    const { tokens } = await connect(await signup("wanda"));
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `bearer ${tokens.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(res.status, 200);
  });

  test("a server fault while checking a token is a 500, not a sign-out", async () => {
    const { tokens } = await connect(await signup("xena"));
    const real = db.oauthToken;
    db.oauthToken = () => {
      throw new Error("database is locked");
    };
    try {
      const res = await fetch(mcpUrl, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokens.access_token}` }, body: "{}" });
      assert.equal(res.status, 500);
      assert.equal(((await res.json()) as any).error.code, -32603);
    } finally {
      db.oauthToken = real;
    }
  });

  test("discovery: the other usual addresses work, and unknown ones are a JSON 404", async () => {
    const get = async (p: string) => {
      const res = await fetch(`${base}/.well-known/${p}`);
      return { status: res.status, data: (await res.json()) as any };
    };
    assert.equal((await get("oauth-protected-resource")).data.resource, mcpUrl);
    assert.equal((await get("oauth-authorization-server/mcp")).data.token_endpoint, `${base}/token`);
    assert.equal((await get("openid-configuration")).status, 404);
    assert.equal((await get("oauth-protected-resource/mcp/some-key")).status, 404);
  });

  test("OAuth calls are logged with their error, never their secrets", async () => {
    const client = await register();
    await assert.rejects(refreshAuthorization(base, { metadata, clientInformation: client, refreshToken: "pnr_secret" }));
    assert.ok(lines.some((l) => /^oauth 400 POST \/token refresh_token invalid_grant \d+ms/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /^oauth 201 POST \/register \d+ms/.test(l)), lines.join("\n"));
    assert.ok(lines.every((l) => !/pn[arqc]_|\?/.test(l)), lines.join("\n"));
  });

  test("an unknown bearer token gets invalid_token", async () => {
    const res = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer pna_nope" },
      body: "{}",
    });
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate")!, /^Bearer error="invalid_token", resource_metadata=/);
  });

  test("Continue with Google: the provider brings the browser back to the consent page, signed in", async () => {
    const client = await register();
    const { request } = await begin(client, "g-state");
    const consentUrl = `${base}/oauth/consent?request=${encodeURIComponent(request)}`;

    // The page offers the providers the server has set up.
    assert.deepEqual((await call("/api/auth/config")).data.providers, [{ id: "google", name: "Google" }]);

    // It starts Google with itself as the way back (same site, so allowed)...
    const started = await call("/api/auth/oauth/google/start", { body: { returnTo: consentUrl } });
    assert.equal(started.status, 200);
    const g = new URL(started.data.url).searchParams;
    // ...and Google sends the browser back there with a one-time login code in the fragment.
    const profile = { subject: "g-123", email: "wren@example.com", emailVerified: true, name: "Wren" };
    const code = JSON.stringify({ profile, nonce: g.get("nonce"), verifier: g.get("verifier") });
    const cb = await fetch(`${base}/api/auth/oauth/google/callback?state=${encodeURIComponent(g.get("state")!)}&code=${encodeURIComponent(code)}`, {
      redirect: "manual",
    });
    assert.equal(cb.status, 303);
    const back = new URL(cb.headers.get("location")!);
    assert.equal(back.origin + back.pathname + back.search, consentUrl, "back to the same consent request");
    const loginCode = new URLSearchParams(back.hash.slice(1)).get("login_code")!;
    assert.ok(loginCode);

    // The page swaps the code for a session, answers, then signs that session out.
    const session = (await call("/api/auth/exchange", { body: { code: loginCode } })).data.token as string;
    const answered = await answer(request, session, true);
    assert.equal(answered.searchParams.get("state"), "g-state");
    assert.ok(answered.searchParams.get("code"));
    assert.equal((await call("/api/auth/logout", { body: {}, token: session })).status, 204);
    assert.equal((await call("/api/me", { token: session })).status, 401);
  });

  test("the consent page knows how to sign in with a provider and clean up after itself", async () => {
    const html = await (await fetch(`${base}/oauth/consent?request=x`)).text();
    assert.match(html, /\/api\/auth\/config/);
    assert.match(html, /login_code/);
    assert.match(html, /history\.replaceState/, "the login code is taken out of the address bar");
    assert.match(html, /\/api\/auth\/logout/);
  });
});
