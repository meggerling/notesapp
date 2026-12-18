import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { newId, type DeviceRegistration, type SyncPushRequest } from "@quill/shared";
import type { CodePurpose, NotesDB, User } from "./db.ts";
import type { Mailer } from "./mail.ts";
import { assistantFromUserAgent, createMcpServer } from "./mcp.ts";
import { type AppleAuth, type AppleIdentity, AppleAuthError } from "./apple.ts";
import { Notifier, type PushSender } from "./push.ts";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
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
  /** Sends verification and reset codes. Without one, email features are switched off. */
  mailer?: Mailer;
  /** Auth attempts allowed per 15 minutes: per client IP (all calls) and per username (failed logins). */
  rateLimits?: { perIp: number; perUsername: number };
  /** Sends push notifications (APNs). Without one, devices still register but nothing is sent. */
  pushSender?: PushSender;
  /** Batching of pushes after writes (see Notifier). */
  pushTiming?: { debounceMs?: number; maxWaitMs?: number };
  /** Gets one line per MCP request (status, method, tool, time, client). Off when left out. */
  mcpLog?: (line: string) => void;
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
});

const CODE_TTL = 15 * 60_000;
const CODE_ATTEMPTS = 5;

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
  mcpLog,
  oauth: oauthOption = true,
}: AppOptions) {
  const app = express();
  // Every accepted write tells the user's other devices to sync.
  const notifier = pushSender ? new Notifier(db, pushSender, pushTiming) : undefined;
  if (notifier) db.onChange = (userId, origin, noteIds) => notifier.noteChange(userId, origin, noteIds);
  app.disable("x-powered-by");
  // Behind Render's (or any) reverse proxy: use the client IP it forwards, for rate limiting.
  app.set("trust proxy", 1);
  app.use(express.json({ limit: "20mb" }));

  // The iOS app (capacitor://localhost) and dev servers call the API cross-origin.
  // Auth is a bearer token, not cookies, so a permissive CORS policy is safe.
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Expose-Headers", "Mcp-Session-Id");
    if (req.method === "OPTIONS") return void res.sendStatus(204);
    next();
  });

  const bearer = (req: Request) => {
    const h = req.header("authorization") ?? "";
    return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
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
    const rateLimit = typeof oauthOption === "object" && oauthOption.rateLimits === false ? (false as const) : undefined;
    app.use(
      mcpAuthRouter({
        provider: oauth,
        issuerUrl: new URL(publicUrl),
        resourceServerUrl: new URL(mcpUrl),
        resourceName: "ProperNotes",
        scopesSupported: [SCOPE],
        // Registered apps keep working: a client secret that expired would silently disconnect them.
        clientRegistrationOptions: { clientSecretExpirySeconds: 0, ...(rateLimit === false && { rateLimit }) },
        ...(rateLimit === false && {
          authorizationOptions: { rateLimit },
          tokenOptions: { rateLimit },
          revocationOptions: { rateLimit },
        }),
      }),
    );
    app.use(consentRoutes(oauth, requireSession));
  }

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

  // ---- accounts -------------------------------------------------------------------

  app.get("/api/health", (_req, res) => void res.json({ ok: true }));

  app.get(
    "/api/auth/config",
    (_req, res) =>
      void res.json({ allowSignups: allowSignups || db.userCount() === 0, email: !!mailer, apple: !!apple }),
  );

  app.post("/api/auth/signup", async (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    if (!allowSignups && db.userCount() > 0) return fail(res, 403, "New accounts are turned off on this server.");
    const { username, password, email: rawEmail } = req.body ?? {};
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
    if (email && mailer) sendCode(user, "verify", email);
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
      auth: { password: !!user.passwordHash, apple: !!db.appleLink({ userId: user.id }) },
      connectorKey: db.connectorKeyInfo(user.id) ?? null,
    });
  });

  app.post("/api/auth/password", requireSession, async (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const { currentPassword, newPassword } = req.body ?? {};
    const user = db.getUser(res.locals.userId)!;
    if (typeof currentPassword !== "string" || !user.passwordHash || !(await verifyPassword(currentPassword, user.passwordHash))) {
      return fail(res, 401, "Your current password is incorrect.");
    }
    const problem = validatePassword(newPassword);
    if (problem) return fail(res, 400, problem);
    db.setPassword(user.id, await hashPassword(newPassword));
    db.deleteOtherSessions(user.id, res.locals.tokenHash); // sign out other devices
    if (user.email && user.emailVerified) {
      sendMail(
        user.email,
        "Your ProperNotes password was changed",
        `The password for your ProperNotes account "${user.username}" was just changed, and your other devices were signed out.\n\nIf this wasn't you, reset your password from the sign-in screen ("Forgot password?").`,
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
    const { email: rawEmail, password } = req.body ?? {};
    const user = db.getUser(res.locals.userId)!;
    // 403, not 401: a wrong password here must not look like an ended session to the app.
    if (typeof password !== "string" || !(await verifyPassword(password, user.passwordHash))) {
      return fail(res, 403, "That password is incorrect.");
    }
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

  // Permanently deletes the account and everything in it (App Store guideline 5.1.1(v)).
  // Asks the person to prove it's them again, so an unlocked phone or a stolen session can't do it:
  // { password } for password accounts, or { apple: { identityToken, nonce, authorizationCode } }
  // from a fresh Sign in with Apple for accounts made that way.
  // Errors are 403, not 401: a failed confirmation must not look like an ended session to the app.
  app.delete("/api/me", requireSession, async (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    const { password, apple: appleProof } = req.body ?? {};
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
    } else if (typeof password !== "string" || !user.passwordHash || !(await verifyPassword(password, user.passwordHash))) {
      return fail(res, 403, user.passwordHash ? "That password is incorrect." : "Confirm with Apple to delete your account.");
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

  // ---- AI connector links -------------------------------------------------------------
  // Assistants can't type a password, so each account gets a revocable key for its MCP link.

  app.post("/api/connector-key", requireSession, (_req, res) => {
    const key = newSecret("qk_");
    db.replaceConnectorKey(res.locals.userId, sha256(key));
    res.json({ key, mcpUrl: `${publicUrl}/mcp/${key}` });
  });

  app.delete("/api/connector-key", requireSession, (_req, res) => {
    db.revokeConnectorKey(res.locals.userId);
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
      } catch {
        // Not one of ours: try it as a connector key.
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
      return void res.status(401).json({ error: "unauthorized" });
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
      await transport.handleRequest(req, res, req.body);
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
  //   mcp aborted tools/call update_note 30012ms claude (the client hung up first)
  // Never logs the path: it can hold the connector key.
  const logMcp = (req: Request, res: Response, next: NextFunction) => {
    if (!mcpLog) return next();
    const started = Date.now();
    const calls = (Array.isArray(req.body) ? req.body : [req.body]) as { method?: unknown; params?: { name?: unknown } }[];
    const what = calls
      .map((c) => [c?.method, c?.method === "tools/call" ? c.params?.name : undefined].filter((x) => typeof x === "string").join(" "))
      .join(", ") || "(no method)";
    let done = false;
    const line = (status: string) => {
      if (done) return;
      done = true;
      const ms = Date.now() - started;
      // oauth: an access token; header: a connector key in Authorization; url: a key in the path.
      const via = res.locals.via ?? (req.header("authorization") ? "header" : "url");
      const client = res.locals.assistant ?? assistantFromUserAgent(req.header("user-agent"));
      const ua = (req.header("user-agent") ?? "").slice(0, 80);
      const note = status === "401" ? " (no or unknown key)" : status === "aborted" ? " (the client hung up first)" : "";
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
