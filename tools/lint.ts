// Runs oxlint, oxfmt, and the machines transport guardrail in parallel (~1s cold, no cache needed).
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = join(import.meta.dirname, "..");

export const lintBins = {
  oxlint: join(ROOT, "node_modules/oxlint/bin/oxlint"),
  oxfmt: join(ROOT, "node_modules/oxfmt/bin/oxfmt"),
};

const TRANSPORT_METHODS = new Set(["run", "resolve", "known", "forward"]);

/**
 * In `packages/machines/src/`, every call to the transport's `run`, `resolve`, `known`, or
 * `forward` outside `box.ts` must go through `boxNamed`, which returns `box`.
 */
export function checkMachinesBoxGuard(dir = join(ROOT, "packages/machines/src")): string[] {
  const failures: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith(".ts") || entry.name === "box.ts") continue;
      const text = readFileSync(full, "utf8");
      const source = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true);
      const visit = (node: ts.Node) => {
        if (
          ts.isPropertyAccessExpression(node) &&
          TRANSPORT_METHODS.has(node.name.text) &&
          !(ts.isIdentifier(node.expression) && node.expression.text === "box")
        ) {
          const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
          failures.push(
            `${full}:${line + 1}:${character + 1} call the transport through boxNamed, which checks the name first`,
          );
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  };
  walk(dir);
  return failures;
}

function runBin(label: keyof typeof lintBins, args: string[]): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [lintBins[label], ...args], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.on("error", (error) => chunks.push(Buffer.from(error.message)));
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

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // Started first, so the guard's own walk overlaps them.
  const running = Promise.all([runBin("oxlint", ["."]), runBin("oxfmt", ["--check", "."])]);
  const guardFailures = checkMachinesBoxGuard();
  if (guardFailures.length > 0) {
    process.stderr.write(`\n[machines-guard] failed:\n${guardFailures.join("\n")}\n`);
  }
  const codes = await running;
  if (guardFailures.length > 0 || codes.some((code) => code !== 0)) process.exit(1);
}
