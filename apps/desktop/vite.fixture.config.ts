// The fixture mode: the shared interface on fixed state, for development and the
// visual tests. A separate entry and output folder, so neither the Electron app
// nor the web preview can include it.
import react from "@vitejs/plugin-react";
import { interfaceFont } from "./src/renderer/interface-font.ts";
import { pageDefines } from "../../packages/engine/pages/build.ts";
import { defineConfig, type PreviewServer } from "vite";

/** 5341 unless `CLAWTRATE_FIXTURE_PORT` names another, so two checkouts can run the visual tests at once. */
export const FIXTURE_PORT = Number(process.env.CLAWTRATE_FIXTURE_PORT ?? 5341);

export default defineConfig(async () => ({
  root: "src/fixture",
  base: "./",
  define: await pageDefines(true),
  plugins: [
    react(),
    interfaceFont("http"),
    {
      name: "fixture-loopback",
      configurePreviewServer({ middlewares }: PreviewServer) {
        // Every isolated browser context requests the same bundle. Over loopback
        // it costs more to gzip it for each request than to send it as built.
        middlewares.use((request, _response, next) => {
          request.headers["accept-encoding"] = "identity";
          next();
        });
      },
    },
  ],
  build: { outDir: "../../out/fixture", emptyOutDir: true },
  preview: { host: "127.0.0.1", port: FIXTURE_PORT, strictPort: true },
}));
