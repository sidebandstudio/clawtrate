import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";
import { ROOT } from "./ci-gate.ts";

// Follow literal names from a spec's page helpers to the actual seed call.
// A helper may use the shared host by default and a private host in one test.
function sharedBots(file: string, source: string) {
  const bots: { name: string; line: number }[] = [];
  const host = /\bconst\s+(\w+)\s*=\s*process\.env\.CLAWTRATE_E2E_URL\b/.exec(source)?.[1];
  if (!host) return bots;
  const spec = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const helpers = new Map<string, ts.FunctionDeclaration>();
  for (const fn of spec.statements)
    if (ts.isFunctionDeclaration(fn) && fn.name && fn.body) helpers.set(fn.name.text, fn);

  // Visit a named helper at its call site, with the arguments from that call.
  const active = new Set<string>();
  function visit(node: ts.Node, args: Map<string, ts.Expression>) {
    if (ts.isFunctionDeclaration(node) && node.name && helpers.get(node.name.text) === node) return;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const fn = node.expression.text;
      const values = node.arguments.map((arg) =>
        ts.isIdentifier(arg) ? (args.get(arg.text) ?? arg) : arg,
      );
      const [url, name] = values;
      if (
        (fn === "seedBot" || fn === "seedFullBot") &&
        url?.getText(spec) === host &&
        name &&
        ts.isStringLiteralLike(name)
      )
        bots.push({
          name: name.text,
          line: spec.getLineAndCharacterOfPosition(name.getStart(spec)).line + 1,
        });
      const helper = helpers.get(fn);
      if (helper?.body && !active.has(fn)) {
        const bindings = new Map<string, ts.Expression>();
        helper.parameters.forEach((param, i) => {
          const value = values[i] ?? param.initializer;
          if (value && ts.isIdentifier(param.name)) bindings.set(param.name.text, value);
        });
        active.add(fn);
        visit(helper.body, bindings);
        active.delete(fn);
      }
    }
    ts.forEachChild(node, (child) => visit(child, args));
  }
  visit(spec, new Map());
  return bots;
}

test("#3999: the shared bot guard follows page helpers and leaves private engines alone", () => {
  const bots = sharedBots(
    "example.spec.ts",
    `
    const URL = process.env.CLAWTRATE_E2E_URL!;
    open(page, "Elm");
    make(page, "Pine");
    make(page, "Private", own.url);
    seedFullBot(URL, "Vetch", {});
    async function open(page, name) { await seedBot(URL, name); }
    async function make(page, name, url = URL) { await create(page, url, name); }
    async function create(page, url, name) { await seedBot(url, name); }
  `,
  );
  expect(bots).toEqual([
    { name: "Elm", line: 3 },
    { name: "Pine", line: 4 },
    { name: "Vetch", line: 6 },
  ]);
});

// CI can put two specs on different hosts. A local run shares one engine across
// all specs, so compare literal bot names before the files are divided up.
test("#3953: engine specs sharing a host use distinct bot names across shards", () => {
  const owners = new Map<string, { file: string; line: number }>();
  const duplicates: string[] = [];
  for (const file of globSync("e2e-engine/**/*.spec.ts", { cwd: ROOT })) {
    const source = readFileSync(join(ROOT, file), "utf8");
    for (const { name, line } of sharedBots(file, source)) {
      const key = name.toLowerCase();
      const other = owners.get(key);
      if (other && other.file !== file)
        duplicates.push(`${name} in ${other.file}:${other.line} and ${file}:${line}`);
      owners.set(key, { file, line });
    }
  }
  expect(duplicates).toEqual([]);
});
