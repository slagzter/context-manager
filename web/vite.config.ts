import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@sim": path.resolve(__dirname, "../src/sim"),
      "@results": path.resolve(__dirname, "../results"),
    },
  },
  server: { fs: { allow: [".."] } },
});
