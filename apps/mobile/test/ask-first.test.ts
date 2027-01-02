// What a bot asks about first (#5004), on iPhone, in the Mac's words (`rule-words.ts`): the card
// it asks with, and the Ask first list on its Rules page with the choice a new rule offers. The
// bot, its lists and the engine's answers are made up, as the engine's client folds them.

import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
  type ConnectionState,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvalCard } from "../../../packages/engine-client/src/fold/cards.ts";
import type { AgentRequest } from "../../../packages/engine/src/wire/frames.ts";
import { askOffer } from "../../../packages/ui/src/bots/rule-words.ts";
import { ApprovalCard } from "../src/components/ApprovalCard.tsx";
import { ProfileRules } from "../src/components/ProfileRules.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

const { runtime } = vi.hoisted(() => ({ runtime: vi.fn() }));
vi.mock("react-native", async () => {
  const motion = (await import("./animated-native.ts")).animatedNative();
  return {
    ...motion,
    View: "View",
    Text: "Text",
    Pressable: "Pressable",
    useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
    AccessibilityInfo: {
      ...motion.AccessibilityInfo,
      announceForAccessibility: () => {},
      announceForAccessibilityWithOptions: () => {},
      addEventListener: () => ({ remove: () => {} }),
      isReduceMotionEnabled: async () => false,
    },
  };
});
vi.mock("react-native-svg", () => ({ default: "Svg", Circle: "Circle", Path: "Path" }));
vi.mock("../src/host/index.ts", () => ({}));
vi.mock("../src/components/Markdown.tsx", () => ({}));
vi.mock("../src/runtime.ts", () => ({ useRuntime: runtime }));

const STAMP = { gatewayId: "engine-1", target: 1, connectedAt: 5 };
const connection = {
  ...initialState.connection,
  ...STAMP,
  status: "connected",
  engine: true,
  canManage: true,
  canApprove: true,
  canOperate: true,
  askFirst: {
    tools: ["message_bot", "start_task", "make_bot", "send_file"],
    on: { claude: ["own", "connected", "shell", "web"], codex: ["own"] },
  },
} as ConnectionState;

/** Pip on Claude Code, which has mail, and asks before it sends mail or messages another bot. */
const PIP = {
  id: "pip",
  name: "Pip",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
  permissions: "full",
  tools: ["mcp__mail__send", "mcp__mail__read"],
  askFirst: ["mcp__mail__send", "mcp__clawtrate__message_bot"],
  askStatus: { mcp__mail__send: "bypassable", mcp__clawtrate__message_bot: "bypassable" },
  canAsk: { connected: true },
} as Bot;

const sent: BridgeCommand[] = [];
function serve(bot: Bot, change: Partial<ConnectionState> = {}) {
  const state = {
    ...initialState,
    connection: { ...connection, ...change },
    discovery: { ...initialState.discovery, botsRead: STAMP, tasksRead: STAMP },
    bots: [bot],
  } as ClawtrateState;
  runtime.mockReturnValue({
    client: { store: { get: () => state, subscribe: () => () => {} } },
    send: async (command: BridgeCommand) => {
      sent.push(command);
      return command.type === "listWorkspace" ? { entries: [] } : undefined;
    },
    redact: (text: string) => text,
    redactExcerpt: (text: string) => text,
    engine: true,
  });
  return state;
}

let view: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => view?.unmount());
  view = undefined;
  sent.length = 0;
});

async function draw(element: ReturnType<typeof createElement>) {
  await act(async () => {
    view = create(createElement(ThemeContext.Provider, { value: themeFor("dark") }, element));
  });
}

/** The bot's Rules page on `agent`, Claude Code unless given, as the profile opens it. */
async function rules(bot: Bot, change: Partial<ConnectionState> = {}, agent = "claude") {
  const state = serve(bot, change);
  await draw(
    createElement(ProfileRules, {
      bot,
      agent,
      decides: undefined,
      name: "Pip",
      shown: STAMP,
      offer: askOffer(bot, agent, state.connection.askFirst),
      state,
    }),
  );
}

const textOf = (node: ReactTestInstance): string =>
  node.children.map((child) => (typeof child === "string" ? child : textOf(child))).join("");
const found = (testID: string) =>
  view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === testID);
const press = (testID: string) =>
  act(async () => found(testID)[0]!.props.onPress({ nativeEvent: {} }));
const edits = () => sent.filter((command) => command.type !== "listWorkspace");
/** What adding the rule about `pattern` offers: "Can't use", "Ask first" or both. */
const kinds = (pattern: string) =>
  view!.root
    .findAll(
      (node) =>
        (node.type as unknown) === "Button" &&
        String(node.props.testID).startsWith(`profile-rule-add-${pattern}-`),
    )
    .map(textOf);
const CANT_USE = "Can't useIt's turned off for this bot.";
const ASK_FIRST = "Ask firstYou're asked before each use.";

describe("#5004: what a bot asks about first, on iPhone", () => {
  it("#5004: a card asked because its tool is on the bot's Ask first list says the bot asks before each use", async () => {
    const state = serve(PIP);
    const request: AgentRequest = {
      id: "r1",
      turnId: "u1",
      taskId: "t1",
      kind: "approval",
      prompt: "Send mail to the garden club",
      options: [
        { id: "accept", label: "Allow" },
        { id: "decline", label: "Decline" },
      ],
      status: "open",
      answer: null,
      createdAt: 1,
    };
    const card = (asked: boolean) =>
      createElement(ApprovalCard, {
        card: approvalCard(asked ? { ...request, ruleAsked: true } : request, "pip"),
        bot: PIP,
        taskKey: "t1",
        opened: STAMP,
        enabled: true,
        connection: state.connection,
      });
    await draw(card(true));
    expect(found("approval-rule").map(textOf)).toEqual(["Pip asks before each use of this."]);
    await draw(card(false));
    expect(found("approval-rule")).toEqual([]);
  });

  it("#5004: Rules lists what the bot asks about first, each with Remove, and a new rule offers Can't use or Ask first where the bot can ask", async () => {
    await rules(PIP);
    expect(found("profile-ask-first-mcp__mail__send").map(textOf)).toEqual([
      "Use mail to sendHolds once Pip has Only these files and asks before running programs.Bypassable",
    ]);
    expect(found("profile-ask-first-mcp__clawtrate__message_bot").map(textOf)).toEqual([
      "Message another botStarts a task with that bot.Holds once Pip has Only these files and asks before running programs.Bypassable",
    ]);
    const row = found("profile-ask-first-mcp__mail__send")[0]!.parent!;
    await act(async () => row.findByProps({ label: "Remove" }).props.onPress({ nativeEvent: {} }));
    expect(edits()).toEqual([
      {
        type: "setBotAskFirst",
        botId: "pip",
        add: [],
        remove: ["mcp__mail__send"],
        stamp: { gatewayId: "engine-1", target: 1 },
      },
    ]);

    // What can be asked about offers both.
    expect(kinds("mcp__mail")).toEqual([CANT_USE, ASK_FIRST]);
    expect(kinds("mcp__clawtrate__start_task")).toHaveLength(2);
    // Neither list offers what is on one already.
    expect(found("profile-rule-add-mcp__mail__send")).toEqual([]);
    expect(found("profile-rule-add-mcp__clawtrate__message_bot")).toEqual([]);

    sent.length = 0;
    await press("profile-rule-add-mcp__clawtrate__start_task-ask");
    expect(edits()).toEqual([
      expect.objectContaining({
        type: "setBotAskFirst",
        add: ["mcp__clawtrate__start_task"],
        remove: [],
      }),
    ]);
  });

  it("#5004: Rules says it has no rules only when nothing is turned off and nothing is asked about first", async () => {
    await rules(PIP);
    expect(found("profile-rules-none")).toEqual([]);
    await act(async () => view?.unmount());
    await rules({ ...PIP, askFirst: [] });
    expect(found("profile-rules-none").map(textOf)).toEqual([
      "No rules. Pip works as it always has.",
    ]);
  });

  it("#5004: turning a tool off takes it off the Ask first list in the same change; on an engine that can't ask first, Rules stays as it was", async () => {
    await rules(PIP);
    // All of mail takes in its send, which the bot asks about.
    await press("profile-rule-add-mcp__mail-deny");
    expect(edits()).toEqual([
      {
        type: "setBotRules",
        botId: "pip",
        rules: { deny: ["mcp__mail"] },
        unask: ["mcp__mail__send"],
        stamp: { gatewayId: "engine-1", target: 1 },
      },
    ]);

    sent.length = 0;
    const { askFirst: _list, canAsk: _can, ...before } = PIP;
    const { askFirst: _tools, ...older } = connection;
    await rules(before, older);
    expect(view!.root.findAll((node) => (node.type as unknown) === "Menu")).toEqual([]);
    expect(
      view!.root.findAll((node) => String(node.props.testID).startsWith("profile-ask-first-")),
    ).toEqual([]);
    expect(found("profile-rule-add-web").map((node) => node.type)).toEqual(["Button"]);
    await press("profile-rule-add-web");
    expect(edits()).toEqual([
      {
        type: "setBotRules",
        botId: "pip",
        rules: { deny: ["web"] },
        stamp: { gatewayId: "engine-1", target: 1 },
      },
    ]);
  });
});

describe("#5080: Ask first for running programs and the web, on iPhone", () => {
  it("#5080: running programs and the web offer Ask first where the bot can ask, and on Codex say why they can only be turned off", async () => {
    const bot = { ...PIP, askFirst: [] } as Bot;
    await rules(bot);
    expect(kinds("shell")).toEqual([CANT_USE, ASK_FIRST]);
    expect(kinds("web")).toEqual([CANT_USE, ASK_FIRST]);
    await press("profile-rule-add-shell-ask");
    expect(edits()).toEqual([
      expect.objectContaining({ type: "setBotAskFirst", add: ["shell"], remove: [] }),
    ]);

    await act(async () => view?.unmount());
    await rules({ ...bot, canAsk: { connected: false } } as Bot, {}, "codex");
    expect(kinds("shell")).toEqual([CANT_USE]);
    expect(textOf(found("profile-rule-add-shell")[0]!)).toContain(
      "Codex can't ask before running programs. With Ask before changes on, it asks before a command that changes something.",
    );
    expect(textOf(found("profile-rule-add-web")[0]!)).toContain(
      "Codex can't ask before using the web. You can turn it off instead.",
    );
  });

  it("#5080: a command allowed for good says it's asked about anyway while running programs is on Ask first", async () => {
    const allowed = [{ kind: "command", command: "git status" }];
    await rules({ ...PIP, askFirst: ["shell"], allowed } as Bot);
    expect(textOf(view!.root)).toContain(
      "While Run programs on this computer is on Ask first, Pip asks before the commands here too.",
    );
  });

  it("#9372: with Ask before changes off, Rules doesn't say that a bot with a rule to ask first never asks", async () => {
    const allowed = [{ kind: "tool", tool: "Read" }];
    await rules({ ...PIP, allowed } as Bot);
    expect(textOf(view!.root)).not.toContain("Pip never asks");
    expect(textOf(view!.root)).toContain(
      "Ask before changes is off for Pip. A rule can still make it ask.",
    );
  });

  it("#5080: while Pip may change any file, programs and the web on Ask first are bypassable, and Rules says what makes them hold and that only you answer", async () => {
    const allowed = [{ kind: "tool", tool: "WebSearch" }];
    const askStatus = { shell: "bypassable", web: "bypassable" };
    await rules({ ...PIP, askFirst: ["shell", "web"], askStatus, allowed } as Bot);
    expect(found("profile-ask-first-shell").map(textOf)).toEqual([
      "Run programs on this computerCommands and scripts.Holds once Pip has Only these files.Bypassable",
    ]);
    expect(found("profile-ask-first-web").map(textOf)).toEqual([
      "Browse the webSearches, pages and other online tools.Holds once Pip has Only these files.Bypassable",
    ]);
    const page = textOf(view!.root);
    expect(page).toContain(
      "Hooks you set up in Claude Code don't run for Pip while it asks first, so only you can answer. A connected tool that runs programs has a row of its own.",
    );
    expect(page).toContain(
      "While Browse the web is on Ask first, Pip asks before the web searches and pages here too. Remove that rule and they're allowed again.",
    );
  });

  it("#4320: Rules marks each Ask first row as the engine says it holds: Enforced, Bypassable, or Not known yet, also on an engine that doesn't say", async () => {
    const [mail, message] = PIP.askFirst!;
    const { askStatus: _said, ...older } = PIP;
    for (const [status, word, dot] of [
      ["enforced", "Enforced", "accent-line"],
      ["bypassable", "Bypassable", "warn"],
      ["unknown", "Not known yet", "text-faint"],
      [undefined, "Not known yet", "text-faint"],
    ] as const) {
      const askStatus = status && { askStatus: { [mail!]: status, [message!]: status } };
      await rules({ ...older, ...askStatus } as Bot);
      for (const pattern of [mail, message]) {
        const row = found(`profile-ask-first-${pattern}`)[0]!;
        expect(textOf(row).endsWith(word)).toBe(true);
        expect(textOf(row).includes("Holds once")).toBe(status === "bypassable");
        expect(row.findByProps({ systemName: "circle.fill" }).props.color).toBe(
          themeFor("dark").c[dot],
        );
      }
      await act(async () => view?.unmount());
    }
  });

  it("#4320: on Codex a row the bot can't run with says Not enforced and why, and one it can says it can be got around", async () => {
    const [mail, message] = PIP.askFirst!;
    const askStatus = { [mail!]: "not-enforced", [message!]: "bypassable" };
    await rules({ ...PIP, askStatus, canAsk: { connected: false } } as Bot, {}, "codex");
    expect(textOf(found(`profile-ask-first-${mail}`)[0]!)).toBe(
      "Use mail to sendCodex can't ask before this. Pip won't run until you remove it.Not enforced on Codex",
    );
    expect(textOf(found(`profile-ask-first-${message}`)[0]!)).toBe(
      "Message another botStarts a task with that bot.Codex can't limit which files Pip changes, so this can be got around.Bypassable",
    );
  });
});
