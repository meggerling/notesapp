# Getting ProperNotes onto your iPhone and the App Store

The iOS app is a Capacitor 8 project in `apps/web/ios` (Swift Package Manager, no CocoaPods).
Everything below happens on a Mac.

## 1. One-time Mac setup

1. Install **Xcode** from the Mac App Store and open it once so it installs its components.
2. Install **Node 22.5+** (for example `brew install node`).
3. Clone the repo and install:

```bash
git clone https://github.com/meggerling/notesapp.git
```

```bash
cd notesapp && npm install
```

## 2. Run it on your iPhone

1. Build the web app and copy it into the iOS project:

```bash
npm run ios
```

2. Open the project in Xcode:

```bash
cd apps/web && npx cap open ios
```

3. In Xcode, select the **App** project → **App** target → **Signing & Capabilities**:
   - **Team**: choose your Apple ID (add it under Xcode → Settings → Accounts if it isn't there).
     A free Apple ID is enough to run on your own phone; apps signed that way expire after 7 days.
   - **Bundle Identifier**: `com.meggerling.notes`. If you ever change it, set the same value as `appId` in
     `apps/web/capacitor.config.ts` and `APPLE_CLIENT_IDS` on the server. It can't change after the app is published.
   - The **ShareExtension** and **Widgets** targets (the share sheet and Home Screen widgets) use the same Team;
     their IDs are `com.meggerling.notes.share` and `com.meggerling.notes.widgets`. All three share the App Group
     `group.com.meggerling.notes`; Xcode registers it and the extension IDs the first time it signs them.
   - **Sign in with Apple** is already listed under capabilities (from `App/App.entitlements`). It needs
     a paid developer team with the capability on the App ID; with a free Apple ID, remove it here to
     run the app (the Apple button then fails, password accounts still work).
4. Plug in your iPhone (or use Wi-Fi pairing), pick it in the device menu at the top, and press **Run** (⌘R).
5. On the phone, the first time only:
   - **Settings → Privacy & Security → Developer Mode** → on (the phone restarts).
   - **Settings → General → VPN & Device Management** → trust your developer certificate.

The iPhone app ships a **copy** of the web app, made when you run `npm run ios`. Whenever you change
the web code, run it again and press Run in Xcode (`npm run ios:open` does both steps and opens Xcode).

### Live reload while developing

To see every save on the phone right away, like in the browser:

```bash
npm run ios:live
```

That starts the local sync server and the Vite dev server, and points the iOS app at them. Press
Run in Xcode once; after that, edits appear on the simulator instantly. For a real iPhone on the
same Wi-Fi, use `npm run ios:live -- --device` (allow **Local Network** access when the phone asks).
Press Ctrl+C to stop: the iOS project switches back to the bundled build automatically, so press Run
in Xcode again before testing the real app. In live mode the app syncs with your local server, and
it keeps its own on-device notes, separate from the installed build's.

**Push Notifications and Background Modes.** The project already has both capabilities
(`App/App.entitlements` and `UIBackgroundModes` → `remote-notification` in `Info.plist`); they appear under
**Signing & Capabilities**. Push needs a paid developer account: with a free Apple ID, Xcode will complain
about the Push Notifications capability; remove it from that list to run on your phone (reminders still
work, since they're local notifications). The App ID `com.meggerling.notes` must have Push Notifications
enabled in the developer portal (it does).

The app opens on the sign-in screen. Sign in or create an account to sync notes; it connects to the
server in `apps/web/.env.ios` (change it on the sign-in screen if needed). Choose **Use without an
account** to keep notes on the phone only.

## 3. Before submitting to the App Store

**Accounts and identity**
- [ ] Join the **Apple Developer Program** ($99/year): https://developer.apple.com/programs/
- [ ] Choose the final **bundle ID**. It can't be changed after the app is published.
- [ ] Create the app in **App Store Connect** (My Apps → +) with that bundle ID.
- [x] **Sign in with Apple** is on for the App ID and in the app's entitlements.
- [ ] Create a **Sign in with Apple key** and set `APPLE_TEAM_ID`, `APPLE_KEY_ID` and
      `APPLE_PRIVATE_KEY_PATH` (or `APPLE_PRIVATE_KEY`) on the server, so deleting an account revokes
      ProperNotes' access at Apple. Steps in the README, under Accounts → Sign in with Apple.

**Project settings (Xcode → App target → General)**
- [ ] **Display Name**, **Version** (`MARKETING_VERSION`, e.g. 1.0) and **Build** (`CURRENT_PROJECT_VERSION`).
      Increase Build for every upload. Both are set on the **project** (not the App target), so the share
      extension and widgets always match the app, as App Store Connect requires.
- [ ] App icon: `ios/App/App/Assets.xcassets/AppIcon.appiconset` holds one 1024×1024 PNG with no
      transparency, which is what Xcode needs. Replace it if you want a different icon.

**Questions Apple will ask you (your answers, not defaults)**
- [ ] **Export compliance / encryption.** The app only uses HTTPS through iOS, which is normally exempt.
      If that's your answer, you can add `ITSAppUsesNonExemptEncryption` = `NO` to `Info.plist` so you're
      not asked on every upload.
- [ ] **App Privacy ("nutrition label")** in App Store Connect: what data the app collects.
      Notes go only to the server the user chooses; there are no analytics or ads in the code.
- [ ] **Privacy policy URL.** Required for every app. A simple hosted page is enough.
- [ ] **Privacy manifest** (`PrivacyInfo.xcprivacy`). Capacitor ships its own. If you add native code or
      plugins that use "required reason" APIs, add an app-level one in Xcode (File → New → File → App Privacy).

**Store listing**
- [ ] Screenshots: at least one set for 6.9" iPhone (1320×2868). Simulator: iPhone 16 Pro Max → ⌘S.
      Add iPad screenshots too, since the app runs on iPad.
- [ ] Description, keywords, support URL, category (Productivity), age rating.

**App Review**
- [ ] The app works without an account (**Use without an account**), so a reviewer can use it right
      away. To let them test sign-in and sync, create a test account and put its username and
      password in **App Review Information → Sign-In Information**.
- [x] **Account deletion is required** (guideline 5.1.1(v)): apps that let people create an account
      must let them delete it from inside the app. ProperNotes has it under **Settings → Delete Account…**.
      Accounts made with Sign in with Apple confirm with Apple, and the server revokes the Apple
      token (needs the key above; check the server log says it's configured).
- [ ] Test **Sign in with Apple on a real device** (TestFlight or Xcode Run): the simulator shows the
      button, but signing in needs an Apple ID signed in on the device. Check a new Apple ID creates an
      account, signing in again reaches the same one, and Delete Account removes ProperNotes from
      Settings → [your name] → Sign in with Apple.
- [ ] Apps that are "just a website" get rejected (guideline 4.2). This one is fine because it works
      fully offline with bundled assets, but the more native it feels, the safer.

**Push notifications (APNs key on the server)**
- [ ] Create an APNs key: developer.apple.com → **Certificates, Identifiers & Profiles → Keys → +** →
      tick **Apple Push Notifications service (APNs)** → Continue → Register → **Download** the
      `AuthKey_XXXXXXXXXX.p8` file. It can only be downloaded once; keep it somewhere safe and **never
      commit it**. One key works for all your apps, sandbox and production. You can also tick APNs on the
      Sign in with Apple key instead of making a second one; then use the same file and key ID for both.
- [ ] On Render (service → **Environment**):
      - add a **Secret File** named `AuthKey.p8` with the file's contents (it appears at `/etc/secrets/AuthKey.p8`);
      - set `APNS_KEY_ID` (the 10-character key ID), `APNS_TEAM_ID` = `VB3R8K9HGL`,
        `APNS_KEY_PATH` = `/etc/secrets/AuthKey.p8`, and `APNS_ENV` = `production`.
      The log then shows `Push: APNs production (com.meggerling.notes)` after a deploy.
- [ ] TestFlight and App Store builds use **production** APNs. A build run from Xcode on your phone uses
      the **sandbox**, so it only gets pushes from a server with `APNS_ENV=sandbox` (e.g. one on your Mac).
- [ ] Test on a real phone: silent pushes don't reach the Simulator. Sign in on two devices, edit a note
      on one, and the other should have the change when you open it, without pulling. Turn on
      **Settings → Notifications → Notes Changed on Other Devices** to see a visible notification.
- [ ] In **App Privacy**, nothing new is collected: the push token is only used to tell the user's own
      devices to sync.

## 4. Upload

**From the terminal (recommended):** `npm run testflight` builds the web app, archives a release build
with a new build number (date and time), and uploads it. It signs with the Apple ID signed in to Xcode
(**Xcode → Settings → Accounts**); the first run creates the App Store distribution certificate and profile.
The app record must already exist in App Store Connect (bundle ID `com.meggerling.notes`).

**Or in Xcode:**

1. In Xcode, choose **Any iOS Device (arm64)** as the destination.
2. **Product → Archive**.
3. In the Organizer that opens: **Distribute App → App Store Connect → Upload**.
4. After processing (10–30 min), the build appears in App Store Connect under **TestFlight**.
   Install it on your phone with the TestFlight app to test the real release build.
5. When you're happy: on the app's version page, select the build, fill in the listing, and **Submit for Review**.
