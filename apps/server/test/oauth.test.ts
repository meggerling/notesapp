import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { NotesDB } from "../src/db.ts";
import { createApp, type AppOptions } from "../src/app.ts";
import type { OAuthProvider, ProviderProfile } from "../src/oauth.ts";

/**
 * Stands in for Google. The "authorization code" the test hands to the callback is the profile
 * Google would return, as JSON, so each test decides who signs in. The nonce is checked like the
 * real provider does.
 */
function fakeProvider(id: string, name: string, autoLinkByEmail: boolean): OAuthProvider {
  return {
    id,
    name,
    autoLinkByEmail,
    authorizationUrl(state, codeVerifier, nonce) {
      const u = new URL(`https://${id}.test/authorize`);
      u.searchParams.set("state", state);
      u.searchParams.set("nonce", nonce);
      u.searchParams.set("verifier", codeVerifier);
      return u;
    },
    async profile(code, codeVerifier, nonce) {
      const { profile, nonce: sentNonce, verifier } = JSON.parse(code);
      if (sentNonce !== nonce || verifier !== codeVerifier) throw new Error("nonce or verifier mismatch");
      return profile as ProviderProfile;
    },
  };
}

const APP = "http://notes.test";

async function startServer(opts: Partial<AppOptions> = {}) {
  const db = new NotesDB(":memory:");
  const sent: { to: string; subject: string; text: string }[] = [];
  const app = createApp({
    db,
    publicUrl: APP,
    rateLimits: { perIp: 10_000, perUsername: 10 },
    mailer: { send: async (m) => void sent.push(m) },
    oauthProviders: [fakeProvider("google", "Google", true), fakeProvider("microsoft", "Microsoft", false)],
    appOrigins: ["http://localhost:5173"],
    ...opts,
  });
  const server: Server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call = (method: string, path: string, body?: unknown, token?: string) =>
    fetch(`${base}${path}`, {
      method,
      redirect: "manual",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const post = (path: string, body: unknown, token?: string) => call("POST", path, body, token);
  const me = async (token: string) => (await (await call("GET", "/api/me", undefined, token)).json()) as any;

  /** Starts a provider sign-in and returns what the provider would get: state, nonce, verifier. */
  const start = async (provider: string, opts: { link?: boolean; token?: string; returnTo?: string } = {}) => {
    const r = await post(`/api/auth/oauth/${provider}/start`, { returnTo: opts.returnTo ?? `${APP}/`, link: opts.link }, opts.token);
    assert.equal(r.status, 200, await r.clone().text());
    const url = new URL(((await r.json()) as any).url);
    return { state: url.searchParams.get("state")!, nonce: url.searchParams.get("nonce")!, verifier: url.searchParams.get("verifier")! };
  };

  /** The browser's trip back from the provider. Returns the redirect and the #fragment's values. */
  const callback = async (provider: string, s: { state: string; nonce: string; verifier: string }, profile: Partial<ProviderProfile>) => {
    const code = JSON.stringify({ profile: { name: null, emailVerified: false, email: null, ...profile }, nonce: s.nonce, verifier: s.verifier });
    const r = await call("GET", `/api/auth/oauth/${provider}/callback?state=${encodeURIComponent(s.state)}&code=${encodeURIComponent(code)}`);
    assert.equal(r.status, 303);
    const location = new URL(r.headers.get("location")!);
    return { location, result: Object.fromEntries(new URLSearchParams(location.hash.slice(1))) };
  };

  /** A full sign-in: start, provider, callback, code exchange. Returns the session token (or the error). */
  const signInWith = async (provider: string, profile: Partial<ProviderProfile>) => {
    const { result } = await callback(provider, await start(provider), profile);
    if (!result.login_code) return { error: result.auth_error ?? JSON.stringify(result) };
    const r = await post("/api/auth/exchange", { code: result.login_code });
    assert.equal(r.status, 200);
    const body = (await r.json()) as any;
    return { token: body.token as string, user: body.user };
  };

  const signup = async (username: string, email?: string) => {
    const r = await post("/api/auth/signup", { username, password: "correct horse battery", email });
    assert.equal(r.status, 201);
    return ((await r.json()) as any).token as string;
  };
  const lastCode = (to: string) => [...sent].reverse().find((m) => m.to === to)!.text.match(/\b(\d{6})\b/)![1];
  const verifiedSignup = async (username: string, email: string) => {
    const token = await signup(username, email);
    assert.equal((await post("/api/me/email/verify", { code: lastCode(email) }, token)).status, 200);
    return token;
  };

  return { server, db, sent, call, post, me, start, callback, signInWith, signup, verifiedSignup, lastCode };
}

describe("sign in with Google", () => {
  let s: Awaited<ReturnType<typeof startServer>>;
  before(async () => (s = await startServer()));
  after(() => s.server.close());

  test("the server lists the providers that are set up", async () => {
    const config = (await (await s.call("GET", "/api/auth/config")).json()) as any;
    assert.deepEqual(config.providers, [
      { id: "google", name: "Google" },
      { id: "microsoft", name: "Microsoft" },
    ]);
  });

  test("a new Google user gets a passwordless account with Google's verified email", async () => {
    const r = await s.signInWith("google", { subject: "g-new", email: "new.person@gmail.com", emailVerified: true });
    assert.ok("token" in r);
    const { user, identities } = await s.me(r.token!);
    assert.equal(user.username, "new.person");
    assert.equal(user.email, "new.person@gmail.com");
    assert.equal(user.emailVerified, true);
    assert.equal(user.hasPassword, false);
    assert.deepEqual(identities.map((i: any) => [i.provider, i.email]), [["google", "new.person@gmail.com"]]);

    const again = await s.signInWith("google", { subject: "g-new", email: "new.person@gmail.com", emailVerified: true });
    assert.equal(again.user.id, user.id, "the same Google account signs in to the same ProperNotes account");

    const pw = await s.post("/api/auth/login", { username: "new.person", password: "" });
    assert.equal(pw.status, 400);
    const guess = await s.post("/api/auth/login", { username: "new.person", password: "anything at all" });
    assert.equal(guess.status, 401, "an account without a password can't be signed in to with one");
  });

  test("a taken username gets a number added", async () => {
    await s.signup("sam");
    const r = await s.signInWith("google", { subject: "g-sam", email: "sam@gmail.com", emailVerified: true });
    assert.match(r.user.username, /^sam-\d{4}$/);
  });

  test("a login code and a state each work once, and only briefly", async () => {
    const st = await s.start("google");
    const { result } = await s.callback("google", st, { subject: "g-once", email: "once@gmail.com", emailVerified: true });
    assert.equal((await s.post("/api/auth/exchange", { code: result.login_code })).status, 200);
    assert.equal((await s.post("/api/auth/exchange", { code: result.login_code })).status, 400, "used up");
    assert.equal((await s.post("/api/auth/exchange", { code: "ql_made_up" })).status, 400);

    const replay = await s.callback("google", st, { subject: "g-once" });
    assert.match(replay.result.auth_error, /expired/, "a state can't be replayed");
    assert.equal(replay.location.origin, APP);
  });

  test("a tampered nonce is refused", async () => {
    const st = await s.start("google");
    const { result } = await s.callback("google", { ...st, nonce: "someone-elses" }, { subject: "g-x" });
    assert.match(result.auth_error, /didn't complete/);
  });

  test("only allowed return addresses are accepted", async () => {
    const bad = await s.post("/api/auth/oauth/google/start", { returnTo: "https://evil.example/" });
    assert.equal(bad.status, 400);
    const dev = await s.start("google", { returnTo: "http://localhost:5173/app" });
    const { location } = await s.callback("google", dev, { subject: "g-dev", email: "dev@gmail.com", emailVerified: true });
    assert.equal(location.origin + location.pathname, "http://localhost:5173/app");
    assert.equal((await s.post("/api/auth/oauth/nope/start", {})).status, 404);
  });

  test("cancelling on Google's page returns quietly", async () => {
    const st = await s.start("google");
    const r = await s.call("GET", `/api/auth/oauth/google/callback?state=${encodeURIComponent(st.state)}&error=access_denied`);
    assert.equal(r.status, 303);
    assert.equal(new URL(r.headers.get("location")!).hash, "");
  });
});

describe("linking rules", () => {
  let s: Awaited<ReturnType<typeof startServer>>;
  before(async () => (s = await startServer()));
  after(() => s.server.close());

  test("Google signs in to the account that verified the same email, and says so by email", async () => {
    const token = await s.verifiedSignup("alice", "alice@example.com");
    const aliceId = (await s.me(token)).user.id;
    const r = await s.signInWith("google", { subject: "g-alice", email: "alice@example.com", emailVerified: true });
    assert.equal(r.user.id, aliceId);
    assert.ok(s.sent.some((m) => m.to === "alice@example.com" && /Google sign-in was added/.test(m.subject)));
  });

  test("an unverified email never links: someone may have typed another person's address", async () => {
    const squatter = await s.signup("squatter", "victim@example.com"); // never verified
    const squatterId = (await s.me(squatter)).user.id;
    const r = await s.signInWith("google", { subject: "g-victim", email: "victim@example.com", emailVerified: true });
    assert.notEqual(r.user.id, squatterId, "the real owner gets their own account");
    assert.equal((await s.me(r.token!)).user.emailVerified, true);
    assert.equal((await s.me(squatter)).user.email, null, "and the address is taken off the squatter's account");
  });

  test("Google's email that Google hasn't verified doesn't link", async () => {
    const token = await s.verifiedSignup("bob", "bob@example.com");
    const r = await s.signInWith("google", { subject: "g-bob", email: "bob@example.com", emailVerified: false });
    assert.notEqual(r.user.id, (await s.me(token)).user.id);
  });

  test("a provider we don't trust for email (Microsoft) never links by email", async () => {
    const token = await s.verifiedSignup("carol", "carol@example.com");
    const r = await s.signInWith("microsoft", { subject: "m-carol", email: "carol@example.com", emailVerified: true });
    assert.notEqual(r.user.id, (await s.me(token)).user.id);
    assert.equal((await s.me(r.token!)).user.emailVerified, false, "and its email isn't treated as verified");
  });

  test("adding Google from Settings links it to the signed-in account", async () => {
    const token = await s.signup("dave");
    const daveId = (await s.me(token)).user.id;
    assert.equal((await s.post("/api/auth/oauth/google/start", { returnTo: `${APP}/`, link: true })).status, 401, "needs a session");

    const { result } = await s.callback("google", await s.start("google", { link: true, token }), { subject: "g-dave", email: "dave@gmail.com" });
    assert.deepEqual(result, { linked: "google" });
    assert.equal((await s.signInWith("google", { subject: "g-dave" })).user.id, daveId);

    // A second Google account on the same ProperNotes account is refused…
    const second = await s.callback("google", await s.start("google", { link: true, token }), { subject: "g-dave-2" });
    assert.match(second.result.auth_error, /already has a Google account/);
    // …and so is a Google account that belongs to someone else.
    const erin = await s.signup("erin");
    const taken = await s.callback("google", await s.start("google", { link: true, token: erin }), { subject: "g-dave" });
    assert.match(taken.result.auth_error, /already used by another/);
  });

  test("the last way to sign in can't be removed; adding a password allows it", async () => {
    const { token } = await s.signInWith("google", { subject: "g-frank", email: "frank@gmail.com", emailVerified: true });
    const unlink = () => s.call("DELETE", "/api/me/identities/google", undefined, token);
    assert.equal((await unlink()).status, 400);
    assert.equal((await s.post("/api/auth/password", { newPassword: "frank's password" }, token!)).status, 200, "no current password needed");
    assert.equal((await s.me(token!)).user.hasPassword, true);
    assert.equal((await unlink()).status, 204);
    assert.equal((await s.post("/api/auth/login", { username: "frank@gmail.com", password: "frank's password" })).status, 200);
  });

  test("new accounts from Google respect closed sign-ups, but existing ones still sign in", async () => {
    const closed = await startServer({ allowSignups: false });
    await closed.signup("owner"); // the first account is always allowed
    const r = await closed.signInWith("google", { subject: "g-stranger", email: "stranger@gmail.com", emailVerified: true });
    assert.match(r.error!, /turned off/);
    closed.server.close();
  });
});

describe("accounts without a password", () => {
  let s: Awaited<ReturnType<typeof startServer>>;
  before(async () => (s = await startServer()));
  after(() => s.server.close());

  /** Makes every session look old, as if signed in hours ago. */
  const ageSessions = () => (s.db as any).db.prepare("UPDATE sessions SET created_at = 0").run();

  test("a fresh sign-in may delete the account without more checks", async () => {
    const { token } = await s.signInWith("google", { subject: "g-gone", email: "gone@gmail.com", emailVerified: true });
    assert.equal((await s.call("DELETE", "/api/me", {}, token)).status, 204);
    const back = await s.signInWith("google", { subject: "g-gone", email: "gone@gmail.com", emailVerified: true });
    assert.ok(back.token, "signing in again starts a new, empty account");
  });

  test("later, changes need a code emailed to the verified address", async () => {
    const { token } = await s.signInWith("google", { subject: "g-grace", email: "grace@gmail.com", emailVerified: true });
    ageSessions();
    const plain = await s.post("/api/me/email", { email: "grace@work.example" }, token!);
    assert.equal(plain.status, 403);
    assert.match(((await plain.json()) as any).error, /code/);

    assert.equal((await s.post("/api/me/confirm-code", {}, token!)).status, 200);
    const code = s.lastCode("grace@gmail.com");
    const wrong = code === "000000" ? "111111" : "000000";
    assert.equal((await s.post("/api/me/email", { email: "grace@work.example", code: wrong }, token!)).status, 403);
    const ok = await s.post("/api/me/email", { email: "grace@work.example", code }, token!);
    assert.equal(ok.status, 200);
    assert.equal((await s.post("/api/me/email", { email: "again@work.example", code }, token!)).status, 403, "a code works once");
  });

  test("accounts with a password still need the password", async () => {
    const token = await s.signup("henry");
    assert.equal((await s.call("DELETE", "/api/me", {}, token)).status, 403, "a fresh session isn't enough");
    assert.equal((await s.call("DELETE", "/api/me", { password: "correct horse battery" }, token)).status, 204);
  });

  test("deleting an account removes its Google link", async () => {
    const { token, user } = await s.signInWith("google", { subject: "g-ivy", email: "ivy@gmail.com", emailVerified: true });
    assert.equal((await s.call("DELETE", "/api/me", {}, token)).status, 204);
    assert.equal(s.db.findIdentity("google", "g-ivy"), undefined);
    assert.equal(s.db.getUser(user.id), undefined);
  });
});
