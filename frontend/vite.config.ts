import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "/static/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8765",
        changeOrigin: true,
      },
      "/apple-touch-icon.png": "http://127.0.0.1:8765",
      "/assets": "http://127.0.0.1:8765",
      "/icons": "http://127.0.0.1:8765",
      "/sw.js": "http://127.0.0.1:8765",
    },
  },
  build: {
    outDir: "../web",
    emptyOutDir: true,
    cssCodeSplit: false,
    sourcemap: false,
    target: "es2022",
    chunkSizeWarningLimit: 850,
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name]-[hash].js",
        chunkFileNames: "assets/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
        codeSplitting: {
          groups: [
            {
              name: "editor",
              test: /[\\/]node_modules[\\/](@tiptap|prosemirror|marked|turndown|orderedmap|rope-sequence|w3c-keyname|linkifyjs)/,
              priority: 20,
            },
            {
              name: "radix-ui",
              test: /[\\/]node_modules[\\/](radix-ui|@radix-ui|sonner)/,
              priority: 15,
            },
            {
              name: "react-vendor",
              test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
