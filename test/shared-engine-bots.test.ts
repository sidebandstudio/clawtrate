import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";
import { ROOT } from "./ci-gate.ts";

// CI can put two specs on different hosts. A local run shares one engine across
// all specs, so compare literal bot names before the files are divided up.
test("#3953: engine specs sharing a host use distinct bot names across shards", () => {
  const owners = new Map<string, { file: string; line: number }>();
  const duplicates: string[] = [];
  for (const file of globSync("e2e-engine/**/*.spec.ts", { cwd: ROOT })) {
    const source = readFileSync(join(ROOT, file), "utf8");
    const host = /\bconst\s+(\w+)\s*=\s*process\.env\.CLAWTRATE_E2E_URL\b/.exec(source)?.[1];
    if (!host) continue;
    const spec = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    const defaults = new Set(
      spec.statements
        .filter(ts.isFunctionDeclaration)
        .filter((fn) => fn.parameters[2]?.initializer?.getText(spec) === host)
        .map((fn) => fn.name?.text),
    );

    function sharedName(call: ts.CallExpression) {
      if (!ts.isIdentifier(call.expression)) return;
      const [first, second, third] = call.arguments;
      const fn = call.expression.text;
      if (fn === "seedBot" && first?.getText(spec) === host) return second;
      if (fn === "newBot" && second?.getText(spec) === host) return third;
      // Some page helpers default their third argument to the shared URL.
      if ((fn === "newBot" || fn === "newTask") && !third && defaults.has(fn)) return second;
    }

    function visit(node: ts.Node) {
      const name = ts.isCallExpression(node) && sharedName(node);
      if (name && ts.isStringLiteralLike(name)) {
        const key = name.text.toLowerCase();
        const line = spec.getLineAndCharacterOfPosition(name.getStart(spec)).line + 1;
        const other = owners.get(key);
        if (other && other.file !== file)
          duplicates.push(`${name.text} in ${other.file}:${other.line} and ${file}:${line}`);
        owners.set(key, { file, line });
      }
      ts.forEachChild(node, visit);
    }
    visit(spec);
  }
  expect(duplicates).toEqual([]);
});
