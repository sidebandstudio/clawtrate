// Builds the same renderer for the browser, served by the web preview host.
import react from "@vitejs/plugin-react";
import { interfaceFont } from "./src/renderer/interface-font.ts";
import { pageDefines } from "../../packages/engine/pages/build.ts";
import { defineConfig } from "vite";

export default defineConfig(async () => ({
  root: "src/renderer",
  base: "./",
  define: await pageDefines(true),
  plugins: [react(), interfaceFont("http")],
  build: { outDir: "../../out/web", emptyOutDir: true },
}));
