// A Pressable hands its handler the press's event. A handler given bare takes that event as its
// first argument, as Send once took it for how it was pressed and sent nothing, so every
// Pressable of the app calls its handler with no argument.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "../src");

/** An expression that hands the handler on as it is: a name or a member, in any branch. */
function bare(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node)) return bare(node.expression);
  if (ts.isIdentifier(node)) return node.text !== "undefined";
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return true;
  if (ts.isNonNullExpression(node) || ts.isAsExpression(node)) return bare(node.expression);
  if (ts.isConditionalExpression(node)) return bare(node.whenTrue) || bare(node.whenFalse);
  if (ts.isBinaryExpression(node)) return bare(node.left) || bare(node.right);
  return false;
}

/** Each `onPress` or `onLongPress` given bare to a Pressable in `text`, as `line: attribute`. */
function barePresses(name: string, text: string): string[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      node.tagName.getText(file) === "Pressable"
    )
      for (const attribute of node.attributes.properties) {
        if (!ts.isJsxAttribute(attribute)) continue;
        const prop = attribute.name.getText(file);
        const value = attribute.initializer;
        if (prop !== "onPress" && prop !== "onLongPress") continue;
        if (!value || !ts.isJsxExpression(value) || !value.expression) continue;
        if (!bare(value.expression)) continue;
        const { line } = file.getLineAndCharacterOfPosition(attribute.getStart(file));
        found.push(`${line + 1}: ${attribute.getText(file)}`);
      }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name))
      : entry.name.endsWith(".tsx")
        ? [join(dir, entry.name)]
        : [],
  );

describe("the app's presses", () => {
  it("call each Pressable's handler with no argument, never hand it the press's event", () => {
    const found = sources(SRC).flatMap((path) =>
      barePresses(path, readFileSync(path, "utf8")).map((each) => `${relative(SRC, path)}:${each}`),
    );
    expect(found).toEqual([]);
  });

  it("find a handler given bare, in any branch, and leave a call alone", () => {
    const shapes = `
      const a = <Pressable onPress={submit} />;
      const b = <Pressable onLongPress={menu?.open}>x</Pressable>;
      const c = <Pressable onPress={busy ? undefined : retry.retry} />;
      const d = <Pressable onPress={() => submit()} onLongPress={menu ? () => menu.open() : undefined} />;
      const e = <Button onPress={submit} />;
    `;
    expect(barePresses("shapes.tsx", shapes)).toEqual([
      "2: onPress={submit}",
      "3: onLongPress={menu?.open}",
      "4: onPress={busy ? undefined : retry.retry}",
    ]);
  });
});
