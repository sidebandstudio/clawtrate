import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/** An import or an `export … from` that reaches a safe-area API. */
function reachesSafeArea(statement: ts.Statement) {
  if (
    !(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ||
    !statement.moduleSpecifier ||
    !ts.isStringLiteral(statement.moduleSpecifier)
  )
    return false;
  const from = statement.moduleSpecifier.text;
  const bindings = ts.isImportDeclaration(statement)
    ? statement.importClause?.namedBindings
    : statement.exportClause;
  return (
    from === "react-native-safe-area-context" ||
    (from === "react-native" &&
      !!bindings &&
      (ts.isNamedImports(bindings) || ts.isNamedExports(bindings)) &&
      bindings.elements.some(({ name, propertyName }) =>
        ["SafeAreaView", "useSafeAreaInsets"].includes((propertyName ?? name).text),
      ))
  );
}

it("F-678: iPhone screens and their components get their insets from ScreenFrame", () => {
  const offenders: string[] = [];
  const src = join(import.meta.dirname, "../src");
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    // The frame is the one owner of safe-area layout.
    if (file === "components/ScreenFrame.tsx") continue;
    // App mounts the provider, so only screens and components are held to their imports. A
    // re-export anywhere would hand a screen the APIs from a file it may import.
    const screenSide = /^(screens|components)\//.test(file);
    const source = ts.createSourceFile(
      file,
      readFileSync(join(src, file), "utf8"),
      ts.ScriptTarget.Latest,
    );
    for (const statement of source.statements)
      if (reachesSafeArea(statement) && (screenSide || ts.isExportDeclaration(statement)))
        offenders.push(file);
  }
  expect(offenders).toEqual([]);
});

it("F-678: a re-export of a safe-area API crosses the ScreenFrame boundary", () => {
  const source = ts.createSourceFile(
    "re-exports.ts",
    [
      'export { useSafeAreaInsets as useInsets } from "react-native-safe-area-context";',
      'export * from "react-native-safe-area-context";',
      'export { SafeAreaView } from "react-native";',
      'export { View } from "react-native";',
      'export { useScreenInsets } from "./components/ScreenFrame.tsx";',
    ].join("\n"),
    ts.ScriptTarget.Latest,
  );
  expect(source.statements.map(reachesSafeArea)).toEqual([true, true, true, false, false]);
});
