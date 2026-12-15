import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { newId, type SyncPushRequest } from "@quill/shared";
import type { NotesDB, User } from "./db.ts";
import { createMcpServer } from "./mcp.ts";
import { type AppleAuth, type AppleIdentity, AppleAuthError } from "./apple.ts";
import {
  RateLimiter,
  dummyPasswordHash,
  hashPassword,
  newSecret,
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
  /** Auth attempts allowed per 15 minutes: per client IP (all calls) and per username (failed logins). */
  rateLimits?: { perIp: number; perUsername: number };
}

const SIX_MONTHS = 182 * 86_400_000;

const publicUser = (u: User) => ({ id: u.id, username: u.username, createdAt: u.createdAt });

export function createApp({
  db,
  publicUrl,
  staticDir,
  allowSignups = true,
  legacyToken,
  sessionTtlMs = SIX_MONTHS,
  rateLimits = { perIp: 30, perUsername: 10 },
  apple,
}: AppOptions) {
  const app = express();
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

  // ---- accounts -------------------------------------------------------------------

  app.get("/api/health", (_req, res) => void res.json({ ok: true }));

  app.get("/api/auth/config", (_req, res) =>
    void res.json({ allowSignups: allowSignups || db.userCount() === 0, apple: !!apple }),
  );

  app.post("/api/auth/signup", async (req, res) => {
    const wait = ipLimit.hit(req.ip ?? "");
    if (wait) return limited(res, wait);
    if (!allowSignups && db.userCount() > 0) return fail(res, 403, "New accounts are turned off on this server.");
    const { username, password } = req.body ?? {};
    const problem = validateUsername(username) ?? validatePassword(password);
    if (problem) return fail(res, 400, problem);
    if (db.findUserByName(username)) return fail(res, 409, "That username is taken.");
    let user: User;
    try {
      user = db.createUser(newId(), username, await hashPassword(password));
    } catch {
      return fail(res, 409, "That username is taken."); // lost a race with an identical signup
    }
    res.status(201).json({ token: startSession(user.id), user: publicUser(user) });
  });

  app.post("/api/auth/login", async (req, res) => {
    const { username, password } = req.body ?? {};
    if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
      return fail(res, 400, "Enter your username and password.");
    }
    const userKey = username.toLowerCase();
    const wait = ipLimit.hit(req.ip ?? "") || userLimit.hit(userKey);
    if (wait) return limited(res, wait);
    const user = db.findUserByName(username);
    // Apple-only accounts have no password: check against the dummy so they take the same time and fail.
    const ok = await verifyPassword(password, user?.passwordHash || (await dummyPasswordHash()));
    if (!user || !ok) return fail(res, 401, "Incorrect username or password.");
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
        user = db.createUser(newId(), appleUsername(req.body.givenName), "", who);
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
    res.json({ ok: true });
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
    res.json(db.push(res.locals.userId, body));
  });

  // ---- MCP (Streamable HTTP, stateless) ----------------------------------------------
  // Two ways to authenticate, because AI connectors differ:
  //   POST /mcp          with  Authorization: Bearer <key>   (Claude Code, mcp-remote)
  //   POST /mcp/<key>                                         (Claude.ai / ChatGPT connector URL)
  const requireConnectorKey = (req: Request, res: Response, next: NextFunction) => {
    // Older tokens may contain "/", so the route captures every remaining path segment.
    const fromPath = req.params.token as string | string[] | undefined;
    const key = bearer(req) || (Array.isArray(fromPath) ? fromPath.join("/") : (fromPath ?? ""));
    let userId: string | undefined;
    if (key && legacyToken && safeEqual(key, legacyToken)) userId = db.legacyTokenOwner();
    else if (key) userId = db.userForConnectorKey(sha256(key));
    if (!userId) return void res.status(401).json({ error: "unauthorized" });
    res.locals.userId = userId;
    next();
  };

  const handleMcp = async (req: Request, res: Response) => {
    const server = createMcpServer(db, res.locals.userId, publicUrl);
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

  app.post("/mcp", requireConnectorKey, handleMcp);
  app.post("/mcp/*token", requireConnectorKey, handleMcp);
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
