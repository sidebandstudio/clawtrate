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

const sources = (dir: string, ending = ".tsx"): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? sources(join(dir, entry.name), ending)
      : entry.name.endsWith(ending)
        ? [join(dir, entry.name)]
        : [],
  );

const HANDLERS = new Set(["onPress", "onLongPress", "onPressIn", "onPressOut"]);

/** A drawn node's press handler, `….props.onPress`, cast or not. */
function propsHandler(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node))
    return propsHandler(node.expression);
  return (
    ts.isPropertyAccessExpression(node) &&
    HANDLERS.has(node.name.text) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "props"
  );
}

/**
 * Each press or hold in a test's `text` that hands its handler no event, as `line: call`: a call
 * of a drawn node's handler with no argument, or the handler kept as a function that takes none.
 */
function eventless(name: string, text: string): string[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const called =
      ts.isCallExpression(node) && node.arguments.length === 0 && propsHandler(node.expression);
    const kept =
      ts.isAsExpression(node) &&
      propsHandler(node.expression) &&
      ts.isFunctionTypeNode(node.type) &&
      node.type.parameters.length === 0;
    if (called || kept) {
      const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
      found.push(`${line + 1}: ${node.getText(file)}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("the app's presses", () => {
  it("call each Pressable's handler with no argument, never hand it the press's event", () => {
    const found = sources(SRC).flatMap((path) =>
      barePresses(path, readFileSync(path, "utf8")).map((each) => `${relative(SRC, path)}:${each}`),
    );
    expect(found).toEqual([]);
  });

  it("are each pressed and held in the tests with the press's event, as React Native hands it", () => {
    const found = sources(import.meta.dirname, ".ts").flatMap((path) =>
      eventless(path, readFileSync(path, "utf8")).map(
        (each) => `${relative(import.meta.dirname, path)}:${each}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it("find a press or hold in a test that hands no event, and leave one that does alone", () => {
    const shapes = `
      line.props.onPressIn();
      line.props.onLongPress?.();
      const pin = one(drawn, "pin").props.onPress as () => void;
      (node!.props.onPress as () => void)();
      line.props.onLongPress({ nativeEvent: {} });
      const kept = node.props.onPress as (event: unknown) => void;
      button!.onPress?.();
    `;
    expect(eventless("shapes.ts", shapes)).toEqual([
      "2: line.props.onPressIn()",
      "3: line.props.onLongPress?.()",
      '4: one(drawn, "pin").props.onPress as () => void',
      "5: (node!.props.onPress as () => void)()",
      "5: node!.props.onPress as () => void",
    ]);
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
