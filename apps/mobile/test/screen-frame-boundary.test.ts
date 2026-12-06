import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("F-622: iPhone screens and their components get their insets from ScreenFrame", () => {
  const offenders: string[] = [];
  for (const dir of ["screens", "components"]) {
    const root = join(import.meta.dirname, "../src", dir);
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
      // The frame is the one owner of safe-area layout.
      if (dir === "components" && file === "ScreenFrame.tsx") continue;
      const path = `${dir}/${file}`;
      const source = ts.createSourceFile(
        path,
        readFileSync(join(root, file), "utf8"),
        ts.ScriptTarget.Latest,
      );
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
          continue;
        const from = statement.moduleSpecifier.text;
        const bindings = statement.importClause?.namedBindings;
        if (
          from === "react-native-safe-area-context" ||
          (from === "react-native" &&
            bindings &&
            ts.isNamedImports(bindings) &&
            bindings.elements.some(({ name, propertyName }) =>
              ["SafeAreaView", "useSafeAreaInsets"].includes((propertyName ?? name).text),
            ))
        )
          offenders.push(path);
      }
    }
  }
  expect(offenders).toEqual([]);
});
