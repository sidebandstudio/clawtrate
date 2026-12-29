import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { expect, test } from "vitest";
import { ROOT } from "./ci-gate.ts";

/** An expression, with what each parameter stands for where it was written. */
interface Found {
  node: ts.Expression;
  args: Args;
}
type Args = Map<ts.Node, Found[]>;
/** A bot made on the shared engine: its name, or how it is written where that can't be followed. */
type SharedBot = { name: string; line: number } | { unfollowed: string; line: number };

const HOST = "process.env.CLAWTRATE_E2E_URL";
const LISTS = new Set(["map", "forEach", "flatMap"]);
type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression;
const isFn = (node: ts.Node | undefined): node is Fn =>
  node !== undefined &&
  (ts.isFunctionDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node));

/** What is inside `(…)`, `… as const`, `… satisfies …`, `…!` and `await …`. */
function bare(node: ts.Expression): ts.Expression {
  let at = node;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isNonNullExpression(at) ||
    ts.isAwaitExpression(at)
  )
    at = at.expression;
  return at;
}

/**
 * The bots a spec makes on the engine all specs share. A name is followed from the seed call back
 * through its helpers' arguments, constants and lists to where it is written. A helper may use the
 * shared engine by default and one of its own in one test, which isn't told of here.
 */
function sharedBots(file: string, source: string): SharedBot[] {
  const bots: SharedBot[] = [];
  if (!source.includes(HOST)) return bots;
  const spec = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const program = ts.createProgram(
    [file],
    { noLib: true, noResolve: true },
    {
      ...ts.createCompilerHost({}),
      getSourceFile: (name) => (name === file ? spec : undefined),
    },
  );
  const checker = program.getTypeChecker();
  const lineOf = (node: ts.Node) =>
    spec.getLineAndCharacterOfPosition(node.getStart(spec)).line + 1;

  const declared = (name: ts.Node): ts.Declaration | undefined => {
    const symbol =
      ts.isIdentifier(name) && ts.isShorthandPropertyAssignment(name.parent)
        ? checker.getShorthandAssignmentValueSymbol(name.parent)
        : checker.getSymbolAtLocation(name);
    return symbol?.valueDeclaration;
  };

  /** Where the last name stopped being one that can be followed. */
  let lost: ts.Node | undefined;

  /** All of `lists` as one; nothing where one of them isn't known. */
  const together = <T>(lists: readonly (T[] | undefined)[]): T[] | undefined =>
    lists.includes(undefined) ? undefined : lists.flatMap((list) => list!);

  /** The literals `node` can stand for: strings, lists and objects. */
  function follow(node: ts.Expression, args: Args): Found[] | undefined {
    const at = bare(node);
    if (
      ts.isStringLiteralLike(at) ||
      ts.isTemplateExpression(at) ||
      ts.isArrayLiteralExpression(at) ||
      ts.isObjectLiteralExpression(at)
    )
      return [{ node: at, args }];
    if (ts.isConditionalExpression(at))
      return together([follow(at.whenTrue, args), follow(at.whenFalse, args)]);
    if (ts.isIdentifier(at)) return standsFor(declared(at), args);
    if (ts.isPropertyAccessExpression(at)) return part(follow(at.expression, args), at.name.text);
    lost ??= at;
    return undefined;
  }

  /** What a constant, a parameter, a loop's variable or a part of one of them stands for. */
  function standsFor(what: ts.Declaration | undefined, args: Args): Found[] | undefined {
    if (what === undefined) return undefined;
    const given = args.get(what);
    if (given) return together(given.map((one) => follow(one.node, one.args)));
    if (ts.isBindingElement(what)) {
      const { parent } = what;
      const whole = standsFor(parent.parent, args);
      const key = ts.isArrayBindingPattern(parent)
        ? parent.elements.indexOf(what)
        : (what.propertyName ?? what.name).getText(spec);
      return part(whole, key, what.initializer && { node: what.initializer, args });
    }
    if (!ts.isVariableDeclaration(what) || !(what.parent.flags & ts.NodeFlags.Const))
      return undefined;
    if (what.initializer) return follow(what.initializer, args);
    const loop = what.parent.parent;
    return ts.isForOfStatement(loop) ? members(loop.expression, args) : undefined;
  }

  /** The part `key` of each list or object, or `otherwise` where one has none. */
  function part(whole: Found[] | undefined, key: string | number, otherwise?: Found) {
    return together(
      (whole ?? [undefined]).map((from) => {
        if (from === undefined) return undefined;
        let found: ts.Expression | undefined;
        if (ts.isArrayLiteralExpression(from.node)) {
          if (from.node.elements.some(ts.isSpreadElement)) return undefined;
          found = from.node.elements[Number(key)];
        } else if (ts.isObjectLiteralExpression(from.node))
          for (const property of from.node.properties) {
            if (ts.isSpreadAssignment(property)) return undefined;
            if (property.name.getText(spec) !== key) continue;
            if (ts.isPropertyAssignment(property)) found = property.initializer;
            else if (ts.isShorthandPropertyAssignment(property)) found = property.name;
          }
        if (found) return follow(found, from.args);
        return otherwise && follow(otherwise.node, otherwise.args);
      }),
    );
  }

  /** What a list holds, one after another. */
  function members(list: ts.Expression, args: Args): Found[] | undefined {
    return together(
      (follow(list, args) ?? [undefined]).map((from) => {
        if (from === undefined || !ts.isArrayLiteralExpression(from.node)) return undefined;
        return together(
          from.node.elements.map((one) =>
            ts.isSpreadElement(one) ? members(one.expression, from.args) : follow(one, from.args),
          ),
        );
      }),
    );
  }

  /** The names in words with parts filled in, or the word itself. */
  function words({ node, args }: Found): string[] | undefined {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (!ts.isTemplateExpression(node)) return undefined;
    let all = [node.head.text];
    for (const { expression, literal } of node.templateSpans) {
      const parts = together((follow(expression, args) ?? [undefined]).map((f) => f && words(f)));
      if (parts === undefined) return undefined;
      all = all.flatMap((start) => parts.map((middle) => start + middle + literal.text));
    }
    return all;
  }

  /** Whether an address is, or can be, the shared engine's. */
  function isShared(node: ts.Expression, args: Args): boolean {
    const at = bare(node);
    if (at.getText(spec) === HOST) return true;
    if (ts.isConditionalExpression(at))
      return isShared(at.whenTrue, args) || isShared(at.whenFalse, args);
    if (ts.isCallExpression(at)) return at.arguments.some((arg) => isShared(arg, args));
    if (!ts.isIdentifier(at)) return false;
    const what = declared(at);
    const given = what && args.get(what);
    if (given) return given.some((one) => isShared(one.node, one.args));
    if (what && (ts.isVariableDeclaration(what) || ts.isParameter(what)) && what.initializer)
      return isShared(what.initializer, args);
    return false;
  }

  /** The function a name stands for in this file. */
  const functionOf = (what: ts.Declaration | undefined): Fn | undefined => {
    const made = what && ts.isVariableDeclaration(what) ? what.initializer : what;
    return isFn(made) ? made : undefined;
  };
  const isHelper = (node: ts.Node): node is Fn =>
    isFn(node) &&
    (ts.isFunctionDeclaration(node) ||
      (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)));

  // A named helper is looked into where it is called, with the arguments of that call.
  const active = new Set<ts.Node>();
  const seen = new Set<ts.Node>();
  const helpers: Fn[] = [];
  function into(fn: Fn, args: Args) {
    if (active.has(fn) || !fn.body) return;
    seen.add(fn);
    active.add(fn);
    visit(fn.body, args);
    active.delete(fn);
  }
  function visit(node: ts.Node, args: Args) {
    if (isHelper(node)) return void helpers.push(node);
    if (ts.isCallExpression(node)) {
      const { expression: called, arguments: values } = node;
      if (ts.isIdentifier(called)) {
        const [url, name] = values;
        if (/^seed(Full)?Bot$/u.test(called.text) && url && name && isShared(url, args)) {
          lost = undefined;
          const found = follow(name, args);
          const named = found?.map((one) => ({ names: words(one), line: lineOf(one.node) }));
          if (named === undefined || named.some(({ names }) => names === undefined))
            bots.push({ unfollowed: (lost ?? name).getText(spec), line: lineOf(lost ?? name) });
          else
            for (const { names, line } of named)
              for (const said of names!) bots.push({ name: said, line });
        }
        const helper = functionOf(declared(called));
        if (helper) {
          const given: Args = new Map(args);
          helper.parameters.forEach((param, i) => {
            const value = values[i];
            if (value) given.set(param, [{ node: value, args }]);
            else if (param.initializer)
              given.set(param, [{ node: param.initializer, args: given }]);
            else given.delete(param);
          });
          into(helper, given);
        }
      }
      // What a list's own `map` or `forEach` calls gets each of what is in it.
      const [first] = values;
      if (ts.isPropertyAccessExpression(called) && LISTS.has(called.name.text) && isFn(first)) {
        const [param] = first.parameters;
        const all = param && members(called.expression, args);
        visit(called.expression, args);
        return visit(first.body!, all ? new Map(args).set(param, all) : args);
      }
    }
    ts.forEachChild(node, (child) => visit(child, args));
  }
  visit(spec, new Map());
  // One that nothing here calls by its name, as one handed on, gets arguments nobody can follow.
  for (const helper of helpers) if (!seen.has(helper)) into(helper, new Map());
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

test("#6941: the shared bot guard follows a name from a constant, a list and a helper's argument, and tells of one it can't", () => {
  const bots = sharedBots(
    "example.spec.ts",
    `
    const HOST = process.env.CLAWTRATE_E2E_URL!;
    const bot = "Sorrel";
    seedBot(HOST, bot);
    for (const name of ["Elm", "Oak"]) seedBot(HOST, name);
    for (const [say, { named }] of [["a", { named: "Fir" }]] as const) seedBot(HOST, named);
    ["Yew"].map((name) => seedBot(HOST, name));
    const make = async ({ name = "Ivy" }, url = HOST) => await seedBot(url, \`\${name} one\`);
    make({});
    make({ name: bot });
    make({ name: "Private" }, own.url);
    seedBot(own.url, bot);
    {
      const bot = "Reed";
      seedBot(HOST, asks ? bot : "Rush");
    }
    seedBot(HOST, names[0]);
    make({ name: title.split(" ")[1] });
    let later = "Moss";
    seedBot(HOST, later);
    const handedOn = (name) => seedBot(HOST, name);
    run(handedOn);
  `,
  );
  expect(bots).toEqual([
    { name: "Sorrel", line: 3 },
    { name: "Elm", line: 5 },
    { name: "Oak", line: 5 },
    { name: "Fir", line: 6 },
    { name: "Yew", line: 7 },
    { name: "Ivy one", line: 8 },
    { name: "Sorrel one", line: 8 },
    { name: "Reed", line: 14 },
    { name: "Rush", line: 15 },
    { unfollowed: "names[0]", line: 17 },
    { unfollowed: 'title.split(" ")[1]', line: 18 },
    { unfollowed: "later", line: 20 },
    { unfollowed: "name", line: 21 },
  ]);
});

// CI can put two specs on different hosts. A local run shares one engine across
// all specs, so compare bot names before the files are divided up.
test("#3953: engine specs sharing a host use distinct bot names across shards", () => {
  const owners = new Map<string, { file: string; line: number }>();
  const duplicates: string[] = [];
  const unfollowed: string[] = [];
  for (const file of globSync("e2e-engine/**/*.spec.ts", { cwd: ROOT })) {
    const source = readFileSync(join(ROOT, file), "utf8");
    for (const bot of sharedBots(file, source)) {
      if ("unfollowed" in bot) {
        unfollowed.push(`${bot.unfollowed} in ${file}:${bot.line}`);
        continue;
      }
      const { name, line } = bot;
      const key = name.toLowerCase();
      const other = owners.get(key);
      if (other && other.file !== file)
        duplicates.push(`${name} in ${other.file}:${other.line} and ${file}:${line}`);
      owners.set(key, { file, line });
    }
  }
  expect(duplicates).toEqual([]);
  // A name this can't follow could be another file's too: write it where it can.
  expect(unfollowed).toEqual([]);
});
