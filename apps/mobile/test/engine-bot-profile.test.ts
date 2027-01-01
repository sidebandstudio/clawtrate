// A bot's profile on iPhone on the engine, rendered over the phone's own engine client
// (`engineClient` in src/engine.ts, as the app makes it) on a real engine in this process whose
// agent lists its models and reports its skills: the Usage row, what the bot is for under its
// heading, the model by its name with no Effort it doesn't report, the bot's own skill with its
// text, and the agent's with one line. The profile over a gateway is in bot-profile.test.ts.

import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AttachmentStore,
  createStore,
  QUIET_HOURS_DEFAULT,
  type Bot,
  type BridgeCommand,
  gatewayStamp,
  type MemoryEntry,
  type MemoryItems,
  type Task,
} from "@clawtrate/core";
import { act, createElement, Fragment, useState, useSyncExternalStore } from "react";
import type { ReactTestInstance, ReactTestRenderer } from "react-test-renderer";
import { mount, waitForScreen as waitFor } from "./fixtures/render.ts";
import { createDrafts } from "../src/drafts.ts";
import { memoryStorage, sleep } from "./fixtures/waits.ts";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import {
  ScriptedAgent,
  type AgentLook,
  type Clock,
  type PermissionMode,
} from "../../../packages/agents/src/index.ts";
import {
  engine,
  peer,
  SECRET,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { DeleteBotSheet } from "../src/components/DeleteBotSheet.tsx";
import { engineClient } from "../src/engine.ts";
import type { Permission } from "../src/host/push.ts";
import type { PushChoices } from "../src/push.ts";
import { createProfileReader } from "../src/profile-read.ts";
import { BotProfile } from "../src/screens/BotProfile.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";

vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
const alert = vi.hoisted(() =>
  vi.fn<
    (title: string, message: string, choices: { text: string; onPress?: () => void }[]) => void
  >(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  Alert: { alert },
  ActionSheetIOS: { showActionSheetWithOptions: vi.fn(), dismissActionSheet: vi.fn() },
  AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) },
  View: "View",
  Text: "Text",
  Switch: "Switch",
  TextInput: "TextInput",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  RefreshControl: "RefreshControl",
  Modal: "Modal",
  useWindowDimensions: () => ({ fontScale: 1, width: 390, height: 844 }),
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
    sendAccessibilityEvent: vi.fn(),
    announceForAccessibility: vi.fn(),
    announceForAccessibilityWithOptions: vi.fn(),
  },
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-svg", () => ({ default: "Svg", SvgAst: "SvgAst", parse: () => null }));
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
  useSafeAreaInsets: () => ({ top: 0, bottom: 34, left: 0, right: 0 }),
}));
vi.mock("../src/components/Top.tsx", () => ({ BackButton: "BackButton" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/icons.tsx", () => ({ ChevronIcon: "ChevronIcon", EyeIcon: "EyeIcon" }));
vi.mock("../src/screens/Usage.tsx", () => ({ Usage: "Usage" }));
const runtime = vi.hoisted(() => vi.fn());
vi.mock("../src/runtime.ts", () => ({ useRuntime: runtime }));

const JOB = "Looks after the garden.";
/** The agent's models: the bot's runs with no effort to choose. */
const MODELS = [
  {
    id: "garden-large",
    name: "Garden Large",
    isDefault: true,
    efforts: ["low", "high"],
    fast: true,
  },
  { id: "garden-small", name: "Garden Small", isDefault: false, efforts: [], fast: false },
];
/** What the agent says it offers once a session starts: two skills. */
const SKILLS = [
  { name: "prune", kind: "skill", description: "Cuts back what has overgrown." },
  { name: "seed", kind: "skill", description: "Sows the next row." },
] as const;

/**
 * A bot named Pip on garden-small, made through the phone's own engine client on an engine whose
 * agent lists `MODELS`; `prune` is a skill of the bot's own folder. Once `skills` is set, a task's
 * turn has run and the agent has said what it offers. With `decides`, its agent decides by itself
 * when it asks. With `asksNotYet`, the bot was there before its agent stopped offering to ask, as one
 * moved to Windows with its settings. With `claude`, it is on Claude Code, and `seed` is a skill of
 * its folder's `.claude` that it works without while it asks first.
 */
async function pip(
  options: {
    skills?: boolean;
    turns?: Parameters<typeof engine>[0];
    decides?: true;
    asksNotYet?: true;
    claude?: true;
    /** The Claude Code agent's, for a turn that pauses. */
    clock?: Clock;
  } = {},
) {
  let modes: readonly PermissionMode[] = ["ask", "full-access"];
  const turns = options.turns ?? [
    [
      { type: "commands", commands: [...SKILLS] },
      { type: "say", pieces: ["Done."] },
    ],
  ];
  const look = async (): Promise<AgentLook> => ({ found: true, signedIn: true, models: MODELS });
  const started = await engine(turns, {
    look,
    ...(options.claude && {
      agents: new Map([
        [
          "claude",
          Object.assign(
            new ScriptedAgent({ turns, ...(options.clock && { clock: options.clock }) }),
            { look },
          ),
        ],
      ]),
    }),
    ...(options.decides && { agent: { capabilities: { ownPermissions: true } } }),
    ...(options.asksNotYet && {
      agent: {
        capabilities: {
          get permissionModes() {
            return modes;
          },
        },
      },
    }),
  });
  // Every frame the phone's client sends the engine, as `peer` records them.
  const frames: Array<{ t: string; kind: string; payload: unknown }> = [];
  const sockets: WebSocket[] = [];
  const phone = engineClient(
    (url) => {
      const socket = new WebSocket(url);
      sockets.push(socket);
      const send = socket.send.bind(socket);
      socket.send = ((data: string) => {
        frames.push(JSON.parse(data) as (typeof frames)[number]);
        send(data);
      }) as typeof socket.send;
      return socket as never;
    },
    started.address,
    { credential: SECRET },
    new AttachmentStore({ newId: randomUUID }),
  );
  const { client, session } = phone;
  onTestFinished(() => client.stop());
  await client.connect({ url: started.address });
  const engineOf = phone.engine;
  await until(engineOf, (state) => state.connection.status === "connected");
  await until(engineOf, (state) =>
    state.accounts.models.some((each) => each.id === "garden-small"),
  );
  const stamp = {
    gatewayId: client.state.connection.gatewayId,
    target: client.state.connection.target,
  };
  const { botId } = await session.apply({
    type: "createBot",
    name: "Pip",
    avatar: null,
    account: null,
    provider: options.claude ? "claude" : "codex",
    model: "garden-small",
    effort: null,
    job: JOB,
    stamp,
  });
  await until(engineOf, (state) => state.bots.find((each) => each.id === botId));
  const folder = join(started.home, "bots", botId, "skills", "prune");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "SKILL.md"), "Cut back to the second bud.\n");
  if (options.claude)
    for (const [path, text] of [
      [".claude/settings.json", '{"env":{}}'],
      [".claude/skills/seed/SKILL.md", "Sow the next row."],
      [".claude/skills/seed/bin/sow", ""],
    ] as const) {
      const file = join(started.home, "bots", botId, path);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, text);
    }
  if (options.skills) {
    const { key } = await session.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(engineOf, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
  }
  if (options.asksNotYet) {
    modes = ["full-access"];
    await session.apply({ type: "refreshAccounts", fresh: true });
    await until(engineOf, (state) => state.accounts.accounts.some((each) => each.asksNotYet));
  }
  const sent: BridgeCommand[] = [];
  const storage = memoryStorage();
  const drafts = createDrafts(storage, client.store);
  runtime.mockReturnValue({
    client,
    drafts,
    send: (command: BridgeCommand) => {
      sent.push(command);
      return session.apply(command);
    },
    redact: String,
    redactExcerpt: String,
    engine: true,
  });
  /** The engine reads the phone asked for, of `kind`. */
  const reads = (kind: string) =>
    frames.filter((frame) => frame.t === "read" && frame.kind === kind).map((f) => f.payload);
  return {
    ...{ client, session, engine: engineOf, botId, stamp, sent, reads, drafts, storage },
    drop: () => sockets.at(-1)!.close(),
    ...{ address: started.address, home: started.home, clock: started.clock },
  };
}

/**
 * The bot's profile, drawn with the engine's state as it is at each update, and its Delete bot…
 * sheet held beside it, as `App.tsx` holds it.
 */
async function profile(chosen: Awaited<ReturnType<typeof pip>>) {
  const { client, botId, stamp } = chosen;
  const reader = createProfileReader();
  function Live() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    const [deleting, setDeleting] = useState<{ bot: Bot; name: string } | null>(null);
    const bot = state.bots.find((each) => each.id === botId);
    return createElement(
      Fragment,
      null,
      // The app leaves a profile whose bot the engine no longer lists (`navigation.ts`).
      bot &&
        createElement(BotProfile, {
          bot,
          state,
          stamp,
          left: 0,
          reader,
          visible: true,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
          onDelete: (name: string) => setDeleting({ bot, name }),
        }),
      deleting &&
        createElement(DeleteBotSheet, {
          bot: deleting.bot,
          name: deleting.name,
          state,
          onClose: () => setDeleting(null),
        }),
    );
  }
  return mount(
    createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Live)),
  );
}

function pressButton(view: ReactTestRenderer, testID: string) {
  const button = view.root.find(
    (node) =>
      typeof node.type === "string" &&
      ["Pressable", "Button"].includes(node.type) &&
      node.props.testID === testID,
  );
  return act(async () => button.props.onPress({ nativeEvent: {} }));
}

const backFromSkill = (view: ReactTestRenderer) =>
  act(async () =>
    view.root.findByProps({ label: "Back to profile" }).props.onPress({ nativeEvent: {} }),
  );

/** Presses Discard in the question last asked. */
const discard = () =>
  act(async () => alert.mock.lastCall![2].find((each) => each.text === "Discard")!.onPress!());

const ids = (view: ReactTestRenderer) =>
  view.root
    .findAll((node) => typeof node.type === "string" && typeof node.props.testID === "string")
    .map((node) => node.props.testID as string);
const tree = (view: ReactTestRenderer) =>
  JSON.stringify(view.toJSON(), (key, value: unknown) =>
    // A system menu's label is an element of its own, which holds its renderer.
    key === "refreshControl" || (key === "label" && typeof value === "object") ? undefined : value,
  );

describe("a bot's profile on the engine", () => {
  it("#4479: the open profile follows the bot's job and instructions and Undo without losing a draft", async () => {
    const changed = "Tends the orchard.";
    const text = "Water before sunrise.";
    const chosen = await pip({
      turns: [
        [{ type: "tool", id: "job", tool: "set_job", input: { job: changed } }],
        [
          { type: "tool", id: "again", tool: "set_job", input: { job: changed } },
          { type: "tool", id: "instructions", tool: "set_instructions", input: { text } },
        ],
      ],
    });
    const { botId, session, stamp, engine } = chosen;
    const view = await profile(chosen);
    const row = (id: string) =>
      view.root.findAll((node) => typeof node.type === "string" && node.props.testID === id)[0];
    const job = () => row("bot-job-value")?.props.children;
    await waitFor(() => job() === JOB);
    const { key } = await act(() =>
      session.apply({ type: "createTask", botId, text: "Look after the orchard", label: null }),
    );
    await act(() => session.apply({ type: "openSession", key }));
    const change = (setting: string) =>
      until(engine, (state) => {
        for (const { engineLine: line } of state.transcripts[key]?.items ?? [])
          if (line?.kind === "bot-setting-changed" && line.setting === setting)
            return line.changeId;
        return undefined;
      });
    const jobChange = await act(() => change("job"));
    await waitFor(() => job() === changed);
    await act(() => session.apply({ type: "undoBotSetting", botId, changeId: jobChange, stamp }));
    await waitFor(() => job() === JOB);
    await pressButton(view, "bot-job-change");
    const draft = "Tends the garden and the orchard.";
    await act(async () => row("bot-job-field")!.props.onChangeText(draft));
    await act(() =>
      session.apply({
        type: "sendMessage",
        key,
        text: "Water early",
        mode: "auto",
        attachmentIds: [],
      }),
    );
    const instructions = await act(() => change("instructions"));
    await waitFor(
      () => ids(view).includes("profile-AGENTS.md") && row("bot-job-field")?.props.value === draft,
    );
    await act(async () =>
      row("bot-job")!.findByProps({ label: "Cancel" }).props.onPress({ nativeEvent: {} }),
    );
    await discard();
    await waitFor(() => job() === changed);
    await pressButton(view, "profile-AGENTS.md");
    await waitFor(() => tree(view).includes(text));
    await act(() =>
      session.apply({ type: "undoBotSetting", botId, changeId: instructions, stamp }),
    );
    await waitFor(() => row("profile-document")?.props.children === "This file is empty.");
  });

  it("#4575: a refused Save keeps the job draft and checks the new job again before replacing it", async () => {
    const chosen = await pip();
    const { botId, session, stamp } = chosen;
    const view = await profile(chosen);
    const field = () => view.root.findByProps({ testID: "bot-job-field" });
    await waitFor(() => ids(view).includes("bot-job-change"));
    await pressButton(view, "bot-job-change");
    const draft = "Tends the garden and orchard.";
    await act(async () => field().props.onChangeText(draft));
    for (const job of ["Tends the orchard.", "Tends the greenhouse."]) {
      await act(() => session.apply({ type: "setBotJob", botId, stamp, job }));
      await pressButton(view, "bot-job-save");
      await waitFor(() => tree(view).includes(job));
      expect(tree(view)).toContain("The saved job changed.");
      expect(field().props.value).toBe(draft);
      expect((await session.apply({ type: "readBotJob", botId })).job).toBe(job);
    }
    await pressButton(view, "bot-job-save");
    await waitFor(() => ids(view).includes("bot-job-change"));
    expect((await session.apply({ type: "readBotJob", botId })).job).toBe(draft);
  });

  it("#5920: a job draft stays on the profile to copy when a longer personality was saved meanwhile", async () => {
    const chosen = await pip();
    const { botId, session, stamp } = chosen;
    const view = await profile(chosen);
    const kept = () =>
      view.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "bot-job-draft",
      )[0];
    await waitFor(() => ids(view).includes("bot-job-change"));
    await pressButton(view, "bot-job-change");
    const draft = "Tends the garden and orchard.";
    await act(async () =>
      view.root.findByProps({ testID: "bot-job-field" }).props.onChangeText(draft),
    );
    const [, soul] = await session.apply({ type: "readBotInstructions", botId, stamp });
    await act(() =>
      session.apply({
        type: "writeBotInstruction",
        botId,
        stamp,
        name: "SOUL.md",
        content: "# Gardener\n\nWater before sunrise.\n",
        expectedHash: soul!.hash,
      }),
    );
    await pressButton(view, "bot-job-save");
    await waitFor(() => ids(view).includes("bot-job-personality"));
    expect(kept()?.props).toMatchObject({ selectable: true, children: draft });
    expect(tree(view)).toContain(
      "The Personality was changed somewhere else, so your draft wasn't saved. You can copy it here.",
    );
  });

  it("#8717: the job field stays where it is while the phone reconnects, and saves what was typed meanwhile", async () => {
    const chosen = await pip();
    const { botId, session, engine } = chosen;
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("bot-job-change"));
    await pressButton(view, "bot-job-change");
    const field = () => view.root.findByProps({ testID: "bot-job-field" });
    const save = () => view.root.findByProps({ testID: "bot-job-save" }).props.disabled as boolean;
    await act(async () => field().props.onChangeText("Tends the orchard"));
    const before = field();
    const { hello } = engine.state.connection;
    await act(async () => chosen.drop());
    await waitFor(() => engine.state.connection.status !== "connected");
    expect(field()).toBe(before);
    expect(save()).toBe(true);
    const typed = "Tends the orchard and the pond.";
    await act(async () => field().props.onChangeText(typed));
    await waitFor(() => engine.state.connection.hello > hello && !save());
    expect(field()).toBe(before);
    expect(field().props.value).toBe(typed);
    await pressButton(view, "bot-job-save");
    await waitFor(() => ids(view).includes("bot-job-value"));
    expect((await session.apply({ type: "readBotJob", botId })).job).toBe(typed);
  });

  it("#1699: once the phone may no longer change bots, a job's Save sends nothing and Change goes", async () => {
    const chosen = await pip();
    const { botId, session, sent } = chosen;
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("bot-job-change"));
    await pressButton(view, "bot-job-change");
    await act(async () =>
      view.root.findByProps({ testID: "bot-job-field" }).props.onChangeText("Tends the orchard."),
    );
    const save = view.root.find(
      (node) =>
        typeof node.type === "string" &&
        ["Pressable", "Button"].includes(node.type) &&
        node.props.testID === "bot-job-save",
    ).props.onPress;
    // The press lands after access goes and before the profile draws again.
    await act(async () => {
      chosen.engine.store.update((state) => ({
        ...state,
        connection: { ...state.connection, canManage: false },
      }));
      save({ nativeEvent: {} });
    });
    expect(sent.map((command) => command.type)).not.toContain("setBotJob");
    expect(ids(view)).not.toContain("bot-job-field");
    expect(ids(view)).not.toContain("bot-job-change");
    expect((await session.apply({ type: "readBotJob", botId })).job).toBe(JOB);
  });

  it("#1522: pull to refresh on a bot's profile reads its job again", async () => {
    const chosen = await pip();
    const { botId, session, stamp } = chosen;
    const view = await profile(chosen);
    const job = () =>
      view.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "bot-job-value",
      )[0]?.props.children;
    await waitFor(() => job() === JOB);
    // Changed behind the page, which follows only a change the bot makes from its chat.
    const changed = "Tends the orchard.";
    await act(() => session.apply({ type: "setBotJob", botId, stamp, job: changed }));
    const refreshable = () =>
      modifierOf(
        view.root.find(
          (node) => node.type === ("Form" as never) && !!modifierOf(node.props, "refreshable"),
        ).props,
        "refreshable",
      ) as () => Promise<void>;
    // A pull does nothing while the page's first reads are still out.
    for (let left = 40; job() !== changed; left -= 1) {
      if (left === 0) throw new Error("A pull to refresh didn't read the job again.");
      await act(async () => refreshable()());
      await act(() => sleep(25));
    }
  });

  it("#8274: returning from Personality brings back the unfinished job", async () => {
    const view = await profile(await pip());
    await waitFor(
      () => ids(view).includes("bot-job-change") && ids(view).includes("profile-SOUL.md"),
    );
    await pressButton(view, "bot-job-change");
    const field = () => view.root.findByProps({ testID: "bot-job-field" });
    const draft = "Tends the orchard.";
    await act(async () => field().props.onChangeText(draft));
    await pressButton(view, "profile-SOUL.md");
    await waitFor(() => ids(view).includes("profile-document"));
    const back = view.root.findAll((node) => (node.type as unknown) === "BackButton").at(-1)!;
    await act(async () => back.props.onPress({ nativeEvent: {} }));
    expect(field().props.value).toBe(draft);
  });

  it("#1522: saving a bot's job on its profile reads its personality again", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await waitFor(
      () => ids(view).includes("bot-job-change") && ids(view).includes("profile-SOUL.md"),
    );
    await pressButton(view, "bot-job-change");
    const saved = "Tends the orchard.";
    await act(async () =>
      view.root.findByProps({ testID: "bot-job-field" }).props.onChangeText(saved),
    );
    await pressButton(view, "bot-job-save");
    await waitFor(
      () => ids(view).includes("bot-job-change") && ids(view).includes("profile-SOUL.md"),
    );
    await pressButton(view, "profile-SOUL.md");
    await waitFor(() => ids(view).includes("profile-document"));
    expect(
      view.root.findByProps({ testID: "profile-document" }).findByType("Markdown" as never).props
        .text,
    ).toBe(`${saved}\n`);
  });

  it("F-005: Ask before changes starts on and saves both choices to the bot", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    const toggle = () => view.root.findByProps({ testID: "bot-ask-first" });
    expect(toggle().props.isOn).toBe(true);
    for (const on of [false, true]) {
      await act(async () => toggle().props.onIsOnChange(on));
      await waitFor(() => chosen.client.state.bots[0]?.permissions === (on ? "ask" : "full"));
      expect(toggle().props.isOn).toBe(on);
    }
    act(() => {
      chosen.engine.store.update((state) => ({
        ...state,
        connection: { ...state.connection, canManage: false },
      }));
    });
    expect(modifierOf(toggle().props, "disabled")).toBe(true);
  });

  it("#7065: Ask before changes says that a bot on OpenCode asks before every command", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    act(() => {
      chosen.engine.store.update((state) => ({
        ...state,
        accounts: {
          ...state.accounts,
          bindings: state.accounts.bindings.map((each) => ({ ...each, provider: "opencode" })),
        },
      }));
    });
    expect(tree(view)).toContain("Pip asks before it changes anything or runs a command. A change");
  });

  it("#6942: Ask before changes says what the bot does on, off, and off with a rule to ask", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    const says = (words: string) =>
      view.root.findAll((node) => node.children.some((child) => child === words)).length > 0;
    const on =
      "Pip asks before it changes anything or runs a command that changes something, unless that was already allowed. A change here applies from the next run.";
    const off = "Pip can change or delete files and run commands without checking with you.";
    const next = " A change here applies from the next run.";
    expect(says(on)).toBe(true);
    await act(async () =>
      view.root.findByProps({ testID: "bot-ask-first" }).props.onIsOnChange(false),
    );
    await waitFor(() => chosen.client.state.bots[0]?.permissions === "full");
    await waitFor(() => says(off + next));
    expect(says(on)).toBe(false);
    act(() => {
      chosen.engine.store.update((state) => ({
        ...state,
        bots: state.bots.map((bot) => ({ ...bot, askFirst: ["shell"] })),
      }));
    });
    expect(says(`${off} A rule can still make it ask.${next}`)).toBe(true);
  });

  it("#8892: on iPhone, Ask before changes says it counts from the next run, and how to end one that goes on or waits", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    const line = () =>
      view.root.findAll((node) =>
        node.children.some((child) => String(child).startsWith("Pip asks before it changes")),
      )[0]!.children[0];
    const next = "A change here applies from the next run.";
    const stop = "To end a run, open its chat and press Stop.";
    expect(line()).toMatch(new RegExp(`${next}$`));
    const task = { botId: "pip", key: "t-1", isMain: false, title: "Plan" } as Task;
    for (const [at, ends] of [
      [{ status: "running" }, true],
      [{ status: "waiting", asking: { live: true } }, true],
      [{ status: "waiting" }, false],
    ] as [Partial<Task>, boolean][]) {
      act(() => {
        chosen.engine.store.update((state) => ({
          ...state,
          tasksByBot: { ...state.tasksByBot, [state.bots[0]!.id]: [{ ...task, ...at }] },
        }));
      });
      expect(String(line()).endsWith(`${next} ${stop}`)).toBe(ends);
    }
  });

  it("where the bot's agent can't ask yet, Ask before changes says why and can be turned off, and not on again", async () => {
    const chosen = await pip({ asksNotYet: true });
    const view = await profile(chosen);
    const toggle = () => view.root.findByProps({ testID: "bot-ask-first" });
    const says = (words: string) =>
      view.root.findAll((node) => node.children.some((child) => child === words)).length > 0;
    const fact = "Asking before changes doesn't work with Codex on Windows yet.";
    expect(toggle().props.isOn).toBe(true);
    expect(modifierOf(toggle().props, "disabled")).toBe(false);
    expect(says(`${fact} Choose another agent, or give Pip full access.`)).toBe(true);
    await act(async () => toggle().props.onIsOnChange(false));
    await waitFor(() => chosen.client.state.bots[0]?.permissions === "full");
    await waitFor(() => says(fact));
    expect(modifierOf(toggle().props, "disabled")).toBe(true);
  });

  it("#5616: on an agent that decides by itself when it asks, Ask before changes is a row that says so, with no switch", async () => {
    const chosen = await pip({ decides: true });
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("bot-decides-itself"));
    expect(ids(view)).not.toContain("bot-ask-first");
    const row = view.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "bot-decides-itself",
    );
    expect(modifierOf(row.props, "accessibilityLabel")).toBe("Codex decides this itself.");
    // Its name above it, in the row the switch had.
    let stack = row.parent!;
    while (stack.type !== ("VStack" as never)) stack = stack.parent!;
    expect(stack.findAll((node) => node.children.includes("Ask before changes"))).not.toEqual([]);
  });

  it("#8198 #9337: a changed job is still there after a visit to Memory, and only Discard after Cancel ends it", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await waitFor(
      () => ids(view).includes("bot-job-change") && ids(view).includes("profile-memories"),
    );
    await pressButton(view, "bot-job-change");
    const field = () => view.root.findByProps({ testID: "bot-job-field" });
    const draft = "Save the seeds.";
    alert.mockClear();
    await act(async () => field().props.onChangeText(draft));
    await pressButton(view, "profile-memories");
    await waitFor(() => ids(view).includes("memory-list"));
    const backs = view.root.findAll((node) => (node.type as unknown) === "BackButton");
    await act(async () => backs.at(-1)!.props.onPress({ nativeEvent: {} }));
    await waitFor(() => ids(view).includes("bot-job-field"));
    expect(field().props.value).toBe(draft);
    expect(alert).not.toHaveBeenCalled();
    const cancel = () =>
      act(async () =>
        view.root
          .findByProps({ testID: "bot-job" })
          .findByProps({ label: "Cancel" })
          .props.onPress({ nativeEvent: {} }),
      );
    await cancel();
    expect(alert.mock.lastCall![0]).toBe("Discard changes?");
    expect(field().props.value).toBe(draft);
    await cancel();
    await discard();
    expect(ids(view)).not.toContain("bot-job-field");
    await act(async () => view.unmount());
    expect(ids(await profile(chosen))).not.toContain("bot-job-field");
  });

  describe("words typed on a page", () => {
    const words = "Tends the orchard, and writes each Friday about frost.";
    /** iOS closes the app, and it is opened again on what it had stored. */
    const relaunch = async (chosen: Awaited<ReturnType<typeof pip>>) => {
      await chosen.drafts.saveBeforePairing();
      const { client, session, engine } = engineClient(
        (url) => new WebSocket(url) as never,
        chosen.address,
        { credential: SECRET },
        new AttachmentStore({ newId: randomUUID }),
      );
      onTestFinished(() => client.stop());
      const drafts = createDrafts(chosen.storage, client.store);
      await drafts.ready;
      await client.connect({ url: chosen.address });
      await until(engine, (state) => state.bots.find((bot) => bot.id === chosen.botId));
      runtime.mockReturnValue({
        ...{ client, drafts, redact: String, redactExcerpt: String, engine: true },
        send: (command: BridgeCommand) => session.apply(command),
      });
      const { gatewayId, target } = client.state.connection;
      return { ...chosen, client, session, drafts, stamp: { gatewayId, target } };
    };
    const field = (view: ReactTestRenderer, id: string) =>
      view.root.find((node) => typeof node.type === "string" && node.props.testID === id);

    it("#9337: the bot's job is still in its field after the profile closes and after iOS closes the app, until it is saved", async () => {
      const chosen = await pip();
      const view = await profile(chosen);
      await waitFor(() => ids(view).includes("bot-job-change"));
      await pressButton(view, "bot-job-change");
      await act(async () => field(view, "bot-job-field").props.onChangeText(words));
      await act(async () => view.unmount());
      const again = await profile(chosen);
      await waitFor(() => ids(again).includes("bot-job-field"));
      expect(field(again, "bot-job-field").props.value).toBe(words);
      await act(async () => again.unmount());

      const opened = await relaunch(chosen);
      const after = await profile(opened);
      await waitFor(
        () =>
          ids(after).includes("bot-job-field") &&
          field(after, "bot-job-save").props.disabled !== true,
      );
      expect(field(after, "bot-job-field").props.value).toBe(words);
      await pressButton(after, "bot-job-save");
      await waitFor(() => !ids(after).includes("bot-job-field"));
      await act(async () => after.unmount());
      const last = await profile(await relaunch(opened));
      await waitFor(() => ids(last).includes("bot-job-value"));
      expect(field(last, "bot-job-value").props.children).toBe(words);
      expect(ids(last)).not.toContain("bot-job-field");
    });

    it("#9338: a new skill is still there after iOS closes the app, until it is discarded", async () => {
      const chosen = await pip();
      const view = await profile(chosen);
      await waitFor(() => ids(view).includes("skill-add"));
      await pressButton(view, "skill-add");
      for (const [name, text] of Object.entries({ name: "frost", text: words }))
        await act(async () => field(view, `skill-${name}`).props.onChangeText(text));
      await act(async () => view.unmount());

      const opened = await relaunch(chosen);
      const after = await profile(opened);
      await waitFor(() => ids(after).includes("skill-add"));
      expect(field(after, "skill-add").props.label).toBe("Resume new skill");
      await pressButton(after, "skill-add");
      expect(field(after, "skill-name").props.value).toBe("frost");
      expect(field(after, "skill-text").props.value).toBe(words);
      await backFromSkill(after);
      await discard();
      await act(async () => after.unmount());
      const last = await profile(await relaunch(opened));
      await waitFor(() => ids(last).includes("skill-add"));
      expect(field(last, "skill-add").props.label).not.toBe("Resume new skill");
    });

    it("#9338: text for the bot's Knowledge is still there after iOS closes the app", async () => {
      const chosen = await pip();
      const open = async (view: ReactTestRenderer) => {
        for (const id of ["profile-knowledge", "knowledge-give"]) {
          await waitFor(() => ids(view).includes(id));
          await pressButton(view, id);
        }
        await waitFor(() => ids(view).includes("knowledge-text"));
      };
      const view = await profile(chosen);
      await open(view);
      await act(async () => field(view, "knowledge-text").props.onChangeText(words));
      await act(async () => view.unmount());
      const after = await profile(await relaunch(chosen));
      await open(after);
      expect(field(after, "knowledge-text").props.value).toBe(words);
    });
  });

  it("#4412: Uses your profile is the system's switch, not a hosted one, and saves both choices to the bot after a visit to its memory", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    const usesProfile = () => chosen.client.state.bots[0]?.usesProfile !== false;
    await waitFor(() => ids(view).includes("bot-uses-profile"));
    const toggle = () => view.root.findByProps({ testID: "bot-uses-profile" });
    // A React Native switch in a form row stopped taking presses once the form redrew around it.
    expect(toggle().type).toBe("Toggle");
    expect(modifierOf(toggle().props, "accessibilityLabel")).toBe("Uses your profile");
    expect(toggle().props.isOn).toBe(true);
    // As the Simulator check goes: its memory page opens and closes before the switch is pressed.
    await pressButton(view, "profile-memories");
    await waitFor(() => ids(view).includes("memory-list"));
    const backs = view.root.findAll((node) => (node.type as unknown) === "BackButton");
    await act(async () => backs.at(-1)!.props.onPress({ nativeEvent: {} }));
    await waitFor(() => !ids(view).includes("memory-list"));
    for (const on of [false, true]) {
      await act(async () => toggle().props.onIsOnChange(on));
      await waitFor(() => usesProfile() === on);
      expect(toggle().props.isOn).toBe(on);
    }
    expect(chosen.sent.filter((command) => command.type === "setBotUsesProfile")).toEqual([
      expect.objectContaining({ botId: chosen.botId, on: false }),
      expect.objectContaining({ botId: chosen.botId, on: true }),
    ]);
  });

  it("#1649: a note in the bot's Memory opens to read under its own name with nothing to change, and Back goes back to Memory", async () => {
    const chosen = await pip();
    const memory = join(chosen.home, "bots", chosen.botId, "memory", "watering");
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, "schedule.md"), "Water the beans on Fridays.\n");
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-memories"));
    await pressButton(view, "profile-memories");
    await waitFor(() => ids(view).includes("memory-note-memory/watering/schedule.md"));
    const sent = chosen.sent.length;
    await pressButton(view, "memory-note-memory/watering/schedule.md");
    await waitFor(() => tree(view).includes("Water the beans on Fridays."));
    expect(
      view.root.findByProps({ testID: "profile-document" }).findByType("Markdown" as never).props
        .text,
    ).toBe("Water the beans on Fridays.\n");
    // Titled by the last part of its name, as on the Mac, for VoiceOver too: not by its path.
    const headers = view.root.findAll(
      (node) => (node.type as unknown) === "View" && node.props.accessibilityRole === "header",
    );
    // The profile's own header stays under the page.
    const title = headers.at(-1)!;
    expect(title.props.accessibilityLabel).toBe("schedule");
    expect(title.findByType("Text" as never).props.children).toBe("schedule");
    // Opened with a read, and nothing on its page sends a change.
    expect(chosen.sent.slice(sent)).toEqual([
      { type: "readMemory", botId: chosen.botId, path: "memory/watering/schedule.md" },
    ]);
    const back = view.root.findAll((node) => (node.type as unknown) === "BackButton").at(-1)!;
    expect(back.props.label).toBe("Back to memory");
    await act(async () => back.props.onPress({ nativeEvent: {} }));
    await waitFor(() => ids(view).includes("memory-list"));
    expect(chosen.sent.slice(sent).map((command) => command.type)).toEqual(["readMemory"]);
  });

  it("#8257: Memory opens with what was saved elsewhere since the profile was read", async () => {
    const chosen = await pip();
    const other = await peer(chosen.address);
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-memories"));
    await until(other.client, () => other.client.bot(chosen.botId));
    await other.session.apply({
      type: "addMemoryItem",
      botId: chosen.botId,
      scope: "bot",
      text: "Water at dawn.",
      stamp: gatewayStamp(other.client.state.connection),
    });
    expect(tree(view)).not.toContain("Water at dawn.");
    await pressButton(view, "profile-memories");
    await waitFor(() => tree(view).includes("Water at dawn."));
  });

  /** The phone's `page`, open on Pip, and a Mac on the same engine. */
  async function besideMac(page: string, before: (mac: Peer, botId: string) => Promise<unknown>) {
    const chosen = await pip();
    const mac = await peer(chosen.address);
    await until(mac.client, () => mac.client.bot(chosen.botId));
    await before(mac, chosen.botId);
    chosen.clock.advance(1_000);
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes(page));
    await pressButton(view, page);
    return { ...chosen, mac, view, at: () => gatewayStamp(mac.client.state.connection) };
  }
  const water = (mac: Peer, botId: string, text = "Water at dawn.") =>
    mac.apply({
      type: "addMemoryItem",
      ...{ botId, text, scope: "bot", stamp: gatewayStamp(mac.client.state.connection) },
    });

  it("#8482: the open Memory page follows what a Mac adds and forgets, and keeps the words being typed and its place", async () => {
    const { mac, view, botId, clock, at } = await besideMac("profile-memories", water);
    await waitFor(() => tree(view).includes("Water at dawn."));
    await pressButton(view, "memory-add-bot");
    const field = () => view.root.findByProps({ testID: "memory-text" });
    await act(async () => field().props.onTextChange("Feed on Friday."));
    const typing = field();
    const list = view.root.find((node) => node.type === ("List" as never));
    await act(() => water(mac, botId, "Never in rain."));
    await waitFor(() => tree(view).includes("Never in rain."));
    const { items } = (await mac.apply({ type: "listMemoryItems", botId })) as MemoryItems;
    const [{ id, revision, entryId }] = items as [Required<MemoryEntry>];
    const item = { id, revision, entryId };
    await act(() => mac.apply({ type: "removeMemoryItem", botId, ...item, stamp: at() }));
    clock.advance(1_000);
    await waitFor(() => !tree(view).includes("Water at dawn."));
    expect(tree(view)).toContain("Never in rain.");
    expect(field()).toBe(typing);
    expect(view.root.find((node) => node.type === ("List" as never))).toBe(list);
    await pressButton(view, "memory-save");
    await waitFor(() => tree(view).includes("Feed on Friday."));
  });

  it("#8482: the open Knowledge page follows a file a Mac gives or takes away, with the open file left open", async () => {
    const add = (mac: Peer, botId: string, name: string, text: string) =>
      mac.apply({
        type: "addBotReference",
        ...{ botId, name, text, stamp: gatewayStamp(mac.client.state.connection) },
      });
    const { mac, view, botId, clock, at } = await besideMac("profile-knowledge", (mac, botId) =>
      add(mac, botId, "prices.md", "Tea is three."),
    );
    await waitFor(() => ids(view).includes("knowledge-view-prices.md"));
    await pressButton(view, "knowledge-view-prices.md");
    await waitFor(() => tree(view).includes("Tea is three."));
    const words = view.root.findByProps({ testID: "knowledge-file" });
    await act(() => add(mac, botId, "hours.md", "Nine to five."));
    await waitFor(() => ids(view).includes("knowledge-view-hours.md"));
    expect(view.root.findByProps({ testID: "knowledge-file" })).toBe(words);
    await act(() =>
      mac.apply({ type: "removeBotReference", botId, name: "prices.md", stamp: at() }),
    );
    clock.advance(1_000);
    await waitFor(() => !ids(view).includes("knowledge-view-prices.md"));
    expect(tree(view)).not.toContain("Tea is three.");
  });

  it("#1649: a note opened from the bot's Notes shows formatted, with its source a switch away", async () => {
    const chosen = await pip();
    const memory = join(chosen.home, "bots", chosen.botId, "memory");
    mkdirSync(memory, { recursive: true });
    const note = "# Seed order\n\n- Beans\n- Peas\n";
    writeFileSync(join(memory, "seed-order.md"), note);
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-memories"));
    await pressButton(view, "profile-memories");
    await waitFor(() => ids(view).includes("memory-note-memory/seed-order.md"));
    await pressButton(view, "memory-note-memory/seed-order.md");
    await waitFor(() => ids(view).includes("profile-document"));
    const document = () => view.root.findByProps({ testID: "profile-document" });
    const toggle = () => view.root.findByProps({ testID: "profile-document-switch" });
    expect(document().findByType("Markdown" as never).props.text).toBe(note);
    expect(toggle().props.label).toBe("Source");
    await pressButton(view, "profile-document-switch");
    expect(document().props).toMatchObject({ selectable: true, children: note });
    expect(toggle().props.label).toBe("Preview");
  });

  it("#1649: Back from a note opened from Memory, by button, swipe or VoiceOver, finds Memory as it was left", async () => {
    const chosen = await pip();
    const memory = join(chosen.home, "bots", chosen.botId, "memory");
    mkdirSync(memory, { recursive: true });
    writeFileSync(join(memory, "seed-order.md"), "Beans and peas.\n");
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-memories"));
    await pressButton(view, "profile-memories");
    await waitFor(() => ids(view).includes("memory-note-memory/seed-order.md"));
    const list = () =>
      view.root.find(
        (node) => node.type === ("List" as never) && node.props.testID === "memory-list",
      );
    const hidden = (node: ReactTestInstance | null): boolean =>
      !!node && (node.props.accessibilityElementsHidden === true || hidden(node.parent));
    const scrolled = list();
    const front = () => swipeHandlers(view.root).at(-1)!;
    const backs = [
      async () => {
        const back = view.root.findAll((node) => (node.type as unknown) === "BackButton").at(-1)!;
        await act(async () => back.props.onPress({ nativeEvent: {} }));
      },
      async () => (await startSwipe(front())).release(220),
      () => act(async () => front().props.onAccessibilityEscape()),
    ];
    for (const back of backs) {
      await pressButton(view, "memory-note-memory/seed-order.md");
      await waitFor(() => tree(view).includes("Beans and peas."));
      // The list stays under the note, out of reach, so its scroll is kept: never drawn again.
      expect(list()).toBe(scrolled);
      expect(hidden(scrolled)).toBe(true);
      await back();
      await waitFor(() => !tree(view).includes("Beans and peas."));
      expect(list()).toBe(scrolled);
      expect(hidden(scrolled)).toBe(false);
    }
  });

  it("#4600: adding a rule keeps the rule and file limit received before the phone redraws", async () => {
    const chosen = await pip();
    const { botId } = chosen;
    const other = await peer(chosen.address);
    await until(other.client, () => other.client.bot(botId));
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-rules"));
    await pressButton(view, "profile-rules");
    await waitFor(() => ids(view).includes("profile-rule-add-web-deny"));
    const addWeb = view.root.findByProps({ testID: "profile-rule-add-web-deny" }).props.onPress;
    await act(async () => {
      const rules = { deny: ["shell"], writeOnly: ["habits.md"] };
      await other.client.command("bot.update", { botId, rules });
      await until(chosen.engine, () => chosen.engine.bot(botId)?.rules?.deny.includes("shell"));
      addWeb({ nativeEvent: {} });
      await until(other.client, () => other.client.bot(botId)?.rules?.deny.includes("web"));
    });
    expect(other.client.bot(botId)?.rules).toMatchObject({
      deny: ["shell", "web"],
      writeOnly: ["habits.md"],
    });
  });

  it("#5004: on the engine, a tool put on Ask first on iPhone is listed under Rules, and Remove takes it off", async () => {
    const chosen = await pip();
    const { botId, engine } = chosen;
    const view = await profile(chosen);
    const tool = "mcp__clawtrate__message_bot";
    await waitFor(() => ids(view).includes("profile-rules"));
    await pressButton(view, "profile-rules");
    await waitFor(() => ids(view).includes(`profile-rule-add-${tool}-ask`));
    await pressButton(view, `profile-rule-add-${tool}-ask`);
    await act(() => until(engine, () => engine.bot(botId)?.askFirst?.includes(tool)));
    await waitFor(() => ids(view).includes(`profile-ask-first-${tool}`));
    const row = view.root.findByProps({ testID: `profile-ask-first-${tool}` }).parent!;
    await act(async () => row.findByProps({ label: "Remove" }).props.onPress({ nativeEvent: {} }));
    await act(() => until(engine, () => engine.bot(botId)?.askFirst?.includes(tool) !== true));
    await waitFor(() => !ids(view).includes(`profile-ask-first-${tool}`));
  });

  it("#3550: Messages from other bots: every bot, every bot except those switched off, or no bot, each written to the bot's record", async () => {
    const chosen = await pip();
    const { client, session, botId, stamp } = chosen;
    const made = async (name: string) => {
      const bot = { name, avatar: null, account: null, provider: "codex", model: "garden-small" };
      const done = await session.apply({
        type: "createBot",
        ...bot,
        effort: null,
        job: JOB,
        stamp,
      });
      await until(chosen.engine, (state) => state.bots.some((each) => each.id === done.botId));
      return done.botId;
    };
    const wren = await made("Wren");
    const moss = await made("Moss");
    const view = await profile(chosen);
    const record = () => client.state.bots.find((each) => each.id === botId)?.closedTo;
    const value = () => view.root.findByProps({ testID: "bot-messages-value" }).props.children;
    const toggle = (id: string) => view.root.findAllByProps({ testID: `bot-messages-${id}` })[0];
    const pick = async (who: string) => {
      const picker = view.root.find(
        (n) => (n.type as unknown) === "Picker" && n.props.label === "Messages from other bots",
      );
      await act(async () => picker.props.onSelectionChange(who));
    };
    expect(value()).toBe("Every bot");
    expect(tree(view)).toContain("Any of your other bots can message Pip.");
    expect(toggle(wren)).toBeUndefined();

    // Every bot except…: each bot on until it is switched off, and only those off are left out.
    await pick("except");
    expect(value()).toBe("Every bot except…");
    expect(record()).toBeUndefined();
    expect(toggle(moss)!.props.value).toBe(true);
    await act(async () => toggle(moss)!.props.onValueChange(false));
    await waitFor(() => JSON.stringify(record()) === JSON.stringify([moss]));
    expect(toggle(moss)!.props.value).toBe(false);
    expect(toggle(wren)!.props.value).toBe(true);
    // A bot made later can message Pip.
    let fern!: string;
    await act(async () => {
      fern = await made("Fern");
    });
    await waitFor(() => toggle(fern) !== undefined);
    expect(toggle(fern)!.props.value).toBe(true);
    expect(record()).toEqual([moss]);
    // Every bot back on: the record is every bot again, and the list stays open.
    await act(async () => toggle(moss)!.props.onValueChange(true));
    await waitFor(() => record() === undefined);
    expect(value()).toBe("Every bot except…");

    await pick("none");
    await waitFor(() => record() === "all");
    expect(value()).toBe("No bot");
    expect(toggle(wren)).toBeUndefined();
    // From No bot, every bot starts left out.
    await pick("except");
    await waitFor(() => Array.isArray(record()));
    expect([...(record() as string[])].sort()).toEqual([fern, moss, wren].sort());
    expect(toggle(wren)!.props.value).toBe(false);
    await pick("every");
    await waitFor(() => record() === undefined);
    expect(value()).toBe("Every bot");

    await pick("except");
    const other = await peer(chosen.address);
    await until(other.client, () => other.client.bot(botId));
    const switchMoss = toggle(moss)!.props.onValueChange;
    await act(async () => {
      await other.client.command("bot.update", { botId, closedTo: [wren] });
      await until(chosen.engine, () => record()?.includes(wren));
      switchMoss(false);
      await until(other.client, () => other.client.bot(botId)?.closedTo?.includes(moss));
    });
    expect([...(other.client.bot(botId)?.closedTo ?? [])].sort()).toEqual([wren, moss].sort());
    const switchWren = toggle(wren)!.props.onValueChange;
    await act(async () => {
      await other.client.command("bot.update", { botId, closedTo: "all" });
      await until(chosen.engine, () => record() === "all");
      chosen.sent.length = 0;
      switchWren(true);
      expect(chosen.sent.some((command) => command.type === "setBotClosedTo")).toBe(false);
    });
    expect(record()).toBe("all");
  });

  it("#7632: the bot’s pause uses its own id and disappears on an older engine", async () => {
    const chosen = await pip();
    const choices = createStore<PushChoices>({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT });
    const setBot = vi.fn((id: string, on: boolean | number) =>
      choices.set({ ...choices.get(), bots: typeof on === "number" ? [{ id, until: on }] : [] }),
    );
    runtime.mockReturnValue({
      ...runtime(),
      push: { permission: createStore("granted"), choices, setBot, device: createStore(true) },
    });
    const view = await profile(chosen);
    await pressButton(view, "bot-notifications-hour");
    expect(setBot).toHaveBeenCalledWith(chosen.botId, expect.any(Number));
    expect(tree(view)).toContain("Off until ");
    await pressButton(view, "bot-notifications-on");
    expect(setBot).toHaveBeenLastCalledWith(chosen.botId, true);
    expect(tree(view)).not.toContain("Off until ");
    act(() =>
      chosen.engine.store.update((state) => ({
        ...state,
        connection: { ...state.connection, pushOffUntil: false },
      })),
    );
    expect(ids(view)).toContain("bot-notifications");
    expect(ids(view)).not.toContain("bot-notifications-pause");
  });

  it("F-795: a Notifications switch, on until switched, shows once iOS lets notifications through and sends the bot's choice", async () => {
    const chosen = await pip();
    const permission = createStore<Permission | null>("undetermined");
    const choices = createStore<PushChoices>({ offKinds: [], off: [], quiet: QUIET_HOURS_DEFAULT });
    const setBot = vi.fn((botId: string, on: boolean) =>
      choices.set({ ...choices.get(), off: on ? [] : [botId] }),
    );
    runtime.mockReturnValue({
      ...runtime(),
      push: { permission, choices, setBot, device: createStore(true) },
    });
    const view = await profile(chosen);
    expect(ids(view)).not.toContain("bot-notifications");
    act(() => permission.set("granted"));
    const toggle = () => view.root.findByProps({ testID: "bot-notifications" });
    expect(toggle().props.isOn).toBe(true);
    expect(modifierOf(toggle().props, "accessibilityLabel")).toBe("Notifications");
    expect(tree(view)).toContain("On this iPhone.");
    await act(async () => toggle().props.onIsOnChange(false));
    expect(setBot).toHaveBeenCalledExactlyOnceWith(chosen.botId, false);
    expect(toggle().props.isOn).toBe(false);
  });

  it("#8279: a failed history read leaves Usage off the profile", async () => {
    const chosen = await pip();
    const { send } = runtime();
    const read = vi.fn(async (command: BridgeCommand) => {
      if (command.type === "readUsageHistory") throw new Error("Read failed");
      return send(command);
    });
    runtime.mockReturnValue({ ...runtime(), send: read });
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("bot-job-value"));
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ type: "readUsageHistory" }));
    expect(ids(view)).not.toContain("profile-usage");
  });

  it("#8279: an engine that grants history adds Usage to the profile beside Routines and Files", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-usage"));
    expect(chosen.reads("usage.buckets")).toEqual([{ range: "24h", zone: expect.any(String) }]);
    expect(ids(view)).toContain("profile-routines");
    expect(ids(view)).toContain("profile-files");
  });

  it("F-040: reads what the bot is for from the engine and shows it under its heading", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    const job = () =>
      view.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "bot-job-value",
      )[0]?.props.children;
    await waitFor(() => job() !== undefined);
    expect(job()).toBe(JOB);
    expect(chosen.sent).toContainEqual({ type: "readBotJob", botId: chosen.botId });
  });

  const control = (view: ReactTestRenderer, testID: string) =>
    view.root.find((node) => typeof node.type === "string" && node.props.testID === testID).props;
  const typeSkill = (view: ReactTestRenderer, key: string, value: string) =>
    act(async () => control(view, `skill-${key}`).onChangeText(value));
  const openOwn = async (view: ReactTestRenderer, name = "prune") => {
    await waitFor(() => ids(view).includes(`profile-skill-${name}`));
    await pressButton(view, `profile-skill-${name}`);
    await waitFor(() => ids(view).includes("profile-document"));
  };
  it("#8256: Knowledge leaves steps with a pending edit in Skills on the phone", async () => {
    const chosen = await pip();
    await chosen.session.apply({
      type: "addBotSkill",
      botId: chosen.botId,
      name: "water",
      description: "Water flowers.",
      text: "At dusk.",
      from: { kind: "passage" },
      stamp: chosen.stamp,
    });
    const view = await profile(chosen);
    await openOwn(view, "water");
    await pressButton(view, "skill-edit");
    await typeSkill(view, "text", "At dawn.");
    await act(async () => view.unmount());
    const returned = await profile(chosen);
    await pressButton(returned, "profile-knowledge");
    await waitFor(() => ids(returned).includes("knowledge-remove-water"));
    await pressButton(returned, "knowledge-remove-water");
    await act(async () => alert.mock.calls.at(-1)![2][1]!.onPress!());
    await waitFor(() => tree(returned).includes("Save or cancel your change in Skills"));
    expect(chosen.sent.some((command) => command.type === "removeBotSkill")).toBe(false);
    await backFromSkill(returned);
    await pressButton(returned, "skill-resume-water");
    expect(control(returned, "skill-text").value).toBe("At dawn.");
  });

  it("#8206: after a notification replaces the profile, the skill draft can be resumed and discarded", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await openOwn(view);
    await pressButton(view, "skill-edit");
    await typeSkill(view, "description", "Prune roses.");
    await typeSkill(view, "text", "Keep three buds.");
    await act(async () => view.unmount());

    const returned = await profile(chosen);
    await waitFor(() => ids(returned).includes("profile-skill-prune"));
    expect(ids(returned)).toContain("skill-resume-prune");
    await pressButton(returned, "skill-resume-prune");
    expect(control(returned, "skill-description").value).toBe("Prune roses.");
    expect(control(returned, "skill-text").value).toBe("Keep three buds.");
    await backFromSkill(returned);
    await act(async () =>
      alert.mock.calls.at(-1)![2].find((each) => each.text === "Discard")!.onPress!(),
    );
    expect(ids(returned)).not.toContain("skill-resume-prune");
    await openOwn(returned);
    expect(ids(returned)).not.toContain("skill-text");
  });

  it("#8206: a new bot with the same ID cannot resume the deleted bot's draft", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await openOwn(view);
    await pressButton(view, "skill-edit");
    await typeSkill(view, "text", "For the old Pip only.");
    await act(async () => view.unmount());

    chosen.engine.store.update((state) => ({
      ...state,
      bots: state.bots.map((bot) => ({ ...bot, createdAt: bot.createdAt! + 1 })),
    }));
    const replacement = await profile(chosen);
    await waitFor(() => ids(replacement).includes("profile-skill-prune"));
    expect(ids(replacement)).not.toContain("skill-resume-prune");
    await openOwn(replacement);
    expect(ids(replacement)).not.toContain("skill-text");
  });

  it("#8206: replacing or editing the bot's own skill asks again before archiving it", async () => {
    const chosen = await pip();
    const { botId, engine, session, sent, stamp } = chosen;
    const { skillId } = await session.apply({
      type: "shareSkill",
      name: "prune",
      from: { description: "Shared.", text: "In spring." },
      botIds: [],
      stamp,
    });
    const read = engine.read.bind(engine);
    let made = "1";
    vi.spyOn(engine, "read").mockImplementation(async (kind, payload) => {
      const result = await read(kind, payload);
      return kind === "bot.skill" ? { ...(result as object), made } : result;
    });
    const view = await profile(chosen);
    const id = `skill-switch-${skillId}`;
    await waitFor(() => ids(view).includes(id));
    const before = alert.mock.calls.length;
    await act(async () => control(view, id).onIsOnChange(true));
    await waitFor(() => alert.mock.calls.length > before);
    const confirm = () =>
      act(async () =>
        alert.mock.calls.at(-1)![2].find((each) => each.text === "Use the shared one")!.onPress!(),
      );
    const archived = () =>
      sent.some((each) => each.type === "switchSharedSkill" && each.archiveOwn);
    for (const change of ["replace", "edit"]) {
      const count = alert.mock.calls.length;
      if (change === "replace") made = "2";
      else
        writeFileSync(join(chosen.home, "bots", botId, "skills/prune/SKILL.md"), "Cut in winter.");
      await confirm();
      await waitFor(() => alert.mock.calls.length > count || archived());
      expect(archived()).toBe(false);
      expect(alert.mock.calls.at(-1)![1]).toContain("changed");
    }
    await confirm();
    await waitFor(() => ids(view).includes(id) && control(view, id).isOn);
    expect(archived()).toBe(true);
  });

  it("#8206: changing the second of two listed skills of one name asks again before archiving both", async () => {
    const chosen = await pip();
    const { botId, home, session, sent, stamp } = chosen;
    const first = join(home, "bots", botId, ".claude/skills", "water");
    const second = join(home, "bots", botId, ".agents/skills", "water");
    mkdirSync(first, { recursive: true });
    writeFileSync(join(first, "SKILL.md"), "Water in the morning.");
    mkdirSync(second, { recursive: true });
    writeFileSync(join(second, "SKILL.md"), "Water in summer.");
    const { skillId } = await session.apply({
      type: "shareSkill",
      name: "water",
      from: { description: "Shared.", text: "In spring." },
      botIds: [],
      stamp,
    });
    const view = await profile(chosen);
    const id = `skill-switch-${skillId}`;
    await waitFor(() => ids(view).includes(id));
    const before = alert.mock.calls.length;
    await act(async () => control(view, id).onIsOnChange(true));
    await waitFor(() => alert.mock.calls.length > before);
    writeFileSync(join(second, "SKILL.md"), "Water in winter.");
    await act(async () =>
      alert.mock.calls.at(-1)![2].find((each) => each.text === "Use the shared one")!.onPress!(),
    );
    const archived = () =>
      sent.some((each) => each.type === "switchSharedSkill" && each.archiveOwn);
    await waitFor(() => alert.mock.calls.length > before + 1 || archived());
    expect(archived()).toBe(false);
    expect(alert.mock.calls.at(-1)![1]).toContain("changed");
  });

  it("#8206: switching back on after Undo asks while the original skill waits in the archive", async () => {
    const chosen = await pip();
    const { botId, engine, session, stamp } = chosen;
    const { skillId } = await session.apply({
      type: "shareSkill",
      name: "prune",
      from: { description: "Shared.", text: "In spring." },
      botIds: [],
      stamp,
    });
    await session.apply({
      type: "switchSharedSkill",
      botId,
      skillId,
      on: true,
      archiveOwn: true,
      stamp,
    });
    const { key } = await session.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(engine, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
    await session.apply({ type: "undoSharedSkill", skillId, what: { botId }, stamp });
    const view = await profile(chosen);
    const id = `skill-switch-${skillId}`;
    await waitFor(() => ids(view).includes(id));
    const before = alert.mock.calls.length;
    // An Undo that leaves the shared one on can still require consent before the original returns.
    vi.spyOn(engine, "call").mockRejectedValueOnce({ kind: "own-skill" });
    await act(async () => control(view, id).onIsOnChange(true));
    await waitFor(
      () => alert.mock.calls.length > before || tree(view).includes("isn't here any more"),
    );
    expect(alert.mock.calls[before]?.[0]).toBe("Which prune should Pip use?");
    await act(async () =>
      alert.mock.calls[before]![2].find((each) => each.text === "Use the shared one")!.onPress!(),
    );
    await waitFor(() => ids(view).includes(id) && control(view, id).isOn);
  });

  it("#8206: confirming an old choice cannot archive a bot's skill under a shared skill's new name", async () => {
    const chosen = await pip();
    const { engine, session, stamp, botId, sent } = chosen;
    await session.apply({
      type: "addBotSkill",
      botId,
      stamp,
      name: "water",
      description: "Water plants.",
      text: "Every morning.",
    });
    const { skillId, versionId } = await session.apply({
      type: "shareSkill",
      name: "prune",
      from: { description: "Shared.", text: "In spring." },
      botIds: [],
      stamp,
    });
    const view = await profile(chosen);
    const id = `skill-switch-${skillId}`;
    await waitFor(() => ids(view).includes(id));
    const before = alert.mock.calls.length;
    await act(async () => control(view, id).onIsOnChange(true));
    await waitFor(() => alert.mock.calls.length > before);
    const useShared = alert.mock.calls
      .at(-1)![2]
      .find((each) => each.text === "Use the shared one")!;
    await engine.call("library.rename", { skillId, versionId, name: "water" });
    await act(async () => useShared.onPress!());
    await waitFor(
      () =>
        tree(view).includes("This shared skill changed") ||
        sent.some((each) => each.type === "switchSharedSkill" && !!each.archiveOwn),
    );
    expect(sent.filter((each) => each.type === "switchSharedSkill")).toEqual([
      { type: "switchSharedSkill", skillId, botId, on: true, stamp },
    ]);
    await waitFor(() => ids(view).includes(id));
    expect(control(view, id).isOn).toBe(false);
    expect(tree(view)).toContain("This shared skill changed");
  });

  it("#8206: an older engine's skill card needs only its name, description and text", async () => {
    const chosen = await pip({ skills: true });
    chosen.engine.store.update((state) => ({
      ...state,
      connection: { ...state.connection, library: false, libraryOwn: false },
    }));
    const read = chosen.engine.read.bind(chosen.engine);
    vi.spyOn(chosen.engine, "read").mockImplementation(async (kind, payload) =>
      kind === "bot.skill"
        ? { name: "prune", description: "Prune.", text: "Older instructions." }
        : read(kind, payload),
    );
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-skill-prune"));
    await pressButton(view, "profile-skill-prune");
    await waitFor(() => ids(view).includes("profile-document") || tree(view).includes("Try again"));
    expect(tree(view)).toContain("Older instructions.");
    expect(ids(view)).not.toContain("skill-edit");
  });

  it("#8206: an installed shared skill has a readable row before the agent reports it, ahead of agent-only skills", async () => {
    const chosen = await pip();
    const { botId, stamp, session, engine } = chosen;
    const { skillId } = await session.apply({
      type: "shareSkill",
      name: "water",
      from: { description: "Water plants.", text: "Water at dawn." },
      botIds: [botId],
      stamp,
    });
    const { key } = await session.apply({ type: "createTask", botId, text: "Hi", label: null });
    await until(engine, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
    const count = chosen.reads("bot.commands").length;
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes(`skill-switch-${skillId}`));
    expect(ids(view)).toContain("profile-skill-water");
    expect(ids(view).indexOf("profile-skill-water")).toBeLessThan(
      ids(view).indexOf("profile-skill-seed"),
    );
    expect(chosen.reads("bot.commands")).toHaveLength(count + 1);
    await openOwn(view, "water");
    expect(tree(view)).toContain("Water at dawn.");
    expect(ids(view)).not.toContain("skill-edit");
  });

  it("#8206: a run installs a readable shared skill on the open profile without reloading the library", async () => {
    const chosen = await pip();
    const { botId, session, stamp, engine, sent } = chosen;
    const { skillId } = await session.apply({
      type: "shareSkill",
      name: "water",
      from: { description: "Water plants.", text: "At dawn." },
      botIds: [botId],
      stamp,
    });
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes(`skill-switch-${skillId}`));
    expect(ids(view)).not.toContain("profile-skill-water");
    await act(async () => {
      const { key } = await session.apply({ type: "createTask", botId, text: "Hi", label: null });
      await until(engine, (state) =>
        state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
      );
    });
    await waitFor(() => ids(view).includes("profile-skill-water"));
    expect(sent.filter((each) => each.type === "listSharedSkills")).toHaveLength(1);
    await openOwn(view, "water");
    expect(tree(view)).toContain("At dawn.");
    expect(ids(view)).not.toContain("skill-edit");
  });

  it("#8206: a shared switch stops saying next run when the run installs the skill", async () => {
    const chosen = await pip();
    const { botId, session, stamp, engine } = chosen;
    const { skillId } = await session.apply({
      type: "shareSkill",
      name: "water",
      from: { description: "Water plants.", text: "At dawn." },
      botIds: [botId],
      stamp,
    });
    const view = await profile(chosen);
    const id = `skill-switch-${skillId}-line`;
    const line = () => modifierOf(control(view, id), "accessibilityLabel");
    await waitFor(() => ids(view).includes(id));
    expect(line()).toBe("Used from the next run that starts on its own.");
    await act(async () => {
      const { key } = await session.apply({ type: "createTask", botId, text: "Hi", label: null });
      await until(engine, (state) =>
        state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
      );
    });
    await waitFor(() => ids(view).includes("profile-skill-water"));
    expect(line()).toBe("Water plants.");
  });

  it("#8206: runs refresh unused skills without reloading the library or interrupting an open skill editor", async () => {
    const chosen = await pip({ skills: true });
    const { botId, engine, sent } = chosen;
    const view = await profile(chosen);
    await openOwn(view);
    await pressButton(view, "skill-edit");
    await typeSkill(view, "text", "Still typing.");
    const reads = () =>
      sent.filter((each) => each.type === "listSharedSkills" || each.type === "readBotSkill");
    const before = reads();
    for (const status of ["running", "done"] as const) {
      const folders = sent.filter((each) => each.type === "listBotSkills").length;
      const looks = sent.filter((each) => each.type === "listUnusedSkills").length;
      await act(async () =>
        engine.store.update((state) => ({
          ...state,
          bots:
            status === "running"
              ? state.bots.map((bot) => ({ ...bot, commandsRev: (bot.commandsRev ?? 0) + 1 }))
              : state.bots,
          tasksByBot: {
            ...state.tasksByBot,
            [botId]: state.tasksByBot[botId]!.map((task) => ({ ...task, status })),
          },
        })),
      );
      await waitFor(() => sent.filter((each) => each.type === "listUnusedSkills").length > looks);
      await waitFor(() => sent.filter((each) => each.type === "listBotSkills").length > folders);
      expect(reads()).toEqual(before);
      expect(control(view, "skill-text")).toMatchObject({ editable: true, value: "Still typing." });
    }
  });

  it("#8206: adds a skill before a run, edits its words and removes and restores the version it read", async () => {
    const chosen = await pip();
    const { botId, stamp, sent, session } = chosen;
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-skill-prune"));
    await pressButton(view, "skill-add");
    await typeSkill(view, "description", " Water flowers. ");
    await typeSkill(view, "name", "not a name");
    expect(control(view, "skill-save").disabled).toBe(true);
    await typeSkill(view, "name", "PRUNE");
    expect(tree(view)).toContain("already a skill called PRUNE");
    await typeSkill(view, "name", " water ");
    await typeSkill(view, "text", "At dusk.");
    await pressButton(view, "skill-save");
    await openOwn(view, "water");
    const read = () => session.apply({ type: "readBotSkill", botId, name: "water" });
    const before = await read();
    expect(before).toMatchObject({ description: "Water flowers.", text: "At dusk.\n" });
    expect(sent).toContainEqual({
      type: "addBotSkill",
      botId,
      name: "water",
      description: "Water flowers.",
      text: "At dusk.",
      stamp,
    });
    await pressButton(view, "skill-edit");
    await typeSkill(view, "description", "Water the beds.");
    await typeSkill(view, "text", "At dawn.");
    await pressButton(view, "skill-save");
    await waitFor(() => !ids(view).includes("skill-save"));
    await openOwn(view, "water");
    const after = await read();
    expect(after).toMatchObject({ description: "Water the beds.", text: "At dawn.\n" });
    expect(sent).toContainEqual(
      expect.objectContaining({
        type: "saveBotSkill",
        botId,
        hash: before.hash,
        made: before.made,
        stamp,
      }),
    );
    await pressButton(view, "skill-remove");
    await waitFor(
      () => ids(view).includes("skill-undo") && ids(view).includes("profile-skill-prune"),
    );
    expect(ids(view)).not.toContain("profile-skill-water");
    expect(sent).toContainEqual({
      type: "removeBotSkill",
      botId,
      name: "water",
      hash: after.hash,
      made: after.made,
      stamp,
    });
    await pressButton(view, "skill-undo");
    await openOwn(view, "water");
    expect(control(view, "profile-document").children).toBe("At dawn.\n");
    expect(sent).toContainEqual({
      type: "restoreBotSkill",
      botId,
      archived: expect.any(String),
      stamp,
    });
  });

  it("#8206: a conflicting save shows both texts and only a second Save replaces the changed skill", async () => {
    const chosen = await pip();
    const { botId, session, stamp } = chosen;
    const view = await profile(chosen);
    await openOwn(view);
    await pressButton(view, "skill-edit");
    await typeSkill(view, "text", "Cut in winter.");
    const read = () => session.apply({ type: "readBotSkill", botId, name: "prune" });
    const { hash } = await read();
    await session.apply({
      type: "saveBotSkill",
      name: "prune",
      botId,
      stamp,
      description: "Prune.",
      text: "Cut in spring.",
      hash,
    });
    await pressButton(view, "skill-save");
    await waitFor(() => tree(view).includes("This skill changed since you began."));
    expect(control(view, "profile-document").children).toBe("Cut in spring.\n");
    expect(control(view, "skill-text").value).toBe("Cut in winter.");
    expect((await read()).text).toBe("Cut in spring.\n");
    await pressButton(view, "skill-save");
    await waitFor(() => !ids(view).includes("skill-save"));
    expect((await read()).text).toBe("Cut in winter.\n");
  });

  it("#8206: typed words survive going offline and returning, and Back asks before losing them", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await openOwn(view);
    await pressButton(view, "skill-edit");
    await typeSkill(view, "text", "Keep the buds.");
    const { connection, discovery } = chosen.client.state;
    const save = control(view, "skill-save").onPress;
    await act(async () => {
      chosen.engine.store.update((state) => ({
        ...state,
        connection: { ...connection, status: "reconnecting" },
      }));
      save({ nativeEvent: {} });
    });
    expect(tree(view)).toContain("Not connected");
    expect(control(view, "skill-save").disabled).toBe(true);
    expect(chosen.sent.some((each) => each.type === "saveBotSkill")).toBe(false);
    const connectedAt = connection.connectedAt! + 1;
    await act(async () =>
      chosen.engine.store.update((state) => ({
        ...state,
        connection: { ...connection, connectedAt },
        discovery: { ...discovery, botsRead: { ...chosen.stamp, connectedAt } },
      })),
    );
    await waitFor(() => !control(view, "skill-save").disabled);
    expect(control(view, "skill-text").value).toBe("Keep the buds.");
    await backFromSkill(view);
    const [title, , choices] = alert.mock.calls.at(-1)!;
    expect(title).toBe("Discard changes?");
    expect(control(view, "skill-text").value).toBe("Keep the buds.");
    await act(async () => choices.find((each) => each.text === "Discard")!.onPress!());
    expect(ids(view)).not.toContain("skill-text");
  });

  it("#8206: a removed skill leaves the draft to copy and no way to save over it", async () => {
    const chosen = await pip();
    const { session, botId, stamp } = chosen;
    const view = await profile(chosen);
    await openOwn(view);
    await pressButton(view, "skill-edit");
    await typeSkill(view, "text", "Save these words.");
    const { hash } = await session.apply({ type: "readBotSkill", botId, name: "prune" });
    await session.apply({ type: "removeBotSkill", botId, name: "prune", hash, stamp });
    await pressButton(view, "skill-save");
    await waitFor(() => tree(view).includes("prune isn't here any more."));
    expect(control(view, "skill-text").value).toBe("Save these words.");
    expect(control(view, "skill-save").disabled).toBe(true);
  });

  it("#8206: shared switches follow the engine and archiving a different skill of the same name needs a choice", async () => {
    const chosen = await pip();
    const { botId, session, stamp, sent } = chosen;
    const share = (name: string) =>
      session.apply({
        type: "shareSkill",
        name,
        from: { description: "Shared.", text: "Use every spring." },
        botIds: [],
        stamp,
      });
    const { skillId } = await share("water");
    const { skillId: clash } = await share("prune");
    const view = await profile(chosen);
    const toggle = (id: string) => control(view, `skill-switch-${id}`);
    const flip = (id: string, on: boolean) => act(async () => toggle(id).onIsOnChange(on));
    const shown = (id: string, on: boolean) =>
      ids(view).includes(`skill-switch-${id}`) && toggle(id).isOn === on;
    await waitFor(() => shown(skillId, false));
    for (const on of [true, false]) {
      await flip(skillId, on);
      await waitFor(() => shown(skillId, on));
      expect(sent).toContainEqual({ type: "switchSharedSkill", skillId, botId, on, stamp });
    }
    await flip(clash, true);
    await waitFor(() => alert.mock.calls.at(-1)?.[0] === "Which prune should Pip use?");
    expect(shown(clash, false)).toBe(true);
    const choices = alert.mock.calls.at(-1)![2];
    expect(choices[0]?.text).toBe("Keep Pip's own");
    await act(async () => choices.find((each) => each.text === "Use the shared one")!.onPress!());
    await waitFor(() => shown(clash, true));
    expect(sent).toContainEqual({
      type: "switchSharedSkill",
      skillId: clash,
      botId,
      on: true,
      archiveOwn: true,
      stamp,
    });
    await pressButton(view, "skill-undo");
    await waitFor(() => shown(clash, false));
  });

  it("#8206: read-only access and an older engine explain why a skill can only be read", async () => {
    const chosen = await pip({ skills: true });
    const view = await profile(chosen);
    for (const canManage of [false, true]) {
      await act(async () =>
        chosen.engine.store.update((state) => ({
          ...state,
          connection: { ...state.connection, canManage, library: !canManage },
        })),
      );
      await openOwn(view);
      expect(tree(view)).toContain(canManage ? "Update Clawtrate" : "read-only access");
      expect(ids(view)).not.toContain("skill-edit");
      expect(ids(view)).not.toContain("skill-remove");
      expect(ids(view)).not.toContain("skill-add");
      await backFromSkill(view);
    }
  });

  it("names the model, shows no Effort it doesn't report, shows the bot's own skill with its text and the agent's with one line", async () => {
    const chosen = await pip({ skills: true });
    const view = await profile(chosen);
    const skillReads = () => chosen.reads("bot.skill");
    await waitFor(() => tree(view).includes("Garden Small"));
    const value = view.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "profile-model-value",
    );
    expect(value.findByType("Text" as never).children).toEqual(["Garden Small"]);
    expect(tree(view)).not.toContain('"How hard it thinks"');
    expect(tree(view)).not.toContain("bot-fast-mode");
    const press = (match: (node: ReactTestInstance) => boolean) =>
      act(async () => view.root.find(match).props.onPress({ nativeEvent: {} }));
    const openSkill = (label: string) =>
      press(
        (node) =>
          node.type === ("Button" as ReactTestInstance["type"]) &&
          modifierOf(node.props, "accessibilityLabel") === label,
      );
    const back = () =>
      press(
        (node) =>
          node.type === ("BackButton" as ReactTestInstance["type"]) &&
          node.props.label === "Back to profile",
      );
    await waitFor(() => tree(view).includes("Cuts back what has overgrown."));
    expect(tree(view)).not.toContain("Status unavailable");
    // The bot's own: its name, description and text, read from the engine.
    await openSkill("prune, Cuts back what has overgrown.");
    await waitFor(() => tree(view).includes("Cut back to the second bud."));
    expect(tree(view)).toContain("Use when…");
    expect(skillReads()).toEqual([{ botId: chosen.botId, name: "prune" }]);
    await back();
    // The agent's own: its name and description, and one grey line; nothing is read for it.
    await openSkill("seed, Sows the next row.");
    expect(tree(view)).toContain("Sows the next row.");
    expect(tree(view)).toContain("One of Codex's own skills. Its text stays with Codex.");
    expect(tree(view)).not.toContain("doesn't include instructions");
    // Nothing is read for the agent's own, and no skill's file by its path: the bot's files read
    // are its instructions alone.
    expect(skillReads()).toHaveLength(1);
    const skillFiles = chosen
      .reads("bot.file")
      .filter((read) => (read as { name: string }).name.startsWith("skills/"));
    expect(skillFiles).toEqual([]);
  });

  it("#6528: a skill the bot works without while it asks first says so in its row, and no row says it once the bot stops asking", async () => {
    const chosen = await pip({ skills: true, claude: true });
    const view = await profile(chosen);
    const labels = () =>
      view.root
        .findAll(
          (node) =>
            node.type === ("Button" as ReactTestInstance["type"]) &&
            /^(prune|seed),/.test(String(modifierOf(node.props, "accessibilityLabel"))),
        )
        .map((node) => modifierOf(node.props, "accessibilityLabel"));
    const unused = "Sows the next row. · Not used while Pip asks first.";
    await waitFor(() => tree(view).includes(unused));
    expect(labels()).toEqual(["prune, Cuts back what has overgrown.", `seed, ${unused}`]);
    const toggle = () => view.root.findByProps({ testID: "bot-ask-first" });
    await act(async () => toggle().props.onIsOnChange(false));
    await waitFor(() => chosen.client.state.bots[0]?.permissions === "full");
    await waitFor(() => !tree(view).includes("asks first"));
    expect(labels()).toEqual(["prune, Cuts back what has overgrown.", "seed, Sows the next row."]);
  });

  it("#6528: a skill the bot leaves unused during a run says so in its row once the run is over", async () => {
    // Its run waits at its pause until let go.
    let held = Promise.resolve();
    let letGo = () => {};
    const chosen = await pip({
      skills: true,
      claude: true,
      clock: { sleep: () => held },
      turns: [
        [
          { type: "commands", commands: [...SKILLS] },
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Done."] },
        ],
      ],
    });
    const { botId, session, engine: engineOf, reads } = chosen;
    const view = await profile(chosen);
    const line = (skill: string, description: string) =>
      tree(view).includes(`"${skill}, ${description} · Not used while Pip asks first."`);
    await waitFor(() => line("seed", "Sows the next row."));
    expect(line("prune", "Cuts back what has overgrown.")).toBe(false);
    held = new Promise((done) => (letGo = done));
    const looks = reads("bot.skills.unused").length;
    const { key } = await session.apply({ type: "createTask", botId, text: "Again", label: null });
    // Looked at again as the run starts, with the line kept meanwhile.
    await waitFor(() => reads("bot.skills.unused").length > looks);
    expect(line("seed", "Sows the next row.")).toBe(true);
    for (const [path, text] of [
      [".claude/skills/prune/SKILL.md", "Cut back."],
      [".claude/skills/prune/bin/cut", ""],
    ] as const) {
      const file = join(chosen.home, "bots", botId, path);
      mkdirSync(join(file, ".."), { recursive: true });
      writeFileSync(file, text);
    }
    letGo();
    await until(engineOf, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
    await waitFor(() => line("prune", "Cuts back what has overgrown."));
    expect(line("seed", "Sows the next row.")).toBe(true);
  });

  it("#6528: a skill's page says at its top that it goes unused while the bot asks first, and only for that skill", async () => {
    const chosen = await pip({ skills: true, claude: true });
    const view = await profile(chosen);
    await waitFor(() => tree(view).includes("Not used while Pip asks first."));
    const press = (match: (node: ReactTestInstance) => boolean) =>
      act(async () => view.root.find(match).props.onPress({ nativeEvent: {} }));
    const openSkill = (name: string) =>
      press(
        (node) =>
          node.type === ("Button" as ReactTestInstance["type"]) &&
          String(modifierOf(node.props, "accessibilityLabel")).startsWith(`${name}, `),
      );
    const note = () =>
      view.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "profile-skill-unused",
      );
    await openSkill("seed");
    await waitFor(() => tree(view).includes("Use when…"));
    expect(note().map((node) => node.children)).toEqual([["Not used while Pip asks first."]]);
    // Above what the skill is for.
    const body = tree(view);
    expect(body.indexOf("Not used while Pip asks first.")).toBeLessThan(body.indexOf("Use when…"));
    await press(
      (node) =>
        node.type === ("BackButton" as ReactTestInstance["type"]) &&
        node.props.label === "Back to profile",
    );
    await openSkill("prune");
    await waitFor(() => tree(view).includes("Cut back to the second bud."));
    expect(note()).toEqual([]);
  });

  it("#5230: the Model row opens the bot's models, and a choice there changes the bot's model with the Mac's command", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    const value = () =>
      view.root.find(
        (node) => typeof node.type === "string" && node.props.testID === "profile-model-value",
      );
    await waitFor(() => tree(view).includes("Garden Small") && ids(view).includes("profile-model"));
    await pressButton(view, "profile-model");
    const rows = () =>
      view.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "task-model-choice",
      );
    expect(ids(view)).toContain("profile-detail");
    expect(rows().map((row) => modifierOf(row.props, "accessibilityLabel"))).toEqual([
      "Codex picks, Garden Large today",
      "Garden Large",
      "Garden Small",
    ]);
    await act(async () => rows()[1]!.props.onPress({ nativeEvent: {} }));
    expect(chosen.sent).toContainEqual({
      type: "setBotModel",
      botId: chosen.botId,
      model: "garden-large",
      effort: "low",
      shownEffort: null,
      stamp: chosen.stamp,
    });
    await waitFor(
      () =>
        chosen.client.state.accounts.bindings.find((each) => each.botId === chosen.botId)?.model ===
        "garden-large",
    );
    // Saved, the page closes on the profile, which names the new model.
    await waitFor(() => value().findByType("Text" as never).children[0] === "Garden Large");
    expect(ids(view)).not.toContain("profile-detail");
  });

  it("#5922: the Fast switch of an open profile follows fast mode turned on and off on another device", async () => {
    const chosen = await pip();
    const { session, botId, stamp, engine: phone } = chosen;
    await session.apply({
      type: "setBotModel",
      botId,
      model: "garden-large",
      effort: null,
      shownEffort: null,
      stamp,
    });
    await until(phone, (state) =>
      state.accounts.bindings.some((each) => each.botId === botId && each.model === "garden-large"),
    );
    const view = await profile(chosen);
    const on = () =>
      view.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "bot-fast-mode",
      )[0]?.props.isOn as boolean | undefined;
    await waitFor(() => on() === false);
    for (const next of [true, false]) {
      await session.apply({ type: "setBotFastMode", botId, on: next, stamp });
      await waitFor(() => on() === next);
    }
  });

  it("#8489: a fast-mode press that raced a change of model opens the phone's own model menu, and saving there comes back to the profile", async () => {
    const chosen = await pip();
    const { session, botId, stamp } = chosen;
    const setModel = (model: string) =>
      session.apply({ type: "setBotModel", botId, model, effort: null, shownEffort: null, stamp });
    await setModel("garden-large");
    const drawn = runtime();
    runtime.mockReturnValue({
      ...drawn,
      send: async (command: BridgeCommand) => {
        if (command.type === "setBotFastMode") await setModel("garden-small");
        return drawn.send(command);
      },
    });
    const view = await profile(chosen);
    const fast = () =>
      view.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "bot-fast-mode",
      )[0];
    await waitFor(() => fast()?.props.isOn === false);
    await act(async () => fast()!.props.onIsOnChange(true));
    await waitFor(() => ids(view).includes("bot-fast-mode-model"));
    expect(tree(view)).toContain("To use fast mode, choose a model that offers it.");
    expect(tree(view)).not.toContain("on your computer");
    await pressButton(view, "bot-fast-mode-model");
    const large = view.root
      .findAll((node) => typeof node.type === "string" && node.props.testID === "task-model-choice")
      .find((row) => modifierOf(row.props, "accessibilityLabel") === "Garden Large")!;
    await act(async () => large.props.onPress({ nativeEvent: {} }));
    await waitFor(() => !ids(view).includes("profile-detail") && fast() !== undefined);
    expect(ids(view)).not.toContain("bot-fast-mode-refused");
  });

  it("#5819: with one computer, Runs on moves the bot onto a subscription there the engine hasn't looked at yet, with the Mac's command, and its next task runs on it", async () => {
    const chosen = await pip();
    const { client, session, engine: phone, botId } = chosen;
    const { made } = await phone.command("subscription.add", {
      agent: "codex",
      name: "Work",
      home: realpathSync(tempDir("profile-work-")),
    });
    const work = await until(phone, (state) =>
      state.accounts.accounts.find((each) => each.subscription === made[0]),
    );
    expect(work.ownSignIn).toBe("unchecked");
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-runs-on"));
    await pressButton(view, "profile-runs-on");
    const choice = view.root.find(
      (node) =>
        typeof node.type === "string" &&
        node.props.testID === "move-bot-choice-codex" &&
        String(modifierOf(node.props, "accessibilityLabel")).includes("Work"),
    );
    await act(async () => choice.props.onPress({ nativeEvent: {} }));
    await pressButton(view, "move-bot-confirm");
    await waitFor(() => ids(view).includes("move-bot-error") || !ids(view).includes("move-bot"));
    expect(ids(view)).not.toContain("move-bot-error");
    expect(chosen.sent).toContainEqual({
      type: "changeBotAccount",
      botId,
      account: work.id,
      provider: "codex",
      model: "garden-small",
      effort: null,
      stamp: chosen.stamp,
    });
    await waitFor(
      () =>
        client.state.accounts.bindings.find((each) => each.botId === botId)?.account === work.id,
    );
    const { key } = await act(() =>
      session.apply({ type: "createTask", botId, text: "Water the beds", label: null }),
    );
    await act(() => session.apply({ type: "openSession", key }));
    await waitFor(() => phone.record(key)?.turns[0]?.status === "finished");
    expect(phone.record(key)?.turns[0]?.subscriptionId).toBe(made[0]);
  });

  it("#9020: the Model row names the new plan's own pick once the bot moved to it", async () => {
    const chosen = await pip({ claude: true });
    const { client, session, botId, stamp } = chosen;
    const model = { model: "default", effort: null };
    await session.apply({
      type: "setBotModel",
      botId,
      ...model,
      shownEffort: null,
      shownModel: "garden-small",
      stamp,
    });
    const view = await profile(chosen);
    await waitFor(() => tree(view).includes("Claude Code picks"));
    const codex = client.state.accounts.accounts.find((each) => each.provider === "codex")!;
    await act(() =>
      session.apply({
        type: "changeBotAccount",
        botId,
        account: codex.id,
        provider: "codex",
        ...model,
        stamp,
      }),
    );
    await waitFor(() => tree(view).includes("Codex picks"));
    expect(tree(view)).not.toContain("Claude Code picks");
  });

  it("#5230: the Model row is a plain fact for someone who may not change bots", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-model"));
    act(() => {
      chosen.engine.store.update((state) => ({
        ...state,
        connection: { ...state.connection, canManage: false },
      }));
    });
    expect(ids(view)).not.toContain("profile-model");
    const value = view.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "profile-model-value",
    );
    expect(value.findByType("Text" as never).children).toEqual(["Garden Small"]);
    for (let up = value.parent; up; up = up.parent) expect(up.props.onPress).toBeUndefined();
  });

  it("F-050: Delete bot… is the profile's last button, and deleting from its sheet takes the bot off the engine", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-delete"));
    expect(
      ids(view)
        .filter((id) => id.startsWith("profile-"))
        .at(-1),
    ).toBe("profile-delete");
    await pressButton(view, "profile-delete");
    await waitFor(() => ids(view).includes("bot-delete-type"));
    await act(async () =>
      view.root.findByProps({ testID: "bot-delete-type" }).props.onChangeText("Pip"),
    );
    await pressButton(view, "bot-delete-confirm");
    await waitFor(() => !chosen.client.state.bots.some((bot) => bot.id === chosen.botId));
    expect(chosen.sent).toContainEqual(
      expect.objectContaining({ type: "deleteBot", botId: chosen.botId, deleteFiles: false }),
    );
    await waitFor(() => ids(view).includes("bot-delete-result"));
    expect(ids(view)).not.toContain("profile-delete");
  });

  it("F-276: the sheet stays after the bot leaves the list, and says so when its folder's removal never answers", async () => {
    const chosen = await pip();
    const command = chosen.engine.command.bind(chosen.engine);
    vi.spyOn(chosen.engine, "command").mockImplementation((kind, ...rest) =>
      kind === "bot.purge"
        ? Promise.reject(new Error("The connection dropped."))
        : command(kind, ...rest),
    );
    const view = await profile(chosen);
    await waitFor(() => ids(view).includes("profile-delete"));
    await pressButton(view, "profile-delete");
    await waitFor(() => ids(view).includes("bot-delete-type"));
    await act(async () =>
      view.root.findByProps({ testID: "bot-delete-folder" }).props.onValueChange(true),
    );
    await act(async () =>
      view.root.findByProps({ testID: "bot-delete-type" }).props.onChangeText("Pip"),
    );
    await pressButton(view, "bot-delete-confirm");
    await waitFor(() => ids(view).includes("bot-delete-result"));
    expect(chosen.sent).toContainEqual(
      expect.objectContaining({ type: "deleteBot", botId: chosen.botId, deleteFiles: true }),
    );
    expect(chosen.client.state.bots.some((bot) => bot.id === chosen.botId)).toBe(false);
    expect(ids(view)).not.toContain("profile-delete");
    expect(tree(view)).toContain("didn't confirm the delete: The connection dropped.");
  });
});

describe("About you on a bot's profile (#9452)", () => {
  const LISBON = "I was born in Lisbon.";
  const field = (view: ReactTestRenderer, id: string) =>
    view.root.find((node) => typeof node.type === "string" && node.props.testID === id);
  const open = async (view: ReactTestRenderer, ...pages: string[]) => {
    for (const id of pages) {
      await waitFor(() => ids(view).includes(id));
      await pressButton(view, id);
    }
  };
  const remember = async (view: ReactTestRenderer, scope: "personal" | "bot") => {
    await open(view, "profile-knowledge", "knowledge-give", "knowledge-use-memory");
    await pressButton(view, `knowledge-scope-${scope}`);
    await act(async () => field(view, "knowledge-text").props.onChangeText(LISBON));
  };
  const added = ({ sent }: Awaited<ReturnType<typeof pip>>) =>
    sent.flatMap((each) =>
      each.type === "addMemoryItem" ? [{ scope: each.scope, text: each.text }] : [],
    );
  const switchOff = async (chosen: Awaited<ReturnType<typeof pip>>) => {
    const { botId, client, session } = chosen;
    const stamp = gatewayStamp(client.state.connection);
    await act(() => session.apply({ type: "setBotUsesProfile", botId, on: false, stamp }));
  };
  const held = (view: ReactTestRenderer) => field(view, "knowledge-save").props.disabled;

  it.each(["while its form is open", "between two visits"])(
    "#9452: text typed for About you waits for a choice once the bot stops using the profile %s",
    async (when) => {
      const chosen = await pip();
      let view = await profile(chosen);
      await remember(view, "personal");
      expect(held(view)).toBeFalsy();
      if (when === "between two visits") {
        await act(async () => view.unmount());
        await switchOff(chosen);
        view = await profile(chosen);
        await open(view, "profile-knowledge", "knowledge-give");
      } else await switchOff(chosen);
      await waitFor(() => ids(view).includes("knowledge-waits"));
      expect(tree(view)).toContain("Your text stays here until you choose where to keep it.");
      expect(field(view, "knowledge-text").props.value).toBe(LISBON);
      expect(held(view)).toBe(true);
      await pressButton(view, "knowledge-scope-bot");
      expect(ids(view)).not.toContain("knowledge-waits");
      await pressButton(view, "knowledge-save");
      await waitFor(() => added(chosen).length > 0);
      expect(added(chosen)).toEqual([{ scope: "bot", text: LISBON }]);
    },
  );

  it("#9452: text typed for About you and kept as a file leaves nothing waiting", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await remember(view, "personal");
    await switchOff(chosen);
    await waitFor(() => ids(view).includes("knowledge-waits"));
    await pressButton(view, "knowledge-use-file");
    await act(async () => field(view, "knowledge-fileName").props.onChangeText("born.md"));
    await pressButton(view, "knowledge-save");
    await waitFor(() => !ids(view).includes("knowledge-text"));
    await open(view, "knowledge-give", "knowledge-use-memory");
    expect(ids(view)).not.toContain("knowledge-waits");
    expect(held(view)).toBe(false);
  });

  it.each([
    ["bot", "Saved to Pip's memory."],
    ["personal", "Saved to About you for every bot that uses your profile."],
  ] as const)("#9452: saving says where it went (%s)", async (scope, line) => {
    const chosen = await pip();
    const view = await profile(chosen);
    await remember(view, scope);
    await pressButton(view, "knowledge-save");
    await waitFor(() => !ids(view).includes("knowledge-text"));
    expect(added(chosen)).toEqual([{ scope, text: LISBON }]);
    expect(tree(view)).toContain(line);
  });

  it("#9452: the line under Uses your profile says when the bot doesn't get About you", async () => {
    const chosen = await pip();
    const view = await profile(chosen);
    await waitFor(() => tree(view).includes("Pip gets what you've shared in About you."));
    await switchOff(chosen);
    await waitFor(() => tree(view).includes("Pip doesn't get what you've shared in About you."));
  });
});
