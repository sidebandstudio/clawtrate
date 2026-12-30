// Keep the way forward where the person got stuck. Scan source without importing an app,
// starting an engine or asking a bot to say anything.
import { readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { exceptions } from "./no-commands.exceptions.ts";

const root = join(import.meta.dirname, "..");
const packages = ["ui", "core", "engine", "engine-client", "machines", "agents", "chat-service"];
const roots = [
  ...packages.map((name) => "packages/" + name + "/src"),
  "apps/desktop/src",
  "apps/mobile/src",
  "site",
];
const excluded =
  /(?:^|\/)(?:fixtures?|tests?|proofs?|credits|__tests__)\/|\.(?:test|spec|proof)\.|\/(?:credits-notices|CreditsPane|font-licenses)\.|^packages\/engine\/src\/(?:bin|serve|service|update|work|update-status)\.ts$/;

function sourceText() {
  const files = new Map<string, string>();
  function walk(dir: string) {
    for (const item of readdirSync(join(root, dir), { withFileTypes: true })) {
      const file = dir + "/" + item.name;
      if (item.isDirectory()) {
        if (!excluded.test(file + "/")) walk(file);
      } else if (
        item.isFile() &&
        !excluded.test(file) &&
        (/\.[cm]?[jt]sx?$/.test(file) || /^site\/.*\.(html|txt)$/.test(file))
      ) {
        files.set(file, readFileSync(join(root, file), "utf8"));
      }
    }
  }
  roots.forEach(walk);
  return files;
}

// Read the assembled sentence. Only text with no instruction of its own can be a place.
const command =
  /\b(?:(?:in|from|open|opening|launch|start|use|type|into|to|the) (?:an? |the )?terminal\b|powershell\b(?!\.exe)|run (?:this(?! (?:bot|chat|model|message)\b)|these|the command|… update)\b|(?:this|the administrator's|show) command\b|run [^.!?]{1,30}'s command\b|other ways has [^.!?]+ command\b)/i;
const program =
  /\b(?:(?:sudo|loginctl|launchctl|ssh-keygen|ssh-add|clawtrate-engine) [\w~./…-]|(?:brew (?:install|upgrade)|npm install|tailscale serve)\b|curl -|irm https?:|Get-Service ssh-agent|(?:claude|codex) update\b|ssh … true$)/i;
const settings =
  /\b(?:settings *(?:[›→>]|, under)|(?:in|open|use|from|under|go to|back to) (?:[\w'…-]+ ){0,4}settings\b(?!-)|(?:under|in|open) (?:providers|computers|subscriptions|paired devices)\b|system settings|login items|privacy & security|optional features|tailscale's admin console)/i;
const directions =
  /\b(?:sign in inside\b|mark (?:[^.!?]{0,45} )?as yours (?:there|first|on|in)|to mark .{1,40} as yours, open|mark (?:it|another of your devices) on|start a new chat on a device|can add bots .*once it's marked|make your account (?:there )?an administrator|or in …\.$|lingering stays on|update it to version .*the way you installed it|update … on … to use it|from its page in computers|has to move the folder)/i;
const normalize = (s: string) => s.replaceAll("’", "'").replace(/\s+/g, " ").trim();
const place =
  /^(?:in )?(?:(?:system )?settings(?: [›→] [\w …-]+)+(?:, under [\w ]+)?|your system's settings)$/i;
// The site explains navigation. Only the apps and their messages have a rule about paths.
function mentions(file: string, s: string) {
  if (command.test(s) || program.test(s)) return true;
  if (file.startsWith("site/")) return /\bterminal\b/i.test(s);
  return s === "Terminal" || settings.test(s) || directions.test(s);
}

// Count a sentence twice if it occurs twice. Choices elsewhere in a paragraph
// shouldn't multiply the same instruction (for example one per agent name).
function instructions(file: string, variants: Iterable<string>) {
  let found: Map<string, string> | undefined;
  for (const value of variants) {
    if (!mentions(file, value) || internal.test(value)) continue;
    found ??= new Map();
    const parts = value.split(/(?<=[.!?])\s+/).filter((s) => mentions(file, s));
    for (const [i, text] of parts.entries()) found.set(i + " " + text, text);
  }
  return found?.values() ?? [];
}

// SQL, shell scripts, and names used as program arguments aren't instructions.
const internal =
  /^(?:SELECT [^;]* FROM settings WHERE |\^sudo |(?:<!-- )?Written by clawtrate-engine |(?:whole|fetch)\(\) \{|case \$\{SHELL|if \[ |"\\\$HOME\/|\$ErrorActionPreference=|const \{ parentPort, workerData \})/;

function owner(node: ts.Node): string {
  const names: string[] = [];
  for (let p: ts.Node = node; !ts.isSourceFile(p); p = p.parent) {
    if (
      ts.isPropertyAssignment(p) ||
      ts.isMethodDeclaration(p) ||
      ts.isVariableDeclaration(p) ||
      ts.isFunctionDeclaration(p) ||
      ts.isPropertyDeclaration(p)
    ) {
      if (p.name) names.unshift(p.name.getText().replace(/["']/g, ""));
    }
  }
  return names.join(".") || "module";
}

function unwrapped(n: ts.Node): ts.Node {
  while (
    ts.isAsExpression(n) ||
    ts.isSatisfiesExpression(n) ||
    ts.isParenthesizedExpression(n) ||
    ts.isNonNullExpression(n)
  )
    n = n.expression;
  return n;
}

const plus = (
  n: ts.Node,
): n is ts.BinaryExpression & { operatorToken: ts.Token<ts.SyntaxKind.PlusToken> } =>
  ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;
type Report = (file: string, name: string, line: number, text: string) => void;

// Parse once and index bindings before reading uses, including forward and named imports.
// No type checker, module loader or execution of app code.
function inventory(files: Map<string, string>, report: Report) {
  const scopes = new Map<ts.Node, Map<string, ts.Node>>();
  const sources = new Map<string, ts.SourceFile>();
  const bind = (scope: ts.Node, name: string, value: ts.Node) => {
    if (!scopes.has(scope)) scopes.set(scope, new Map());
    scopes.get(scope)!.set(name, value);
  };
  const candidates: ts.Node[] = [];
  function collect(n: ts.Node) {
    if (
      ts.isPropertyAssignment(n) &&
      n.getSourceFile().fileName === "packages/engine/src/devices/mark-words.ts" &&
      /^(?:typeCode|noneWaiting|joined|question|marked|unheard|failed|stillYours|nothingChanged|gone|goneDevice|unavailable|unconfirmable|notAdministrator|needsSudo|mineAlone)$/.test(
        n.name.getText(),
      )
    )
      return;
    if (
      ts.isStringLiteralLike(n) ||
      ts.isTemplateExpression(n) ||
      plus(n) ||
      ts.isJsxElement(n) ||
      ts.isJsxFragment(n) ||
      ts.isJsxOpeningElement(n) ||
      ts.isJsxSelfClosingElement(n) ||
      (ts.isCallExpression(n) && ts.isIdentifier(n.expression))
    )
      candidates.push(n);
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.initializer &&
      ts.isVariableDeclarationList(n.parent) &&
      n.parent.flags & ts.NodeFlags.Const
    ) {
      bind(n.parent.parent.parent, n.name.text, n.initializer);
    }
    if (ts.isFunctionDeclaration(n) && n.name) bind(n.parent, n.name.text, n);
    if (ts.isImportSpecifier(n)) bind(n.getSourceFile(), n.name.text, n);
    if (ts.isParameter(n) && ts.isIdentifier(n.name)) bind(n.parent, n.name.text, n);
    ts.forEachChild(n, collect);
  }
  for (const [file, text] of files) {
    if (file === "site/icons.txt") continue; // Icon names and credits.
    if (/\.(html|txt)$/.test(file)) {
      siteWords(file, text, report);
      continue;
    }
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
    sources.set(file, source);
    collect(source);
  }

  function lookup(n: ts.Identifier): ts.Node | undefined {
    for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
      const value = scopes.get(p)?.get(n.text);
      if (!value) continue;
      if (!ts.isImportSpecifier(value)) return value;
      const spec = value.parent.parent.parent.moduleSpecifier;
      if (!ts.isStringLiteral(spec)) return;
      const path = spec.text.startsWith(".")
        ? posix.join(posix.dirname(p.getSourceFile().fileName), spec.text)
        : spec.text.replace(/^@clawtrate\/([^/]+)$/, "packages/$1/src/index.ts");
      const stem = path.replace(/\.jsx?$/, "");
      const target = sources.get(path) ?? sources.get(stem + ".ts") ?? sources.get(stem + ".tsx");
      return target && scopes.get(target)?.get((value.propertyName ?? value.name).text);
    }
    return;
  }

  // Follow simple text helpers. Unknown expressions and recursive references leave a gap.
  function words(node: ts.Node, depth = 0, args = new Map<ts.Node, string[]>()): string[] {
    const n = unwrapped(node);
    if (ts.isStringLiteralLike(n) || ts.isJsxText(n)) return [n.text];
    const unknown = ["…"];
    if (depth > 10) return unknown;
    const read = (part: ts.Node) => words(part, depth + 1, args);
    // Bound the product of independent choices in long instructions. Include each
    // alternative even when trying every combination would be exponential.
    const join = (a: string[], b: string[]) => {
      if (a.length === 1 && b.length === 1) return [a[0]! + b[0]!];
      const pairs =
        a.length * b.length <= 32
          ? a.flatMap((l) => b.map((r) => l + r))
          : [...a.map((l) => l + b[0]!), ...b.map((r) => a[0]! + r)];
      return [...new Set(pairs)];
    };
    if (ts.isTemplateExpression(n)) {
      let out = [n.head.text];
      for (const span of n.templateSpans)
        out = join(out, read(span.expression)).map((s) => s + span.literal.text);
      return out;
    }
    if (plus(n)) {
      // A long paragraph is one left-associated chain. Depth limits references, not its length.
      const parts: ts.Node[] = [];
      let head: ts.Node = n;
      while (plus(head)) {
        parts.push(head.right);
        head = head.left;
      }
      return parts.reverse().reduce<string[]>((a, part) => join(a, read(part)), read(head));
    }
    if (ts.isConditionalExpression(n))
      return [...new Set([...read(n.whenTrue), ...read(n.whenFalse)])];
    if (ts.isBinaryExpression(n)) {
      if (n.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        return ["", ...read(n.right)];
      if (
        n.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      )
        return [...new Set([...read(n.left), ...read(n.right)])];
    }
    if (ts.isIdentifier(n)) {
      const value = lookup(n);
      if (value) return args.get(value) ?? read(value);
    }
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const fn = lookup(n.expression);
      if (fn && (ts.isArrowFunction(fn) || ts.isFunctionDeclaration(fn)) && fn.body) {
        const body = fn.body;
        if (ts.isBlock(body) && !body.statements.every(ts.isReturnStatement)) return unknown;
        const scope = new Map(args);
        fn.parameters.forEach((p, i) =>
          scope.set(p, n.arguments[i] ? read(n.arguments[i]!) : unknown),
        );
        if (!ts.isBlock(body)) return words(body, depth + 1, scope);
        const first = body.statements[0];
        if (first && ts.isReturnStatement(first) && first.expression)
          return words(first.expression, depth + 1, scope);
      }
    }
    if (
      (ts.isElementAccessExpression(n) || ts.isPropertyAccessExpression(n)) &&
      ts.isIdentifier(n.expression)
    ) {
      const value = lookup(n.expression);
      const obj = value && unwrapped(value);
      if (obj && ts.isObjectLiteralExpression(obj)) {
        const key = ts.isPropertyAccessExpression(n)
          ? n.name.text
          : ts.isStringLiteral(n.argumentExpression)
            ? n.argumentExpression.text
            : undefined;
        const values = obj.properties
          .filter(ts.isPropertyAssignment)
          .filter((p) => !key || p.name.getText().replace(/["']/g, "") === key);
        if (values.length) return [...new Set(values.flatMap((p) => read(p.initializer)))];
      }
    }
    if (ts.isJsxExpression(n) && n.expression) return read(n.expression);
    if (ts.isJsxElement(n) || ts.isJsxFragment(n))
      return n.children.reduce<string[]>((a, b) => join(a, read(b)), [""]);
    return unknown;
  }

  // The component's name and placement are part of the finding. Even behind Other ways
  // a person has to check that a button in front does the same job.
  function screen(n: ts.JsxOpeningElement | ts.JsxSelfClosingElement) {
    let tag = n.tagName.getText().split(".").at(-1)!;
    if (ts.isIdentifier(n.tagName)) {
      const binding = scopes.get(n.getSourceFile())?.get(tag);
      if (binding && ts.isImportSpecifier(binding)) tag = binding.propertyName?.text ?? tag;
    }
    if (!["CommandLine", "Code", "AgentCommand"].includes(tag)) return;
    for (let p: ts.Node = n.parent; !ts.isSourceFile(p); p = p.parent) {
      if (!ts.isJsxElement(p)) continue;
      const parent = p.openingElement.tagName.getText();
      if (parent === "OtherWays") return "OtherWays." + tag;
      // OtherWays itself renders its command inside a native disclosure.
      if (parent === "details" && owner(n) === "OtherWays") return "disclosure." + tag;
    }
    return "outside." + tag;
  }

  // Collect candidates while indexing declarations, then resolve them once every
  // import is known. No second traversal of the syntax trees.
  for (const n of candidates) {
    const source = n.getSourceFile();
    const file = source.fileName;
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const use = screen(n);
      if (use)
        report(
          file,
          owner(n) + "/" + use,
          source.getLineAndCharacterOfPosition(n.getStart()).line + 1,
          normalize(n.getText()),
        );
    }
    const jsx = ts.isJsxElement(n) || ts.isJsxFragment(n);
    const call =
      ts.isCallExpression(n) &&
      ts.isIdentifier(n.expression) &&
      n.arguments.some(
        (a) =>
          ts.isStringLiteralLike(a) ||
          ts.isTemplateExpression(a) ||
          (ts.isIdentifier(a) && /^[A-Z_]+$/.test(a.text)),
      );
    const sentence = jsx
      ? n.children.some(
          (c) =>
            (ts.isJsxText(c) && c.text.trim()) ||
            (ts.isJsxExpression(c) && c.expression && ts.isStringLiteralLike(c.expression)),
        )
      : call || ts.isStringLiteralLike(n) || ts.isTemplateExpression(n) || plus(n);
    if (sentence && !plus(n.parent) && !ts.isTemplateSpan(n.parent)) {
      const values = ts.isStringLiteralLike(n) ? [normalize(n.text)] : words(n).map(normalize);
      for (const s of instructions(file, values)) {
        if (
          !jsx &&
          place.test(s) &&
          (ts.isCallExpression(n.parent) ||
            ts.isVariableDeclaration(n.parent) ||
            ts.isPropertyAssignment(n.parent) ||
            ts.isArrowFunction(n.parent) ||
            ts.isReturnStatement(n.parent))
        )
          continue;
        if (
          /^(?:powershell|terminal)$/i.test(s) &&
          !jsx &&
          !ts.isJsxAttribute(n.parent) &&
          !ts.isPropertyAssignment(n.parent) &&
          !ts.isReturnStatement(n.parent)
        )
          continue;
        report(file, owner(n), source.getLineAndCharacterOfPosition(n.getStart()).line + 1, s);
      }
    }
  }
}

// Keep inline elements together and use the nearest named heading as the declaration.
function siteWords(file: string, source: string, report: Report) {
  let section = "page";
  let part = "";
  let line = 1;
  const flush = () => {
    const s = normalize(part.replaceAll("&amp;", "&").replaceAll("&nbsp;", " "));
    for (const text of instructions(file, [s])) report(file, section, line, text);
    part = "";
  };
  if (file.endsWith(".txt")) {
    for (part of source.split("\n")) {
      flush();
      line++;
    }
    return;
  }
  const html = source.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, (text) =>
    text.replace(/[^\n]/g, " "),
  );
  let current = 1;
  for (const [token] of html.matchAll(/<[^>]*>|[^<]+/g)) {
    if (/^<\/?(?:h[1-6]|p|li|tr|td|th|div|pre|section|nav|footer|header|br|ul|ol)\b/i.test(token)) {
      flush();
      section = /^<h[1-6]\b[^>]*\bid="([^"]+)"/i.exec(token)?.[1] ?? section;
      line = current;
    } else if (!token.startsWith("<")) part += token;
    current += token.split("\n").length - 1;
  }
  flush();
}

type Finding = { at: string; texts: string[] };

function findings(files: Map<string, string>) {
  const seen = new Map<string, Finding>();
  inventory(files, (file, name, line, text) => {
    const short = file.replace(/^(?:packages|apps)\/([^/]+)\/src\//, "$1/");
    const key = short + " " + name;
    const found: Finding = seen.get(key) ?? { at: file + ":" + line, texts: [] };
    found.texts.push(text);
    seen.set(key, found);
  });
  return seen;
}

const guidance =
  "Give the person a button right where they get stuck. " +
  "If an exception applies, add or update one line in test/no-commands.exceptions.ts with one of its five reasons, and remove the line when the last match goes away.";

const reason = /^(?:Other ways — .+|System — .+|Tool description|Location or status|#\d+)$/;

function problems(seen: Map<string, Finding>, list: string) {
  const errors: string[] = [];
  let previous = "";
  for (const line of list.trim().split("\n")) {
    if (!line) continue;
    const [entry, why, extra] = line.split(" | ");
    const match = /^(\S+ .+?)(?: ×(\d+))?$/.exec(entry ?? "");
    if (!match || !why || extra !== undefined || !reason.test(why)) {
      errors.push("Check the exception and its reason — " + line);
      continue;
    }
    const key = match[1]!;
    const expected = Number(match[2] ?? 1);
    if (match[2] && expected < 2) errors.push("Omit the count for a single match — " + key);
    if (key <= previous) errors.push("Duplicate or out of order — " + key);
    previous = key;
    const found = seen.get(key);
    if (!found) {
      errors.push("Remove the unused exception — " + key);
      continue;
    }
    seen.delete(key);
    const actual = found.texts.length;
    if (actual !== expected) {
      const sample = found.texts
        .slice(0, 3)
        .map((text) => text.slice(0, 140))
        .join(" / ");
      errors.push(`${found.at} ${key} has ${actual} matches, expected ${expected} — ${sample}`);
    }
  }
  for (const [key, { at, texts }] of seen) errors.push(`${at} ${key} — ${texts[0]!.slice(0, 220)}`);
  return errors;
}

it("#8506: new instructions and screens keep the next step out of Terminal and Settings", () => {
  // These should still be found once the last real example has gone.
  const examples = findings(
    new Map([
      [
        "words.ts",
        [
          'export const program = "clawtrate-engine";',
          'export const page = (name: string) => "Settings › " + name;',
          'export const place = { mac: "in System Settings › Notifications", pc: "in Settings › System" };',
        ].join("\n"),
      ],
      ["site/guide.html", "<p>Open Settings → Computers.</p><p>Open <b>Terminal</b>.</p>"],
      ["site/guide.js", 'const page = "Use Settings.";'],
      [
        "screen.tsx",
        [
          'import { program, page, place } from "./words.ts";',
          "const install = `${program} update`;",
          'const next = "Look " + (ok ? "here" : "in " + page("Computers"));',
          "const switchOn = `Turn it on ${place[platform]}.`;",
          "const help = <p>Open <b>Terminal</b> first.</p>;",
          "const manual = <OtherWays><Code line={line} /></OtherWays>;",
          "const direct = <AgentCommand command={line} />;",
          "const more = <CommandLine command={line} />;",
          'const fine = "The bot ran a command.";',
        ].join("\n"),
      ],
    ]),
  );
  expect([...examples.keys()].sort()).toEqual([
    "screen.tsx direct/outside.AgentCommand",
    "screen.tsx help",
    "screen.tsx install",
    "screen.tsx manual/OtherWays.Code",
    "screen.tsx more/outside.CommandLine",
    "screen.tsx next",
    "screen.tsx switchOn",
    "site/guide.html page",
  ]);
  expect(examples.get("site/guide.html page")?.texts).toEqual(["Open Terminal."]);
  expect(examples.get("screen.tsx help")?.texts).toContain("Open Terminal first.");
  expect(examples.get("screen.tsx next")?.texts).toContain("Look in Settings › Computers");
  expect(examples.get("screen.tsx switchOn")?.texts).toEqual([
    "Turn it on in System Settings › Notifications.",
    "Turn it on in Settings › System.",
  ]);
  const lines = "words.ts help ×2 | #8506";
  const read = (words: string) => findings(new Map([["words.ts", `const help = "${words}";`]]));
  expect(problems(read("Use Settings. Open Terminal."), lines)).toEqual([]);
  expect(problems(read("Open Settings. Run this command."), lines)).toEqual([]);
  expect(problems(read("Open Settings."), lines)).toHaveLength(1);
  expect(problems(read("Open Settings. Use Settings. Open Terminal."), lines)).toHaveLength(1);
  expect(problems(read("All done."), lines)).toHaveLength(1);

  expect(problems(findings(sourceText()), exceptions), guidance).toEqual([]);
});
