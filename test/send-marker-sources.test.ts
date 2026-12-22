// The mark that says a message comes from Clawtrate (#666, #743) reaches a frame only where a
// person's message is sent. A check-in's prompt is a `config.patch`, a routine's instruction a
// `cron.add` or `cron.update`, and a bot's message to another bot the gateway's own tool: none of
// them is built with `chatSendParams` or names the field, so none can carry it.
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../", import.meta.url));

const NOT_SOURCE = new Set(["node_modules", "out", "dist", "build", "coverage", "test"]);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return NOT_SOURCE.has(name) || name.startsWith(".") || FIXTURE.test(path)
        ? []
        : sources(path);
    return /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

/** The fixture mode has no gateway: what it names is never sent (#1131). */
const FIXTURE = /[/\\]apps[/\\]desktop[/\\]src[/\\]fixture$/;

/** The text a constant expression spells: `"chat." + "send"` spells `chat.send`. */
function spelled(node: ts.Node): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isParenthesizedExpression(node)) return spelled(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const [left, right] = [spelled(node.left), spelled(node.right)];
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) {
      const part = spelled(span.expression);
      if (part === undefined) return undefined;
      text += part + span.literal.text;
    }
    return text;
  }
  return undefined;
}

/**
 * The site `node` is, if any. The syntax decides, so neither a comment nor the words inside a
 * string count.
 */
function site(node: ts.Node): string | undefined {
  // The method's name wherever it is: sent straight, through a constant, or spelled in parts.
  // The field's name as a string is the field, as a quoted key or an index.
  // A type names either without sending it.
  if (
    ts.isStringLiteralLike(node) ||
    ts.isBinaryExpression(node) ||
    ts.isTemplateExpression(node)
  ) {
    if (ts.isLiteralTypeNode(node.parent)) return undefined;
    const text = spelled(node);
    return text === "chat.send" ? "chat.send" : text === "workContext" ? "workContext" : undefined;
  }
  if (ts.isCallExpression(node)) {
    let callee: ts.Expression = node.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    if (
      (ts.isIdentifier(callee) && callee.text === "chatSendParams") ||
      (ts.isPropertyAccessExpression(callee) && callee.name.text === "chatSendParams") ||
      (ts.isElementAccessExpression(callee) &&
        ts.isStringLiteralLike(callee.argumentExpression) &&
        callee.argumentExpression.text === "chatSendParams")
    )
      return "chatSendParams";
    return undefined;
  }
  if (!ts.isIdentifier(node)) return undefined;
  if (node.text === "CLAWTRATE_WORK_CONTEXT") return "marker";
  // The field however it is named: set, taken off, or declared.
  if (node.text === "workContext") return "workContext";
  return undefined;
}

// Only the parser decides what counts. An identifier is present literally or uses a Unicode
// escape. Even a name spelled in pieces starts with a nonempty literal part, possibly after
// the closing brace of a template substitution. Keep escapes at the start of a part too.
function mayNameSite(text: string): boolean {
  if (/CLAWTRATE_WORK_CONTEXT|chatSendParams|workContext|\\u|["'`}]\\/.test(text)) return true;
  for (const [, part] of text.matchAll(/["'`}]([cw][a-zA-Z.]*)/g)) {
    if (["chat.send", "workContext", "chatSendParams"].some((name) => name.startsWith(part!)))
      return true;
  }
  return false;
}

/** Every site, as `file: kind` with how many times it occurs there, in the source under `dir`. */
function sites(dir: string): Record<string, number> {
  const found: Record<string, number> = {};
  for (const file of ["packages", "apps"].flatMap((top) => sources(join(dir, top)))) {
    const text = readFileSync(file, "utf8");
    if (!mayNameSite(text)) continue;
    const name = relative(dir, file).split(sep).join("/");
    const visit = (node: ts.Node): void => {
      const kind = site(node);
      if (kind) found[`${name}: ${kind}`] = (found[`${name}: ${kind}`] ?? 0) + 1;
      // A name spelled in parts counts once, not again for a part that spells it alone.
      if (kind && !ts.isStringLiteralLike(node) && !ts.isCallExpression(node)) return;
      ts.forEachChild(node, visit);
    };
    visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true));
  }
  return found;
}

describe("what isn't a person's message never carries the mark", () => {
  it("the mark enters a frame only in chat.send's parameters, which only deliver sends", () => {
    expect(sites(root)).toEqual({
      // The mark itself, and its words as a search finds them.
      "packages/core/src/send-marker.ts: marker": 2,
      "packages/core/src/send-size.ts: chatSendParams": 1,
      // The frame's size, measured with the method's name: it sends nothing.
      "packages/core/src/send-size.ts: chat.send": 1,
      "packages/core/src/send-size.ts: marker": 2,
      "packages/core/src/send-size.ts: workContext": 1,
    });
    // This reads every source under packages/ and apps/ (#916).
  }, 30_000);

  it("#2761: the source check still finds names split inside strings or written with escapes", () => {
    const dir = mkdtempSync(join(tmpdir(), "send-marker-sources-"));
    try {
      mkdirSync(join(dir, "packages"));
      mkdirSync(join(dir, "apps"));
      // One source per case. A plain name in another line would bring the whole file in.
      const cases = [
        ['request("c" + "hat.send")', "chat.send"],
        ['request(`${""}chat.${"send"}`)', "chat.send"],
        ['request("\\x63hat.send")', "chat.send"],
        ['delete params["work" + "Context"]', "workContext"],
        ['sendSize["ch\\x61tSendParams"]()', "chatSendParams"],
        ["const mark = CLAWTRATE_WORK_\\u0043ONTEXT", "marker"],
      ] as const;
      const expected: Record<string, number> = {};
      for (const [i, [source, kind]] of cases.entries()) {
        const file = `packages/example-${i}.ts`;
        writeFileSync(join(dir, file), source);
        expected[`${file}: ${kind}`] = 1;
      }
      expect(sites(dir)).toEqual(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts each site, in nested folders too", () => {
    const dir = mkdtempSync(join(tmpdir(), "send-marker-sources-"));
    try {
      const send = 'this.request("chat.send", { workContext: CLAWTRATE_WORK_CONTEXT });\n';
      for (const [path, text] of [
        ["packages/core/src/client.ts", send + send],
        ["packages/core/src/node/relay.ts", send],
        ["packages/core/test/client.ts", send],
        ["apps/desktop/src/main/send.ts", send],
        // A `//` in a string on the same line as the send.
        [
          "packages/core/src/url.ts",
          'const url = "https://example.invalid"; this.request("chat.send", {});\n',
        ],
      ] as const) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
      expect(sites(dir)).toEqual({
        "apps/desktop/src/main/send.ts: chat.send": 1,
        "apps/desktop/src/main/send.ts: marker": 1,
        "apps/desktop/src/main/send.ts: workContext": 1,
        "packages/core/src/client.ts: chat.send": 2,
        "packages/core/src/client.ts: marker": 2,
        "packages/core/src/client.ts: workContext": 2,
        "packages/core/src/node/relay.ts: chat.send": 1,
        "packages/core/src/node/relay.ts: marker": 1,
        "packages/core/src/node/relay.ts: workContext": 1,
        "packages/core/src/url.ts: chat.send": 1,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts a send whose method's name is passed through a constant", () => {
    const dir = mkdtempSync(join(tmpdir(), "send-marker-sources-"));
    try {
      mkdirSync(join(dir, "packages/core/src"), { recursive: true });
      mkdirSync(join(dir, "apps"));
      writeFileSync(
        join(dir, "packages/core/src/client.ts"),
        [
          'const CHAT_SEND = "chat.send";',
          "this.request(CHAT_SEND, { workContext: CLAWTRATE_WORK_CONTEXT });",
          "",
        ].join("\n"),
      );
      expect(sites(dir)).toEqual({
        "packages/core/src/client.ts: chat.send": 1,
        "packages/core/src/client.ts: marker": 1,
        "packages/core/src/client.ts: workContext": 1,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("doesn't count a site's words inside a string", () => {
    const dir = mkdtempSync(join(tmpdir(), "send-marker-sources-"));
    try {
      mkdirSync(join(dir, "packages/core/src"), { recursive: true });
      mkdirSync(join(dir, "apps"));
      writeFileSync(
        join(dir, "packages/core/src/client.ts"),
        [
          'throw new Error("Invalid workContext: expected an object");',
          'log("CLAWTRATE_WORK_CONTEXT is set");',
          'log("call chatSendParams(params) first");',
          'log("a chat.send failed");',
          "",
        ].join("\n"),
      );
      expect(sites(dir)).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts a quoted field, a method spelled in parts, and .cts and .cjs files (#1131)", () => {
    const dir = mkdtempSync(join(tmpdir(), "send-marker-sources-"));
    try {
      mkdirSync(join(dir, "packages/core/src"), { recursive: true });
      mkdirSync(join(dir, "apps"));
      const write = (file: string, lines: string[]) =>
        writeFileSync(join(dir, "packages/core/src", file), [...lines, ""].join("\n"));
      write("client.ts", [
        'this.request("chat." + "send", { "workContext": 1 });',
        'this.request(`chat.${"send"}`, {});',
        'delete params["workContext"];',
      ]);
      write("relay.cts", ['request("chat.send", {});']);
      write("relay.cjs", ['request("chat.send", {});']);
      expect(sites(dir)).toEqual({
        "packages/core/src/client.ts: chat.send": 2,
        "packages/core/src/client.ts: workContext": 2,
        "packages/core/src/relay.cjs: chat.send": 1,
        "packages/core/src/relay.cts: chat.send": 1,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("doesn't count a name a type gives, or the fixture mode's, which sends nothing (#1131)", () => {
    const dir = mkdtempSync(join(tmpdir(), "send-marker-sources-"));
    try {
      mkdirSync(join(dir, "packages/core/src"), { recursive: true });
      mkdirSync(join(dir, "apps/desktop/src/fixture"), { recursive: true });
      writeFileSync(
        join(dir, "packages/core/src/types.d.ts"),
        [
          'export type ChatMethod = "chat.send";',
          'export type Unmarked = Omit<Params, "workContext">;',
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(dir, "apps/desktop/src/fixture/live.ts"),
        'export const mockMethod = "chat.send";\n',
      );
      expect(sites(dir)).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts chatSendParams called directly, through a namespace import, or by element access", () => {
    const dir = mkdtempSync(join(tmpdir(), "send-marker-sources-"));
    try {
      mkdirSync(join(dir, "packages/core/src"), { recursive: true });
      mkdirSync(join(dir, "apps"));
      writeFileSync(
        join(dir, "packages/core/src/routines.ts"),
        [
          'import * as sendSize from "./send-size.ts";',
          'import { chatSendParams } from "./send-size.ts";',
          "chatSendParams({}, [], true);",
          "sendSize.chatSendParams({}, [], true);",
          'sendSize["chatSendParams"]({}, [], true);',
          "sendSize[`chatSendParams`]({}, [], true);",
          "",
        ].join("\n"),
      );
      expect(sites(dir)).toEqual({
        "packages/core/src/routines.ts: chatSendParams": 4,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
