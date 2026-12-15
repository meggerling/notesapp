import express, { type NextFunction, type Request, type Response } from "express";
import { existsSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { SyncPushRequest } from "@quill/shared";
import type { NotesDB } from "./db.ts";
import { createMcpServer } from "./mcp.ts";

export interface AppOptions {
  db: NotesDB;
  token: string;
  /** Public base URL, used for links back into the app from AI tools. */
  publicUrl: string;
  /** Built web app to serve (apps/web/dist). */
  staticDir?: string;
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp({ db, token, publicUrl, staticDir }: AppOptions) {
  const app = express();
  app.disable("x-powered-by");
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

  const requireToken = (req: Request, res: Response, next: NextFunction) => {
    const header = req.header("authorization") ?? "";
    // The URL form is /mcp/<token>. Tokens may contain "/" (Render generates base64), so the
    // route captures every remaining path segment and joins them back together.
    const fromPath = req.params.token as string | string[] | undefined;
    const given = header.startsWith("Bearer ")
      ? header.slice(7)
      : Array.isArray(fromPath) ? fromPath.join("/") : (fromPath ?? "");
    if (given && safeEqual(given, token)) return next();
    res.status(401).json({ error: "unauthorized" });
  };

  app.get("/api/health", (_req, res) => void res.json({ ok: true }));

  // Lets the client check a server URL + token pair before saving it.
  app.get("/api/me", requireToken, (_req, res) => void res.json({ ok: true, cursor: db.cursor() }));

  app.get("/api/sync", requireToken, (req, res) => {
    const since = Number(req.query.since ?? 0) || 0;
    res.json(db.pull(since));
  });

  app.post("/api/sync", requireToken, (req, res) => {
    const body = req.body as SyncPushRequest;
    if (!body || !Array.isArray(body.notes) || !Array.isArray(body.folders)) {
      return void res.status(400).json({ error: "expected { folders: [], notes: [] }" });
    }
    res.json(db.push(body));
  });

  // ---- MCP (Streamable HTTP, stateless) ----------------------------------------
  // Two ways to authenticate, because AI connectors differ:
  //   POST /mcp          with  Authorization: Bearer <token>   (Claude Code, mcp-remote)
  //   POST /mcp/<token>                                         (Claude.ai / ChatGPT connector URL)
  const handleMcp = async (req: Request, res: Response) => {
    const server = createMcpServer(db, publicUrl);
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

  app.post("/mcp", requireToken, handleMcp);
  app.post("/mcp/*token", requireToken, handleMcp);
  app.get(["/mcp", "/mcp/*token"], mcpNotAllowed);
  app.delete(["/mcp", "/mcp/*token"], mcpNotAllowed);

  // ---- Web app ------------------------------------------------------------------
  if (staticDir && existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false, maxAge: "1h" }));
    app.get(/^(?!\/api\/|\/mcp).*/, (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(join(staticDir, "index.html"));
    });
  }

  return app;
}
