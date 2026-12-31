# ProperNotes

A calm notes app from the makers of ProperCal, with flagged lists, folder colours and notes your AI assistants can write in. It has:

- **Web app** (installable PWA) and an **iOS app** that share one codebase
- **Offline-first**: every note lives on the device and syncs when it can
- **Claude & ChatGPT integration** through one MCP server, so AI assistants can search, read and write your notes

<p><img src="docs/desktop.png" width="640" alt="Desktop: folders, note list and editor"> <img src="docs/iphone-list.png" width="150" alt="iPhone note list"> <img src="docs/iphone-note-dark.png" width="150" alt="iPhone note in dark mode"></p>

```
apps/server   Node sync server + MCP endpoint + hosts the web app (SQLite, no native deps)
apps/web      React app (TipTap editor, IndexedDB via Dexie, service worker)
apps/web/ios  Capacitor iOS project wrapping the web app
apps/desktop  Electron Mac app wrapping the web app
apps/site     The propernotes.app website and brand files (static, on Cloudflare)
packages/shared  Types, sync protocol, HTML <-> Markdown/text helpers
```

## Quick start

Requires Node 22.5+.

```bash
npm install
npm run build      # build the web app
npm start          # http://localhost:8787
```

Open the app and **create an account** (username and password). The first account created on a server
takes ownership of any notes stored there from before accounts existed. You can also choose
**Use without an account** to keep notes on the device only, and sign in later.

For development with hot reload: `npm run dev` (web on http://localhost:5173, API proxied to :8787).

## Accounts

- Username and password, or **Sign in with Apple** in the iOS app. Passwords are hashed with scrypt;
  sessions are random tokens stored hashed, last 6 months, and extend while in use.
- Sign-in attempts are rate-limited per IP and per username.
- **Signing out removes that account's notes from the device** (they stay on the server). If there are
  unsynced changes, you're warned first.
- **Changing your password signs out your other devices.**
- **Settings → Delete Account…** permanently deletes the account with all its notes, folders, sessions
  and connector link (after asking for the password, or a fresh Sign in with Apple for Apple accounts).
  Deleting the first account also retires the old `QUILL_TOKEN` link, so it can never reach another account.
- Set `ALLOW_SIGNUPS=false` to stop new accounts from being created (the first account always can be).
  This covers Sign in with Apple too: existing Apple accounts can still sign in.
- Locked out with no email on the account? On the server, run `npm run reset-password -w @quill/server -- <username>`.
- A published note breaking the rules? On the server, run `npm run take-down -w @quill/server -- <page link>`. The page goes at once and the note can't be published again.
- Google and Microsoft sign-in are planned.

### Sign in with Apple

The iOS app shows an Apple button when the server has it on (it is by default). The server checks
Apple's identity token (signature against Apple's published keys, issuer, audience = bundle ID,
expiry, and a one-time nonce) and links the account to the Apple ID's stable user ID, never its email,
which people can hide or change. A new Apple ID gets a new account with a username made from the
first name Apple shares (e.g. `michael`, or `michael-4821` if taken) and no password.

To delete an Apple account, the app asks for Sign in with Apple again, and the server tells Apple to
revoke ProperNotes' access (App Store guideline 5.1.1(v)). Revoking needs a **Sign in with Apple key**:

1. developer.apple.com → Certificates, Identifiers & Profiles → **Keys** → **+** → name it, tick
   **Sign in with Apple**, Configure → primary App ID `com.meggerling.notes` → Save → Continue → Register.
2. Download the `.p8` file (only possible once) and note the **Key ID**.
3. Set these on the server (on Render: Environment; never commit the key):

| Variable | Value |
| --- | --- |
| `APPLE_TEAM_ID` | Your team ID (`VB3R8K9HGL`) |
| `APPLE_KEY_ID` | The key's ID, e.g. `ABC123DEFG` |
| `APPLE_PRIVATE_KEY_PATH` | Path to the `.p8` file (on Render: add it as a Secret File, which lands in `/etc/secrets/<name>`) |
| `APPLE_PRIVATE_KEY` | Or the `.p8` file's contents instead of a path (`\n` for line breaks is fine) |
| `APPLE_CLIENT_IDS` | Accepted token audiences, comma-separated. Default `com.meggerling.notes`; add a Services ID if the web app gets the button |
| `APPLE_SIGN_IN` | `false` to turn Sign in with Apple off |

Without the key, sign-in still works, but deleting an account can't revoke access at Apple (the
server logs a warning at startup and on each deletion). The server stores each Apple account's
refresh token, which is what revocation uses.

## Online & offline

| State | What happens |
|---|---|
| **On this device** | Using the app without an account. Notes are stored in the browser/app only. |
| **Sign in to sync** | The session ended (e.g. password changed on another device). Notes and unsynced edits stay on the device until you sign in again. |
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
`search`, `fetch` (ChatGPT deep-research shape), `list_folders`, `list_notes`,
`create_note`, `update_note` (append or replace), `delete_note`, `create_folder`.
Content goes in and out as Markdown: headings, bullets, numbered lists, `- [ ]` checklists, flags (🔴 🟡 🟢),
quotes, code blocks, `---` dividers, links, **bold**, *italic*, ~~strike~~, `==highlight==`, `<u>underline</u>`
and `` `code` ``. A note read with `fetch` (its `content`) can be edited and sent back with `replace` without losing anything.

Each account creates its own private connector link in the app under **Settings → Connector Link**
(assistants can't type a password, so they use this link instead). The link is shown once.
Make one per assistant (up to 10): a new link leaves the others working, and **Turn Off** ends them all.
AI connectors need to reach your server over **public HTTPS** (deploy it, or use a tunnel such as
`cloudflared tunnel --url http://localhost:8787` while testing).

**Claude.ai / Claude Desktop / Claude mobile:** Settings → Connectors → *Add custom connector* →
your connector link.

**ChatGPT:** Settings → Apps & Connectors → Advanced → enable *Developer mode*, then *Create* a connector
with your connector link as the URL and authentication *No authentication*
(the key in the link is the secret).

**Signing in with OAuth instead of a link:** give the assistant `https://YOUR-SERVER/mcp` with
authentication *OAuth*. It registers itself, opens a ProperNotes page where you sign in and choose
**Allow**, and then keeps itself signed in (access tokens last an hour and refresh for 90 days).
Connected apps are listed under **Settings → Connected Apps**, where each can be disconnected (API:
`GET /api/connected-apps`, `DELETE /api/connected-apps/:id`); resetting a forgotten password or deleting the account disconnects them all.
OAuth turns on by itself when the server's public URL is HTTPS (or localhost). The code is in
`apps/server/src/mcpAuth.ts`.

**Claude Code:**
```bash
claude mcp add --transport http propernotes https://YOUR-SERVER/mcp --header "Authorization: Bearer YOUR-CONNECTOR-KEY"
```

Notes the assistant creates sync to all your devices; links it returns (`https://YOUR-SERVER/#/note/<id>`)
open the note in the web app.

> Treat the connector link like a password. If one may have leaked, turn your links off in Settings and make new ones.
>
> Servers set up before accounts existed: the old `QUILL_TOKEN` link keeps working and acts as the first
> account. Once your assistants use a personal connector link, remove `QUILL_TOKEN` from the server's settings.

## iOS app

The iOS project is in `apps/web/ios` (Capacitor 8, Swift Package Manager; no CocoaPods). On a Mac with Xcode:

```bash
npm install
npm run ios                      # build web app + copy into the iOS project
cd apps/web && npx cap open ios  # opens Xcode → pick your team under Signing → Run
```

Full walkthrough (running on your phone, App Store checklist, uploading): [docs/ios-release.md](docs/ios-release.md).

The bundle id is `com.meggerling.notes` (set in `apps/web/capacitor.config.ts` and in Xcode; keep them the same).
`npm run ios` builds with the server address in `apps/web/.env.ios`; change it if your server moves.
The sign-in screen also lets you change the server. iOS only allows plain `http` for local-network
addresses (App Transport Security).

## Reminders & push notifications

- **Reminders.** Tap the bell in a note to set a reminder (later today, tomorrow morning, next week, or
  any time). The time is synced with the note, and each iPhone schedules its own local notification
  for it, so reminders fire with no connection. Tapping a reminder opens the note. Claude and ChatGPT
  can set them too (`reminder` on `create_note` / `update_note`). Reminders set on the web appear on
  your iPhone; the web app itself doesn't show notifications.
- **Staying in sync.** When a device (or Claude/ChatGPT) changes a note, the server sends a silent push
  to your *other* iPhones so they sync in the background. Edits are batched: a push goes out once
  writes pause for 3 s (at most 15 s after the first), so typing doesn't send dozens.
  **Settings → Notifications → Notes Changed on Other Devices** (off by default) also shows a visible
  notification naming the note.
- Push tokens are tied to the session that registered them, so signing out, a revoked or expired
  session (e.g. after a password change) and deleting the account all remove them.

Push needs an **APNs authentication key** on the server; without one, everything else (including
reminders) still works. To set it up:

1. In the Apple Developer site: **Certificates, Identifiers & Profiles → Keys → +**, tick **Apple Push
   Notifications service (APNs)**, and download the `.p8` file (you can only download it once). Note the
   **Key ID**. Never commit the key.
2. Give the server these environment variables:

| Env var | Example | |
|---|---|---|
| `APNS_KEY_ID` | `ABC123DEFG` | Key ID of the `.p8` key |
| `APNS_TEAM_ID` | `VB3R8K9HGL` | Your Apple Developer team ID |
| `APNS_KEY_PATH` | `/etc/secrets/AuthKey.p8` | Path to the `.p8` file (on Render: a **Secret File**) |
| `APNS_KEY` | `-----BEGIN PRIVATE KEY-----\n…` | Alternative to `APNS_KEY_PATH`: the key's text; `\n` is read as a line break |
| `APNS_BUNDLE_ID` | `com.meggerling.notes` | Default shown |
| `APNS_ENV` | `production` | `production` for TestFlight/App Store builds (default); `sandbox` for builds run from Xcode |

On start the server logs `Push: APNs production (…)` or `Push: off`. A server talks to one APNs
environment: point a test server at `sandbox` to try push with an app run from Xcode. A device whose
token belongs to the other environment is dropped when APNs rejects it, and registers again the next
time the app starts.

## Mac app

```bash
npm run desktop        # build and open the Mac app
npm run desktop:dist   # make a .dmg to install in Applications
```

Details: [docs/mac-app.md](docs/mac-app.md).

## Deploying to Render

This repo includes a Render Blueprint (`render.yaml`).

1. Push this repo to GitHub.
2. In Render: **New → Blueprint**, then pick the repo and click **Apply**. Render builds the Dockerfile and creates
   the service with a 1 GB disk for your notes.
3. Open `https://<your-service>.onrender.com` and create your account.

The hosted ProperNotes runs this way as the `quill-notes` service, at `https://app.propernotes.app` (a custom
domain, with `PUBLIC_URL` set to match). The website at propernotes.app is separate: see
[apps/site/README.md](apps/site/README.md).

The Blueprint uses the **Starter** plan because a persistent disk requires a paid plan. On the free plan,
the filesystem is wiped on every restart and deploy, so you would lose notes stored on the server.

## Deploying elsewhere

```bash
docker build -t propernotes .
docker run -d -p 8787:8787 -v quill-data:/data \
  -e PUBLIC_URL=https://notes.example.com propernotes

```

Put it behind HTTPS (Caddy, Fly.io, Railway, Render, a VPS…). Data is one SQLite file in `/data`.
Then open the site and create your account.

| Env var | Default | |
|---|---|---|
| `PORT` | `8787` | |
| `DATA_DIR` | `./data` | SQLite database + generated token |
| `ALLOW_SIGNUPS` | `true` | Set to `false` to stop new accounts (the first account always can be created) |
| `QUILL_TOKEN` | unset | Legacy shared token, still accepted on `/mcp` as the first account |
| `RESEND_API_KEY`, `MAIL_FROM` | unset | Turn on email: verification codes and "Forgot password?". Without them, a local server prints emails to its log and a hosted one (Render, or `NODE_ENV=production`) leaves email off |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | unset | Turn on "Continue with Google" in the web app. Create an OAuth client (type *Web application*) in Google Cloud and add `PUBLIC_URL/api/auth/oauth/google/callback` as an authorised redirect URI |
| `APP_ORIGINS` | `http://localhost:5173` locally, none when hosted | Other web addresses a Google sign-in may return to, comma-separated (the server's own address always can) |
| `PUBLIC_URL` | `http://localhost:PORT` | Used in links returned to AI assistants, and for the Google sign-in callback |
| `PUBLISH_URL` | `PUBLIC_URL` | Where published notes are served (`/p/<token>`). Point a domain of their own at the same server (e.g. `https://pages.example.com`): that domain then serves pages only, and page links on the app's domain redirect there |
| `REPORT_EMAIL` | unset | Shown as "Report this page" on published notes |
| `LIVE_EDITING` | unset | `1` turns on live editing (Yjs, at `/collab`), sharing with edit access and edit links (docs/sharing-plan.md §9e). Devices keep live notes offline, so once on, keep it on (docs/sharing-plan.md §9c) |
| `APNS_*` | unset | Push notifications; see [Reminders & push notifications](#reminders--push-notifications) |

## Tests

```bash
npm test            # accounts, sessions, rate limits, per-user isolation, sync, migration, and every MCP tool
npm run typecheck
```

## Current limitations / next steps

- **No password reset by email yet** (no email is collected). Sign in with Apple/Google/Microsoft will give
  people a recovery path.
- **Rate limits are in memory**, which is right for one server instance; scaling out would move them to shared storage.
- **Conflict resolution is per note**, so simultaneous edits to the *same* note on two offline devices keep
  the later one. A CRDT (Yjs) would merge them character by character.
- **MCP auth** is a bearer token or a secret URL. Publishing a ChatGPT app to the directory requires OAuth.
- Not yet: attachments/images, sharing, locked notes, tags, iOS share extension and widgets.
