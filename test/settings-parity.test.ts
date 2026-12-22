// Every action a person can take in Settings and on Computers needs a bot tool that takes it too,
// or a reason it needs none. The actions are read from the screens' own code, so a new button
// shows up here without anyone listing it. test/settings-parity.json sorts each one.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isBackgroundEngineCommand } from "../apps/desktop/src/main/background-engine-commands.ts";
import type { BridgeCommand } from "../packages/core/src/bridge.ts";
import { ANSWERED } from "../packages/engine-client/src/session.ts";
import { setAsking, setInstructions, setJob } from "../packages/engine/src/tools/own-settings.ts";
import { RUN_SETTING_TOOLS } from "../packages/engine/src/tools/run-settings.ts";
import { TOOLS } from "../packages/engine/src/tools/server.ts";
import { signInAgent } from "../packages/engine/src/tools/sign-in.ts";
import { SETTINGS_TOOLS as SUBSCRIPTION_TOOLS } from "../packages/engine/src/tools/subscriptions.ts";
import { tempDir } from "./temp-dir.ts";

/** The bot tools that make a change Settings makes. */
const SETTINGS_TOOLS = [
  ...SUBSCRIPTION_TOOLS,
  signInAgent,
  setJob,
  setInstructions,
  setAsking,
  ...RUN_SETTING_TOOLS,
];

const ROOT = join(import.meta.dirname, "..");
const UI = join(ROOT, "packages/ui/src");
const LIST = "test/settings-parity.json";

// The two screens. Every file their code reaches through relative imports is theirs, in whatever
// folder it is, and is read for the commands it sends.
const SCREENS = ["Settings.tsx", "bots/BotSettings.tsx"];
// The dialogs a button on them opens through the shell, which draws them: the screens' own code
// never imports these. Delete, Duplicate and Export are a bot's settings'; Bring your bots over is
// a computer's page's; the agents' page is Subscriptions' and Computers'; the theme panel is
// Appearance's. A button that opens another one adds it here.
const DIALOGS = [
  "bots/DeleteBot.tsx",
  "bots/DuplicateBot.tsx",
  "bots/ExportBot.tsx",
  "import/BringBotsOver.tsx",
  "setup/FirstRun.tsx",
  "appearance/ThemePanel.tsx",
];
const ROOTS = [...SCREENS, ...DIALOGS];
// Other screens' own files, which the two reach only through shared parts (a link in a message, a
// task's Details, the task list): their commands are those screens', and nothing past them is
// followed. A file left off here is read, so a wrong guess shows up as an action to sort.
const OTHER_SCREENS = ["Messages.tsx", "TaskModel.tsx", "RailActions.tsx", "ThreadLink.tsx"];

// How many actions still wait for a tool. A change that gives one its tool lowers this number in
// the same commit; an action put on the list instead of given a tool fails here.
const NOT_YET = 57;

interface Parity {
  // A tool may do only the half a bot is allowed: `set_asking` turns Ask before changes on, and only
  // the person turns it off; `set_fast_mode` turns fast mode off, and only the person turns it on;
  // `set_run_limit` lowers the daily run limit, and only the person raises it or turns it off.
  readonly tools: Readonly<Record<string, string>>;
  readonly notYet: readonly string[];
  readonly reads: readonly string[];
  readonly person: readonly string[];
  readonly gateway: readonly string[];
  readonly otherTools: readonly string[];
}

const parity = JSON.parse(readFileSync(join(ROOT, LIST), "utf8")) as Parity;
/** Every action the lists sort. */
const LISTED = [
  ...Object.keys(parity.tools),
  ...parity.notYet,
  ...parity.reads,
  ...parity.person,
  ...parity.gateway,
];

/** Every command type the bridge carries, from its one union in core. */
function bridgeKinds(): Set<string> {
  const source = readFileSync(join(ROOT, "packages/core/src/bridge.ts"), "utf8");
  const start = source.indexOf("export type BridgeCommand");
  const end = source.indexOf("export type", start + 1);
  return new Set(
    [...source.slice(start, end).matchAll(/\|\s*\{\s*type:\s*"([A-Za-z]+)"/g)].map((m) => m[1]!),
  );
}

/** The name a call is made by: `send` for `send(…)`, `bridge.send(…)` and `this.bridge.send(…)`. */
function calledName(call: ts.CallExpression): string | undefined {
  const callee = call.expression;
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return undefined;
}

/** Whether `parent` gives `node` on as its own value: in parentheses, or a side it chooses. */
function passesOn(parent: ts.Node, node: ts.Node): parent is ts.Expression {
  if (ts.isConditionalExpression(parent)) return parent.condition !== node;
  if (ts.isBinaryExpression(parent)) {
    const { kind } = parent.operatorToken;
    return (
      kind === ts.SyntaxKind.BarBarToken ||
      kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      kind === ts.SyntaxKind.QuestionQuestionToken
    );
  }
  return (
    ts.isParenthesizedExpression(parent) ||
    ts.isAsExpression(parent) ||
    ts.isSatisfiesExpression(parent)
  );
}

/**
 * Whether an object literal is a bridge command: handed to `send` or `invoke`, as every screen
 * sends one, in parentheses or as one side of a condition too, or typed as a `BridgeCommand`.
 */
function isSent(node: ts.ObjectLiteralExpression, source: ts.SourceFile): boolean {
  const isCommand = (type: ts.TypeNode | undefined) =>
    type !== undefined && /\bBridgeCommand\b/.test(type.getText(source));
  let value: ts.Expression = node;
  while (passesOn(value.parent, value)) {
    value = value.parent;
    if ((ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) && isCommand(value.type))
      return true;
  }
  const { parent } = value;
  if (ts.isCallExpression(parent) && parent.arguments.includes(value)) {
    const name = calledName(parent);
    return name === "send" || name === "invoke";
  }
  return ts.isVariableDeclaration(parent) && isCommand(parent.type);
}

/** The name of a property written plainly, in quotes or in brackets; undefined for a computed one. */
function keyOf(property: ts.ObjectLiteralElementLike): string | undefined {
  const { name } = property;
  if (name === undefined) return undefined;
  if (ts.isComputedPropertyName(name))
    return ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined;
  return name.text;
}

interface Scan {
  /** Every bridge command sent, by the files that send it, relative to the screens' folder. */
  readonly actions: Map<string, Set<string>>;
  /** A command sent whose type isn't a string literal: its file and line. */
  readonly unread: string[];
}

/**
 * Every bridge command the screens `roots` under `ui` send, following each relative import of
 * code from them, except into `stops`. `kinds` are the bridge's command types.
 */
function scan(ui: string, roots: readonly string[], stops: readonly string[], kinds: Set<string>) {
  const stopped = new Set(stops.map((file) => resolve(ui, file)));
  const queue = roots.map((file) => resolve(ui, file));
  const read = new Map<string, ts.SourceFile>();
  while (queue.length > 0) {
    const file = queue.shift()!;
    if (read.has(file) || stopped.has(file)) continue;
    const code = readFileSync(file, "utf8");
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
    read.set(file, source);
    for (const statement of source.statements) {
      const from =
        (ts.isImportDeclaration(statement) && !statement.importClause?.isTypeOnly) ||
        (ts.isExportDeclaration(statement) && !statement.isTypeOnly)
          ? statement.moduleSpecifier
          : undefined;
      if (from === undefined || !ts.isStringLiteral(from) || !from.text.startsWith(".")) continue;
      const next = resolve(dirname(file), from.text);
      if (/\.tsx?$/.test(next) && existsSync(next)) queue.push(next);
    }
  }
  const actions = new Map<string, Set<string>>();
  const unread: string[] = [];
  for (const [file, source] of read) {
    const at = relative(ui, file);
    const visit = (node: ts.Node): void => {
      if (ts.isObjectLiteralExpression(node)) {
        for (const property of node.properties) {
          if (keyOf(property) !== "type") continue;
          const value = ts.isPropertyAssignment(property) ? property.initializer : undefined;
          const literal =
            value !== undefined && ts.isStringLiteralLike(value) ? value.text : undefined;
          if (literal !== undefined && kinds.has(literal)) {
            const files = actions.get(literal) ?? new Set<string>();
            files.add(at);
            actions.set(literal, files);
          } else if (literal === undefined && isSent(node, source)) {
            const { line } = source.getLineAndCharacterOfPosition(property.getStart(source));
            unread.push(`${at}:${line + 1}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { actions, unread } satisfies Scan;
}

function sorted(list: Iterable<string>): string[] {
  return [...list].sort();
}

/** Screens of a test's own, in a folder of their own: each file's path and its code. */
function screensOf(files: Record<string, string>): string {
  const ui = tempDir("parity-screens-");
  for (const [path, code] of Object.entries(files)) {
    mkdirSync(dirname(join(ui, path)), { recursive: true });
    writeFileSync(join(ui, path), code);
  }
  return ui;
}

describe("#4093: Settings and Computers actions and the bot's tools", () => {
  const kinds = bridgeKinds();
  const { actions, unread } = scan(UI, ROOTS, OTHER_SCREENS, kinds);

  it("#4093: finds the screens' actions in their code", () => {
    // The scan reaches both screens' own buttons: a broken scan would make every check vacuous.
    expect(actions.get("setBotModel")).toBeDefined();
    expect(actions.get("signInAgent")).toBeDefined();
    expect(actions.get("machineAdd")).toBeDefined();
    // And the dialogs their buttons open through the shell.
    expect(actions.get("deleteBot")).toBeDefined();
    expect(actions.get("duplicateBot")).toBeDefined();
    expect(actions.get("readBotExport")).toBeDefined();
    expect(actions.size).toBeGreaterThan(100);
  });

  it("#4093: every command the screens send has a type the scan can read", () => {
    expect(unread).toEqual([]);
  });

  it("#4093: every action has a tool, or sits on exactly one list that says why not", () => {
    expect(sorted(LISTED)).toEqual(sorted(actions.keys()));
    expect(LISTED.length).toBe(new Set(LISTED).size);
  });

  it("#4093: each action's tool is a Settings tool the engine offers, and each one is used", () => {
    const settingsTools = new Set(SETTINGS_TOOLS.map((tool) => tool.name));
    const offered = new Set(TOOLS.map((tool) => tool.name));
    for (const tool of Object.values(parity.tools)) {
      expect(settingsTools.has(tool), tool).toBe(true);
      expect(offered.has(tool), tool).toBe(true);
    }
    expect(sorted(new Set(Object.values(parity.tools)))).toEqual(sorted(settingsTools));
  });

  it("#4093: every engine tool is a Settings tool or one listed as something else", () => {
    const settingsTools = SETTINGS_TOOLS.map((tool) => tool.name);
    expect(sorted(TOOLS.map((tool) => tool.name))).toEqual(
      sorted([...settingsTools, ...parity.otherTools]),
    );
  });

  it("#4093: only actions the engine doesn't answer are listed as the gateway's", () => {
    for (const action of parity.gateway) expect(action in ANSWERED, action).toBe(false);
    for (const action of Object.keys(parity.tools)) expect(action in ANSWERED, action).toBe(true);
    // Which engine this app opens on is the desktop app's own to change, so no engine answers it.
    const app = (type: string) => isBackgroundEngineCommand({ type } as BridgeCommand);
    for (const action of parity.person) {
      expect(action in ANSWERED || app(action), action).toBe(true);
    }
  });

  it("#4093: the not-yet list holds exactly as many actions as this test says", () => {
    expect(parity.notYet.length).toBe(NOT_YET);
  });
});

describe("#4093: the parity scan fails rather than misses", () => {
  const kinds = new Set(["setBotModel", "newThing"]);

  it("#4093: a command sent with a type that isn't a string literal fails, by file and line", () => {
    const ui = screensOf({
      "Settings.tsx": 'import { press } from "./parts/press.ts";\nexport const x = press;\n',
      "parts/press.ts": [
        "export function press(bridge: Bridge, kind: string) {",
        '  void bridge.send({ type: "setBotModel" });',
        "  void bridge.invoke({ type: kind });",
        "}",
        "",
      ].join("\n"),
    });
    expect(scan(ui, ["Settings.tsx"], [], kinds).unread).toEqual(["parts/press.ts:3"]);
  });

  it("#4093: a quoted key, and an object in parentheses or on a side of a condition, are read too", () => {
    const sent = (line: string) =>
      scan(
        screensOf({ "Settings.tsx": `export const f = (b: any, kind: string) => ${line};\n` }),
        ["Settings.tsx"],
        [],
        kinds,
      );
    for (const line of [
      'b.send({ "type": kind })',
      'b.send({ ["type"]: kind })',
      "b.send(({ type: kind }))",
      'b.send(b.on ? { type: "newThing" } : { type: kind })',
      'b.send(b.on ? { "type": kind } : ({ type: "newThing" }))',
      "b.invoke(b.on && { type: kind })",
    ]) {
      expect(sent(line).unread, line).toEqual(["Settings.tsx:1"]);
    }
    for (const line of [
      'b.send({ "type": "newThing" })',
      'b.send(b.on ? { type: "newThing" } : { "type": "setBotModel" })',
    ]) {
      expect(sent(line).unread, line).toEqual([]);
      expect(sent(line).actions.has("newThing"), line).toBe(true);
    }
    // A condition's own test, and an object that is no command, are not sent.
    expect(sent("b.send(b.is({ type: kind }) ? null : null)").unread).toEqual([]);
    expect(sent("b.show({ type: kind })").unread).toEqual([]);
  });

  it("#4093: a new command sent by a helper in any folder the screens reach is found", () => {
    const ui = screensOf({
      "Settings.tsx": 'import { row } from "./shared/row.tsx";\nexport const x = row;\n',
      "shared/row.tsx": 'export { send } from "../far/away/send.ts";\nexport const row = 1;\n',
      "far/away/send.ts":
        'export const send = (bridge: Bridge) => bridge.send({ type: "newThing" });\n',
      "Other.tsx": 'export const y = (bridge: Bridge) => bridge.send({ type: "setBotModel" });\n',
    });
    const found = scan(ui, ["Settings.tsx"], [], kinds);
    expect(sorted(found.actions.keys())).toEqual(["newThing"]);
    expect(sorted(found.actions.get("newThing")!)).toEqual(["far/away/send.ts"]);
    // Such a command, on no list, fails the check that sorts every action.
    expect(LISTED).not.toContain("newThing");
  });
});
