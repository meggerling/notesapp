# Quill Notes

An Apple Notes–style notes app with:

- **Web app** (installable PWA) and an **iOS app** that share one codebase
- **Offline-first**: every note lives on the device and syncs when it can
- **Claude & ChatGPT integration** through one MCP server, so AI assistants can search, read and write your notes

<p><img src="docs/desktop.png" width="640" alt="Desktop: folders, note list and editor"> <img src="docs/iphone-list.png" width="150" alt="iPhone note list"> <img src="docs/iphone-note-dark.png" width="150" alt="iPhone note in dark mode"></p>

```
apps/server   Node sync server + MCP endpoint + hosts the web app (SQLite, no native deps)
apps/web      React app (TipTap editor, IndexedDB via Dexie, service worker)
apps/web/ios  Capacitor iOS project wrapping the web app
packages/shared  Types, sync protocol, HTML <-> Markdown/text helpers
```

## Quick start

Requires Node 22.5+.

```bash
npm install
npm run build      # build the web app
npm start          # http://localhost:8787
```

The server prints an **access token** on startup (saved in `data/token`, or set `QUILL_TOKEN`).
Open the app, then **Settings (gear) → Connect** with the server URL and token.

For development with hot reload: `npm run dev` (web on http://localhost:5173, API proxied to :8787).

## Online & offline

| State | What happens |
|---|---|
| **On this device** | No server connected. Notes are stored in the browser/app only. |
| **Synced** | Connected. Edits upload ~1.5 s after you stop typing; other devices' changes arrive every 30 s, on focus and when the app returns to the foreground. |
| **Offline** | Network or server unreachable. Everything keeps working; unsynced notes show an orange dot and upload automatically when you're back. |
| **Offline mode** | *Settings → Work Offline* pauses syncing on purpose. |

The web app's service worker caches the app itself, so it opens with no connection. In the iOS app the
web assets are bundled, so it always works offline.

**Sync design:** every write on the server gets an increasing sequence number; clients push their
dirty records, then pull everything after their cursor. Conflicts resolve **last-writer-wins per note**
(by edit time), and deletes are tombstones so they propagate. Notes written while not connected are uploaded
when you first connect.

## Claude & ChatGPT (MCP)

The server exposes an MCP endpoint with these tools:
`search`, `fetch` (ChatGPT deep-research shape), `list_folders`, `list_notes`, `search_notes`, `get_note`,
`create_note`, `update_note` (append or replace), `delete_note`, `create_folder`.
Content goes in and out as Markdown (headings, lists, `- [ ]` checklists, bold/italic).

The connector URLs are shown in the app under **Settings → Claude & ChatGPT**.
AI connectors need to reach your server over **public HTTPS** (deploy it, or use a tunnel such as
`cloudflared tunnel --url http://localhost:8787` while testing).

**Claude.ai / Claude Desktop / Claude mobile:** Settings → Connectors → *Add custom connector* →
URL `https://YOUR-SERVER/mcp/YOUR-TOKEN`.

**ChatGPT:** Settings → Apps & Connectors → Advanced → enable *Developer mode*, then *Create* a connector
with URL `https://YOUR-SERVER/mcp/YOUR-TOKEN` and authentication *No authentication*
(the token in the URL is the secret).

**Claude Code:**
```bash
claude mcp add --transport http quill https://YOUR-SERVER/mcp --header "Authorization: Bearer YOUR-TOKEN"
```

Notes the assistant creates sync to all your devices; links it returns (`https://YOUR-SERVER/#/note/<id>`)
open the note in the web app.

> Treat the `/mcp/<token>` URL like a password. Rotate it by changing `QUILL_TOKEN` (or deleting
> `data/token`) and restarting.

## iOS app

The iOS project is in `apps/web/ios` (Capacitor 8, Swift Package Manager; no CocoaPods). On a Mac with Xcode:

```bash
npm install
npm run ios                      # build web app + copy into the iOS project
cd apps/web && npx cap open ios  # opens Xcode → pick your team under Signing → Run
```

Before shipping, change the bundle id `com.example.quillnotes` in `apps/web/capacitor.config.ts` and in Xcode.
In the app, enter your server's **https** URL and token under Settings. Plain `http` only works for
local-network addresses (iOS App Transport Security).

## Deploying to Render

This repo includes a Render Blueprint (`render.yaml`).

1. Push this repo to GitHub.
2. In Render: **New → Blueprint**, then pick the repo and click **Apply**. Render builds the Dockerfile and creates
   the service with a 1 GB disk for your notes.
3. When the deploy is live, open the service's **Environment** tab and copy the value of `QUILL_TOKEN`.
   That's your access token.
4. Open `https://<your-service>.onrender.com`, click the gear icon, and connect with that URL and token.

The Blueprint uses the **Starter** plan because a persistent disk requires a paid plan. On the free plan,
the filesystem is wiped on every restart and deploy, so you would lose notes stored on the server.

## Deploying elsewhere

```bash
docker build -t quill-notes .
docker run -d -p 8787:8787 -v quill-data:/data \
  -e PUBLIC_URL=https://notes.example.com quill-notes
docker logs <container>   # shows the token
```

Put it behind HTTPS (Caddy, Fly.io, Railway, Render, a VPS…). Data is one SQLite file in `/data`.

| Env var | Default | |
|---|---|---|
| `PORT` | `8787` | |
| `DATA_DIR` | `./data` | SQLite database + generated token |
| `QUILL_TOKEN` | generated | Access token for the app and MCP |
| `PUBLIC_URL` | `http://localhost:PORT` | Used in links returned to AI assistants |

## Tests

```bash
npm test            # sync, conflict resolution, auth, and every MCP tool via a real MCP client
npm run typecheck
```

## Current limitations / next steps

- **Single user per server** (one token). Multi-user accounts would add a users table and per-user scoping.
- **Conflict resolution is per note**, so simultaneous edits to the *same* note on two offline devices keep
  the later one. A CRDT (Yjs) would merge them character by character.
- **MCP auth** is a bearer token or a secret URL. Publishing a ChatGPT app to the directory requires OAuth.
- Not yet: attachments/images, sharing, locked notes, tags, iOS share extension and widgets.
