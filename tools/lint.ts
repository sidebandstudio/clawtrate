// Runs ESLint (multi-core, cached) and Prettier (cached) in parallel so `pnpm lint` uses
// available cores instead of running the two checks end to end.
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..");
const CACHE = join(ROOT, ".cache");
mkdirSync(CACHE, { recursive: true });

function run(label: string, script: string, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(ROOT, script), ...args], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("close", (code) => {
      const status = code ?? 1;
      if (status !== 0) {
        const output = Buffer.concat(chunks).toString("utf8").trim();
        process.stderr.write(`\n[${label}] exited with ${status}\n${output}\n`);
      }
      resolve(status);
    });
  });
}

const [eslintCode, prettierCode] = await Promise.all([
  run("eslint", "node_modules/eslint/bin/eslint.js", [
    "--concurrency",
    "auto",
    "--cache",
    "--cache-location",
    join(CACHE, "eslint"),
    ".",
  ]),
  run("prettier", "node_modules/prettier/bin/prettier.cjs", [
    "--check",
    "--cache",
    "--cache-location",
    join(CACHE, "prettier"),
    ".",
  ]),
]);

if (eslintCode !== 0 || prettierCode !== 0) process.exit(1);
