import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("F-556: every sheet on the open iPhone Duo turns with it, not upright alone", () => {
  const root = join(import.meta.dirname, "../src");
  const sheets: string[] = [];
  const offenders: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    const source = ts.createSourceFile(
      file,
      readFileSync(join(root, file), "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    const visit = (node: ts.Node) => {
      if (
        (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
        node.tagName.getText(source) === "Modal"
      ) {
        const at = `${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`;
        sheets.push(at);
        const turns = node.attributes.properties.find(
          (each) =>
            ts.isJsxAttribute(each) && each.name.getText(source) === "supportedOrientations",
        );
        if (
          !turns ||
          !ts.isJsxAttribute(turns) ||
          turns.initializer?.getText(source) !== "{SHEET_TURNS}"
        )
          offenders.push(at);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  expect(sheets.length).toBeGreaterThan(0);
  expect(offenders).toEqual([]);
});
