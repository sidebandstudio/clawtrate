// Every action a person can take in Settings and on Computers needs a bot tool that takes it too,
// or a reason it needs none. The actions are read from the screens' own code, so a new button
// shows up here without anyone listing it, and so are the changes made on the device itself with
// no bridge command. test/settings-parity.json sorts each one.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isBackgroundEngineCommand } from "../apps/desktop/src/main/background-engine-commands.ts";
import { isGoogleCommand } from "../apps/desktop/src/main/google-commands.ts";
import { isMachineCommand } from "../apps/desktop/src/main/machine-commands.ts";
import { isOtherComputerCommand } from "../apps/desktop/src/main/other-computer-commands.ts";
import { isPhoneWifiCommand } from "../apps/desktop/src/main/phone-wifi-commands.ts";
import { isOwnMarkCommand } from "../apps/desktop/src/main/own-mark-commands.ts";
import { isPairedDeviceCommand } from "../apps/desktop/src/main/paired-device-commands.ts";
import { isPersonCodeCommand } from "../apps/desktop/src/main/person-code-commands.ts";
import type { BridgeCommand } from "../packages/core/src/bridge.ts";
import { ANSWERED } from "../packages/engine-client/src/session.ts";
import { rememberTool, replaceMemoryTool } from "../packages/engine/src/tools/memory.ts";
import { setMacAccess } from "../packages/engine/src/tools/mac-access.ts";
import { setMacLevel } from "../packages/engine/src/tools/mac-level.ts";
import { setAsking, setInstructions, setJob } from "../packages/engine/src/tools/own-settings.ts";
import { RUN_SETTING_TOOLS } from "../packages/engine/src/tools/run-settings.ts";
import { APP_SETTINGS_TOOLS, readAppSettings } from "../packages/engine/src/tools/app-settings.ts";
import { ACCESS_TOOLS } from "../packages/engine/src/tools/access-settings.ts";
import { ASKED_BOT_TOOLS } from "../packages/engine/src/tools/asked-bots.ts";
import { SETTING_CHANGE_TOOLS } from "../packages/engine/src/tools/change-setting.ts";
import { DEVICE_TOOLS } from "../packages/engine/src/tools/devices.ts";
import { installAgent } from "../packages/engine/src/tools/install-agent.ts";
import { COMPUTERS_TOOLS } from "../packages/engine/src/tools/remove-computer.ts";
import { removeOwnSkill } from "../packages/engine/src/tools/remove-skill.ts";
import { renameBot } from "../packages/engine/src/tools/rename-bot.ts";
import { TOOLS } from "../packages/engine/src/tools/server.ts";
import { setT3Code } from "../packages/engine/src/tools/t3code.ts";
import { signInAgent } from "../packages/engine/src/tools/sign-in.ts";
import { UPDATE_TOOLS } from "../packages/engine/src/tools/update-clawtrate.ts";
import { SETTINGS_TOOLS as SUBSCRIPTION_TOOLS } from "../packages/engine/src/tools/subscriptions.ts";
import { tempDir } from "./temp-dir.ts";

/** The bot tools that make a change Settings makes. */
const SETTINGS_TOOLS = [
  ...SUBSCRIPTION_TOOLS,
  installAgent,
  signInAgent,
  setJob,
  setInstructions,
  setAsking,
  renameBot,
  removeOwnSkill,
  setMacAccess,
  setMacLevel,
  setT3Code,
  ...RUN_SETTING_TOOLS,
  // What a person adds or changes in a bot's memory and in About you.
  rememberTool,
  replaceMemoryTool,
  // The settings a bot changes with one line and one Undo for all (`setting-changes.ts`).
  ...SETTING_CHANGE_TOOLS,
  ...ACCESS_TOOLS,
  // What Settings does to one of the person's bots, when they ask for it in a chat.
  ...ASKED_BOT_TOOLS,
  ...DEVICE_TOOLS,
  ...UPDATE_TOOLS,
];
/** What the engine offers: its own list, and what it adds on a Mac its bots may use and for T3 Code. */
const OFFERED = [...TOOLS, setMacAccess, setMacLevel, setT3Code];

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
// Settings hands "Ask to set up" to the shell. Follow its send and recovery commands too.
const ROOTS = [...SCREENS, ...DIALOGS, "bots/send-setup.ts"];
// Other screens' own files, which the two reach only through shared parts (a link in a message, a
// task's Details, the task list, the reader a file opens in): their commands are those screens', and
// nothing past them is followed. A file left off here is read, so a wrong guess shows up as an
// action to sort.
const OTHER_SCREENS = [
  "Messages.tsx",
  "TaskModel.tsx",
  "RailActions.tsx",
  "ThreadLink.tsx",
  "work/Reader.tsx",
];

// How many actions still wait for a tool: none. A new one is given its tool, or sorted, as it is added.
const NOT_YET = 0;

interface Parity {
  // A tool may do only the half a bot is allowed: `set_asking` turns Ask before changes on, and only
  // the person turns it off; `set_run_limit` lowers the daily run limit, and only the person raises it or turns it off, as
  // `set_week_limit` does the weekly one; `set_mac_level` puts it on View only at once, and asks the
  // person for more, as `set_mac_access` does for whether it asks before it uses the Mac; `delete_bot` always keeps the bot's folder; `ask_again` takes an action off what it does without asking, and never adds one; `ask_before_each_use` adds to what it asks about before each use, and never takes one off.
  readonly tools: Readonly<Record<string, string>>;
  /** The actions the Mac app carries out itself when a bot's tool asks it (#3873), and that tool. */
  readonly hostTools: Readonly<Record<string, string>>;
  /**
   * What a bot does by writing a file of its own folder, which the engine finds as the turn ends and
   * says in a line with Undo: a skill of its own, made or changed.
   */
  readonly files: readonly string[];
  readonly notYet: readonly string[];
  readonly reads: readonly string[];
  readonly person: readonly string[];
  readonly gateway: readonly string[];
  readonly otherTools: readonly string[];
  readonly device: {
    /** The changes the app makes itself when a bot's tool asks it (#3873), and that tool. */
    readonly tools: Readonly<Record<string, string>>;
    readonly notYet: string[];
    readonly reads: string[];
    readonly person: string[];
  };
}

const parity = JSON.parse(readFileSync(join(ROOT, LIST), "utf8")) as Parity;
/** Every action the lists sort. */
const LISTED = [
  ...Object.keys(parity.tools),
  ...Object.keys(parity.hostTools),
  ...parity.files,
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
    [...source.slice(start, end).matchAll(/\|\s*\{\s*type:\s*"([A-Za-z0-9]+)"/g)].map((m) => m[1]!),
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
  /** Each device switch the screens keep (`deviceSwitch`), as `preference.<key>`. */
  readonly switches: Set<string>;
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
  const switches = new Set<string>();
  for (const [file, source] of read) {
    const at = relative(ui, file);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && calledName(node) === "deviceSwitch") {
        const [key] = node.arguments;
        if (key === undefined || !ts.isStringLiteralLike(key)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          unread.push(`${at}:${line + 1}`);
        } else switches.add(`preference.${key.text}`);
      }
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
  return { actions, unread, switches } satisfies Scan;
}

/**
 * The names of the members of `name` in `file`: an interface's, a type's written as `{ … }`, or
 * those of the object a function returns last. `within`: of that member's own `{ … }` instead.
 * Throws when there is no such declaration, so a renamed one fails rather than lists nothing.
 */
function members(file: string, name: string, within?: string): string[] {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const names = (list: readonly (ts.TypeElement | ts.ObjectLiteralElementLike)[]) =>
    list.map((member) => member.name?.getText(source) ?? "").filter((each) => each !== "");
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
      const last = statement.body?.statements.findLast(ts.isReturnStatement)?.expression;
      if (last !== undefined && ts.isObjectLiteralExpression(last)) return names(last.properties);
    }
    const shape =
      ts.isInterfaceDeclaration(statement) && statement.name.text === name
        ? statement.members
        : ts.isTypeAliasDeclaration(statement) &&
            statement.name.text === name &&
            ts.isTypeLiteralNode(statement.type)
          ? statement.type.members
          : undefined;
    if (shape === undefined) continue;
    if (within === undefined) return names(shape);
    const inner = shape.find((member) => member.name?.getText(source) === within);
    const type = inner !== undefined && ts.isPropertySignature(inner) ? inner.type : undefined;
    if (type !== undefined && ts.isTypeLiteralNode(type)) return names(type.members);
  }
  throw new Error(`${relative(ROOT, file)} has no ${within ? `${name}.${within}` : name} to read.`);
}

// What Settings changes on the device itself sends no bridge command: the app's own updates, the
// device's notifications, Dictate's switch, the language it and calls listen for, how replies are
// read and the appearance, each read from its host's or store's own type, and the device switches the screens keep (`deviceSwitch`). Each member is sorted in the
// list's `device`, so a new one shows up here as a screen's new command does. `bridge`: the part
// of the host on the bridge it is.
const DEVICE = [
  {
    name: "appUpdates",
    file: "packages/core/src/desktop-updates.ts",
    type: "DesktopUpdates",
    bridge: "desktopUpdates",
  },
  {
    name: "notifications",
    file: "packages/core/src/notifications.ts",
    type: "DesktopNotifications",
    bridge: "notifications",
  },
  {
    name: "dictate",
    file: "packages/core/src/speech.ts",
    type: "SpeechSource",
    within: "choice",
    bridge: "speech",
  },
  {
    name: "speechLanguage",
    file: "packages/core/src/speech.ts",
    type: "SpeechSource",
    within: "languages",
  },
  {
    name: "speechServices",
    file: "packages/core/src/speech.ts",
    type: "SpeechSource",
    within: "services",
  },
  {
    name: "spokenReplies",
    file: "packages/ui/src/voice-settings.ts",
    type: "voiceSettings",
  },
  {
    name: "appearance",
    file: "packages/ui/src/appearance/store.ts",
    type: "createAppearanceStore",
  },
] as const;
// The host's other parts on the bridge, which change no setting: what the host is, what a call
// listens and speaks with, and what macOS has given the app, which only the person changes there.
const NOT_SETTINGS = ["callSpeech", "info", "macPermissions", "voice"];
// How many device changes still wait for a tool, as `NOT_YET` counts the bridge's.
const DEVICE_NOT_YET = 0;

/** The parts of the host the bridge carries as values, not as functions (`ClawtrateBridge`). */
function bridgeParts(): string[] {
  const file = join(ROOT, "packages/core/src/bridge.ts");
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const bridge = source.statements.find(
    (statement): statement is ts.TypeAliasDeclaration =>
      ts.isTypeAliasDeclaration(statement) && statement.name.text === "ClawtrateBridge",
  );
  if (bridge === undefined || !ts.isTypeLiteralNode(bridge.type))
    throw new Error("packages/core/src/bridge.ts has no ClawtrateBridge to read.");
  return bridge.type.members
    .filter(
      (member): member is ts.PropertySignature =>
        ts.isPropertySignature(member) &&
        member.type !== undefined &&
        !ts.isFunctionTypeNode(member.type),
    )
    .map((member) => member.name.getText(source));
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
    const offered = new Set(OFFERED.map((tool) => tool.name));
    for (const tool of Object.values(parity.tools)) {
      expect(settingsTools.has(tool), tool).toBe(true);
      expect(offered.has(tool), tool).toBe(true);
    }
    expect(sorted(new Set(Object.values(parity.tools)))).toEqual(sorted(settingsTools));
  });

  it("#4093: every engine tool is a Settings tool or one listed as something else", () => {
    const settingsTools = SETTINGS_TOOLS.map((tool) => tool.name);
    expect(sorted(OFFERED.map((tool) => tool.name))).toEqual(
      sorted([
        ...settingsTools,
        ...new Set(Object.values(parity.hostTools)),
        ...APP_SETTINGS_TOOLS.map((tool) => tool.name),
        ...parity.otherTools,
      ]),
    );
  });

  it("#3873: each action the Mac app carries out for a bot has a Computers tool, and no engine answers it", () => {
    const computers = COMPUTERS_TOOLS.map((tool) => tool.name);
    for (const [action, tool] of Object.entries(parity.hostTools)) {
      expect(computers, action).toContain(tool);
      expect(action in ANSWERED, action).toBe(false);
    }
    expect(sorted(new Set(Object.values(parity.hostTools)))).toEqual(sorted(computers));
  });

  it("#3873: what a bot does by writing a file of its own is a save the engine answers, in the bot's own folder", () => {
    expect(parity.files).toEqual(["addBotSkill", "saveBotSkill"]);
    for (const action of parity.files) expect(action in ANSWERED, action).toBe(true);
  });

  it("#4093: only actions the engine doesn't answer are listed as the gateway's", () => {
    for (const action of parity.gateway) expect(action in ANSWERED, action).toBe(false);
    // The desktop app makes a person's change of a paired device itself, with the engine's own calls,
    // which are the ones a bot's tool for it makes (#3873).
    const devices: string[] = DEVICE_TOOLS.map((tool) => tool.name);
    for (const [action, tool] of Object.entries(parity.tools))
      expect(action in ANSWERED, action).toBe(!devices.includes(tool));
    // Which engine this app opens on, and which computer a window shows, are the desktop app's own
    // to change, so no engine answers them.
    const is = (own: (command: BridgeCommand) => boolean) => (type: string) =>
      own({ type } as BridgeCommand);
    const computers = parity.person.filter(
      (action) => is(isMachineCommand)(action) || is(isOtherComputerCommand)(action),
    );
    // Exactly these: any other change to a computer needs a tool. A setup code is only ever shown and
    // pasted in the app, Tailscale's check of who the person is opens in their browser (#3873), and
    // whether the app may use the local network is theirs to say in System Settings (#5423).
    // An engine too old to update when asked has no tool for it either, and its bots run on it.
    expect(sorted(computers)).toEqual([
      "machineUpdateEngine",
      "machineUse",
      "machineVerify",
      "otherComputerConnect",
      "otherComputerLocalNetwork",
      "otherComputerPhoneCode",
      // Only the person who pasted a setup code can retry saving that pairing on this device.
      "otherComputerSave",
      "otherComputerUse",
      "retryBotHome",
      "useBotHome",
    ]);
    // A new key for this computer's engine, and turning Tailscale on or off for it, which opens it
    // to the person's whole tailnet: a person there says yes to it, never a bot.
    const keys = parity.person.filter(is(isPhoneWifiCommand));
    expect(keys).toEqual([
      "engineKeyRenew",
      "phoneAddressCode",
      "phoneTailscaleCode",
      "phoneTailscaleOff",
      "phoneWifiCode",
      "phoneWifiOn",
    ]);
    // Which device is the owner's own: they say so themselves, never a bot.
    const marks = parity.person.filter(
      (action) => is(isPairedDeviceCommand)(action) || is(isOwnMarkCommand)(action),
    );
    expect(marks).toEqual([
      "ownMark",
      "ownMarkCode",
      "ownMarkDrop",
      "ownMarkEnd",
      "ownMarkTerminal",
      "pairedDeviceMark",
    ]);
    // A code for a person: whoever invites someone gives it to them, never a bot.
    const invites = parity.person.filter(is(isPersonCodeCommand));
    expect(invites).toEqual(["personCode"]);
    // What macOS lets the app read is theirs to say in System Settings (#9607).
    const system = "openFolderSettings";
    for (const action of parity.person) {
      if ([...computers, ...keys, ...marks, ...invites, system].includes(action)) continue;
      expect(
        action in ANSWERED || is(isBackgroundEngineCommand)(action) || is(isGoogleCommand)(action),
        action,
      ).toBe(true);
    }
  });

  it("#6463: only the person can remove the Mac access given to an individual task", () => {
    expect(actions.has("endTaskMac")).toBe(true);
    expect(parity.person).toContain("endTaskMac");
  });

  it("#4249: a bot never signs in to Google or takes an account away: a screen's press is the person's", () => {
    const google = [...kinds].filter((kind) => isGoogleCommand({ type: kind } as BridgeCommand));
    expect(sorted(google)).toEqual([
      "googleRemovalAnswer",
      "googleRemovalAsk",
      "googleSignIn",
      "googleSignInCancel",
    ]);
    for (const action of google) {
      // No engine session answers one, and no list says a bot's tool makes one, now or later.
      expect(action in ANSWERED, action).toBe(false);
      expect(action in parity.tools, action).toBe(false);
      for (const list of [parity.notYet, parity.reads, parity.gateway])
        expect(list.includes(action), action).toBe(false);
      // Once a screen sends it, it is on the person's list.
      if (actions.has(action)) expect(parity.person.includes(action), action).toBe(true);
    }
  });

  it("#4093: the not-yet list holds exactly as many actions as this test says", () => {
    expect(parity.notYet.length).toBe(NOT_YET);
  });
});

describe("#3873: what Settings changes on the device, with no bridge command", () => {
  const { switches } = scan(UI, ROOTS, OTHER_SCREENS, bridgeKinds());
  const found = [
    ...DEVICE.flatMap(({ name, file, type, ...more }) =>
      members(join(ROOT, file), type, "within" in more ? more.within : undefined).map(
        (member) => `${name}.${member}`,
      ),
    ),
    ...switches,
  ];
  const listed = [
    ...Object.keys(parity.device.tools),
    ...parity.device.notYet,
    ...parity.device.reads,
    ...parity.device.person,
  ];

  it("#3873: finds the app's updates, notifications, Dictate, the appearance and the device switches", () => {
    for (const change of [
      "appUpdates.restart",
      "notifications.setQuiet",
      "dictate.set",
      "appearance.chooseMode",
      "preference.commands",
      "preference.thinking",
    ])
      expect(found).toContain(change);
  });

  it("#3873: every device change sits on exactly one list", () => {
    expect(sorted(listed)).toEqual(sorted(found));
    expect(listed.length).toBe(new Set(listed).size);
  });

  it("#3873: each device change a bot has the app make has a tool for the app's settings, and each that changes one is used", () => {
    const changes = APP_SETTINGS_TOOLS.filter((tool) => tool.name !== readAppSettings.name);
    expect(sorted(new Set(Object.values(parity.device.tools)))).toEqual(
      sorted(changes.map((tool) => tool.name)),
    );
  });

  it("#3873: every part of the host on the bridge is read here, or changes no setting", () => {
    const read = DEVICE.flatMap((source) => ("bridge" in source ? [source.bridge] : []));
    expect(sorted(bridgeParts())).toEqual(sorted([...read, ...NOT_SETTINGS]));
  });

  it("#3873: the device's not-yet list holds exactly as many changes as this test says", () => {
    expect(parity.device.notYet.length).toBe(DEVICE_NOT_YET);
  });

  it("#3873: a member added to a host's type, or to what a store returns, is found", () => {
    const ui = screensOf({
      "host.ts": "export interface Host {\n  get(): void;\n  setNew(on: boolean): void;\n}\n",
      "store.ts": "export function createStore() {\n  return { get() {}, chooseNew() {} };\n}\n",
      "inner.ts":
        "export type Source = {\n  listen(): void;\n  choice?: { on(): boolean; set(on: boolean): void };\n};\n",
    });
    expect(members(join(ui, "host.ts"), "Host")).toEqual(["get", "setNew"]);
    expect(members(join(ui, "store.ts"), "createStore")).toEqual(["get", "chooseNew"]);
    expect(members(join(ui, "inner.ts"), "Source", "choice")).toEqual(["on", "set"]);
    // One renamed away fails rather than lists nothing.
    expect(() => members(join(ui, "host.ts"), "Gone")).toThrow("has no Gone to read.");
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
