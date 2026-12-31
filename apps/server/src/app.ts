import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { newId, type DeviceRegistration, type SyncPushRequest, type SyncPushRequestV2 } from "@quill/shared";
import type { CodePurpose, NotesDB, User, UserWithHash } from "./db.ts";
import type { Mailer } from "./mail.ts";
import type { OAuthProvider, ProviderProfile } from "./oauth.ts";
import { assistantFromUserAgent, createMcpServer, withCurrentToolNames } from "./mcp.ts";
import { sharingRoutes } from "./sharing.ts";
import { publishHostGuard, publishRoutes } from "./publish.ts";
import { type AppleAuth, type AppleIdentity, AppleAuthError } from "./apple.ts";
import { Notifier, type PushSender } from "./push.ts";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import { NotesOAuthProvider, SCOPE, consentRoutes } from "./mcpAuth.ts";
import {
  RateLimiter,
  dummyPasswordHash,
  hashPassword,
  newCode,
  newSecret,
  normalizeEmail,
  safeEqual,
  sha256,
  validatePassword,
  validateUsername,
  verifyPassword,
} from "./auth.ts";

export interface AppOptions {
  db: NotesDB;
  /** Public base URL, used for links back into the app from AI tools. */
  publicUrl: string;
  /** Built web app to serve (apps/web/dist). */
  staticDir?: string;
  /** Allow new accounts. The first account can always be created. */
  allowSignups?: boolean;
  /**
   * The old single shared token (QUILL_TOKEN). Still accepted by the MCP
   * endpoint, acting as the first account, so existing AI connectors keep
   * working until they're switched to a personal connector link.
   */
  legacyToken?: string;
  /** Session lifetime, extended on use. */
  sessionTtlMs?: number;
  /** Sign in with Apple. Without it the endpoint answers 404 and the app hides the button. */
  apple?: AppleAuth;
  /** Allow sharing notes with edit access (off until note bodies merge; see sharing.ts). */
  editSharing?: boolean;
  /** Sends verification and reset codes. Without one, email features are switched off. */
  mailer?: Mailer;
  /** Auth attempts allowed per 15 minutes: per client IP (all calls) and per username (failed logins). */
  rateLimits?: { perIp: number; perUsername: number };
  /** Sends push notifications (APNs). Without one, devices still register but nothing is sent. */
  pushSender?: PushSender;
  /** Batching of pushes after writes (see Notifier). */
  pushTiming?: { debounceMs?: number; maxWaitMs?: number };
  /**
   * Where published notes are served (PUBLISH_URL), ideally a domain of their own so a page can never
   * run on the app's origin. Defaults to publicUrl.
   */
  publishUrl?: string;
  /** Address for "Report this page" on published notes. */
  reportEmail?: string;
  /** Gets one line per MCP request (status, method, tool, time, client). Off when left out. */
  mcpLog?: (line: string) => void;
  /** Sign-in providers that are set up (Google for now). Each needs its callback URL registered with the provider. */
  oauthProviders?: OAuthProvider[];
  /**
   * Where a provider sign-in may send the browser back to, besides publicUrl itself: for example
   * the Vite dev server. Anything else is refused, so the flow can't be turned into an open redirect.
   */
  appOrigins?: string[];
  /**
   * OAuth sign-in for AI connectors (ChatGPT apps, Claude connectors). On by default when publicUrl is
   * https or localhost, which OAuth requires. `rateLimits: false` lifts the SDK's per-IP limits (tests).
   */
  oauth?: boolean | { rateLimits: false };
}

const SIX_MONTHS = 182 * 86_400_000;

const publicUser = (u: User) => ({
  id: u.id,
  username: u.username,
  createdAt: u.createdAt,
  email: u.email,
  emailVerified: u.emailVerified,
  displayName: u.displayName,
  hasPassword: u.hasPassword,
});

const MAX_DISPLAY_NAME = 60;

const CODE_TTL = 15 * 60_000;
const CODE_ATTEMPTS = 5;
/** How long a provider sign-in may take, and how long the app has to swap its login code. */
const OAUTH_STATE_TTL = 10 * 60_000;
const LOGIN_CODE_TTL = 60_000;
/** Plenty for one per assistant, and few enough that forgotten ones don't pile up. */
const MAX_CONNECTOR_KEYS = 10;

/** Text from a request, made fit for one log line. */
const logSafe = (s: unknown) => String(s ?? "").replace(/[^\x20-\x7e]|"/g, "?").slice(0, 80);

/** Accounts without a password may make sensitive changes this soon after signing in. */
const RECENT_SIGN_IN = 10 * 60_000;

export function createApp({
  db,
  publicUrl,
  staticDir,
  allowSignups = true,
  legacyToken,
  mailer,
  sessionTtlMs = SIX_MONTHS,
  rateLimits = { perIp: 30, perUsername: 10 },
  pushSender,
  pushTiming,
  apple,
  editSharing = false,
  publishUrl = publicUrl,
  reportEmail,
  mcpLog,
  oauthProviders = [],
  appOrigins = [],
  oauth: oauthOption = true,
}: AppOptions) {
  const app = express();
  // Every accepted write tells the user's other devices to sync.
  const notifier = pushSender ? new Notifier(db, pushSender, pushTiming) : undefined;
  if (notifier) db.onChange = (userId, origin, noteIds) => notifier.noteChange(userId, origin, noteIds);
  app.disable("x-powered-by");
  // Behind Render's (or any) reverse proxy: use the client IP it forwards, for rate limiting.
  app.set("trust proxy", 1);
  app.use(publishHostGuard(publicUrl, publishUrl));
  app.use(express.json({ limit: "20mb" }));

  // The iOS app (capacitor://localhost) and dev servers call the API cross-origin.
  // Auth is a bearer token, not cookies, so a permissive CORS policy is safe.
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, DELETE, OPTIONS");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id, WWW-Authenticate");
    if (req.method === "OPTIONS") return void res.sendStatus(204);
    next();
  });

  const bearer = (req: Request) => {
    const h = req.header("authorization") ?? "";
    // The scheme is case-insensitive, and some clients send "bearer", as the token endpoint spells it.
    return /^Bearer /i.test(h) ? h.slice(7).trim() : "";
  };

  /** Sets res.locals.userId from the session token, or answers 401. */
  const requireSession = (req: Request, res: Response, next: NextFunction) => {
    const token = bearer(req);
    const userId = token ? db.useSession(sha256(token), sessionTtlMs) : undefined;
    if (!userId) return void res.status(401).json({ error: "signed_out", message: "Please sign in again." });
    res.locals.userId = userId;
    res.locals.tokenHash = sha256(token);
    next();
  };

  const fail = (res: Response, status: number, message: string) => void res.status(status).json({ error: message });

  // One line per OAuth call, since a sign-in or refresh that fails never gets as far as /mcp:
  //   oauth 200 POST /token refresh_token 4ms
  //   oauth 400 POST /token refresh_token invalid_grant 2ms
  // Only the grant type and error code are logged: never codes, tokens or the query string.
  const logOAuth = (req: Request, res: Response, next: NextFunction) => {
    if (!mcpLog) return next();
    const started = Date.now();
    const path = req.baseUrl;
    let error = "";
    const json = res.json.bind(res);
    res.json = (body: any) => {
      if (typeof body?.error === "string") error = body.error;
      return json(body);
    };
    res.on("finish", () => {
      const grant = ["authorization_code", "refresh_token"].find((g) => g === req.body?.grant_type);
      const ua = logSafe(req.header("user-agent"));
      mcpLog([`oauth ${res.statusCode} ${req.method} ${path}`, grant, logSafe(error), `${Date.now() - started}ms ua="${ua}"`].filter(Boolean).join(" "));
    });
    next();
  };

  // ---- OAuth for AI connectors --------------------------------------------------------
  // The MCP SDK serves discovery (/.well-known/...), /register, /authorize, /token and /revoke;
  // mcpAuth.ts keeps the clients, codes and tokens and serves the sign-in and consent page.
  const mcpUrl = `${publicUrl}/mcp`;
  const oauthAllowed = (() => {
    const u = new URL(publicUrl);
    return u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1";
  })();
  const oauth = oauthOption && oauthAllowed ? new NotesOAuthProvider(db, mcpUrl) : undefined;
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(new URL(mcpUrl));
  if (oauth) {
    const noLimit = typeof oauthOption === "object" && oauthOption.rateLimits === false;
    // The SDK's limits are per IP address (50 token calls in 15 minutes, 20 registrations an hour), but
    // everyone's ChatGPT or Claude calls come from the same few addresses. Secrets here are far too long
    // to guess, so the limits only need to stop floods.
    const limit = (max: number) => ({ rateLimit: noLimit ? (false as const) : { max } });
    app.use(["/register", "/authorize", "/token", "/revoke"], logOAuth);
    app.use(
      mcpAuthRouter({
        provider: oauth,
        issuerUrl: new URL(publicUrl),
        resourceServerUrl: new URL(mcpUrl),
        resourceName: "ProperNotes",
        scopesSupported: [SCOPE],
        // Registered apps keep working: a client secret that expired would silently disconnect them.
        clientRegistrationOptions: { clientSecretExpirySeconds: 0, ...limit(200) },
        authorizationOptions: limit(500),
        tokenOptions: limit(2000),
        revocationOptions: limit(500),
      }),
    );
    // Clients also look for the same documents at these addresses.
    app.get("/.well-known/oauth-protected-resource", (_req, res) => res.redirect(307, "/.well-known/oauth-protected-resource/mcp"));
    app.get("/.well-known/oauth-authorization-server/mcp", (_req, res) => res.redirect(307, "/.well-known/oauth-authorization-server"));
    app.use(consentRoutes(oauth, requireSession));
  }

  // Anything else a client probes for (openid-configuration, metadata for a connector link) isn't here.
  // Without this it got the web app's page with a 200, which clients fail to read as JSON.
  app.use("/.well-known", (_req, res) => void res.status(404).json({ error: "not_found" }));

  // Brute-force protection: per client IP across all auth calls, and per username for failed logins.
  const ipLimit = new RateLimiter(rateLimits.perIp, 15 * 60_000);
  const userLimit = new RateLimiter(rateLimits.perUsername, 15 * 60_000);
  const limited = (res: Response, wait: number) => {
    res.setHeader("Retry-After", String(wait));
    fail(res, 429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} minute${wait > 60 ? "s" : ""}.`);
  };

  const startSession = (userId: string) => {
    const token = newSecret("qs_");
    db.createSession(sha256(token), userId, sessionTtlMs);
    return token;
  };

  // ---- email ----------------------------------------------------------------------------

  /** Sends in the background: a slow mail provider must not stall the request or reveal who has an account. */
  const sendMail = (to: string, subject: string, text: string) => {
    mailer?.send({ to, subject, text }).catch((e) => console.error(`Email to ${to} failed:`, e));
  };

  const codeHash = (userId: string, purpose: CodePurpose, code: string) => sha256(`${userId}:${purpose}:${code}`);

  const sendCode = (user: User, purpose: CodePurpose, email: string) => {
    const code = newCode();
    db.putEmailCode(user.id, purpose, codeHash(user.id, purpose, code), email, CODE_TTL);
    if (purpose === "verify") {
      sendMail(
        email,
        `${code} is your ProperNotes verification code`,
        `Enter this code in ProperNotes to confirm your email address:\n\n${code}\n\nIt expires in 15 minutes. If you didn't add this address to a ProperNotes account, you can ignore this email.`,
      );
    } else if (purpose === "confirm") {
      sendMail(
        email,
        `${code} is your ProperNotes confirmation code`,
        `Enter this code in ProperNotes to confirm a change to your account "${user.username}":\n\n${code}\n\nIt expires in 15 minutes. If you didn't ask for this, you can ignore this email.`,
      );
    } else {
      sendMail(
        email,
        `${code} is your ProperNotes password reset code`,
        `Someone asked to reset the password for the ProperNotes account "${user.username}". Enter this code to choose a new password:\n\n${code}\n\nIt expires in 15 minutes. If this wasn't you, ignore this email and your password stays the same.`,
      );
    }
  };

  /** Checks a code; a wrong guess counts against it, and too many wrong guesses use it up. */
  const checkCode = (userId: string, purpose: CodePurpose, code: unknown): { email: string } | string => {
    const stored = db.getEmailCode(userId, purpose);
    const expired = "That code has expired. Ask for a new one.";
    if (!stored || stored.expiresAt < Date.now() || stored.attempts >= CODE_ATTEMPTS) return expired;
    const typed = typeof code === "string" ? code.replace(/\D/g, "") : "";
    if (!safeEqual(codeHash(userId, purpose, typed), stored.codeHash)) {
      db.countEmailCodeAttempt(userId, purpose);
      return stored.attempts + 1 >= CODE_ATTEMPTS ? expired : "That code isn't right. Check the email and try again.";
    }
    db.deleteEmailCode(userId, purpose);
    return { email: stored.email };
  };

  /** Usernames can't contain "@", so anything with one is an email address. */
  const findLoginUser = async (login: string, password: string) => {
    if (!login.includes("@")) return db.findUserByName(login);
    const email = normalizeEmail(login);
    if (!email) return undefined;
    const verified = db.findUserByVerifiedEmail(email);
    if (verified) return verified;
    // Not verified yet: the password decides which account (if several typed the same address).
    for (const u of db.findUsersByUnverifiedEmail(email)) {
      if (await verifyPassword(password, u.passwordHash)) return u;
    }
    return undefined;
  };

  /**
   * Checks it's really the account holder before a sensitive change (email, deletion), so an
   * unlocked device or a stolen session can't do it. With a password: the password. Without one
   * (a Google account): a code emailed to the verified address, or a sign-in in the last few minutes.
   * Returns an error message (for a 403, which the app must not take as an ended session), or null.
   */
  const confirmIdentity = async (user: UserWithHash, body: any, tokenHash: string): Promise<string | null> => {
    if (user.hasPassword) {
      const ok = typeof body?.password === "string" && (await verifyPassword(body.password, user.passwordHash));
      return ok ? null : "That password is incorrect.";
    }
    if (body?.code !== undefined) {
      const result = checkCode(user.id, "confirm", body.code);
      return typeof result === "string" ? result : null;
    }
    const signedInAt = db.sessionCreatedAt(tokenHash) ?? 0;
    if (Date.now() - signedInAt < RECENT_SIGN_IN) return null;
    return mailer && user.emailVerified
      ? "Enter the code we email you to confirm."
      : "For your security, sign out and sign in again, then try this within 10 minutes.";
  };

  // ---- accounts -------------------------------------------------------------------

  app.get("/api/health", (_req, res) => void res.json({ ok: true }));

  app.get(
    "/api/auth/config",
    (_req, res) =>
      void res.json({
        allowSignups: allowSignups || db.userCount() === 0,
        email: !!mailer,
        apple: !!apple,
        providers: oauthProviders.map((p) => ({ id: p.id, name: p.name })),
      }),
  );

  app.post("/api/auth/signup", async (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    if (!allowSignups && db.userCount() > 0) return fail(res, 403, "New accounts are turned off on this server.");
    const { username, password, email: rawEmail, invite } = req.body ?? {};
    const problem = validateUsername(username) ?? validatePassword(password);
    if (problem) return fail(res, 400, problem);
    const email = rawEmail ? normalizeEmail(rawEmail) : null;
    if (rawEmail && !email) return fail(res, 400, "Enter a valid email address.");
    if (email && db.findUserByVerifiedEmail(email)) return fail(res, 409, "That email is already used by another account.");
    if (db.findUserByName(username)) return fail(res, 409, "That username is taken.");
    let user: User;
    try {
      user = db.createUser(newId(), username, await hashPassword(password), email);
    } catch {
      return fail(res, 409, "That username is taken."); // lost a race with an identical signup
    }
    // Signing up from an invite link with the address it was sent to: the link was emailed there, so it
    // proves the address as a code would. The shared notes are there straight away.
    const inv = email && typeof invite === "string" ? db.inviteByToken(sha256(invite)) : undefined;
    if (email && inv?.email === email) {
      db.markEmailVerified(user.id, email);
      db.claimInvites(user.id, email);
      user = db.getUser(user.id)!;
    } else if (email && mailer) sendCode(user, "verify", email);
    res.status(201).json({ token: startSession(user.id), user: publicUser(user) });
  });

  app.post("/api/auth/login", async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
      return fail(res, 400, "Enter your email or username, and your password.");
    }
    const userKey = username.trim().toLowerCase();
    const wait = ipLimit.hit(req.ip ?? "") || userLimit.hit(userKey);
    if (wait) return limited(res, wait);
    const user = await findLoginUser(username.trim(), password);
    // Apple-only accounts have no password: check against the dummy so they take the same time and fail.
    const ok = await verifyPassword(password, user?.passwordHash || (await dummyPasswordHash()));
    if (!user || !ok) return fail(res, 401, "Incorrect email, username or password.");
    userLimit.reset(userKey);
    res.json({ token: startSession(user.id), user: publicUser(user) });
  });

  // ---- Sign in with Apple ---------------------------------------------------------

  /** Verifies the token the app got from Apple, or answers 401 (and returns undefined). */
  const verifyApple = async (res: Response, body: any): Promise<AppleIdentity | undefined> => {
    try {
      return await apple!.verifyIdentityToken(body?.identityToken, body?.nonce);
    } catch (err) {
      if (!(err instanceof AppleAuthError)) console.error("Sign in with Apple:", err);
      fail(res, 401, "Sign in with Apple didn't work. Please try again.");
    }
  };

  /** Turns the one-time code into a refresh token, so deleting the account can revoke access later. */
  const storeAppleRefreshToken = async (who: AppleIdentity, code: unknown) => {
    if (!apple?.canRevoke || typeof code !== "string" || !code) return;
    try {
      db.setAppleRefreshToken(who.sub, await apple.exchangeCode(code, who.clientId));
    } catch (err) {
      console.error("Sign in with Apple: code exchange failed:", (err as Error).message);
    }
  };

  /** Picks a free username from the name Apple shares (only on the first sign-in), e.g. "michael" or "michael-4821". */
  const appleUsername = (givenName: unknown): string => {
    const slug = (typeof givenName === "string" ? givenName : "")
      .normalize("NFKD")
      .replace(/[^A-Za-z0-9._-]/g, "")
      .toLowerCase()
      .slice(0, 20);
    const base = slug.length >= 3 ? slug : "quill";
    if (base !== "quill" && !db.findUserByName(base)) return base;
    for (;;) {
      const candidate = `${base}-${Math.floor(1000 + Math.random() * 9000)}`;
      if (!db.findUserByName(candidate)) return candidate;
    }
  };

  // The app sends { identityToken, authorizationCode, nonce (the raw value it hashed for Apple), givenName? }.
  app.post("/api/auth/apple", async (req, res) => {
    if (!apple) return fail(res, 404, "Sign in with Apple isn't set up on this server.");
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const who = await verifyApple(res, req.body);
    if (!who) return;

    const link = db.appleLink({ sub: who.sub });
    if (link) {
      if (!link.refreshToken) await storeAppleRefreshToken(who, req.body.authorizationCode);
      const user = db.getUser(link.userId)!;
      return void res.json({ token: startSession(user.id), user: publicUser(user) });
    }

    if (!allowSignups && db.userCount() > 0) return fail(res, 403, "New accounts are turned off on this server.");
    let user: User | undefined;
    for (let attempt = 0; !user; attempt++) {
      try {
        user = db.createUser(newId(), appleUsername(req.body.givenName), "", null, who);
      } catch (err) {
        // Lost a race: either for the username (try another) or for this Apple ID (sign into it).
        const raced = db.appleLink({ sub: who.sub });
        if (raced) user = db.getUser(raced.userId)!;
        else if (attempt >= 3) throw err;
      }
    }
    await storeAppleRefreshToken(who, req.body.authorizationCode);
    res.status(201).json({ token: startSession(user.id), user: publicUser(user) });
  });

  app.post("/api/auth/logout", requireSession, (_req, res) => {
    db.deleteSession(res.locals.tokenHash);
    res.sendStatus(204);
  });

  app.get("/api/me", requireSession, (_req, res) => {
    const user = db.getUser(res.locals.userId)!;
    res.json({
      user: publicUser(user),
      // How this account signs in, so the app can offer the right confirmations.
      auth: { password: user.hasPassword, apple: !!db.appleLink({ userId: user.id }) },
      connectorKey: db.connectorKeyInfo(user.id) ?? null,
      identities: db.identitiesFor(user.id).map((i) => ({ provider: i.provider, email: i.email, createdAt: i.createdAt })),
    });
  });

  // The name people you share notes with see. Blank goes back to the username.
  app.post("/api/me/profile", requireSession, (req, res) => {
    const { displayName } = req.body ?? {};
    if (displayName !== null && typeof displayName !== "string") return fail(res, 400, "Enter a name.");
    const name = (displayName ?? "").replace(/\s+/g, " ").trim();
    if (name.length > MAX_DISPLAY_NAME) return fail(res, 400, `Keep your name under ${MAX_DISPLAY_NAME} characters.`);
    if (/[\u0000-\u001f\u007f<>]/.test(name)) return fail(res, 400, "That name has characters that can't be used.");
    db.setDisplayName(res.locals.userId, name || null);
    res.json({ user: publicUser(db.getUser(res.locals.userId)!) });
  });

  app.post("/api/auth/password", requireSession, async (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const { currentPassword, newPassword } = req.body ?? {};
    const user = db.getUser(res.locals.userId)!;
    // Accounts made with Google have no password yet; they can add one without a current one.
    // Accounts made with Apple stay Apple-only (the app offers no password for them).
    const appleOnly = !user.hasPassword && !!db.appleLink({ userId: user.id });
    if (appleOnly || (user.hasPassword && (typeof currentPassword !== "string" || !(await verifyPassword(currentPassword, user.passwordHash))))) {
      return fail(res, 401, "Your current password is incorrect.");
    }
    const problem = validatePassword(newPassword);
    if (problem) return fail(res, 400, problem);
    db.setPassword(user.id, await hashPassword(newPassword));
    db.deleteOtherSessions(user.id, res.locals.tokenHash); // sign out other devices
    if (user.email && user.emailVerified) {
      sendMail(
        user.email,
        user.hasPassword ? "Your ProperNotes password was changed" : "A password was added to your ProperNotes account",
        `The password for your ProperNotes account "${user.username}" was just ${user.hasPassword ? "changed" : "set"}, and your other devices were signed out.\n\nIf this wasn't you, reset your password from the sign-in screen ("Forgot password?").`,
      );
    }
    res.json({ ok: true });
  });

  // Adds or changes the account's email. Needs the password, so a stolen session can't
  // point the address somewhere else and then reset the password.
  app.post("/api/me/email", requireSession, async (req, res) => {
    if (!mailer) return fail(res, 501, "Email isn't set up on this server.");
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const { email: rawEmail } = req.body ?? {};
    const user = db.getUser(res.locals.userId)!;
    const denied = await confirmIdentity(user, req.body, res.locals.tokenHash);
    if (denied) return fail(res, 403, denied);
    const email = normalizeEmail(rawEmail);
    if (!email) return fail(res, 400, "Enter a valid email address.");
    const owner = db.findUserByVerifiedEmail(email);
    if (owner && owner.id !== user.id) return fail(res, 409, "That email is already used by another account.");
    if (owner?.id === user.id) return void res.json({ user: publicUser(user) }); // already this account's
    const previous = user.emailVerified ? user.email : null;
    db.setEmail(user.id, email);
    const updated = db.getUser(user.id)!;
    sendCode(updated, "verify", email);
    if (previous) {
      sendMail(
        previous,
        "Your ProperNotes email address is changing",
        `Someone signed in to your ProperNotes account "${user.username}" and changed its email address to ${email}.\n\nIf this wasn't you, sign in and change your password straight away.`,
      );
    }
    res.json({ user: publicUser(updated) });
  });

  app.post("/api/me/email/resend", requireSession, (req, res) => {
    if (!mailer) return fail(res, 501, "Email isn't set up on this server.");
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const user = db.getUser(res.locals.userId)!;
    if (!user.email) return fail(res, 400, "Add an email address first.");
    if (user.emailVerified) return void res.json({ user: publicUser(user) });
    sendCode(user, "verify", user.email);
    res.json({ ok: true });
  });

  app.post("/api/me/email/verify", requireSession, (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const user = db.getUser(res.locals.userId)!;
    const result = checkCode(user.id, "verify", req.body?.code);
    if (typeof result === "string") return fail(res, 400, result);
    if (result.email !== user.email) return fail(res, 400, "That code was for a different address. Ask for a new one.");
    const owner = db.findUserByVerifiedEmail(result.email);
    if (owner && owner.id !== user.id) return fail(res, 409, "That email is already used by another account.");
    db.markEmailVerified(user.id, result.email);
    db.claimInvites(user.id, result.email); // notes shared with this address before it had an account
    res.json({ user: publicUser(db.getUser(user.id)!) });
  });

  // ---- forgot password ----------------------------------------------------------------
  // Same answer whether or not the address has an account, so this can't be used to find out who uses ProperNotes.

  const forgotLimit = new RateLimiter(5, 60 * 60_000); // codes per address per hour

  app.post("/api/auth/forgot", (req, res) => {
    if (!mailer) return fail(res, 501, "Password reset isn't set up on this server.");
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const email = normalizeEmail(req.body?.email);
    if (!email) return fail(res, 400, "Enter a valid email address.");
    const user = db.findUserByVerifiedEmail(email);
    if (user && !forgotLimit.hit(email)) sendCode(user, "reset", email);
    res.json({ ok: true });
  });

  app.post("/api/auth/reset", async (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const { email: rawEmail, code, password } = req.body ?? {};
    const email = normalizeEmail(rawEmail);
    const user = email ? db.findUserByVerifiedEmail(email) : undefined;
    // Unknown address: the same message as a wrong code.
    if (!user) return fail(res, 400, "That code isn't right. Check the email and try again.");
    const problem = validatePassword(password);
    if (problem) return fail(res, 400, problem);
    const result = checkCode(user.id, "reset", code);
    if (typeof result === "string") return fail(res, 400, result);
    db.setPassword(user.id, await hashPassword(password));
    db.deleteAllSessions(user.id); // whoever knew the old password is signed out everywhere
    userLimit.reset(user.username.toLowerCase());
    sendMail(
      email!,
      "Your ProperNotes password was reset",
      `The password for your ProperNotes account "${user.username}" was just reset with a code sent to this address, and every device was signed out.\n\nIf this wasn't you, reset it again from the sign-in screen and secure this email account.`,
    );
    res.json({ token: startSession(user.id), user: publicUser(user) });
  });

  // ---- sign in with Google (and later Apple and Microsoft) -------------------------------
  //
  //  1. The app POSTs /api/auth/oauth/:provider/start and sends the browser to the URL it gets back.
  //     (A POST, so a signed-in user adding Google to their account can send their session.)
  //  2. The provider sends the browser to /api/auth/oauth/:provider/callback.
  //  3. The callback finds or creates the account and sends the browser back to the app with a
  //     one-time code in the URL fragment: #login_code=…  (never the session token itself).
  //  4. The app swaps the code for a session with POST /api/auth/exchange.

  const providerById = new Map(oauthProviders.map((p) => [p.id, p]));
  const allowedOrigins = new Set([publicUrl, ...appOrigins].map((u) => new URL(u).origin));

  /** Sends the browser back to the app with the result in the fragment, where servers and logs never see it. */
  const backToApp = (res: Response, returnTo: string, params: Record<string, string>) => {
    const url = new URL(returnTo);
    url.hash = new URLSearchParams(params).toString();
    res.redirect(303, url.toString());
  };

  app.post("/api/auth/oauth/:provider/start", (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const provider = providerById.get(req.params.provider);
    if (!provider) return fail(res, 404, "That sign-in method isn't set up on this server.");
    let returnTo: URL;
    try {
      returnTo = new URL(req.body?.returnTo ?? publicUrl);
    } catch {
      return fail(res, 400, "Invalid return address.");
    }
    if (!allowedOrigins.has(returnTo.origin)) return fail(res, 400, "Invalid return address.");
    returnTo.hash = "";

    let linkUserId: string | null = null;
    if (req.body?.link) {
      const token = bearer(req);
      linkUserId = (token && db.useSession(sha256(token), sessionTtlMs)) || null;
      if (!linkUserId) return void res.status(401).json({ error: "signed_out", message: "Please sign in again." });
    }

    const state = newSecret("");
    const codeVerifier = newSecret("");
    const nonce = newSecret("");
    db.putOAuthState(sha256(state), { provider: provider.id, codeVerifier, nonce, returnTo: returnTo.toString(), linkUserId }, OAUTH_STATE_TTL);
    res.json({ url: provider.authorizationUrl(state, codeVerifier, nonce).toString() });
  });

  /** Picks a free username from the person's email or name: "jane.doe", then "jane.doe-4821". */
  const usernameFor = (profile: ProviderProfile): string => {
    const raw = (profile.email?.split("@")[0] ?? profile.name ?? "").replace(/[^A-Za-z0-9._-]+/g, "").slice(0, 24);
    const base = raw.length >= 3 ? raw : `user${raw}`;
    if (!db.findUserByName(base)) return base;
    for (;;) {
      const candidate = `${base}-${newCode().slice(0, 4)}`;
      if (!db.findUserByName(candidate)) return candidate;
    }
  };

  /**
   * Finds or creates the account a provider sign-in belongs to. The rules here are what stop
   * account takeovers, so in order:
   *  1. A known provider account signs in to the account it's linked to.
   *  2. Adding a provider from Settings links it to the signed-in account.
   *  3. A provider we trust for email (Google) signs in to the account that has *verified* the same
   *     address, and the provider is linked to it. An unverified match never counts: anyone can type
   *     someone else's address when signing up.
   *  4. Otherwise a new account.
   */
  const resolveProviderSignIn = (
    provider: OAuthProvider,
    profile: ProviderProfile,
    linkUserId: string | null,
  ): { userId: string; linked?: boolean } | { error: string } => {
    const known = db.findIdentity(provider.id, profile.subject);
    if (linkUserId) {
      if (known?.userId === linkUserId) return { userId: linkUserId, linked: true };
      if (known) return { error: `That ${provider.name} account is already used by another ProperNotes account.` };
      if (db.identitiesFor(linkUserId).some((i) => i.provider === provider.id)) {
        return { error: `Your account already has a ${provider.name} account. Remove it first to use a different one.` };
      }
      db.addIdentity(provider.id, profile.subject, linkUserId, profile.email);
      notifyLinked(linkUserId, provider);
      return { userId: linkUserId, linked: true };
    }
    if (known) {
      if (profile.email !== known.email) db.updateIdentityEmail(provider.id, profile.subject, profile.email);
      return { userId: known.userId };
    }
    if (provider.autoLinkByEmail && profile.emailVerified && profile.email) {
      const owner = db.findUserByVerifiedEmail(profile.email);
      if (owner) {
        if (db.identitiesFor(owner.id).some((i) => i.provider === provider.id)) {
          return { error: `That email's ProperNotes account uses a different ${provider.name} account. Sign in with that one, or with your password.` };
        }
        db.addIdentity(provider.id, profile.subject, owner.id, profile.email);
        notifyLinked(owner.id, provider);
        return { userId: owner.id };
      }
    }
    if (!allowSignups && db.userCount() > 0) return { error: "New accounts are turned off on this server." };
    const user = db.createUser(newId(), usernameFor(profile), "", profile.email);
    // Verified by the provider, so verified here too (this also removes the address from any
    // account that typed it without verifying). A provider we don't trust for email leaves it unverified.
    if (profile.email && profile.emailVerified && provider.autoLinkByEmail) db.markEmailVerified(user.id, profile.email);
    db.addIdentity(provider.id, profile.subject, user.id, profile.email);
    return { userId: user.id };
  };

  const notifyLinked = (userId: string, provider: OAuthProvider) => {
    const user = db.getUser(userId);
    if (!user?.email || !user.emailVerified) return;
    sendMail(
      user.email,
      `${provider.name} sign-in was added to your ProperNotes account`,
      `You can now sign in to your ProperNotes account "${user.username}" with ${provider.name}.\n\nIf this wasn't you, sign in, remove ${provider.name} under Settings → Account, and change your password.`,
    );
  };

  app.get("/api/auth/oauth/:provider/callback", async (req, res) => {
    const provider = providerById.get(req.params.provider);
    const state = typeof req.query.state === "string" ? db.takeOAuthState(sha256(req.query.state)) : undefined;
    if (!provider || !state || state.provider !== provider.id) {
      // An old or reused link, or one we never issued: start again from the app.
      return backToApp(res, publicUrl, { auth_error: "That sign-in link has expired. Please try again." });
    }
    if (req.query.error) {
      // Cancelled on the provider's page: back to where they were, no message needed.
      return backToApp(res, state.returnTo, req.query.error === "access_denied" ? {} : { auth_error: "Sign-in didn't complete. Please try again." });
    }
    let profile: ProviderProfile;
    try {
      profile = await provider.profile(String(req.query.code ?? ""), state.codeVerifier, state.nonce);
    } catch (e) {
      console.error(`${provider.name} sign-in failed:`, e);
      return backToApp(res, state.returnTo, { auth_error: `${provider.name} sign-in didn't complete. Please try again.` });
    }
    const result = resolveProviderSignIn(provider, profile, state.linkUserId);
    if ("error" in result) return backToApp(res, state.returnTo, { auth_error: result.error });
    if (result.linked) return backToApp(res, state.returnTo, { linked: provider.id });
    const code = newSecret("ql_");
    db.putLoginCode(sha256(code), result.userId, LOGIN_CODE_TTL);
    backToApp(res, state.returnTo, { login_code: code });
  });

  app.post("/api/auth/exchange", (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const code = req.body?.code;
    const userId = typeof code === "string" && code ? db.takeLoginCode(sha256(code)) : undefined;
    const user = userId ? db.getUser(userId) : undefined;
    if (!user) return fail(res, 400, "That sign-in has expired. Please try again.");
    res.json({ token: startSession(user.id), user: publicUser(user) });
  });

  /** Emails a code that confirms a sensitive change, for accounts without a password. */
  app.post("/api/me/confirm-code", requireSession, (req, res) => {
    if (!mailer) return fail(res, 501, "Email isn't set up on this server.");
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const user = db.getUser(res.locals.userId)!;
    if (!user.email || !user.emailVerified) return fail(res, 400, "Your account has no verified email address.");
    sendCode(user, "confirm", user.email);
    res.json({ ok: true });
  });

  /** Removes a sign-in method. The last way in can't be removed. */
  app.delete("/api/me/identities/:provider", requireSession, (req, res) => {
    const user = db.getUser(res.locals.userId)!;
    const others = db.identitiesFor(user.id).filter((i) => i.provider !== String(req.params.provider));
    if (!user.hasPassword && others.length === 0 && !db.appleLink({ userId: user.id })) {
      return fail(res, 400, "Add a password first, so you can still sign in.");
    }
    if (!db.removeIdentity(user.id, String(req.params.provider))) return fail(res, 404, "That sign-in method isn't linked.");
    res.sendStatus(204);
  });

  // Permanently deletes the account and everything in it (App Store guideline 5.1.1(v)).
  // Asks the person to prove it's them again, so an unlocked phone or a stolen session can't do it:
  // { password } for password accounts, or { apple: { identityToken, nonce, authorizationCode } }
  // from a fresh Sign in with Apple for accounts made that way.
  // Errors are 403, not 401: a failed confirmation must not look like an ended session to the app.
  app.delete("/api/me", requireSession, async (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const { apple: appleProof } = req.body ?? {};
    const user = db.getUser(res.locals.userId)!;
    const link = db.appleLink({ userId: user.id });

    let freshCode: string | undefined;
    if (appleProof && link && apple) {
      let who: AppleIdentity | undefined;
      try {
        who = await apple.verifyIdentityToken(appleProof.identityToken, appleProof.nonce);
      } catch {
        /* falls through to 403 */
      }
      if (who?.sub !== link.sub) return fail(res, 403, "That Apple ID isn't the one this account uses.");
      if (typeof appleProof.authorizationCode === "string") freshCode = appleProof.authorizationCode;
    } else if (link && !user.hasPassword) {
      // Deleting an Apple account takes a fresh Apple sign-in, which also lets us revoke access at Apple.
      return fail(res, 403, "Confirm with Apple to delete your account.");
    } else {
      // A password, an emailed code or a recent sign-in (see confirmIdentity).
      const denied = await confirmIdentity(user, req.body, res.locals.tokenHash);
      if (denied) return fail(res, 403, denied);
    }

    if (link) await revokeApple(link.clientId, link.refreshToken, freshCode);
    db.deleteUser(user.id);
    res.sendStatus(204);
  });

  /**
   * Tells Apple to forget the app for this Apple ID. Uses the stored refresh token, or redeems the
   * code from the confirming sign-in if there is none. A failure is logged but doesn't stop the
   * deletion: the person's data must go either way.
   */
  const revokeApple = async (clientId: string, refreshToken: string | null, freshCode?: string) => {
    if (!apple?.canRevoke) {
      console.warn("Sign in with Apple: no private key configured, so access couldn't be revoked at Apple.");
      return;
    }
    try {
      const token = refreshToken ?? (freshCode ? await apple.exchangeCode(freshCode, clientId) : undefined);
      if (!token) throw new AppleAuthError("no refresh token or authorization code");
      await apple.revoke(token, clientId);
    } catch (err) {
      console.error("Sign in with Apple: revoke failed:", (err as Error).message);
    }
  };

  // ---- sharing -----------------------------------------------------------------------

  sharingRoutes(app, { db, publicUrl, requireSession, sendMail: mailer ? sendMail : undefined, editSharing });
  publishRoutes(app, { db, requireSession, publishUrl: publishUrl.replace(/\/$/, ""), reportEmail });

  // ---- AI connector links -------------------------------------------------------------
  // Assistants can't type a password, so each account gets a revocable key for its MCP link.

  // { keepOthers: true } adds a link and leaves the others working, so connecting Claude doesn't cut off
  // ChatGPT. Without it (older apps, whose button says "Replace") the new link is the only one.
  app.post("/api/connector-key", requireSession, (req, res) => {
    const userId = res.locals.userId as string;
    const key = newSecret("qk_");
    if (req.body?.keepOthers === true) {
      if ((db.connectorKeyInfo(userId)?.count ?? 0) >= MAX_CONNECTOR_KEYS) {
        return fail(res, 400, `You already have ${MAX_CONNECTOR_KEYS} connector links. Turn them off to start again.`);
      }
      db.addConnectorKey(userId, sha256(key));
    } else db.replaceConnectorKey(userId, sha256(key));
    res.json({ key, mcpUrl: `${publicUrl}/mcp/${key}` });
  });

  app.delete("/api/connector-key", requireSession, (_req, res) => {
    db.revokeConnectorKeys(res.locals.userId);
    res.sendStatus(204);
  });

  // Apps connected with OAuth (a ChatGPT app, a Claude connector): list them, and disconnect one.
  app.get("/api/connected-apps", requireSession, (_req, res) => {
    res.json(
      db.oauthGrants(res.locals.userId).map((g) => ({
        id: g.grantId,
        name: oauth?.client(g.clientId)?.client_name?.trim() || "An app",
        connectedAt: g.connectedAt,
      })),
    );
  });

  app.delete("/api/connected-apps/:id", requireSession, (req, res) => {
    const id = req.params.id as string;
    if (!db.oauthGrants(res.locals.userId).some((g) => g.grantId === id)) return fail(res, 404, "No such connected app.");
    db.revokeOAuthGrant(id);
    res.sendStatus(204);
  });

  // ---- sync ---------------------------------------------------------------------------

  app.get("/api/sync", requireSession, (req, res) => {
    const since = Number(req.query.since ?? 0) || 0;
    res.json(db.pull(res.locals.userId, since));
  });

  app.post("/api/sync", requireSession, (req, res) => {
    const body = req.body as SyncPushRequest;
    if (!body || !Array.isArray(body.notes) || !Array.isArray(body.folders)) {
      return void res.status(400).json({ error: "expected { folders: [], notes: [] }" });
    }
    res.json(db.push(res.locals.userId, body, res.locals.tokenHash));
  });

  // ---- push notifications -------------------------------------------------------------
  // A device registers its APNs token under its session; the token goes away with the session.

  const validToken = (t: unknown): t is string => typeof t === "string" && /^[0-9a-f]{32,200}$/i.test(t);

  app.post("/api/devices", requireSession, (req, res) => {
    const { token, platform, alerts } = (req.body ?? {}) as Partial<DeviceRegistration>;
    if (!validToken(token) || platform !== "ios") return fail(res, 400, "expected { token, platform: 'ios', alerts }");
    db.putDevice(res.locals.userId, res.locals.tokenHash, token.toLowerCase(), platform, alerts === true);
    res.sendStatus(204);
  });

  app.delete("/api/devices", requireSession, (req, res) => {
    const { token } = req.body ?? {};
    if (!validToken(token)) return fail(res, 400, "expected { token }");
    db.deleteDevice(res.locals.userId, token.toLowerCase());
    res.sendStatus(204);
  });

  // v2 adds shared notes: each comes with the user's role and, when shared, its members. Older apps
  // stay on v1, which only ever sees notes the user owns.
  app.get("/api/v2/sync", requireSession, (req, res) => {
    const since = Number(req.query.since ?? 0) || 0;
    res.json(db.pullV2(res.locals.userId, since));
  });

  app.post("/api/v2/sync", requireSession, (req, res) => {
    const body = req.body as SyncPushRequestV2;
    if (!body || !Array.isArray(body.notes) || !Array.isArray(body.folders)) {
      return void res.status(400).json({ error: "expected { folders: [], notes: [] }" });
    }
    res.json(db.pushV2(res.locals.userId, body, res.locals.tokenHash));
  });

  // ---- MCP (Streamable HTTP, stateless) ----------------------------------------------
  // Two ways to authenticate, because AI connectors differ:
  //   POST /mcp          with  Authorization: Bearer <key>   (Claude Code, mcp-remote)
  //   POST /mcp/<key>                                         (Claude.ai / ChatGPT connector URL)
  const requireConnectorKey = async (req: Request, res: Response, next: NextFunction) => {
    // Older tokens may contain "/", so the route captures every remaining path segment.
    const fromPath = req.params.token as string | string[] | undefined;
    const token = bearer(req);
    let userId: string | undefined;
    // An OAuth access token (ChatGPT app, Claude connector)...
    if (token && oauth) {
      try {
        const info = await oauth.verifyAccessToken(token);
        userId = info.extra?.userId as string;
        res.locals.assistant = info.extra?.assistant;
        res.locals.via = "oauth";
      } catch (err) {
        // Not one of ours: try it as a connector key. Anything else is our fault, not the token's: a 401
        // would make the app throw away a good sign-in.
        if (!(err instanceof InvalidTokenError)) throw err;
      }
    }
    // ...or a personal connector key, in the Authorization header or the URL.
    if (!userId) {
      const key = token || (Array.isArray(fromPath) ? fromPath.join("/") : (fromPath ?? ""));
      if (key && legacyToken && safeEqual(key, legacyToken)) userId = db.legacyTokenOwner();
      else if (key) userId = db.userForConnectorKey(sha256(key));
    }
    if (!userId) {
      // Tells an MCP client where to sign in (RFC 9728), which is how ChatGPT and Claude start OAuth.
      // Not on /mcp/<key>: a wrong key there should read as a wrong link, not as a prompt to sign in.
      if (oauth && !fromPath) {
        res.setHeader(
          "WWW-Authenticate",
          `Bearer ${token ? 'error="invalid_token", ' : ""}resource_metadata="${resourceMetadataUrl}"`,
        );
      }
      return void res.status(401).json({
        error: "unauthorized",
        message: fromPath
          ? "This connector link no longer works. Create a new one in ProperNotes: Settings → Connector Link."
          : "Sign in to ProperNotes to use this connector.",
      });
    }
    res.locals.userId = userId;
    next();
  };
  const handleMcp = async (req: Request, res: Response) => {
    const assistant = res.locals.assistant ?? assistantFromUserAgent(req.header("user-agent"));
    const server = createMcpServer(db, res.locals.userId, publicUrl, assistant);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      // Failures inside a call still answer 200, so note them for the log line. Not their text: it can
      // hold note titles.
      const send = transport.send.bind(transport);
      transport.send = (message, options) => {
        const m = message as { error?: { code?: number }; result?: { isError?: boolean } };
        if (m.error) res.locals.mcpError = `error ${m.error.code}`;
        else if (m.result?.isError) res.locals.mcpError = "tool error";
        return send(message, options);
      };
      await transport.handleRequest(req, res, withCurrentToolNames(req.body));
    } catch (err) {
      console.error("MCP error", err);
      if (!res.headersSent) {
        res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
      }
    }
  };
  const mcpNotAllowed = (_req: Request, res: Response) =>
    void res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null });

  // One log line per MCP call, so a connector that "only works sometimes" leaves a trace:
  //   mcp 200 tools/call search 42ms chatgpt
  //   mcp 401 initialize 3ms chatgpt (no or unknown key)
  //   mcp 200 tools/call fetch 4ms chatgpt (tool error)
  //   mcp aborted tools/call update_note 30012ms claude (the client hung up first)
  // Never logs the path: it can hold the connector key.
  const logMcp = (req: Request, res: Response, next: NextFunction) => {
    if (!mcpLog) return next();
    const started = Date.now();
    const calls = (Array.isArray(req.body) ? req.body : [req.body]) as { method?: unknown; params?: { name?: unknown } }[];
    const what = calls
      .map((c) => [c?.method, c?.method === "tools/call" ? c.params?.name : undefined].filter((x) => typeof x === "string").map(logSafe).join(" "))
      .join(", ") || "(no method)";
    let done = false;
    const line = (status: string) => {
      if (done) return;
      done = true;
      const ms = Date.now() - started;
      // oauth: an access token; header: a connector key in Authorization; url: a key in the path.
      const via = res.locals.via ?? (req.header("authorization") ? "header" : "url");
      const client = res.locals.assistant ?? assistantFromUserAgent(req.header("user-agent"));
      const ua = logSafe(req.header("user-agent"));
      const note = status === "401" ? " (no or unknown key)" : status === "aborted" ? " (the client hung up first)" : res.locals.mcpError ? ` (${res.locals.mcpError})` : "";
      mcpLog(`mcp ${status} ${what} ${ms}ms ${client} via ${via}${note} ua="${ua}"`);
    };
    res.on("finish", () => line(String(res.statusCode)));
    res.on("close", () => line("aborted"));
    next();
  };

  app.post("/mcp", logMcp, requireConnectorKey, handleMcp);
  app.post("/mcp/*token", logMcp, requireConnectorKey, handleMcp);
  app.get(["/mcp", "/mcp/*token"], mcpNotAllowed);
  app.delete(["/mcp", "/mcp/*token"], mcpNotAllowed);
  // A body that isn't JSON, one that's too big, or a failure while signing in: answer as JSON-RPC, not HTML.
  app.use("/mcp", (err: any, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const status = err?.status >= 400 && err?.status < 500 ? err.status : 500;
    if (status === 500) console.error("MCP error", err);
    const [code, message] =
      status === 500 ? [-32603, "Internal error"] : status === 413 ? [-32600, "Request too large"] : [-32700, "Parse error"];
    res.status(status).json({ jsonrpc: "2.0", error: { code, message }, id: null });
  });

  // ---- Web app ------------------------------------------------------------------------
  if (staticDir && existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false, maxAge: "1h" }));
    app.get(/^(?!\/api\/|\/mcp).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(join(staticDir, "index.html"));
    });
  }

  return app;
}
