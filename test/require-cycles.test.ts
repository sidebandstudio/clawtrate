import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const repo = join(import.meta.dirname, "..");
const roots = ["apps/mobile/src", "packages/core/src", "packages/engine-client/src"];

function imports(path: string): string[] {
  const source = readFileSync(path, "utf8");
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
  const edges: string[] = [];
  function visit(node: ts.Node) {
    let target;
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly)
      target = node.moduleSpecifier;
    if (ts.isExportDeclaration(node) && !node.isTypeOnly) target = node.moduleSpecifier;
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require"
    )
      target = node.arguments[0];
    if (target && ts.isStringLiteral(target)) {
      const name = target.text;
      if (name.startsWith(".") || name.startsWith("@clawtrate/")) {
        const { resolvedModule } = ts.resolveModuleName(
          name,
          path,
          { moduleResolution: ts.ModuleResolutionKind.Bundler },
          ts.sys,
        );
        if (resolvedModule)
          edges.push(relative(repo, resolvedModule.resolvedFileName).replaceAll("\\", "/"));
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return edges;
}

it("keeps new runtime import cycles out of the iPhone app and its shared packages", () => {
  const graph = new Map<string, string[]>();
  for (const root of roots) {
    const folder = join(repo, root);
    for (const name of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(name)) continue;
      const path = join(root, name).replaceAll("\\", "/");
      graph.set(path, imports(join(repo, path)));
    }
  }

  // Keep traversing legacy gateway and desktop credential imports to catch new cycles through them.
  const legacy = new Set([
    "gateway-settings.ts -> gateway-schema.ts",
    "gateway-schema.ts -> gateway-settings.ts",
    "client.ts -> phone-code.ts",
    "phone-code.ts -> setup-code.ts",
    "setup-code.ts -> client.ts",
    "node/index.ts -> node/secure.ts",
    "node/secure.ts -> node/index.ts",
  ]);
  const cycles = [];
  for (const [start, edges] of graph) {
    const seen = new Set<string>();
    function reachesStart(path: string): boolean {
      if (path === start) return true;
      if (seen.has(path)) return false;
      seen.add(path);
      return graph.get(path)?.some(reachesStart) ?? false;
    }
    for (const end of edges) {
      const edge = `${start} -> ${end}`;
      if (legacy.has(edge.replaceAll("packages/core/src/", ""))) continue;
      seen.clear();
      if (reachesStart(end)) cycles.push(edge);
    }
  }
  expect(cycles).toEqual([]);
});
