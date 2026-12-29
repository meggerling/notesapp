import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // Service worker: the web app loads and works with no connection at all.
    // The Mac app ships its files inside the app, so it needs none.
    mode !== "desktop" && VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "icon-512.png"],
      manifest: {
        name: "ProperNotes",
        short_name: "ProperNotes",
        description: "Notes that work offline and sync everywhere.",
        theme_color: "#2c6870",
        background_color: "#f4f0e6",
        display: "standalone",
        icons: [
          { src: "icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      },
      workbox: {
        // /p/: published notes are pages of their own, never the app (they may share its domain).
        navigateFallbackDenylist: [/^\/api\//, /^\/mcp/, /^\/p\//],
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
      },
    }),
  ],
  build: {
    chunkSizeWarningLimit: 1000,
    // The Mac app (apps/desktop) bundles its own copy of the web app.
    ...(mode === "desktop" ? { outDir: "../desktop/web", emptyOutDir: true } : {}),
  },
  server: {
    proxy: { "/api": "http://localhost:8787", "/mcp": "http://localhost:8787" },
  },
}));
