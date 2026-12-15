import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    // Service worker: the web app loads and works with no connection at all.
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "icon-512.png"],
      manifest: {
        name: "Quill Notes",
        short_name: "Quill",
        description: "Notes that work offline and sync everywhere.",
        theme_color: "#f5f4f0",
        background_color: "#f5f4f0",
        display: "standalone",
        icons: [
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      },
      workbox: {
        navigateFallbackDenylist: [/^\/api\//, /^\/mcp/],
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
      },
    }),
  ],
  build: { chunkSizeWarningLimit: 1000 },
  server: {
    proxy: { "/api": "http://localhost:8787", "/mcp": "http://localhost:8787" },
  },
});
