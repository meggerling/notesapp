# ProperNotes for Mac

The Mac app is the same web app in its own window (built with [Electron](https://www.electronjs.org/)),
in `apps/desktop`. It has its own Dock icon and menu bar, remembers its window size, and keeps notes
on the Mac so it works offline, then syncs with the server in `apps/web/.env.desktop` (change it on
the sign-in screen if needed).

**Quick Note:** press ⌃⌥⌘N in any app (or File ▸ Quick Note, or the Dock icon's menu) for a small window
to jot a note without leaving what you're doing; ⌘↩ adds it, Esc hides it. Change or turn off the
shortcut in Settings ▸ Quick Note.

## Run it

```bash
npm run desktop
```

Builds the web app into `apps/desktop/web` and opens the Mac app.

### Live reload while developing

```bash
npm run desktop:live
```

Starts the local sync server and the Vite dev server, and opens the app pointed at them, so every save
shows up right away. It keeps its own notes, separate from the installed app's.

## Install it in Applications

```bash
npm run desktop:dist
```

Makes `apps/desktop/release/ProperNotes-0.1.0-arm64.dmg` (and a `.zip`). Open the DMG and drag
**ProperNotes** to Applications.

The app isn't signed with an Apple Developer ID yet, so it's only meant for your own Mac. If macOS
says it can't be opened, right-click it in Applications → **Open**, or go to **System Settings →
Privacy & Security** and choose **Open Anyway**.

## Why not the iOS project on Mac?

Mac Catalyst would reuse the Xcode project, but Capacitor's prebuilt frameworks don't include Mac
builds, so it fails to compile. Electron also gives a normal Mac window: freely resizable, with standard
menus and keyboard shortcuts.

## Next steps

- Sign and notarize with a Developer ID so it opens without warnings on other Macs.
- Auto-updates (electron-updater) once there's a place to publish releases.
- An Intel or universal build: change `arch` in `apps/desktop/package.json`.
