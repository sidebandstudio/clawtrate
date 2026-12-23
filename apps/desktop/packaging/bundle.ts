// Bundles the desktop app before packaging, as `electron-vite build`, on macOS and Windows. The
// release's Google sign-in settings stay out of it: only the step that compiles them gets them.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { withoutConnections } from "./connections.ts";

const app = join(import.meta.dirname, "..");
const bundler = createRequire(join(app, "package.json")).resolve("electron-vite/package.json");
const { status, error } = spawnSync(
  process.execPath,
  [join(dirname(bundler), "bin/electron-vite.js"), "build"],
  { cwd: app, env: withoutConnections(process.env), stdio: "inherit" },
);
if (error) throw error;
process.exit(status ?? 1);
