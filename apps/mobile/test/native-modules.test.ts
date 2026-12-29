import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("#3781: every local Expo module has a caller in the iPhone app", () => {
  const cwd = join(import.meta.dirname, "..");
  const registered = globSync("{modules,config/widgets}/*/expo-module.config.json", {
    cwd,
  }).flatMap((path) => {
    const config = JSON.parse(readFileSync(join(cwd, path), "utf8")) as {
      apple: { modules: string[] };
    };
    return config.apple.modules;
  });

  const used = new Set<string>();
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const [name] = node.arguments;
      if (
        (node.expression.text === "requireNativeModule" ||
          node.expression.text === "requireNativeView") &&
        name &&
        ts.isStringLiteralLike(name) &&
        name.text.startsWith("Clawtrate")
      )
        used.add(name.text + "Module");
    }
    ts.forEachChild(node, visit);
  }
  for (const path of globSync(["index.ts", "src/**/*.{ts,tsx}"], { cwd })) {
    const source = readFileSync(join(cwd, path), "utf8");
    if (source.includes("requireNative"))
      visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest));
  }

  expect(registered.sort()).toEqual([...used].sort());
});
