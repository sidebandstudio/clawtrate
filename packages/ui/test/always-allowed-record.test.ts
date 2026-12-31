// The chat's line where an approval was answered "Always allow": it records that answer, and never
// says what the bot may do now, which Rules shows. Drawn from a real engine with the scripted
// agent, whose actions only ask and reply: no command runs and no file changes.
import { join } from "node:path";
import {
  initialState,
  type AllowedAction,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import type { AgentRequest } from "../../engine/src/wire/frames.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { AllowedList } from "../src/bots/AllowedList.tsx";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { CardFor, CardScope } from "../src/cards/TranscriptCards.tsx";
import { act, bridgeFor, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

type ScriptStep = Parameters<typeof engine>[0][number][number];
type Action = NonNullable<Extract<ScriptStep, { type: "ask" }>["action"]>;
type Drawn = string | null | Drawn[] | { props: Record<string, unknown>; children: Drawn };

const OPTIONS = [
  { id: "accept", label: "Allow once" },
  { id: "decline", label: "Don't allow" },
];
const ask = (id: string, action: Action): ScriptStep[] => [
  { type: "ask", id, kind: "approval", prompt: id, options: OPTIONS, action },
];

const words = (node: Drawn): string => {
  if (node === null || typeof node === "string") return node ?? "";
  return Array.isArray(node) ? node.map(words).join("") : words(node.children);
};
/** What each "Always allow" left in the chat, its Rules button included. */
function linesOf(tree: Renderer): string[] {
  const found: string[] = [];
  const look = (node: Drawn): void => {
    if (node === null || typeof node === "string") return;
    if (Array.isArray(node)) return node.forEach(look);
    if (node.props.className === "request-always") found.push(words(node));
    else look(node.children);
  };
  look((tree as unknown as { toJSON(): Drawn }).toJSON());
  return found;
}

/** Every approval of the open task at `key`, as the conversation draws it. */
async function chatOf(me: Peer, key: string): Promise<Renderer> {
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  const Here = () => {
    const transcript = useClawtrateState().transcripts[key]!;
    return createElement(CardScope, {
      taskKey: key,
      transcript,
      children: transcript.approvals.map(({ id }) =>
        createElement(CardFor, { key: id, cardRef: { kind: "approval", id } }),
      ),
    });
  };
  let tree!: Renderer;
  await act(() => {
    tree = create(
      createElement(BridgeProvider, { bridge: bridgeFor(me), children: createElement(Here) }),
    );
  });
  return tree;
}

/** Sends the next message of the script, and waits for the approval it opens, or for its end. */
async function asks(me: Peer, key: string, approvals: number, status: "pending" | "allowed") {
  await act(async () => {
    await me.apply({ type: "sendMessage", key, text: "Go on.", mode: "auto", attachmentIds: [] });
    await until(me.client, (state) => {
      const { approvals: cards = [], runs = [] } = state.transcripts[key] ?? {};
      const done = status === "pending" || runs.at(-1)?.state === "completed";
      return cards.length === approvals && cards.at(-1)?.status === status && done;
    });
  });
  return me.client.state.transcripts[key]!.approvals.at(-1)!.id;
}

const allowAlways = (me: Peer, key: string, approvalId: string) =>
  act(async () => {
    await me.apply({
      type: "resolveApproval",
      key,
      approvalId,
      decision: "allow-always",
      expiresInDays: null,
    });
    await until(me.client, (state) => state.transcripts[key]?.runs.at(-1)?.state === "completed");
  });

const botOf = (me: Peer, id: string): Bot => me.client.state.bots.find((each) => each.id === id)!;

it("#5718: Ask again takes just the wide row and says Remove when asking is off", async () => {
  const bridge = {
    getState: () => initialState,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  const wide = { kind: "tool", tool: "Read" } as const;
  const allowed: AllowedAction[] = [wide, { kind: "read_folder", path: "/work/May" }];
  const removed: AllowedAction[] = [];
  for (const asking of [true, false]) {
    let tree!: Renderer;
    await act(() => {
      tree = create(
        createElement(BridgeProvider, {
          bridge,
          children: createElement(AllowedList, {
            bot: { allowed },
            label: "Rules",
            testId: "rules",
            className: "",
            off: false,
            asks: asking,
            onRemove: (action) => removed.push(action),
          }),
        }),
      );
    });
    const buttons = tree.root.findAll((node) => node.type === "button");
    expect(buttons.map((node) => node.props.children)).toEqual([
      asking ? "Ask again" : "Remove",
      "Remove",
    ]);
    if (asking) await act(() => (buttons[0]!.props.onClick as () => void)());
  }
  expect(removed).toEqual([wide]);
});

it.each([false, true])(
  "#5718: the disk explanation appears only for external reads (external %s)",
  async (external) => {
    const read: Action = { kind: "tool", tool: "Read", readScope: "once" };
    const { address } = await engine([
      ask("read", external ? { ...read, externalDisk: true } : read),
    ]);
    const me = await peer(address);
    const botId = await bot(me, "Otto");
    const line = "On an external disk, Otto asks each time.";
    const { key } = await me.apply({ type: "newTask", botId, label: null });
    const chat = await chatOf(me, key);
    await asks(me, key, 1, "pending");
    expect(words((chat as unknown as { toJSON(): Drawn }).toJSON()).includes(line)).toBe(external);
    const buttons = chat.root.findAll((node) => node.type === "button");
    expect(buttons.some((node) => node.props["data-decision"] === "allow-always")).toBe(false);
    if (external)
      expect(
        buttons.find((node) => node.props["data-decision"] === "allow-once")?.props.children,
      ).toBe("Allow once");
  },
);

it("#5718: a folder button names the grant, and its chat record survives taking it back", async () => {
  const readScope = { kind: "read_folder", path: "/work/May" } as const;
  const action: Action = {
    kind: "tool",
    tool: "Read",
    place: { name: "notes.txt", folder: readScope.path },
    readScope,
    readFolders: ["1:3", "1:2", "1:1"],
  };
  const read = (id: string): ScriptStep[] => [
    {
      type: "ask",
      id,
      kind: "approval",
      prompt: "Read: /work/May/notes.txt",
      action,
      options: [
        { id: "allow_once", label: "Allow once" },
        { id: "decline", label: "Decline" },
      ],
    },
  ];
  const { address } = await engine([read("first"), read("again"), read("after")]);
  const me = await peer(address);
  const botId = await bot(me, "Otto");
  const { key } = await me.apply({ type: "newTask", botId, label: null });
  const chat = await chatOf(me, key);
  await asks(me, key, 1, "pending");
  const [button] = chat.root.findAll(
    (node) => node.type === "button" && node.props["data-decision"] === "allow-always",
  );
  expect(button?.props.children).toBe("Always allow in “May”");
  await act(async () => {
    (button!.props.onClick as () => void)();
    await until(me.client, (state) => state.transcripts[key]?.runs.at(-1)?.state === "completed");
    await until(me.client, () => botOf(me, botId).allowed);
  });
  expect(botOf(me, botId).allowed).toEqual([readScope]);
  expect(botOf(me, botId).allowedAt).toHaveLength(1);
  await asks(me, key, 1, "allowed");
  await act(async () => {
    await me.apply({
      type: "removeAllowedAction",
      botId,
      action: readScope,
      stamp: stamp(me.client),
    });
    await until(me.client, () => !botOf(me, botId).allowed);
  });
  await asks(me, key, 2, "pending");
  expect(linesOf(chat)).toEqual([
    "Otto was allowed to read files in /work/May and its subfolders without asking. Rules",
  ]);
});

describe("#6487: the chat's line after Always allow", () => {
  it("#6487: says what was allowed then, and says the same once Rules took it back and the bot asks again", async () => {
    const home = join(tempDir("always-allowed-"), "home");
    const path = join(home, "bots", "poppy", "stock.txt");
    const file: Action = { kind: "file_change", paths: [path], exact: true };
    const count: Action = { kind: "command", command: "wc -l stock.txt", exact: true };
    const { address } = await engine(
      [
        ask("file", file),
        ask("command", count),
        ask("file again", file),
        ask("file asked", file),
        ask("command again", count),
      ],
      { home },
    );
    const me = await peer(address);
    const iris = await bot(me, "Iris");
    const poppy = await bot(me, "Poppy");
    const rules = { deny: ["web"] };
    await me.apply({ type: "setBotRules", botId: poppy, rules, stamp: stamp(me.client) });
    await until(me.client, () => botOf(me, poppy).rules);
    const before = { iris: botOf(me, iris), rules: botOf(me, poppy).rules };
    const { key } = await me.apply({ type: "newTask", botId: poppy, label: null });
    const chat = await chatOf(me, key);

    await allowAlways(me, key, await asks(me, key, 1, "pending"));
    await allowAlways(me, key, await asks(me, key, 2, "pending"));
    const RECORD = [
      "Poppy was allowed to change stock.txt without asking. Rules",
      "Poppy was allowed to run wc -l stock.txt without asking. Rules",
    ];
    expect(linesOf(chat)).toEqual(RECORD);
    const allowed: AllowedAction[] = [
      { kind: "file_change", path },
      { kind: "command", command: "wc -l stock.txt" },
    ];
    expect(botOf(me, poppy).allowed).toEqual(allowed);

    // The next use needs no card.
    await asks(me, key, 2, "allowed");

    // Rules is still one press away, on the bot that asked.
    const opened: string[] = [];
    const forget = setBotSettingsOpener((id) => opened.push(id));
    const [rulesButton] = chat.root.findAll(
      (node) => node.type === "button" && node.props.children === "Rules",
    );
    await act(() => (rulesButton!.props.onClick as () => void)());
    forget();
    expect(opened).toEqual([poppy]);

    // Taken back there: the same record, above a new request that waits.
    await act(async () => {
      await me.apply({
        type: "removeAllowedAction",
        botId: poppy,
        action: allowed[0]!,
        stamp: stamp(me.client),
      });
      await until(me.client, () => botOf(me, poppy).allowed?.length === 1);
    });
    expect(linesOf(chat)).toEqual(RECORD);
    const waiting = await asks(me, key, 3, "pending");
    expect(linesOf(chat)).toEqual(RECORD);

    // Read again from the engine, as a reload does.
    const again = await peer(address);
    expect(linesOf(await chatOf(again, key))).toEqual(RECORD);
    expect(again.client.state.transcripts[key]!.approvals.at(-1)!.status).toBe("pending");

    // Only that one action went: the other still needs no card, and nothing else changed.
    await act(async () => {
      await me.apply({
        type: "resolveApproval",
        key,
        approvalId: waiting,
        decision: "deny",
        expiresInDays: null,
      });
      await until(me.client, (state) => state.transcripts[key]?.runs.at(-1)?.state === "completed");
      await me.apply({ type: "sendMessage", key, text: "Go on.", mode: "auto", attachmentIds: [] });
      await until(me.client, (state) => {
        const runs = state.transcripts[key]?.runs ?? [];
        return runs.length === 5 && runs.at(-1)?.state === "completed";
      });
    });
    const { approvals } = me.client.state.transcripts[key]!;
    expect(approvals.map(({ status }) => status)).toEqual(["allowed", "allowed", "denied"]);
    expect(botOf(me, poppy)).toMatchObject({ allowed: [allowed[1]], rules: before.rules });
    expect(botOf(me, iris)).toEqual(before.iris);
    expect(me.client.state.tasksByBot[iris]?.some((task) => task.waitingFor) ?? false).toBe(false);
  });

  it("#6487: another bot asks for the same file itself, and keeps its own yes when the first bot's is removed", async () => {
    const home = join(tempDir("always-allowed-two-"), "home");
    const path = join(home, "bots", "poppy", "stock.txt");
    const file: Action = { kind: "file_change", paths: [path], exact: true };
    // One script for each bot's chat.
    const turns = [ask("file", file), ask("file again", file)];
    const first = await engine(turns, { home });
    const me = await peer(first.address);
    const poppy = await bot(me, "Poppy");
    const iris = await bot(me, "Iris");
    const { key: poppys } = await me.apply({ type: "newTask", botId: poppy, label: null });
    const { key: iriss } = await me.apply({ type: "newTask", botId: iris, label: null });
    const poppyChat = await chatOf(me, poppys);
    const irisChat = await chatOf(me, iriss);
    const POPPY = ["Poppy was allowed to change stock.txt without asking. Rules"];
    const IRIS = ["Iris was allowed to change stock.txt without asking. Rules"];
    const allowed: AllowedAction[] = [{ kind: "file_change", path }];

    // Poppy's yes answers nothing for Iris.
    await allowAlways(me, poppys, await asks(me, poppys, 1, "pending"));
    const irisAsks = await asks(me, iriss, 1, "pending");
    expect(linesOf(irisChat)).toEqual([]);
    expect(botOf(me, iris).allowed).toBeUndefined();
    await allowAlways(me, iriss, irisAsks);

    await act(async () => {
      await me.apply({
        type: "removeAllowedAction",
        botId: poppy,
        action: allowed[0]!,
        stamp: stamp(me.client),
      });
      await until(me.client, () => botOf(me, poppy).allowed === undefined);
    });
    expect(botOf(me, iris).allowed).toEqual(allowed);
    await asks(me, iriss, 1, "allowed");
    await asks(me, poppys, 2, "pending");
    expect(linesOf(poppyChat)).toEqual(POPPY);
    expect(linesOf(irisChat)).toEqual(IRIS);

    // The engine started again: both records, and only the yes that was left.
    await first.close();
    const restarted = await peer((await engine(turns, { home })).address);
    expect(linesOf(await chatOf(restarted, poppys))).toEqual(POPPY);
    expect(linesOf(await chatOf(restarted, iriss))).toEqual(IRIS);
    expect(botOf(restarted, poppy).allowed).toBeUndefined();
    expect(botOf(restarted, iris).allowed).toEqual(allowed);
  });

  /** The line of a request answered "Always allow", with the computer it was given on. */
  async function lineOf(action: Action, on?: string, more: Partial<ClawtrateState> = {}) {
    const state = { ...initialState, ...more } as ClawtrateState;
    const bridge = { getState: () => state, subscribe: () => () => {} } as unknown;
    const poppy = { id: "poppy", name: "Poppy" } as Bot;
    const connection = { ...state.connection, engine: true };
    const env = {
      ...{ taskKey: "t", bot: poppy, bots: [poppy], connection },
      ...{ connected: connection.status === "connected", runOf: () => undefined },
    } as unknown as CardEnv;
    const request = {
      ...{ id: "r", turnId: "u", taskId: "t", kind: "approval", prompt: "Asks", action },
      ...{ options: OPTIONS, status: "answered", createdAt: 1 },
      answer: { optionId: "accept", always: true, ...(on !== undefined && { on }) },
    } as unknown as AgentRequest;
    let tree!: Renderer;
    await act(() => {
      tree = create(
        createElement(BridgeProvider, {
          bridge: bridge as ClawtrateBridge,
          children: createElement(
            CardEnvContext.Provider,
            { value: env },
            createElement(ApprovalCardView, { card: approvalCard(request, "poppy"), domId: "c" }),
          ),
        }),
      );
    });
    return linesOf(tree);
  }

  it("#6487: names the other computer it was given on, and claims none it can't name", async () => {
    const file: Action = { kind: "file_change", paths: ["/bots/poppy/stock.txt"], exact: true };
    const studio = { id: "m1", name: "studio", connected: false, lastSeenAt: 1 };
    const laptop = { id: "m2", name: "laptop", connected: true, lastSeenAt: 1 };
    const workMachines = [laptop, studio];
    expect(await lineOf(file, "m1", { workMachines })).toEqual([
      "On studio, Poppy was allowed to change stock.txt without asking. Rules",
    ]);
    // Removed since, or not known to this app.
    expect(await lineOf(file, "gone", { workMachines })).toEqual([
      "On another computer, Poppy was allowed to change stock.txt without asking. Rules",
    ]);
  });

  it("#6487: reads the same while the app isn't connected", async () => {
    const search: Action = { kind: "tool", tool: "WebSearch", exact: true };
    for (const status of ["connected", "reconnecting"] as const)
      expect(
        await lineOf(search, undefined, { connection: { ...initialState.connection, status } }),
      ).toEqual(["Poppy was allowed to search the web without asking. Rules"]);
  });
});
