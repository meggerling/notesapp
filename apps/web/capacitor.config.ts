import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.meggerling.notes",
  appName: "ProperNotes",
  webDir: "dist",
  ios: {
    contentInset: "never",
    backgroundColor: "#f4f0e6",
  },
  // Live reload (npm run ios:live): load the Vite dev server instead of the bundled copy.
  // Unset for normal builds, so `npm run ios` always ships the bundled app.
  ...(process.env.CAP_LIVE_URL ? { server: { url: process.env.CAP_LIVE_URL, cleartext: true } } : {}),
};

export default config;
