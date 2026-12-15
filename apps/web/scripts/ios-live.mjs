// Live reload for the iOS app: the app loads the Vite dev server instead of its bundled copy,
// so every save shows up on the phone or simulator just like in the browser.
//
//   npm run ios:live            → iOS Simulator (dev server on localhost)
//   npm run ios:live -- --device → a real iPhone on the same Wi-Fi (dev server on this Mac's LAN IP)
//
// Then press Run in Xcode once. On exit (Ctrl+C) the iOS project is synced back to the bundled
// build, so the next Xcode run doesn't point at a dev server that isn't running.
import { spawn, spawnSync } from "node:child_process";
import { networkInterfaces } from "node:os";

const PORT = 5173;
const device = process.argv.includes("--device");

function lanIp() {
  for (const addrs of Object.values(networkInterfaces())) {
    for (const a of addrs ?? []) if (a.family === "IPv4" && !a.internal) return a.address;
  }
  throw new Error("No network connection found: connect this Mac to Wi-Fi to use --device.");
}

const url = `http://${device ? lanIp() : "localhost"}:${PORT}`;

function capSync(liveUrl) {
  const env = { ...process.env };
  if (liveUrl) env.CAP_LIVE_URL = liveUrl;
  else delete env.CAP_LIVE_URL;
  const r = spawnSync("npx", ["cap", "sync", "ios"], { stdio: "inherit", env });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

capSync(url);
console.log(`\niOS app now loads ${url}. Press Run in Xcode (npx cap open ios), then edit away.\n`);

// The app's API calls go to the dev server itself; Vite proxies /api to the local sync server.
const vite = spawn("npx", ["vite", "--host", "--port", String(PORT), "--strictPort"], {
  stdio: "inherit",
  env: { ...process.env, VITE_SERVER_URL: url },
});

let restored = false;
function restore() {
  if (restored) return;
  restored = true;
  console.log("\nSwitching the iOS project back to the bundled build…");
  capSync(null);
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    vite.kill(sig);
  });
}
vite.on("exit", (code) => {
  restore();
  process.exit(code ?? 0);
});
