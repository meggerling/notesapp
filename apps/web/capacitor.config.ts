import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.meggerling.notes",
  appName: "Quill Notes",
  webDir: "dist",
  ios: {
    contentInset: "never",
    backgroundColor: "#f5f4f0",
  },
};

export default config;
