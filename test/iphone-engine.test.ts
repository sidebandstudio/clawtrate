// The iPhone app runs on Hermes, which has fewer built-in functions than Node and the browsers.
// Neither the types nor a test in Node can tell, so this reads the code the app loads.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

/**
 * `iphone-engine.json`, next to this file:
 * - `hermes`: the version the list was read from, the tag `hermes-v<version>` of
 *   github.com/facebook/hermes.
 * - `lacks`: what Node has and that Hermes doesn't, from `lib/VM/JSLib`, `lib/InternalJavaScript`
 *   and `lib/Regex` in its source, each with what to use instead. `.name` is a member of any value,
 *   `.name()` only a call of one; the last three are the forms of a regular expression.
 * - `added`: what it lacks and the app still has: the file that adds it, and the words that do.
 * - `mayStay`: the uses that can't fail on the iPhone, each with the reason.
 *
 * It covers our own code, not the installed packages. It goes by name, so it can't tell a typed
 * array from an array: on the iPhone only arrays have `toReversed`, `toSorted` and `with`.
 */
const list = JSON.parse(readFileSync(join(import.meta.dirname, "iphone-engine.json"), "utf8")) as {
  hermes: string;
  lacks: Record<string, string>;
  added: Record<string, { by: string; words: string }>;
  mayStay: Record<string, string>;
};

const repo = join(import.meta.dirname, "..");
const app = join(repo, "apps/mobile");
const require = createRequire(join(app, "package.json"));

const parsed = (name: string, text: string) =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);

/** What a file's code imports as it runs: no import or export of types alone. */
function imports(file: ts.SourceFile): string[] {
  const names: string[] = [];
  const add = (each: ts.Node | undefined) => {
    if (each !== undefined && ts.isStringLiteral(each)) names.push(each.text);
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const { isTypeOnly, name, namedBindings } = node.importClause ?? {};
      const each = namedBindings && ts.isNamedImports(namedBindings) ? namedBindings.elements : [];
      const types = name === undefined && each.length > 0 && each.every((one) => one.isTypeOnly);
      if (!isTypeOnly && !types) add(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly) add(node.moduleSpecifier);
    } else if (ts.isCallExpression(node)) {
      const called = node.expression;
      if (called.kind === ts.SyntaxKind.ImportKeyword || called.getText(file) === "require")
        add(node.arguments[0]);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return names;
}

/** Our own files the app loads, by path, and the imports that lead to none. */
function loaded(entry: string) {
  const files = new Map<string, ts.SourceFile>();
  const lost: string[] = [];
  const visit = (path: string) => {
    const name = relative(repo, path).replaceAll("\\", "/");
    if (files.has(name)) return;
    const file = parsed(path, readFileSync(path, "utf8"));
    files.set(name, file);
    for (const target of imports(file)) {
      if (!target.startsWith(".") && !target.startsWith("@clawtrate/")) continue;
      const { resolvedModule } = ts.resolveModuleName(
        target,
        path,
        {
          moduleResolution: ts.ModuleResolutionKind.Bundler,
          module: ts.ModuleKind.ESNext,
          allowImportingTsExtensions: true,
          moduleSuffixes: [".ios", ".native", ""],
        },
        ts.sys,
      );
      if (resolvedModule) visit(resolvedModule.resolvedFileName);
      else if (!existsSync(join(dirname(path), target))) lost.push(`${name}: ${target}`);
    }
  };
  visit(entry);
  return { files, lost };
}

/** An expression without its parentheses and what only the types need of it. */
function bare(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isNonNullExpression(node)
    ? bare(node.expression)
    : node;
}

/** What of `lacks` a file's code uses, its types left out: each name with the lines it stands on. */
function lacking(file: ts.SourceFile): Map<string, number[]> {
  const used = new Map<string, number[]>();
  const use = (name: string, at: ts.Node) => {
    if (!Object.hasOwn(list.lacks, name)) return;
    const line = file.getLineAndCharacterOfPosition(at.getStart(file)).line + 1;
    const lines = used.get(name) ?? [];
    if (!lines.includes(line)) used.set(name, [...lines, line]);
  };
  const member = (node: ts.Node, on: ts.Expression, at: ts.Node, name: string) => {
    use(`.${name}`, at);
    if (ts.isCallExpression(node.parent) && node.parent.expression === node) use(`.${name}()`, at);
    let owner = bare(on);
    if (
      ts.isPropertyAccessExpression(owner) &&
      bare(owner.expression).getText(file) === "globalThis"
    )
      owner = owner.name;
    if (!ts.isIdentifier(owner)) return;
    use(owner.text === "globalThis" ? name : `${owner.text}.${name}`, at);
  };
  const pattern = (at: ts.Node, source: string, flags: string) => {
    if (flags.includes("v")) use("/v", at);
    if (/\(\?(?:[ims]+(?:-[ims]*)?|-[ims]+):/.test(source)) use("(?i:)", at);
    const names = [...source.matchAll(/\(\?<([^=!>][^>]*)>/g)].map((group) => group[1]);
    if (new Set(names).size < names.length) use("(?<same>)(?<same>)", at);
  };
  const visit = (node: ts.Node) => {
    if (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node)) return;
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isImportDeclaration(node)) return;
    if (ts.isPropertyAccessExpression(node))
      member(node, node.expression, node.name, node.name.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))
      member(node, node.expression, node.argumentExpression, node.argumentExpression.text);
    // A name of its own, such as a field's, is no use of a global.
    if (ts.isIdentifier(node) && (node.parent as { name?: ts.Node }).name !== node)
      use(node.text, node);
    if (ts.isRegularExpressionLiteral(node)) {
      const end = node.text.lastIndexOf("/");
      pattern(node, node.text.slice(1, end), node.text.slice(end + 1));
    }
    if (ts.isNewExpression(node) && node.expression.getText(file) === "RegExp") {
      const [source, flags] = (node.arguments ?? []).map((each) =>
        ts.isStringLiteralLike(each) ? each.text : "",
      );
      pattern(node, source ?? "", flags ?? "");
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return used;
}

/** What to tell of a file's uses: where each stands and what to use instead. */
const refusals = (name: string, file: ts.SourceFile): string[] =>
  [...lacking(file)]
    .filter(([lack]) => !Object.hasOwn(list.mayStay, `${name}: ${lack}`))
    .flatMap(([lack, lines]) =>
      lines.map(
        (line) =>
          `${name}:${line} uses ${lack}, which the iPhone's JavaScript engine doesn't have. Use ${list.lacks[lack]}.`,
      ),
    );

it("#6311: the code the iPhone app loads keeps to the functions its JavaScript engine has", () => {
  const { files, lost } = loaded(join(app, "index.ts"));
  expect(lost).toEqual([]);
  // The walk reaches the shared packages, whichever folder the app loads from.
  for (const file of [
    "apps/mobile/src/App.tsx",
    "packages/core/src/open-chat.ts",
    "packages/engine-client/src/client.ts",
    "packages/engine/src/wire/frames.ts",
    "packages/ui/src/help-ask.ts",
  ])
    expect(files.has(file), file).toBe(true);
  // Types alone lead nowhere: the engine's own code stays out.
  expect(files.has("packages/engine/src/server.ts")).toBe(false);
  expect(
    [...files].flatMap(([name, file]) => refusals(name, file)),
    'a use that can\'t fail on the iPhone goes in "mayStay" of test/iphone-engine.json, as "<file>: <name>" with the reason',
  ).toEqual([]);
  const found = [...files].flatMap(([name, file]) =>
    [...lacking(file).keys()].map((lack) => `${name}: ${lack}`),
  );
  expect(
    Object.keys(list.mayStay).filter((each) => !found.includes(each)),
    'no longer used: take it out of "mayStay" in test/iphone-engine.json',
  ).toEqual([]);
});

it("#6311: the list of what the iPhone's JavaScript engine lacks is the installed version's", () => {
  const home = dirname(require.resolve("react-native/package.json"));
  const text = readFileSync(join(home, "sdks/hermes-engine/version.properties"), "utf8");
  // Another version: go through its source again, then change `lacks` and `hermes` together.
  expect(/^HERMES_VERSION_NAME=(.+)$/m.exec(text)?.[1]?.trim()).toBe(list.hermes);
});

it("#6311: the functions the iPhone app adds to its JavaScript engine are still added", () => {
  for (const [name, { by, words }] of Object.entries(list.added)) {
    const [, folder, rest] = /^(\.|[^/]+)\/(.+)$/.exec(by)!;
    const home = folder === "." ? app : dirname(require.resolve(`${folder}/package.json`));
    expect(readFileSync(join(home, rest!), "utf8"), name).toContain(words);
  }
});

it("#6311: the check for the iPhone's JavaScript engine sees each way to use what it lacks", () => {
  const uses = (code: string) => [...lacking(parsed("sample.ts", code)).keys()].sort();
  expect(uses("const a = new Map(); a?.getOrInsert?.(1, 2);")).toEqual([".getOrInsert"]);
  expect(uses('Intl["ListFormat"]; new globalThis.Intl.PluralRules();')).toEqual([
    "Intl.ListFormat",
    "Intl.PluralRules",
  ]);
  expect(uses("(Uint8Array as unknown as { fromHex(a: string): void }).fromHex('00');")).toEqual([
    ".fromHex",
  ]);
  expect(uses("new Float16Array(1); globalThis.Temporal;")).toEqual(["Float16Array", "Temporal"]);
  expect(uses("/[a--b]/v; new RegExp('a', 'gv');")).toEqual(["/v"]);
  expect(uses("/(?i:a)b/; /(?<n>a)|(?<n>b)/;")).toEqual(["(?<same>)(?<same>)", "(?i:)"]);
  // What it has, a field of the same name, and a type.
  expect(uses("[1].toReversed().toSorted(); /(?<=a)(?<n>b)(?:c)/u; escape('a');")).toEqual([]);
  expect(uses("const one = { transfer: 1, Temporal: 2 }; one.transfer;")).toEqual([]);
  expect(uses("let one: Intl.ListFormat | Float16Array | undefined;")).toEqual([]);
  expect(uses("interface One { toHex(): string; at: Temporal.Instant }")).toEqual([]);
});

it("#6311: a refusal for the iPhone's JavaScript engine names the line and what to use instead", () => {
  const code =
    'const names = ["Ash", "Fern"];\nnames\n  .map(String);\nnew Intl\n  .ListFormat("en").format(names);\n';
  expect(refusals("sample.ts", parsed("sample.ts", code))).toEqual([
    "sample.ts:5 uses Intl.ListFormat, which the iPhone's JavaScript engine doesn't have. Use `listed` or `joinNames` from packages/ui/src/format.ts.",
  ]);
});
