// The listener as one file, `dist/listener.mjs`, that a plain `node` runs with nothing beside it.
import { join } from "node:path";
import { build } from "vite";

const LISTENER_FILE = "listener.mjs";

export async function buildListener(outDir: string): Promise<string> {
  await build({
    configFile: false,
    root: join(import.meta.dirname, ".."),
    logLevel: "warn",
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: "src/listener/main.ts",
      outDir,
      emptyOutDir: false,
      target: "node26",
      minify: false,
      copyPublicDir: false,
      rolldownOptions: {
        output: { format: "es", entryFileNames: LISTENER_FILE, codeSplitting: false },
      },
    },
  });
  return join(outDir, LISTENER_FILE);
}

if (import.meta.main)
  process.stdout.write(`${await buildListener(join(import.meta.dirname, "../dist"))}\n`);
