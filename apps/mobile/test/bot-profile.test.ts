import {
  ENGINE_UNCONFIRMED,
  MAX_REFERENCE_BYTES,
  gatewayStamp,
  type BotReferences,
  initialState,
  NO_FAST_MODE,
  halfWords,
  type Bot,
  type BotBinding,
  type BridgeCommand,
  type ClawtrateState,
  type Task,
  type TurnContext,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import * as Haptics from "expo-haptics";
import { AccessibilityInfo, AppState } from "react-native";
import { expect, it, vi } from "vitest";
import { cutText } from "../../../packages/core/src/bounds.ts";
import { connected, plainBot, plainClient } from "./fixtures/plain-state.ts";
import { mount } from "./fixtures/render.ts";
import { deferred, memoryStorage, until } from "./fixtures/waits.ts";
import { createDrafts } from "../src/drafts.ts";
import { task } from "./fixtures/run-model.ts";
import { profileTasks } from "../src/lists.ts";
import { createSecrets } from "../src/host/secrets.ts";
import {
  HOME,
  back,
  panesFor,
  settled,
  type ProfileRoute,
  type RoutinesRoute,
} from "../src/navigation.ts";
import {
  createProfileReader,
  profileConnection,
  profileIssue,
  profileWords,
} from "../src/profile-read.ts";

import { BotProfile } from "../src/screens/BotProfile.tsx";
import { NavBarScreen } from "../src/components/NavBar.tsx";
import { ProfileRules } from "../src/components/ProfileRules.tsx";
import { themeFor, ThemeContext } from "../src/theme/index.ts";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";
import { modifierOf } from "./expo-ui-modifiers.ts";

vi.mock("expo-clipboard", () => ({}));
vi.mock("../src/components/MessageActions.tsx", () => ({ useHeldText: () => undefined }));
const alert = vi.hoisted(() =>
  vi.fn<(title: string, line: string, choices: { text: string; onPress?: () => void }[]) => void>(),
);
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native", async () => ({
  Alert: { alert },
  Modal: "Modal",
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  Switch: "Switch",
  TextInput: "TextInput",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  FlatList: (await import("./legend-list-native.ts")).legendListKeyboard().KeyboardAwareLegendList,
  RefreshControl: "RefreshControl",
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
    sendAccessibilityEvent: vi.fn(),
    announceForAccessibility: vi.fn(),
    announceForAccessibilityWithOptions: vi.fn(),
  },
}));
vi.mock("react-native-svg", () => ({ default: "Svg", SvgAst: "SvgAst", parse: () => null }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/Top.tsx", () => ({ BackButton: "BackButton" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/icons.tsx", () => ({
  ChevronIcon: "ChevronIcon",
  CloseIcon: "CloseIcon",
  EyeIcon: "EyeIcon",
  PinIcon: "PinIcon",
}));
vi.mock("../src/screens/Usage.tsx", () => ({ Usage: "Usage" }));
const runtime = vi.hoisted(() => vi.fn());
vi.mock("../src/runtime.ts", () => ({
  useRuntime: () => {
    const value = runtime();
    value.drafts ??= createDrafts(memoryStorage());
    return value;
  },
}));

/** A row a person presses: React Native's, or the form's system button. */
const pressable = (node: ReactTestInstance) =>
  node.type === ("Pressable" as never) || node.type === ("Button" as never);
/** What VoiceOver says for a pressable row, from its props or its form modifiers. */
const spoken = (node: ReactTestInstance): string =>
  node.props.accessibilityLabel ?? modifierOf(node.props, "accessibilityLabel") ?? node.props.label;
/** The words a view shows: its own text, or its first text's, as a form row wraps them. */
const shown = (node: ReactTestInstance | undefined) =>
  node?.findAll((each) => each.type === ("Text" as never))[0]?.children.join("");
/** Pull to refresh on the profile's form. */
const pull = (root: ReactTestInstance) =>
  act(async () =>
    (
      modifierOf(
        root.find(
          (node) => node.type === ("Form" as never) && !!modifierOf(node.props, "refreshable"),
        ).props,
        "refreshable",
      ) as () => Promise<void>
    )(),
  );

const botId = "pip";

/** What a profile reads of the bot's settings, unless a test says otherwise. */
const SETTINGS = {
  model: { text: "demo/one", cut: false },
  hasOwnModel: true,
  fast: false as boolean | null,
  gatewayFast: null,
  effort: { text: "", cut: false },
};

/**
 * Pip listed on a connection that reads, or with `admin` one that writes and manages, its bots
 * read on it, and the client's reads of a profile answered here: the settings above, no
 * instructions, no skills, and no model in a list of models to name one by.
 */
function fixture(admin = false) {
  const stamp = { gatewayId: "gateway", target: 1 };
  const connectedAt = 1_000;
  const read = { ...stamp, connectedAt };
  const state = connected();
  const client = Object.assign(
    plainClient({
      ...state,
      connection: {
        ...state.connection,
        ...stamp,
        connectedAt,
        scopes: admin
          ? ["operator.read", "operator.write", "operator.approvals", "operator.admin"]
          : ["operator.read"],
        canOperate: admin,
        canAnswer: admin,
        canApprove: admin,
        canManage: admin,
      },
      bots: [plainBot(botId, "Pip", { theme: "Research", model: "demo/one" })],
      discovery: { ...initialState.discovery, status: "ready", tasksRead: read, botsRead: read },
    }),
    {
      refreshProfileBot: vi.fn(async (_bot: string, _stamp: unknown, _why?: string) => {}),
      readProfileSettings: vi.fn(async (_bot: string, _stamp: unknown) => SETTINGS),
      readProfileInstruction: vi.fn(
        async (
          _bot: string,
          _stamp: unknown,
          _name: string,
        ): Promise<{
          text: string;
          cut: boolean;
        } | null> => null,
      ),
      readProfileSkills: vi.fn(async (_bot: string, _stamp: unknown) => ({
        rows: [] as unknown[],
        truncated: false,
      })),
      readProfileSkillCard: vi.fn(async (_bot: string, _stamp: unknown, _key: string) => ({
        text: "",
        cut: false,
      })),
      readProfileSkillFile: vi.fn(async (_bot: string, _stamp: unknown, _path: string) => ({
        text: "",
        cut: false,
      })),
      readProfileModel: vi.fn(
        async (
          _bot: string,
          _stamp: unknown,
          _ref: { provider: string; model: string },
        ): Promise<{
          provider: string;
          id: string;
          name: string;
          available: boolean;
          levels: unknown[];
          defaultLevel: string | null;
          supportsFast: boolean;
        } | null> => null,
      ),
    },
  );
  const open = async () => gatewayStamp(client.state.connection);
  return { client, open };
}
/** What the client answers that no test of the profile answers itself. */
const refuse = async (_command: BridgeCommand): Promise<never> => {
  throw new Error("Not answered here.");
};

it("F-242: a repeated read joins the first, a changed selection drops it, and a failure can be retried", async () => {
  const read = createProfileReader();
  const first = deferred<string>();
  const load = vi.fn(() => first.promise);
  let selection = "pip";
  const one = read("notes", "pip", () => selection === "pip", load);
  const same = read("notes", "pip", () => selection === "pip", load);
  await Promise.resolve();
  expect(load).toHaveBeenCalledTimes(1);
  expect(same).toBe(one);
  selection = "marlow";
  const otherLoad = vi.fn(async () => "second");
  const two = read("notes", "marlow", () => selection === "marlow", otherLoad);
  expect(otherLoad).not.toHaveBeenCalled();
  const rejected = expect(one).rejects.toThrow("connection changed");
  first.resolve("first");
  await rejected;
  await expect(two).resolves.toBe("second");

  await expect(
    read(
      "notes",
      "marlow",
      () => true,
      async () => {
        throw new Error("refused");
      },
    ),
  ).rejects.toThrow("refused");
  await expect(
    read(
      "notes",
      "marlow",
      () => true,
      async () => "retry",
    ),
  ).resolves.toBe("retry");
  const stale = vi.fn(async () => "stale");
  await expect(read("notes", "pip", () => false, stale)).rejects.toThrow("connection changed");
  expect(stale).not.toHaveBeenCalled();
});

it("#1378: a profile under another page or left asks for nothing, lets the reads queued behind it go on, and reads once when shown again", async () => {
  const { client, open } = fixture();
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    runtime.mockReturnValue({ client, send: refuse, redact: String, redactExcerpt: String });
    const reader = createProfileReader();
    // Another profile's settings read is out: this one's queues behind it.
    const elsewhere = () => {
      const held = deferred<void>();
      void reader(
        "settings",
        "elsewhere",
        () => true,
        () => held.promise,
      );
      return held;
    };
    const draw = (visible: boolean) =>
      act(async () => {
        const tree = createElement(
          ThemeContext.Provider,
          { value: themeFor("light") },
          createElement(BotProfile, {
            bot: client.state.bots[0]!,
            state: client.state,
            stamp,
            left: 0,
            reader,
            visible,
            onBack: vi.fn(),
            onRoutines: vi.fn(),
            onUsage: vi.fn(),
            onFiles: vi.fn(),
            onDelete: vi.fn(),
          }),
        );
        if (view) view.update(tree);
        else view = create(tree);
      });
    const settings = vi.mocked(client.readProfileSettings);

    let held = elsewhere();
    await draw(true);
    expect(settings).not.toHaveBeenCalled();
    await draw(false);
    const next = vi.fn(async () => "next");
    const after = reader("settings", "otto", () => true, next);
    await act(async () => held.resolve());
    await expect(after).resolves.toBe("next");
    expect(settings).not.toHaveBeenCalled();
    await draw(true);
    await act(() => until(() => settings.mock.calls.length === 1));
    await draw(false);
    await draw(true);
    expect(settings).toHaveBeenCalledTimes(1);

    held = elsewhere();
    await pull(view!.root);
    expect(client.refreshProfileBot).toHaveBeenCalledTimes(2);
    await act(async () => view!.unmount());
    view = undefined;
    await act(async () => held.resolve());
    expect(settings).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => view?.unmount());
  }
});

it("F-211: a refused read of the notes says only that they couldn't load, never the refusal's words", () => {
  expect(profileIssue("Refused with private detail", "notes")).toBe("Couldn't load notes.");
});

async function fileRules() {
  const { client, open } = fixture(true);
  const shown = { ...(await open()), connectedAt: client.state.connection.connectedAt };
  const saved = (deny: string[], writeOnly: string[]) =>
    client.store.update((state) => ({
      ...state,
      bots: [{ ...state.bots[0]!, rules: { deny, writeOnly, status: { deny: {} } } }],
    }));
  saved(["shell"], []);
  const paths = ["one.md", "two.md"];
  const send = vi.fn(async (command: BridgeCommand) => {
    if (command.type === "listWorkspace")
      return { entries: paths.map((path) => ({ path, name: path, kind: "file" })) };
    if (command.type === "removeAllowedAction") return;
    if (command.type !== "setBotRules" || !command.rules?.writeOnly) return refuse(command);
    saved(command.rules.deny, command.rules.writeOnly);
  });
  runtime.mockReturnValue({ client, send, redactExcerpt: String });
  function Rules() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(ProfileRules, {
      bot: state.bots[0]!,
      agent: "claude",
      decides: undefined,
      name: "Pip",
      shown,
      offer: undefined,
      state,
    });
  }
  const view = await mount(
    createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Rules)),
  );
  const button = (id: string) => view.root.findByProps({ testID: id });
  const press = (id: string) => act(async () => button(id).props.onPress({ nativeEvent: {} }));
  const ticks = () => paths.map((path) => spoken(button(`profile-rule-file-${path}`)));
  const save = () => button("profile-rules-files-save");
  for (const path of paths) await press(`profile-rule-file-${path}`);
  return { client, view, saved, send, press, ticks, save };
}

it("#7337: saved answers name their original computer and flag file changes while Only these files is on", async () => {
  const { client, view, send } = await fileRules();
  const file = { kind: "file_change", path: "/work/one.md" } as const;
  const command = { kind: "command", command: "git status", on: "studio" } as const;
  const answer = (index: number) => view.root.findByProps({ testID: `profile-allowed-${index}` });
  const row = (index: number) =>
    answer(index)
      .findAll((node) => node.type === ("Text" as never))
      .map((node) => node.props.children)
      .join(" ");
  const bot = client.state.bots[0]!;
  await act(async () => {
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, computer: "Garden Mac" },
      bots: [{ ...bot, worksOn: "studio", allowed: [file] }],
    }));
  });
  expect(row(0)).toContain("Only on Garden Mac");
  expect(row(0)).toContain("This answer doesn’t apply while Only these files is on.");
  await act(async () => {
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, computer: "this computer" },
      workMachines: [{ id: "studio", name: "Studio Mac", connected: true, lastSeenAt: 1 }],
      bots: [{ ...state.bots[0]!, allowed: [file, command, { ...command, on: "gone" }] }],
    }));
  });
  expect(row(0)).toContain("Only on another computer");
  expect(row(1)).toContain("Only on Studio Mac");
  expect(row(1)).not.toContain("doesn’t apply");
  expect(row(2)).toContain("Only on another computer");
  expect(row(2)).not.toContain("gone");
  await act(async () =>
    answer(1).parent!.findByProps({ label: "Remove" }).props.onPress({ nativeEvent: {} }),
  );
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "removeAllowedAction", action: command }),
  );
  const { rules: _, ...plain } = bot;
  await act(async () => {
    client.store.update((state) => ({ ...state, bots: [{ ...plain, allowed: [file] }] }));
  });
  expect(row(0)).not.toMatch(/Only on|doesn’t apply/);
});

it("#7161: adding a rule keeps both ticks until the files are saved", async () => {
  const { press, ticks, save, send } = await fileRules();
  await press("profile-rule-add-web");
  expect(ticks()).toEqual(["one.md, chosen", "two.md, chosen"]);
  await act(async () => save().props.onPress({ nativeEvent: {} }));
  expect(modifierOf(save().props, "disabled")).toBe(true);
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({
      rules: { deny: ["shell", "web"], writeOnly: ["one.md", "two.md"] },
    }),
  );
});

it("#7161: removing another rule keeps both ticks", async () => {
  const { view, ticks, send } = await fileRules();
  await act(async () =>
    view.root.findAllByProps({ label: "Remove" })[0]!.props.onPress({ nativeEvent: {} }),
  );
  expect(send).toHaveBeenLastCalledWith(
    expect.objectContaining({ rules: { deny: [], writeOnly: [] } }),
  );
  expect(ticks()).toEqual(["one.md, chosen", "two.md, chosen"]);
});

it("#7161: changing the saved files elsewhere replaces the ticks", async () => {
  const { saved, ticks, save, send } = await fileRules();
  const latePress = save().props.onPress;
  await act(async () => saved(["shell"], ["two.md"]));
  expect(ticks()).toEqual(["one.md", "two.md, chosen"]);
  await act(async () => latePress());
  expect(send).toHaveBeenCalledTimes(1);
  await act(async () => saved(["shell"], []));
  expect(ticks()).toEqual(["one.md", "two.md"]);
});

it("#7161: a refused file save keeps both ticks for retry after another rule is saved", async () => {
  const { send, save, ticks, press, view } = await fileRules();
  send.mockRejectedValueOnce(new Error("Refused"));
  await act(async () => save().props.onPress({ nativeEvent: {} }));
  expect(view.root.findByProps({ testID: "profile-rules-failure" })).toBeDefined();
  expect(ticks()).toEqual(["one.md, chosen", "two.md, chosen"]);
  await press("profile-rule-add-web");
  expect(ticks()).toEqual(["one.md, chosen", "two.md, chosen"]);
  expect(modifierOf(save().props, "disabled")).toBe(false);
});

it.each(["ask", "full"] as const)(
  "#4553: removing an allowance describes %s permissions",
  async (permissions) => {
    const { client, open } = fixture(true);
    const action = { kind: "command", command: "git status" } as const;
    const send = vi.fn(async (_command: BridgeCommand) => ({ entries: [] }));
    runtime.mockReturnValue({ client, send, redactExcerpt: String });
    const view = await mount(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(ProfileRules, {
          agent: "claude",
          decides: undefined,
          name: "Pip",
          bot: { ...client.state.bots[0]!, permissions, allowed: [action] },
          shown: { ...(await open()), connectedAt: client.state.connection.connectedAt },
          offer: undefined,
          state: client.state,
        }),
      ),
    );
    const off = "Pip never asks: Ask before changes is off.";
    expect(JSON.stringify(view.toJSON())).toContain(
      permissions === "full" ? off : "Remove one and Pip asks again.",
    );
    await act(async () =>
      view.root.findByProps({ label: "Remove" }).props.onPress({ nativeEvent: {} }),
    );
    expect(send).toHaveBeenLastCalledWith({
      type: "removeAllowedAction",
      action,
      botId,
      stamp: await open(),
    });
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenLastCalledWith(
      permissions === "full" ? `Removed. ${off}` : "Pip asks again next time",
    );
  },
);

it.each([
  ["kiro", "Kiro decides by itself when it asks, whatever is on this list.", "Removed"],
  [
    "claude",
    "Pip never asks: Ask before changes is off.",
    "Removed. Pip never asks: Ask before changes is off.",
  ],
] as const)(
  "#5801: a bot's Rules on %s says what is allowed without asking in the Mac's words",
  async (agent, lead, removed) => {
    const { client, open } = fixture(true);
    const action = { kind: "command", command: "git status" } as const;
    client.store.update((state) => ({
      ...state,
      bots: [{ ...state.bots[0]!, permissions: "full", allowed: [action] }],
      accounts: {
        ...state.accounts,
        bindings: [{ botId, provider: agent, model: null } as BotBinding],
      },
      engineAgents: [
        { agent: "kiro", canAskFirst: false },
        { agent: "claude", canAskFirst: true },
      ] as NonNullable<ClawtrateState["engineAgents"]>,
    }));
    const send = vi.fn(async (command: BridgeCommand) =>
      command.type === "listWorkspace"
        ? { entries: [] }
        : command.type === "removeAllowedAction"
          ? undefined
          : refuse(command),
    );
    runtime.mockReturnValue({ client, send, redact: String, redactExcerpt: String });
    const stamp = await open();
    const view = await mount(
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(BotProfile, {
          bot: client.state.bots[0]!,
          state: client.state,
          stamp,
          opensOn: "rules",
          left: 0,
          reader: createProfileReader(),
          visible: true,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
          onDelete: vi.fn(),
        }),
      ),
    );
    expect(JSON.stringify(view.toJSON())).toContain(`Answered with Always allow. ${lead}`);
    await act(async () =>
      view.root.findByProps({ label: "Remove" }).props.onPress({ nativeEvent: {} }),
    );
    expect(send).toHaveBeenLastCalledWith({
      type: "removeAllowedAction",
      action,
      botId,
      stamp,
    });
    expect(AccessibilityInfo.announceForAccessibility).toHaveBeenLastCalledWith(removed);
  },
);

it("F-242: a profile and its destinations belong to the bot and gateway they opened on", async () => {
  const { client, open } = fixture();
  try {
    const stamp = await open();
    const state = client.state;
    const route: ProfileRoute = { ...stamp, name: "profile", botId, page: "overview" };
    expect(back(route)).toEqual({ name: "bot", botId });
    for (const page of ["files", "usage"] as const) expect(back({ ...route, page })).toEqual(route);
    const routines: RoutinesRoute = { ...stamp, name: "routines", botId, id: null, profile: route };
    expect(back(routines)).toEqual(route);
    expect(back({ ...routines, id: "morning" })).toEqual(routines);
    expect(panesFor(route, false)).toEqual({ list: null, chat: "profile" });
    expect(panesFor(route, true)).toEqual({ list: "bot", chat: "profile" });
    expect(back({ ...route, fromHome: true })).toBe(HOME);
    expect(panesFor({ ...route, fromHome: true }, true)).toEqual({ list: "home", chat: "profile" });
    expect(profileConnection(state, stamp, botId)).toBe(state.connection.connectedAt);
    for (const connection of [
      { ...state.connection, gatewayId: "replacement" },
      { ...state.connection, target: stamp.target + 1 },
    ]) {
      const changed: ClawtrateState = { ...state, connection };
      expect(profileConnection(changed, stamp, botId)).toBeNull();
      expect(settled(route, changed)).toEqual({ name: "bot", botId });
    }
    const removed = { ...state, bots: [] };
    expect(profileConnection(removed, stamp, botId)).toBeNull();
    expect(settled(route, removed)).toBe(HOME);
  } finally {
    client.stop();
  }
});

it("F-040 F-361: an instruction excerpt hides a credential piece at the core bound", async () => {
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token: "token-prefix-tail" }));
  {
    // The file as core reads it: cut at its bound of 64 KiB, inside the credential.
    const content = "a".repeat(65_522) + " token-prefix-tail";
    const value = { text: cutText(content, 64 * 1024), cut: true };
    expect(value.text).not.toBe(content);
    expect(
      profileWords(value!, { redact: secrets.redact, redactExcerpt: secrets.excerpt }),
    ).toMatch(/ •••…$/);
    expect(
      profileWords(
        { text: "A token-prefix-tail\u202e label", cut: false },
        {
          redact: secrets.redact,
          redactExcerpt: secrets.excerpt,
        },
      ),
    ).toBe("A ••• label");
    // A direction control inside a credential doesn't hide it.
    expect(
      profileWords(
        { text: "A token-prefix\u202e-tail label", cut: false },
        { redact: secrets.redact, redactExcerpt: secrets.excerpt },
      ),
    ).toBe("A ••• label");
  }
});

it("F-034 F-627 #4575: the profile restores a draft only for the same bot and warns if its job changed during a reconnect", async () => {
  const { client, open } = fixture();
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    const first = "Plans the week.";
    const edited = "Plans the week and the weekend.";
    const reader = createProfileReader();
    const slow = deferred<{ job: string; stamp: typeof stamp }>();
    const read = vi.fn(async () => ({ job: first, stamp }));
    const write = vi.fn(async (job: string) => ({ job }));
    const send = (command: BridgeCommand) =>
      command.type === "readBotJob"
        ? read()
        : command.type === "setBotJob"
          ? write(command.job)
          : refuse(command);
    runtime.mockReturnValue({ client, send, redact: String, redactExcerpt: String });
    // draw supplies the roster from each hello, including the interval before the new one arrives.
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    const bot = client.state.bots[0]!;
    const route: ProfileRoute = { ...stamp, botId: bot.id, name: "profile", page: "overview" };
    const hello = { ...client.state.connection, scopes: ["operator.admin"], canManage: true };
    const draw = async (
      connection: typeof hello,
      rosterAt = connection.connectedAt,
      visible = true,
      visiting = route,
    ) => {
      const listed = { ...bot, id: visiting.botId };
      client.store.update((state) => ({
        ...state,
        connection,
        bots: [listed],
        discovery: { ...state.discovery, botsRead: { ...visiting, connectedAt: rosterAt } },
      }));
      expect(settled(visiting, client.state)).toBe(visiting);
      const element = createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(BotProfile, {
          bot: listed,
          state: client.state,
          stamp: visiting,
          reader,
          visible,
          left: 0,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
          onDelete: vi.fn(),
        }),
      );
      await act(async () => {
        if (view) view.update(element);
        else view = create(element);
      });
    };
    const find = (id: string) =>
      view!.root.findAll((n) => typeof n.type === "string" && n.props.testID === id)[0];
    const press = (id: string) => act(async () => find(id)!.props.onPress({ nativeEvent: {} }));
    const field = () => find("bot-job-field");
    await draw(hello);
    await press("bot-job-change");
    await act(async () => field()!.props.onChangeText(edited));
    const oldSave = find("bot-job-save")!.props.onPress;
    read.mockImplementationOnce(() => slow.promise);
    const waiting = () => {
      expect(field()?.props.value).toBe(edited);
      expect(find("bot-job-save")?.props.disabled).toBe(true);
    };
    await draw({ ...hello, status: "reconnecting", gatewayId: null, canManage: false, scopes: [] });
    waiting();
    const next = { ...hello, connectedAt: hello.connectedAt! + 1 };
    await draw(next, hello.connectedAt);
    expect(read).toHaveBeenCalledTimes(1);
    waiting();
    await draw(next);
    waiting();
    await act(async () => slow.resolve({ job: first, stamp }));
    expect(field()?.props.value).toBe(edited);
    await act(async () => oldSave({ nativeEvent: {} }));
    expect(write).not.toHaveBeenCalled();
    const save = find("bot-job-save")!.props.onPress;
    await act(async () => {
      save({ nativeEvent: {} });
      save({ nativeEvent: {} });
    });
    await act(async () => save({ nativeEvent: {} }));
    expect(write).toHaveBeenCalledExactlyOnceWith(edited);
    expect(find("bot-job-value")?.props.children).toBe(edited);

    await press("bot-job-change");
    await act(async () => field()!.props.onChangeText("An unsaved edit."));
    read.mockResolvedValueOnce({ job: "Someone else's change.", stamp });
    const changed = { ...next, connectedAt: next.connectedAt + 1 };
    await draw(changed);
    expect(field()?.props.value).toBe("An unsaved edit.");
    expect(field()?.props.autoFocus).toBe(false);
    expect(JSON.stringify(view!.toJSON())).toContain("The saved job changed.");
    expect(find("bot-job-value")?.props.children).toBe("Someone else's change.");
    await act(async () =>
      find("bot-job")!.findByProps({ label: "Cancel" }).props.onPress({ nativeEvent: {} }),
    );
    await act(async () => alert.mock.lastCall![2].at(-1)!.onPress!());
    expect(field()).toBeUndefined();
    expect(find("bot-job-value")?.props.children).toBe("Someone else's change.");
    await press("bot-job-change");
    await act(async () => field()!.props.onChangeText(edited));
    const left = find("bot-job-save")!.props.onPress;
    await draw(changed, changed.connectedAt, false);
    expect(field()).toBeUndefined();
    await act(async () => left({ nativeEvent: {} }));
    await draw(changed);
    expect(field()?.props.value).toBe(edited);
    await draw({ ...changed, scopes: ["operator.read"], canManage: false });
    expect(field()).toBeUndefined();
    await draw(changed);
    expect(field()).toBeUndefined();
    for (const visiting of [
      { ...route, gatewayId: "another-gateway" },
      { ...route, botId: "another-bot" },
    ]) {
      const prior = find("bot-job-value")!.props.children as string;
      await press("bot-job-change");
      await act(async () => field()!.props.onChangeText("Only in this profile."));
      const oldField = field()!.props.onChangeText;
      const saveHere = find("bot-job-save")!.props.onPress;
      // Even the same saved text on the new profile cannot inherit the old field.
      read.mockResolvedValueOnce({ job: prior, stamp: visiting });
      await draw(
        { ...changed, gatewayId: visiting.gatewayId },
        changed.connectedAt,
        true,
        visiting,
      );
      expect(find("bot-job-value")?.props.children).toBe(prior);
      expect(field()).toBeUndefined();
      await press("bot-job-change");
      await act(async () => {
        oldField("Late typing.");
        saveHere({ nativeEvent: {} });
      });
      expect(field()?.props.value).toBe(prior);
      await draw(changed);
      expect(field()?.props.value).toBe("Only in this profile.");
      await act(async () =>
        find("bot-job")!.findByProps({ label: "Cancel" }).props.onPress({ nativeEvent: {} }),
      );
      await act(async () => alert.mock.lastCall![2].at(-1)!.onPress!());
    }
    expect(write).toHaveBeenCalledTimes(1);
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
  }
});

it("F-038: the profile shows confirmed and unfinished rename warnings for the current name and gateway", async () => {
  const { client, open } = fixture();
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    const state = client.state;
    const bot = state.bots[0]!;
    const line = {
      botId: bot.id,
      from: "Old",
      to: bot.name,
      stamp,
      run: "rename",
      whose: "person",
      source: null,
      status: "renamed",
      reason: null,
      after: null,
      error: "Undo and the rename count may be missing.",
    } as const;
    const reader = createProfileReader();
    const secrets = createSecrets();
    runtime.mockReturnValue({
      client,
      send: refuse,
      redact: secrets.redact,
      redactExcerpt: secrets.excerpt,
    });
    const draw = (names: NonNullable<ClawtrateState["botNames"]>) =>
      createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(BotProfile, {
          bot,
          state: { ...state, botNames: names },
          stamp,
          reader,
          visible: true,
          left: 0,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
          onDelete: vi.fn(),
        }),
      );
    await act(async () => {
      view = create(draw([line]));
    });
    const warnings = () =>
      view!.root.findAll(
        (n) => typeof n.type === "string" && n.props.testID === "profile-rename-warning",
      );
    expect(warnings()[0]?.props.children).toBe(line.error);
    const partial = {
      ...line,
      from: bot.name,
      to: "Maple",
      status: "failed",
      error: halfWords("Maple", bot.name, "rename"),
    } as const;
    await act(async () => view!.update(draw([partial])));
    expect(warnings()[0]?.props.children).toBe(partial.error);
    for (const unrelated of [
      { ...line, to: "Other" },
      { ...line, stamp: { ...stamp, target: stamp.target + 1 } },
      { ...line, error: null },
      { ...partial, from: "Other" },
      { ...partial, stamp: { ...stamp, target: stamp.target + 1 } },
    ]) {
      await act(async () => view!.update(draw([unrelated])));
      expect(warnings()).toHaveLength(0);
    }
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
  }
});

it("F-040 F-211 F-242 F-361: renders partial reads, opens documents, refreshes and uses the Duo pane edge", async () => {
  const { client, open } = fixture();
  const secrets = createSecrets();
  const token = "private-fixture-token";
  secrets.learn("connection", JSON.stringify({ token }));
  const hash = "f".repeat(64);
  const modifiedAt = 1_700_000_000_000;
  // What the bot is for, its notes and its two root files, which the profile reads through the
  // session.
  const send = vi.fn(async (command: BridgeCommand) => {
    if (command.type === "readBotJob")
      return { job: `Plan with ${token}`, stamp: gatewayStamp(client.state.connection) };
    if (command.type === "listMemory")
      return {
        files: [{ path: "memory/review.md", hash, modifiedAt }],
        notesError: null,
        truncated: false,
      };
    if (command.type === "readMemory")
      return {
        path: command.path,
        hash,
        modifiedAt,
        content: command.path === "memory/review.md" ? "Review notes." : `Plan with ${token}`,
      };
    return refuse(command);
  });
  runtime.mockReturnValue({
    client,
    send,
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
  });
  // The settings wait until the test lets them go.
  const first = deferred<typeof SETTINGS>();
  client.readProfileSettings.mockImplementation(() => first.promise);
  // The personality is refused, its reason carrying the credential.
  const instruction = async (_bot: string, _stamp: unknown, name: string) => {
    if (name === "SOUL.md") throw new Error(token);
    return { text: `Plan with ${token}`, cut: false };
  };
  client.readProfileInstruction.mockImplementation(instruction);
  client.readProfileSkills.mockResolvedValue({
    rows: [
      {
        key: "demo",
        name: { text: "Demo", cut: false },
        description: { text: "Find notes", cut: false },
        enabled: true,
        hasCard: false,
        path: "skills/demo/SKILL.md",
      },
    ],
    truncated: false,
  });
  client.readProfileSkillFile.mockResolvedValue({ text: "Search the notes.", cut: false });
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    const read = createProfileReader();
    const onBack = vi.fn();
    const onRoutines = vi.fn();
    const onUsage = vi.fn();
    const onFiles = vi.fn();
    function Live() {
      const state = useSyncExternalStore(client.store.subscribe, client.store.get);
      return createElement(BotProfile, {
        bot: state.bots[0]!,
        state,
        stamp,
        left: 480,
        reader: read,
        visible: true,
        onBack,
        onRoutines,
        onUsage,
        onFiles,
        onDelete: vi.fn(),
      });
    }
    await act(async () => {
      view = create(
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Live)),
      );
    });
    const node = (name: string, matches: (node: ReactTestInstance) => boolean) =>
      view!.root.find(
        (node) =>
          typeof node.type === "string" &&
          node.type === (name as ReactTestInstance["type"]) &&
          matches(node),
      );
    const press = (match: (node: ReactTestInstance) => boolean) =>
      act(async () =>
        view!.root
          .find((node) => pressable(node) && match(node))
          .props.onPress({ nativeEvent: {} }),
      );
    const backDetail = () =>
      act(async () =>
        node("BackButton", (node) => node.props.label === "Back to profile").props.onPress({
          nativeEvent: {},
        }),
      );
    const tree = () =>
      JSON.stringify(view!.toJSON(), (key, value: unknown) =>
        key === "refreshControl" ? undefined : value,
      );
    // The Model section's header names it while Effort loads, and once it is read (#1947, #2210).
    expect(tree()).toContain("Loading ");
    expect(tree()).toContain("Loading effort…");
    expect(tree()).toContain("demo/one");
    expect(tree()).toContain("profile-section-Model");
    await act(async () =>
      first.resolve({
        model: { text: "", cut: false },
        hasOwnModel: false,
        fast: null,
        gatewayFast: null,
        effort: { text: "medium", cut: false },
      }),
    );
    expect(tree()).toContain("Medium");
    expect(tree()).toContain("profile-section-Model");
    expect(tree()).toContain("Couldn't load personality.");
    expect(tree()).not.toContain(token);
    client.readProfileInstruction.mockResolvedValue({ text: `Plan with ${token}`, cut: false });
    await press((node) => spoken(node) === "Try again");
    expect(tree()).toContain("profile-SOUL.md");
    // #2433: the first level names each file as the desktop does; its file name is one level down.
    const rowNames = view!.root.findAll(pressable).map((node) => String(spoken(node)));
    expect(rowNames).toEqual(
      expect.arrayContaining([
        "How it works",
        "Personality",
        expect.stringMatching(/^What Pip remembers, /),
        expect.stringMatching(/^What Pip knows about you, /),
      ]),
    );
    expect(rowNames.filter((name) => /\b(AGENTS|SOUL|MEMORY|USER)\.md\b/.test(name))).toEqual([]);

    const count = client.readProfileSettings.mock.calls.length;
    await pull(view!.root);
    expect(client.readProfileSettings.mock.calls).toHaveLength(count + 1);
    expect(
      node("SafeAreaView", (node) => node.props.testID === "bot-profile").props.style
        .backgroundColor,
    ).toBe(themeFor("dark").c.bg);
    expect(node("Button", (node) => node.props.testID === "profile-AGENTS.md")).toBeTruthy();
    await press((node) => node.props.testID === "profile-AGENTS.md");
    expect(tree()).toContain("Plan with •••");
    expect(node("Text", (node) => node.props.testID === "profile-file-name").children).toEqual([
      "Kept in the bot's workspace as AGENTS.md.",
    ]);
    expect(tree()).not.toContain(token);

    const [front] = swipeHandlers(view!.root);
    const swipe = await startSwipe(front!, { x: 488 });
    expect(swipe.captured).toBe(true);
    await swipe.release(220);
    expect(tree()).not.toContain("profile-detail");

    await press((node) => String(spoken(node)).startsWith("memory/review.md, "));
    await act(() => until(() => tree().includes("Review notes.")));
    // #1649: a note opened from the profile's own list keeps its path as its title.
    expect(
      view!.root
        .findAll(
          (node) => node.type === ("View" as never) && node.props.accessibilityRole === "header",
        )
        .at(-1)!.props.accessibilityLabel,
    ).toBe("memory/review.md");
    await backDetail();
    await press((node) => spoken(node) === "Demo, On · Find notes");
    await act(() =>
      until(
        () =>
          client.readProfileSkillFile.mock.calls.length > 0 ||
          tree().includes("This file is empty."),
      ),
    );
    expect(client.readProfileSkillFile.mock.calls.map(([bot, , path]) => [bot, path])).toEqual([
      [botId, "skills/demo/SKILL.md"],
    ]);
    await act(() => until(() => tree().includes("Search the notes.")));
    const heading = node(
      "View",
      (node) =>
        node.props.accessibilityRole === "header" && node.props.accessibilityLabel === "Demo",
    );
    expect(
      heading.findByType("Text" as ReactTestInstance["type"]).props.numberOfLines,
    ).toBeUndefined();
    await backDetail();
    for (const [id, callback] of [
      ["routines", onRoutines],
      ["usage", onUsage],
      ["files", onFiles],
    ] as const) {
      await press((node) => node.props.testID === `profile-${id}`);
      expect(callback).toHaveBeenCalledOnce();
    }
    expect(send.mock.calls.filter(([command]) => command.type.startsWith("write"))).toEqual([]);
  } finally {
    await act(async () => view?.unmount());
    client.stop();
  }
});

it.each([true, false])(
  "F-043 F-042: a mounted profile edits advertised effort with catalogue available=%s, shows the model as information and preserves the configured account",
  checkProfileEffort,
);

async function checkProfileEffort(available: boolean) {
  const { client, open } = fixture(true);
  const boundModel = "demo/one@demo:work";
  // The bot's own settings: the list of bots reports demo/one; only its settings carry the
  // shared account. `defaults` stands in for a bot with no model of its own.
  let entry: { model: string; thinkingDefault?: string } = {
    model: boundModel,
    thinkingDefault: "low",
  };
  let own = true;
  client.readProfileSettings.mockImplementation(async () => ({
    model: { text: entry.model, cut: false },
    hasOwnModel: own,
    fast: null,
    gatewayFast: null,
    effort: { text: entry.thinkingDefault ?? "", cut: false },
  }));
  // demo/one's levels, named only when it is available; `levels` null when it isn't listed.
  let levels: string[] | null = ["low", "high"];
  client.readProfileModel.mockImplementation(async (_bot, _stamp, ref) =>
    levels === null || ref.provider !== "demo" || ref.model !== "one"
      ? null
      : {
          provider: "demo",
          id: "one",
          name: available ? "Demo One" : "one",
          available,
          levels,
          defaultLevel: null,
          supportsFast: false,
        },
  );
  // How a save is answered: acknowledged with nothing changed, applied, or refused when the
  // bot's model is no longer the one the choice was for.
  let saves: "acknowledged" | "applied" = "acknowledged";
  const send = vi.fn(async (command: BridgeCommand) => {
    if (command.type !== "setBotEffort") return refuse(command);
    if (entry.model.split("@")[0] !== `${command.provider}/${command.model}`)
      throw new Error("The bot's model has changed since its settings were read.");
    if (saves === "applied") entry = { ...entry, thinkingDefault: command.effort };
  });
  runtime.mockReturnValue({
    client,
    send,
    redact: (s: string) => s,
    redactExcerpt: (s: string) => s,
  });
  let view: ReactTestRenderer | undefined;
  const read = createProfileReader();
  try {
    const stamp = await open();
    const state = client.state;
    const bot = state.bots[0]!;
    const normal = {
      bot,
      state,
      stamp,
      left: 0,
      reader: read,
      visible: true,
      onBack: vi.fn(),
      onRoutines: vi.fn(),
      onUsage: vi.fn(),
      onFiles: vi.fn(),
      onDelete: vi.fn(),
    };
    const draw = async (props: Partial<typeof normal> = {}) => {
      const tree = createElement(
        ThemeContext.Provider,
        { value: themeFor("light") },
        createElement(BotProfile, { ...normal, ...props }),
      );
      await act(async () => {
        if (view) view.update(tree);
        else view = create(tree);
      });
    };
    const hosts = (id: string) =>
      view!.root.findAll((n) => typeof n.type === "string" && n.props.testID === id);
    const change = () => hosts("profile-effort");
    const modelName = () => shown(hosts("profile-model-value")[0]);
    const choices = () => hosts("profile-effort-choice");
    const press = async (n: ReactTestInstance) =>
      act(async () => n.props.onPress({ nativeEvent: {} }));
    const pick = async (n: ReactTestInstance) =>
      act(async () =>
        view!.root
          .findByType("Picker" as never)
          .props.onSelectionChange(modifierOf(n.props, "tag")),
      );
    for (const changed of [
      { bot: { ...bot, id: "other" } },
      { stamp: { ...stamp, gatewayId: "elsewhere" } },
      { bot: { ...bot, model: "demo/two" } },
      { state: { ...state, connection: { ...state.connection, canManage: false } } },
      { visible: false },
    ]) {
      await draw();
      // #2433: the Effort row itself opens the choices; there is no second button for it.
      // #3451: it is the system's menu, with the system's chevrons.
      expect(change()).toHaveLength(1);
      expect(change()[0]!.type).toBe("Menu");
      expect(modifierOf(change()[0]!.props, "accessibilityLabel")).toBe("How hard it thinks, Low");
      expect(
        change()[0]!
          .findAllByType("Image" as never)
          .map((each) => each.props.systemName),
      ).toEqual(["chevron.up.chevron.down"]);
      expect(view!.root.findAll((n) => n.props.accessibilityLabel === "Change effort")).toEqual([]);
      // The name stays a heading of its own, outside any button, so VoiceOver's Headings rotor
      // still stops on it (#1947): a button reads its contents as one element.
      const effortHeading = view!.root.find(
        (n) =>
          n.type === ("Text" as ReactTestInstance["type"]) &&
          ((modifierOf(n.props, "accessibilityAddTraits") ?? []) as string[]).includes(
            "isHeader",
          ) &&
          n.children.join("") === "How hard it thinks",
      );
      for (let up = effortHeading.parent; up; up = up.parent)
        expect(["Button", "Menu"]).not.toContain(up.type);
      // Its levels in the system's inline picker, which checks the one that is set.
      const picker = view!.root.findByType("Picker" as never);
      expect(modifierOf(picker.props, "pickerStyle")).toBe("inline");
      expect(choices().map((n) => [n.props.children, modifierOf(n.props, "tag")])).toEqual([
        ["Low", "low"],
        ["High", "high"],
      ]);
      expect(picker.props.selection).toBe("low");
      const stale = picker.props.onSelectionChange;
      await draw(changed);
      expect(change()).toHaveLength(0);
      expect(choices()).toHaveLength(0);
      await act(async () => stale("high"));
      expect(send.mock.calls.filter(([c]) => c.type === "setBotEffort")).toEqual([]);
    }
    await draw();
    // #2805: over a gateway the phone has no picker for a bot's model, so its row reads as
    // information: a muted name, as read-only rows have, and nothing to press.
    const modelRow = hosts("profile-model-value")[0]!;
    expect(modifierOf(modelRow.findByType("Text" as never).props, "foregroundStyle")).toBe(
      themeFor("light").c["text-muted"],
    );
    expect(modifierOf(hosts("profile-model-label")[0]!.props, "accessibilityAddTraits")).toEqual([
      "isHeader",
    ]);
    for (let up = modelRow.parent; up; up = up.parent)
      expect(pressable(up) || !!up.props.onPress).toBe(false);
    expect(modelName()).toBe(available ? "Demo One" : "one");
    const reads = client.readProfileSettings.mock.calls.length;
    // An acknowledged write alone doesn't establish the displayed value.
    await pick(choices()[1]!);
    expect(send).toHaveBeenCalledWith({
      type: "setBotEffort",
      botId: "pip",
      provider: "demo",
      model: "one",
      effort: "high",
      shownEffort: null,
      stamp,
    });
    // The profile reads its settings again once the save is answered.
    expect(client.readProfileSettings.mock.calls.length).toBeGreaterThan(reads);
    expect(shown(hosts("profile-effort-value")[0])).toBe("Low");
    saves = "applied";
    const sent = () => send.mock.calls.filter(([command]) => command.type === "setBotEffort");
    const saved = sent().length;
    client.readProfileSettings.mockRejectedValueOnce(new Error("Read timed out."));
    await pick(choices()[1]!);
    expect(hosts("profile-effort-value")).toHaveLength(0);
    // #3599: the problem is read out, but not from behind a page over the profile.
    const announce = vi.mocked(AccessibilityInfo.announceForAccessibilityWithOptions);
    expect(announce).toHaveBeenLastCalledWith("Couldn't load effort.", { queue: true });
    announce.mockClear();
    await draw({ visible: false });
    expect(announce).not.toHaveBeenCalled();
    await draw();
    expect(announce).toHaveBeenCalledWith("Couldn't load effort.", { queue: true });
    await press(hosts("profile-effort-retry")[0]!);
    expect(shown(hosts("profile-effort-value")[0])).toBe("High");
    await act(async () => view!.unmount());
    view = undefined;
    await draw();
    expect(shown(hosts("profile-effort-value")[0])).toBe("High");
    expect(sent().slice(saved)).toEqual([[expect.objectContaining({ effort: "high" })]]);
    // Another admin changed the configured model before this phone's menu caught up.
    entry = { ...entry, model: "demo/two" };
    await pick(choices()[0]!);
    expect(sent()).toHaveLength(3);
    expect(shown(hosts("profile-effort-error")[0])).toContain("model has changed");

    const reopen = async () => {
      await act(async () => view!.unmount());
      view = undefined;
      await draw();
    };
    entry = { model: boundModel };
    await reopen();
    expect(shown(hosts("profile-effort-value")[0])).toBe("Not reported");
    expect(choices().map((n) => modifierOf(n.props, "tag"))).not.toContain(
      view!.root.findByType("Picker" as never).props.selection,
    );

    // demo/one not listed, then listed with no levels: no choices.
    for (const listed of [null, []]) {
      levels = listed;
      await reopen();
      expect(change()).toHaveLength(0);
    }
    entry = { model: boundModel, thinkingDefault: "medium" };
    own = false;
    const catalogs = client.readProfileModel.mock.calls.length;
    await reopen();
    expect(shown(hosts("profile-effort-value")[0])).toBe("Medium");
    // The default model still has its model read for the bot switch.
    expect(client.readProfileModel.mock.calls.slice(catalogs).map(([, , ref]) => ref)).toEqual([
      expect.objectContaining({ provider: "demo", model: "one" }),
    ]);
    expect(change()).toHaveLength(0);
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
  }
}

it.each([true, false])(
  "F-043: an effort save keeps its outcome while the profile reads its settings again, saved=%s",
  async (saved) => {
    const { client, open } = fixture(true);
    const entry = { model: "demo/one", thinkingDefault: "low" };
    const write = deferred<void>();
    const reading = deferred<void>();
    let hold = false;
    // A read of the settings answers as they were asked for; `hold` keeps the next one waiting.
    client.readProfileSettings.mockImplementation(async () => {
      const answer = {
        model: { text: entry.model, cut: false },
        hasOwnModel: true,
        fast: null,
        gatewayFast: null,
        effort: { text: entry.thinkingDefault, cut: false },
      };
      if (hold) {
        hold = false;
        await reading.promise;
      }
      return answer;
    });
    client.readProfileModel.mockImplementation(async (_bot, _stamp, ref) => ({
      provider: ref.provider,
      id: ref.model,
      name: ref.model,
      available: true,
      levels: ["low", "high"],
      defaultLevel: null,
      supportsFast: false,
    }));
    // A save waits until the test lets it go, then is refused or applied.
    const send = vi.fn(async (command: BridgeCommand) => {
      if (command.type !== "setBotEffort") return refuse(command);
      await write.promise;
      if (!saved) throw new Error("Config refused.");
      entry.thinkingDefault = command.effort;
    });
    const sent = () => send.mock.calls.filter(([command]) => command.type === "setBotEffort");
    runtime.mockReturnValue({
      client,
      send,
      redact: (s: string) => s,
      redactExcerpt: (s: string) => s,
    });
    let view: ReactTestRenderer | undefined;
    try {
      const stamp = await open();
      const read = createProfileReader();
      function Live() {
        const state = useSyncExternalStore(client.store.subscribe, client.store.get);
        return createElement(BotProfile, {
          bot: state.bots[0]!,
          state,
          stamp,
          left: 0,
          reader: read,
          visible: true,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
          onDelete: vi.fn(),
        });
      }
      await act(async () => {
        view = create(
          createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
        );
      });
      const hosts = (id: string) =>
        view!.root.findAll((n) => typeof n.type === "string" && n.props.testID === id);
      const pick = async (n: ReactTestInstance) =>
        act(async () =>
          view!.root
            .findByType("Picker" as never)
            .props.onSelectionChange(modifierOf(n.props, "tag")),
        );
      const held = () => modifierOf(hosts("profile-effort")[0]!.props, "disabled");
      const saving = () =>
        view!.root.findAll(
          (n) => typeof n.type === "string" && n.props.children === "Saving effort…",
        );
      const refresh = () => pull(view!.root);
      await pick(hosts("profile-effort-choice")[1]!);
      expect(sent()).toHaveLength(1);

      // Read again before the write lands: the save is still under way and takes no second choice.
      await refresh();
      expect(shown(hosts("profile-effort-value")[0])).toBe("Low");
      expect(saving()).toHaveLength(1);
      expect(held()).toBe(true);
      await pick(hosts("profile-effort-choice")[0]!);
      expect(sent()).toHaveLength(1);

      // Read again, still unanswered when the write lands.
      hold = true;
      await refresh();
      expect(hosts("profile-effort-choice")).toHaveLength(0);
      await act(async () => write.resolve());
      await act(async () => reading.resolve());
      if (saved) {
        await act(() => until(() => shown(hosts("profile-effort-value")[0]) === "High"));
        expect(held()).toBe(false);
      } else {
        expect(shown(hosts("profile-effort-value")[0])).toBe("Low");
        expect(shown(hosts("profile-effort-error")[0])).toContain("Config refused.");
        expect(saving()).toHaveLength(0);
        expect(held()).toBe(false);

        // A refusal for one model isn't said under the next model's choices.
        await pick(hosts("profile-effort-choice")[1]!);
        await act(() => until(() => hosts("profile-effort-error").length === 1));
        entry.model = "demo/two";
        await act(async () =>
          client.store.update((state) => ({
            ...state,
            bots: state.bots.map((row) => ({ ...row, model: "demo/two" })),
          })),
        );
        await act(() => until(() => hosts("profile-effort-error").length === 0));
      }
    } finally {
      if (view) await act(async () => view!.unmount());
      client.stop();
    }
  },
);

it("#3451 #3540: a bot's effort is the system's menu of its levels, in the system's colours with no accent tint; a level gives the selection tap, sends that level and holds the menu until it is answered", async () => {
  const { client, open } = fixture(true);
  client.readProfileSettings.mockResolvedValue({
    model: { text: "demo/one", cut: false },
    hasOwnModel: true,
    fast: null,
    gatewayFast: null,
    effort: { text: "medium", cut: false },
  });
  client.readProfileModel.mockResolvedValue({
    provider: "demo",
    id: "one",
    name: "Demo One",
    available: true,
    levels: ["low", "medium", "high"],
    defaultLevel: null,
    supportsFast: false,
  });
  const write = deferred<void>();
  const send = vi.fn(async (command: BridgeCommand) =>
    command.type === "setBotEffort" ? write.promise : refuse(command),
  );
  runtime.mockReturnValue({
    client,
    send,
    redact: (s: string) => s,
    redactExcerpt: (s: string) => s,
  });
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    await act(async () => {
      view = create(
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(BotProfile, {
            bot: client.state.bots[0]!,
            state: client.state,
            stamp,
            left: 0,
            reader: createProfileReader(),
            visible: true,
            onBack: vi.fn(),
            onRoutines: vi.fn(),
            onUsage: vi.fn(),
            onFiles: vi.fn(),
            onDelete: vi.fn(),
          }),
        ),
      );
    });
    const menus = () =>
      view!.root.findAll((n) => typeof n.type === "string" && n.props.testID === "profile-effort");
    const menu = () => menus()[0]!;
    const picker = () => view!.root.findByType("Picker" as never);
    await act(() => until(() => menus().length === 1));
    expect(modifierOf(menu().props, "tint")).toBeUndefined();
    expect(modifierOf(menu().props, "disabled")).toBe(false);
    expect(view!.root.findByType("Host" as never).props.colorScheme).toBe("dark");
    expect(
      view!.root
        .findAll((n) => typeof n.type === "string" && n.props.testID === "profile-effort-choice")
        .map((n) => n.props.children),
    ).toEqual(["Low", "Medium", "High"]);
    expect(picker().props.selection).toBe("medium");

    const taps = vi.mocked(Haptics.selectionAsync).mock.calls.length;
    await act(async () => picker().props.onSelectionChange("high"));
    expect(vi.mocked(Haptics.selectionAsync).mock.calls.length).toBe(taps + 1);
    expect(send.mock.calls.filter(([c]) => c.type === "setBotEffort")).toEqual([
      [expect.objectContaining({ provider: "demo", model: "one", effort: "high" })],
    ]);
    expect(modifierOf(menu().props, "disabled")).toBe(true);
    expect(view!.root.findAll((n) => n.props.children === "Saving effort…").length).toBeGreaterThan(
      0,
    );
    await act(async () => picker().props.onSelectionChange("low"));
    expect(send.mock.calls.filter(([c]) => c.type === "setBotEffort")).toHaveLength(1);
    await act(async () => write.resolve());
    expect(modifierOf(menu().props, "disabled")).toBe(false);
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
  }
});

/**
 * Pip's profile, drawn from the store as it changes, with its effort menu on `low` and the bot's
 * own effort, as the store's binding has it, in its settings read.
 */
async function effortMenu() {
  const { client, open } = fixture(true);
  const setEffort = (effort: string) =>
    client.store.update((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        bindings: [{ botId, provider: "demo", model: "one", effort } as BotBinding],
      },
    }));
  setEffort("low");
  client.readProfileSettings.mockImplementation(async () => ({
    ...SETTINGS,
    effort: { text: client.store.get().accounts.bindings[0]!.effort!, cut: false },
  }));
  client.readProfileModel.mockResolvedValue({
    provider: "demo",
    id: "one",
    name: "Demo One",
    available: true,
    levels: ["low", "medium", "high"],
    defaultLevel: null,
    supportsFast: false,
  });
  const send = vi.fn(async (command: BridgeCommand) =>
    command.type === "setBotEffort" ? undefined : refuse(command),
  );
  runtime.mockReturnValue({
    client,
    send,
    redact: (s: string) => s,
    redactExcerpt: (s: string) => s,
  });
  const stamp = await open();
  function Live() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(BotProfile, {
      bot: state.bots[0]!,
      state,
      stamp,
      left: 0,
      reader: createProfileReader(),
      visible: true,
      onBack: vi.fn(),
      onRoutines: vi.fn(),
      onUsage: vi.fn(),
      onFiles: vi.fn(),
      onDelete: vi.fn(),
    });
  }
  let view: ReactTestRenderer | undefined;
  await act(async () => {
    view = create(
      createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
    );
  });
  const picker = () => view!.root.findAll((n) => n.type === ("Picker" as never))[0];
  await act(() => until(() => picker()?.props.selection === "low"));
  return {
    client,
    setEffort,
    picker: () => picker()!,
    sent: () => send.mock.calls.filter(([command]) => command.type === "setBotEffort"),
    end: async () => {
      await act(async () => view!.unmount());
      client.stop();
    },
  };
}

it("#1707: the effort menu reads again when another device changes the effort, and sends the effort it showed", async () => {
  const { setEffort, picker, sent, end } = await effortMenu();
  try {
    await act(async () => setEffort("medium"));
    await act(() => until(() => picker()?.props.selection === "medium"));
    await act(async () => picker().props.onSelectionChange("high"));
    expect(sent()).toEqual([[expect.objectContaining({ effort: "high", shownEffort: "medium" })]]);
  } finally {
    await end();
  }
});

it("#1707: an effort pressed after the connection changed sends nothing", async () => {
  const { client, picker, sent, end } = await effortMenu();
  try {
    const press = picker().props.onSelectionChange;
    // Pressed before the profile is drawn again for the new connection.
    await act(async () => {
      client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, connectedAt: 2_000 },
      }));
      press("high");
    });
    expect(sent()).toEqual([]);
  } finally {
    await end();
  }
});

it("#8257: a bot's Memory keeps the editor through a dropped connection, a failed reload and a retry", async () => {
  const { client, open } = fixture(true);
  const stamp = await open();
  const reader = createProfileReader();
  let failed = false;
  const send = async (command: BridgeCommand) => {
    if (command.type === "listMemoryItems" && !failed) return { items: [], unread: [] };
    return refuse(command);
  };
  runtime.mockReturnValue({ client, send, redact: String, redactExcerpt: String, engine: true });
  function Live() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(BotProfile, {
      bot: state.bots[0]!,
      state,
      stamp,
      reader,
      visible: true,
      left: 0,
      onBack: vi.fn(),
      onRoutines: vi.fn(),
      onUsage: vi.fn(),
      onFiles: vi.fn(),
      onDelete: vi.fn(),
    });
  }
  const view = await mount(createElement(Live));
  const press = (id: string) =>
    act(async () =>
      view.root
        .find((node) => pressable(node) && node.props.testID === id)
        .props.onPress({ nativeEvent: {} }),
    );
  const field = () => view.root.findAllByProps({ testID: "memory-text" })[0];
  await press("profile-memories");
  await press("memory-add-personal");
  act(() => {
    field()!.props.text.set("Keep this fact.");
    field()!.props.onTextChange("Keep this fact.");
  });
  const connect = (connectedAt: number | null) =>
    act(async () =>
      client.store.update((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: connectedAt ? "connected" : "reconnecting",
          connectedAt,
        },
        discovery: { ...state.discovery, botsRead: { ...stamp, connectedAt } },
      })),
    );
  await connect(null);
  expect.soft(field()?.props.text.value).toBe("Keep this fact.");
  failed = true;
  await connect(2000);
  expect.soft(field()?.props.text.value).toBe("Keep this fact.");
  failed = false;
  await act(async () =>
    view.root
      .findByProps({ testID: "profile-detail" })
      .find((node) => pressable(node) && spoken(node) === "Try again")
      .props.onPress({ nativeEvent: {} }),
  );
  expect(field()?.props.text.value).toBe("Keep this fact.");
});

it("F-040 F-211 #2433: an empty job is one grey line, no job heading stands alone, and Memory says one thing", async () => {
  const { client, open } = fixture();
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, scopes: ["read", "operate", "manage"], engine: true },
    }));
    const hash = "a".repeat(64);
    let roots: string[] = [];
    let job: string | null = null;
    const send = vi.fn((command: BridgeCommand) =>
      command.type === "readBotJob"
        ? Promise.resolve({ job, stamp })
        : command.type === "listMemory"
          ? Promise.resolve({ files: [], notesError: null, truncated: false })
          : command.type === "readMemory"
            ? Promise.resolve(
                roots.includes(command.path)
                  ? { path: command.path, content: "Likes ferns.", hash, modifiedAt: 1 }
                  : { path: command.path, content: "", hash: null, modifiedAt: null },
              )
            : refuse(command),
    );
    runtime.mockReturnValue({ client, send, redact: String, redactExcerpt: String, engine: true });
    const draw = async (state = client.state) => {
      if (view) await act(async () => view!.unmount());
      await act(async () => {
        view = create(
          createElement(
            ThemeContext.Provider,
            { value: themeFor("dark") },
            createElement(BotProfile, {
              bot: state.bots[0]!,
              state,
              stamp,
              reader: createProfileReader(),
              visible: true,
              left: 0,
              onBack: vi.fn(),
              onRoutines: vi.fn(),
              onUsage: vi.fn(),
              onFiles: vi.fn(),
              onDelete: vi.fn(),
            }),
          ),
        );
      });
      await act(() => until(() => !texts().some((text) => text.startsWith("Loading"))));
    };
    const texts = () =>
      view!.root
        .findAll((node) => node.type === ("Text" as ReactTestInstance["type"]))
        .map((node) => node.children.map(String).join(""));
    const muted = themeFor("dark").c["text-muted"];

    // No SOUL.md, and on the engine an empty or blank one, which is how the job reads there.
    for (const unset of [null, "", "\n"]) {
      job = unset;
      await draw();
      const value = view!.root.find(
        (node) => typeof node.type === "string" && node.props.testID === "bot-job-value",
      );
      expect(value.children).toEqual(["Not set yet"]);
      expect(JSON.stringify(value.props.style)).toContain(muted);
    }
    // No memory file and no notes: the one line says so.
    expect(texts().filter((text) => text === "No notes yet")).toHaveLength(1);

    // A memory file is shown by its row alone, with no "No notes yet" under it.
    roots = ["MEMORY.md"];
    await draw();
    expect(texts()).toContain("What Pip remembers");
    expect(texts()).not.toContain("No notes yet");

    // A full personality has its own reader. Never open it in the short job editor.
    job = "# Trail planner\n\nPlan day hikes for our walking group.";
    client.readProfileInstruction.mockImplementation(async (_bot, _stamp, name) =>
      name === "SOUL.md" ? { text: job!, cut: false } : null,
    );
    await draw();
    expect(texts()).toContain("View personality");
    expect(texts()).not.toContain(job);
    expect(view!.root.findAllByProps({ testID: "bot-job-value" })).toHaveLength(0);
    const tap = async (testID: string) => {
      const button = view!.root.find((node) => pressable(node) && node.props.testID === testID);
      await act(async () => button.props.onPress({ nativeEvent: {} }));
    };
    await tap("bot-job-personality");
    expect(texts()).toContain("Source");
    expect(texts()).not.toContain(job);
    const doc = view!.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "profile-document",
    );
    const heading = doc.find(
      (node) => typeof node.type === "string" && node.props.accessibilityRole === "header",
    );
    expect(heading.findAll((node) => node.children.includes("Trail planner"))).not.toHaveLength(0);
    await tap("profile-document-switch");
    expect(texts()).toContain(job);
    expect(texts()).toContain("Preview");
    await tap("profile-document-switch");
    expect(texts()).not.toContain(job);

    // Never treat a partial or too deeply nested read as a finished preview.
    for (const partial of [
      { text: job, cut: true },
      { text: "> ".repeat(100) + "Trail planner", cut: false },
    ]) {
      client.readProfileInstruction.mockResolvedValue(partial);
      await draw();
      await tap("bot-job-personality");
      expect(texts()).toContain(partial.text + (partial.cut ? "…" : ""));
      expect(view!.root.findAllByProps({ testID: "profile-document-switch" })).toHaveLength(0);
    }

    // With the bot list not read on this connection, there's no job to show, and no heading.
    await draw({ ...client.state, discovery: { ...client.state.discovery, botsRead: null } });
    expect(texts()).not.toContain("What it's for");
    expect(texts()).toContain("Routines");
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
  }
});

it("F-043 #3599: fast mode stays offered while the model is read and when its details can't be read, and goes only when the model has none", async () => {
  const { client, open } = fixture(true);
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    vi.spyOn(client, "readProfileSettings").mockResolvedValue({
      model: { text: "demo/one", cut: false },
      hasOwnModel: true,
      fast: false,
      gatewayFast: null,
      effort: { text: "", cut: false },
    });
    const read = deferred<void>();
    let model: "unreadable" | "without fast" = "unreadable";
    vi.spyOn(client, "readProfileModel").mockImplementation(async () => {
      await read.promise;
      if (model === "unreadable") throw new Error("The model list can't be read.");
      return {
        provider: "demo",
        id: "one",
        name: "Garden Large",
        available: true,
        levels: [],
        defaultLevel: null,
        supportsFast: false,
      };
    });
    vi.spyOn(client, "readProfileInstruction").mockResolvedValue(null);
    vi.spyOn(client, "readProfileSkills").mockResolvedValue({ rows: [], truncated: false });
    runtime.mockReturnValue({
      client,
      send: vi.fn(async (command: BridgeCommand) => refuse(command)),
      redact: String,
      redactExcerpt: String,
    });
    const tree = (state = client.state) =>
      createElement(
        ThemeContext.Provider,
        { value: themeFor("light") },
        createElement(BotProfile, {
          bot: state.bots[0]!,
          state,
          stamp,
          left: 0,
          reader: createProfileReader(),
          visible: true,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
          onDelete: vi.fn(),
        }),
      );
    await act(async () => {
      view = create(tree());
    });
    const byId = (id: string) =>
      view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
    // Shown, and held, while the model is read.
    await act(() => until(() => byId("bot-fast-mode").length > 0));
    expect(modifierOf(byId("bot-fast-mode")[0]!.props, "disabled")).toBe(true);
    await act(async () => read.resolve());
    await act(() => until(() => modifierOf(byId("bot-fast-mode")[0]!.props, "disabled") === false));
    model = "without fast";
    await act(async () => view!.unmount());
    await act(async () => {
      view = create(tree());
    });
    await act(() => until(() => byId("bot-fast-mode").length === 0));
  } finally {
    await act(async () => view?.unmount());
  }
});

it("F-043 #2074 #2243: a fast-mode press that raced a change to a model without it names that model through the profile's reload, never by its id, until a reconnect", async () => {
  const { client, open } = fixture(true);
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    vi.spyOn(client, "readProfileSettings").mockResolvedValue({
      model: { text: "demo/one", cut: false },
      hasOwnModel: true,
      fast: false,
      gatewayFast: null,
      effort: { text: "", cut: false },
    });
    // The new model's details come only once released: until then the profile knows its id alone.
    const named = deferred<void>();
    const readModel = vi.spyOn(client, "readProfileModel");
    readModel.mockImplementation(async (_bot, _stamp, ref) => {
      if (ref.model === "two") await named.promise;
      return {
        provider: "demo",
        id: ref.model,
        name: ref.model === "one" ? "Garden Large" : "Garden Small",
        available: true,
        levels: [],
        defaultLevel: null,
        supportsFast: ref.model === "one",
      };
    });
    vi.spyOn(client, "readProfileInstruction").mockResolvedValue(null);
    vi.spyOn(client, "readProfileSkills").mockResolvedValue({ rows: [], truncated: false });
    // As the engine refuses it: another device's change of model has already reached the store.
    const send = vi.fn(async (command: BridgeCommand) => {
      if (command.type !== "setBotFastMode") return refuse(command);
      client.store.update((state) => ({
        ...state,
        bots: state.bots.map((bot) => (bot.id === botId ? { ...bot, model: "demo/two" } : bot)),
      }));
      throw new Error(NO_FAST_MODE);
    });
    runtime.mockReturnValue({ client, send, redact: String, redactExcerpt: String });
    function Live() {
      const state = useSyncExternalStore(client.store.subscribe, client.store.get);
      return createElement(BotProfile, {
        bot: state.bots[0]!,
        state,
        stamp,
        left: 0,
        reader: createProfileReader(),
        visible: true,
        onBack: vi.fn(),
        onRoutines: vi.fn(),
        onUsage: vi.fn(),
        onFiles: vi.fn(),
        onDelete: vi.fn(),
      });
    }
    await act(async () => {
      view = create(
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Live)),
      );
    });
    const byId = (id: string) =>
      view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
    await act(() => until(() => byId("bot-fast-mode").length > 0));
    await act(async () => byId("bot-fast-mode")[0]!.props.onIsOnChange(true));
    await act(() => until(() => byId("bot-fast-mode-refused").length > 0));
    expect(byId("bot-fast-mode")).toHaveLength(0);
    const refusal = () => shown(byId("bot-fast-mode-refused")[0]);
    expect(refusal()).toBe(
      "This model: no fast mode. In Clawtrate on your computer, choose a model that offers fast mode.",
    );
    await act(async () => named.resolve());
    await act(() => until(() => refusal()?.startsWith("Garden Small") === true));
    expect(refusal()).toBe(
      "Garden Small: no fast mode. In Clawtrate on your computer, choose a model that offers fast mode.",
    );
    // A reconnect reads the profile again, and what it read before the refusal no longer holds.
    await act(async () =>
      client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, connectedAt: state.connection.connectedAt! + 1 },
      })),
    );
    const readsOfTwo = () => readModel.mock.calls.filter(([, , ref]) => ref.model === "two").length;
    await act(() => until(() => readsOfTwo() > 1));
    await act(() => until(() => shown(byId("profile-model-value")[0]) === "Garden Small"));
    expect(byId("bot-fast-mode-refused")).toHaveLength(0);
  } finally {
    await act(async () => view?.unmount());
    client.stop();
  }
});

it("F-043 #2264 #2293: a fast-mode refusal names only the model it was for, holds through a rename, goes when the bot's model changes even if that model's read fails, and a change back doesn't bring it back", async () => {
  const { client, open } = fixture(true);
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    vi.spyOn(client, "readProfileSettings").mockResolvedValue({
      model: { text: "demo/one", cut: false },
      hasOwnModel: true,
      fast: false,
      gatewayFast: null,
      effort: { text: "", cut: false },
    });
    const named = deferred<void>();
    const readModel = vi.spyOn(client, "readProfileModel");
    readModel.mockImplementation(async (_bot, _stamp, ref) => {
      if (ref.model === "two") await named.promise;
      if (ref.model === "three") throw new Error("The engine didn't answer.");
      return {
        provider: "demo",
        id: ref.model,
        name: ref.model === "one" ? "Garden Large" : "Garden Small",
        available: true,
        levels: [],
        defaultLevel: null,
        supportsFast: ref.model === "one",
      };
    });
    vi.spyOn(client, "readProfileInstruction").mockResolvedValue(null);
    vi.spyOn(client, "readProfileSkills").mockResolvedValue({ rows: [], truncated: false });
    // The engine client refuses from the bot's model as its store holds it: another device's change
    // has reached the store, and the profile still shows the model it replaced.
    const send = vi.fn(async (command: BridgeCommand) => {
      if (command.type !== "setBotFastMode") return refuse(command);
      client.store.update((state) => ({
        ...state,
        bots: state.bots.map((bot) => (bot.id === botId ? { ...bot, model: "demo/two" } : bot)),
      }));
      throw new Error(NO_FAST_MODE);
    });
    runtime.mockReturnValue({ client, send, redact: String, redactExcerpt: String });
    const change = (patch: Partial<Bot>) =>
      act(async () =>
        client.store.update((state) => ({
          ...state,
          bots: state.bots.map((bot) => (bot.id === botId ? { ...bot, ...patch } : bot)),
        })),
      );
    function Live() {
      const state = useSyncExternalStore(client.store.subscribe, client.store.get);
      return createElement(BotProfile, {
        bot: state.bots[0]!,
        state,
        stamp,
        left: 0,
        reader: createProfileReader(),
        visible: true,
        onBack: vi.fn(),
        onRoutines: vi.fn(),
        onUsage: vi.fn(),
        onFiles: vi.fn(),
        onDelete: vi.fn(),
      });
    }
    await act(async () => {
      view = create(
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Live)),
      );
    });
    const byId = (id: string) =>
      view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
    const refusal = () => shown(byId("bot-fast-mode-refused")[0]);
    await act(() => until(() => byId("bot-fast-mode").length > 0));
    await act(async () => byId("bot-fast-mode")[0]!.props.onIsOnChange(true));
    await act(() => until(() => byId("bot-fast-mode-refused").length > 0));
    // While the refused model's details load the line names no model, never the one it replaced.
    await act(() => until(() => readModel.mock.calls.some(([, , ref]) => ref.model === "two")));
    expect(byId("bot-fast-mode")).toHaveLength(0);
    expect(refusal()).toMatch(/^This model: no fast mode\./);
    await act(async () => named.resolve());
    await act(() => until(() => refusal()?.startsWith("Garden Small") === true));
    await change({ name: "Otto Two", avatarUrl: "https://example.invalid/otto.png" });
    expect(refusal()).toMatch(/^Garden Small: no fast mode\./);
    expect(byId("bot-fast-mode")).toHaveLength(0);
    // Another change of model ends it, though that model's read fails.
    await change({ model: "demo/three" });
    await act(() => until(() => readModel.mock.calls.some(([, , ref]) => ref.model === "three")));
    await act(async () => {});
    expect(byId("bot-fast-mode-refused")).toHaveLength(0);
    // Back on the refused model, with no press since, the profile reads it and offers nothing.
    await change({ model: "demo/two" });
    await act(() => until(() => shown(byId("profile-model-value")[0]) === "Garden Small"));
    expect(byId("bot-fast-mode-refused")).toHaveLength(0);
    expect(byId("bot-fast-mode")).toHaveLength(0);
  } finally {
    await act(async () => view?.unmount());
    client.stop();
  }
});

it("F-717: a profile lists the bot's tasks first, main conversation and pinned ones on top, with New task and Show all", async () => {
  const { client, open } = fixture(true);
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    runtime.mockReturnValue({ client, send: refuse, redact: String, redactExcerpt: String });
    const bot = client.state.bots[0]!;
    const main = task({ key: "pip:main", botId, isMain: true, title: "main" });
    const others = ["one", "two", "three", "four", "five"].map((title) =>
      task({ key: `pip:${title}`, botId, title }),
    );
    const pinned = task({ key: "pip:pinned", botId, title: "pinned", pinned: true });

    expect(profileTasks(bot, undefined)).toBeNull();
    // A main conversation not made yet is still the first row, under the bot's name.
    expect(profileTasks(bot, [])).toEqual({
      shown: [expect.objectContaining({ title: "Pip", isMain: true })],
      more: false,
    });
    expect(profileTasks(bot, [main, ...others.slice(0, 3), pinned])).toEqual({
      shown: [{ ...main, title: "Pip", pinned: false }, pinned, ...others.slice(0, 3)],
      more: false,
    });
    expect(profileTasks(bot, [main, ...others, pinned])).toEqual({
      shown: [{ ...main, title: "Pip", pinned: false }, pinned, ...others.slice(0, 3)],
      more: true,
    });

    const actions = { seen: {}, now: 0, onOpen: vi.fn(), onNew: vi.fn(), onAll: vi.fn() };
    const draw = async (tasks: Task[] | undefined, writes = true) => {
      const state = {
        ...client.state,
        tasksByBot: tasks ? { [botId]: tasks } : {},
      };
      const element = createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(BotProfile, {
          bot,
          state,
          stamp,
          reader: createProfileReader(),
          visible: true,
          left: 0,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
          onDelete: vi.fn(),
          tasks: writes ? actions : { ...actions, onNew: undefined },
        }),
      );
      await act(async () => {
        if (view) view.update(element);
        else view = create(element);
      });
    };
    const ids = () =>
      view!.root
        .findAll((node) => typeof node.type === "string" && typeof node.props.testID === "string")
        .map((node) => node.props.testID as string);
    const press = (id: string) =>
      act(async () =>
        view!.root
          .find((node) => pressable(node) && node.props.testID === id)
          .props.onPress({ nativeEvent: {} }),
      );
    const texts = () =>
      view!.root
        .findAll((node) => node.type === ("Text" as ReactTestInstance["type"]))
        .map((node) => node.children.map(String).join(""));

    await draw(undefined);
    expect(texts()).toContain("Loading tasks");

    await draw([main, ...others, pinned]);
    const shown = ids().filter((id) => id.startsWith("profile-task-"));
    expect(shown).toEqual(
      ["main", "pinned", "one", "two", "three"].map((name) => `profile-task-pip:${name}`),
    );
    // Tasks come before the job, Routines and Files, and the profile keeps every one of them.
    const order = ids();
    expect(order.indexOf("profile-task-pip:main")).toBeLessThan(order.indexOf("profile-routines"));
    expect(order.indexOf("profile-new-task")).toBeLessThan(order.indexOf("profile-routines"));
    expect(order).toContain("profile-files");
    expect(texts()).toEqual(expect.arrayContaining(["Tasks", "New task", "Show all", "Pip"]));
    await press("profile-task-pip:two");
    expect(actions.onOpen).toHaveBeenLastCalledWith("pip:two");
    await press("profile-task-pip:main");
    expect(actions.onOpen).toHaveBeenLastCalledWith("pip:main");
    await press("profile-new-task");
    expect(actions.onNew).toHaveBeenCalledTimes(1);
    await press("profile-all-tasks");
    expect(actions.onAll).toHaveBeenCalledTimes(1);

    // Everything shown: no Show all. A connection that doesn't write: no New task.
    await draw([main, others[0]!], false);
    expect(ids().filter((id) => id.startsWith("profile-task-"))).toHaveLength(2);
    expect(ids()).not.toContain("profile-all-tasks");
    expect(ids()).not.toContain("profile-new-task");
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
  }
});

it("#3418: in the system's navigation bar the profile is titled Profile, and a document opened in it takes the bar's Back to close it", async () => {
  const { client, open } = fixture();
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    runtime.mockReturnValue({ client, send: refuse, redact: String, redactExcerpt: String });
    client.readProfileInstruction.mockResolvedValue({ text: "Plan carefully.", cut: false });
    const setOptions = vi.fn();
    let held: (() => void) | null = null;
    const holdBack = vi.fn((back: (() => void) | null) => void (held = back));
    const onBack = vi.fn();
    await act(async () => {
      view = create(
        createElement(
          ThemeContext.Provider,
          { value: themeFor("light") },
          createElement(
            NavBarScreen.Provider,
            { value: { setOptions, holdBack } },
            createElement(BotProfile, {
              bot: client.state.bots[0]!,
              state: client.state,
              stamp,
              reader: createProfileReader(),
              visible: true,
              left: 0,
              onBack,
              onRoutines: vi.fn(),
              onUsage: vi.fn(),
              onFiles: vi.fn(),
              onDelete: vi.fn(),
            }),
          ),
        ),
      );
    });
    const bar = () => setOptions.mock.lastCall![0];
    expect(view!.root.findAll((node) => node.type === ("BackButton" as never))).toEqual([]);
    expect(bar()).toMatchObject({ title: "Profile", headerBackTitle: "" });
    expect(held).toBeNull();

    await act(async () =>
      view!.root
        .find((node) => pressable(node) && node.props.testID === "profile-AGENTS.md")
        .props.onPress({ nativeEvent: {} }),
    );
    expect(bar()).toMatchObject({ title: "How it works", headerBackTitle: "Profile" });
    expect(view!.root.findAll((node) => node.props.testID === "profile-detail")).not.toEqual([]);

    await act(async () => held!());
    expect(bar()).toMatchObject({ title: "Profile", headerBackTitle: "" });
    expect(held).toBeNull();
    expect(view!.root.findAll((node) => node.props.testID === "profile-detail")).toEqual([]);
    expect(onBack).not.toHaveBeenCalled();
  } finally {
    await act(async () => view?.unmount());
  }
});

const trip = { name: "trip.txt", size: 4, addedAt: 7 };
async function knowledge(manage = true, computer?: string) {
  const { client, open } = fixture(manage);
  const stamp = await open();
  client.store.update((state) => ({
    ...state,
    connection: {
      ...state.connection,
      engine: true,
      scopes: manage ? ["read", "operate", "manage"] : ["read"],
      ...(computer !== undefined && { computer }),
    },
  }));
  const list: BotReferences = { files: [trip], memory: [], steps: [] };
  const references = vi.fn(async () => list);
  const memoryReads = vi.fn(async () => ({ items: [], unread: [] }));
  const read = vi.fn(async () => ({ name: trip.name, text: "Pack" }));
  const write = vi.fn(async (_command: BridgeCommand) => {});
  const send = async (command: BridgeCommand) => {
    switch (command.type) {
      case "checkEngineUpdate":
        return;
      case "listBotReferences":
        return references();
      case "readBotReference":
        return read();
      case "addBotReference":
      case "removeBotReference":
      case "addBotSkill":
      case "removeBotSkill":
      case "addMemoryItem":
      case "removeMemoryItem":
        return write(command);
      case "listMemoryItems":
        return memoryReads();
      default:
        return refuse(command);
    }
  };
  const picked = { name: "Café guide.md", uri: "copy", bytes: 6 };
  const pickers = {
    files: vi.fn(async () => ({ status: "picked", files: [picked] })),
    read: vi.fn(async () => Buffer.from("Pack.\n").toString("base64")),
    remove: vi.fn(),
  };
  runtime.mockReturnValue({
    client,
    send,
    pickers,
    redact: String,
    redactExcerpt: String,
    engine: true,
  });
  const reader = createProfileReader();
  const draw = (visible = true) =>
    createElement(
      ThemeContext.Provider,
      { value: themeFor("dark") },
      createElement(BotProfile, {
        state: client.state,
        stamp: gatewayStamp(client.state.connection),
        bot: client.state.bots[0]!,
        reader,
        visible,
        left: 0,
        onBack: vi.fn(),
        onRoutines: vi.fn(),
        onUsage: vi.fn(),
        onFiles: vi.fn(),
        onDelete: vi.fn(),
      }),
    );
  const view = await mount(draw());
  const find = (id: string) =>
    view.root.findAll((node) => typeof node.type === "string" && node.props.testID === id)[0];
  const press = (id: string, twice = false) =>
    act(async () => {
      const button = find(id)!;
      button.props.onPress({ nativeEvent: {} });
      if (twice) button.props.onPress({ nativeEvent: {} });
    });
  const type = (key: string, value: string) =>
    act(async () => find("knowledge-" + key)!.props.onChangeText(value));
  const text = () =>
    view.root
      .findAll((node) => node.type === ("Text" as never))
      .map((node) => node.children.join(""))
      .join("\n");
  const redraw = (visible = true) => act(async () => view.update(draw(visible)));
  const confirm = () => act(async () => alert.mock.calls.at(-1)![2][1]!.onPress!());
  const reconnect = () => {
    const connectedAt = client.state.connection.connectedAt! + 1;
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, connectedAt },
      discovery: { ...state.discovery, botsRead: { ...stamp, connectedAt } },
    }));
    return redraw();
  };
  return {
    client,
    reconnect,
    stamp,
    list,
    references,
    memoryReads,
    view,
    read,
    write,
    picked,
    pickers,
    find,
    press,
    type,
    text,
    redraw,
    confirm,
  };
}

it("#8256: a reader sees who has each reference and where it came from, and can only open files", async () => {
  const page = await knowledge(false);
  page.list.files = [{ ...trip, imported: true }];
  page.list.memory.push({
    id: "m",
    scope: "personal",
    text: "Pack light",
    from: { kind: "passage" },
    updatedAt: 1,
  });
  page.list.steps.push({
    name: "pack",
    description: "Trips",
    from: { kind: "file", name: trip.name },
    addedAt: 1,
  });
  await page.press("profile-knowledge");
  expect(page.text()).toContain("File · For Pip · Came with an imported bot");
  expect(page.text()).toContain(
    "Remembered · For every bot that uses your profile · From pasted text",
  );
  expect(page.text()).toContain("Steps · For Pip · From trip.txt");
  expect(page.find("knowledge-give")).toBeUndefined();
  expect(page.text()).not.toContain("Remove");
  expect(spoken(page.find("knowledge-view-trip.txt")!)).toBe("View file, trip.txt");
  await page.press("knowledge-view-trip.txt", true);
  expect(page.read).toHaveBeenCalledTimes(1);
  expect(page.find("knowledge-file")?.props.children).toBe("Pack");
  await page.press("knowledge-view-trip.txt");
  expect(page.find("knowledge-file")).toBeUndefined();
  page.read.mockRejectedValueOnce(new Error("Read failed"));
  await page.press("knowledge-view-trip.txt");
  expect(page.text()).toContain("Couldn't open trip.txt.");
  expect(page.text()).not.toContain("remove it");
  expect(spoken(page.find("knowledge-view-trip.txt")!)).toBe("Try again, trip.txt");
  expect(page.write).not.toHaveBeenCalled();
});

it("#8256: an older engine offers an update instead of giving files, and its new connection reads again", async () => {
  const page = await knowledge();
  page.references.mockRejectedValueOnce(new Error("unknown read"));
  await page.press("profile-knowledge");
  expect(page.text()).toContain("Update Clawtrate");
  expect(page.find("knowledge-give")).toBeUndefined();
  await page.reconnect();
  expect(page.find("knowledge-give")).toBeDefined();
});

it("#8746: Knowledge on an older computer names it and offers only Update, while any other failure offers Try again", async () => {
  const page = await knowledge(true, "Garden Mac");
  expect(page.text()).toContain("Update Clawtrate on Garden Mac to change skills.");
  page.references
    .mockRejectedValueOnce(new Error("The disk is full."))
    .mockRejectedValueOnce(new Error("unknown read"));
  await page.press("profile-knowledge");
  expect(page.find("engine-update-here")).toBeUndefined();
  await page.press("knowledge-retry");
  expect(page.text()).toContain("Update Clawtrate on Garden Mac to use Knowledge.");
  expect(page.text()).not.toContain("your bots' machine");
  expect(page.find("engine-update-here")).toBeDefined();
  expect(page.find("knowledge-retry")).toBeUndefined();
});

it("#8489: Knowledge and Skills on an older computer offer Update there, which opens the update over the page", async () => {
  const page = await knowledge();
  expect(page.text()).toContain("Update Clawtrate on your computer to change skills.");
  expect(spoken(page.find("profile-skills-update")!)).toMatch(/^Update Clawtrate on /);
  await page.press("profile-skills-update");
  expect(page.find("engine-update-sheet")).toBeDefined();
  await page.press("engine-update-close");
  expect(page.find("engine-update-sheet")).toBeUndefined();
  page.references.mockRejectedValueOnce(new Error("unknown read"));
  await page.press("profile-knowledge");
  await page.press("engine-update-here");
  expect(page.find("engine-update-sheet")).toBeDefined();
  await page.press("engine-update-close");
  await page.reconnect();
  expect(page.find("knowledge-give")).toBeDefined();
  expect(page.find("engine-update-here")).toBeUndefined();
});

it("#8256: a picked file keeps its text and name after a collision or lost answer and only one save goes out", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  await page.press("knowledge-give");
  await page.press("knowledge-pick", true);
  expect(page.pickers.files).toHaveBeenCalledTimes(1);
  expect(page.pickers.remove).toHaveBeenCalledWith("copy");
  expect(page.find("knowledge-text")?.props).toMatchObject({
    value: "Pack.\n",
    accessibilityLabel: "Or paste text",
    style: { color: themeFor("dark").c.text },
  });
  expect(page.find("knowledge-fileName")?.props.value).toBe("Cafe-guide.md");
  await page.type("text", "Pack light.");
  await page.type("fileName", "trip.txt");
  page.write.mockRejectedValueOnce(
    new Error(
      "This bot already has a file named trip.txt. Remove it first, or give yours another name.",
    ),
  );
  await page.press("knowledge-save", true);
  expect(page.write).toHaveBeenCalledTimes(1);
  expect(page.text()).toContain("Remove it first");
  await page.type("fileName", "Next trip.txt");
  const save = deferred<void>();
  page.write.mockReturnValueOnce(save.promise);
  await page.press("knowledge-save");
  await page.redraw(false);
  await act(async () => save.reject(new Error(ENGINE_UNCONFIRMED)));
  await page.redraw();
  await page.press("knowledge-give");
  expect(page.text()).toContain(ENGINE_UNCONFIRMED);
  expect(page.find("knowledge-fileName")?.props.value).toBe("Next trip.txt");
  expect(page.find("knowledge-text")?.props.value).toBe("Pack light.");
  expect(spoken(page.find("knowledge-clear")!)).toBe("Clear Cafe-guide.md");
  page.list.files.push({ ...trip, name: "Next-trip.txt" });
  await page.press("knowledge-save");
  expect(page.write).toHaveBeenLastCalledWith({
    type: "addBotReference",
    botId,
    stamp: page.stamp,
    name: "Next-trip.txt",
    text: "Pack light.",
  });
  expect(page.find("knowledge-view-Next-trip.txt")).toBeDefined();
  await page.press("knowledge-give");
  expect(page.find("knowledge-text")?.props.value).toBe("");
});

it("#9021: a picked file keeps its name in any language where the engine takes it", async () => {
  const page = await knowledge();
  page.client.store.update((state) => ({
    ...state,
    connection: { ...state.connection, givenNames: true },
  }));
  page.picked.name = "履歴書 2026.md";
  await page.press("profile-knowledge");
  await page.press("knowledge-give");
  await page.press("knowledge-pick");
  expect(page.find("knowledge-fileName")?.props.value).toBe("履歴書 2026.md");
  await page.press("knowledge-save");
  expect(page.write).toHaveBeenLastCalledWith(
    expect.objectContaining({ type: "addBotReference", name: "履歴書 2026.md" }),
  );
});

it("#8256: picking a file asks before replacing words or steps and Cancel lets the same file be picked again", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  await page.press("knowledge-give");
  await page.type("text", "Original");
  await page.press("knowledge-pick");
  const [title, message, choices] = alert.mock.calls.at(-1)!;
  expect(title).toBe("Replace this draft?");
  expect(message).toBe("The new file will replace your unsaved changes.");
  expect(choices.map((each) => each.text)).toEqual(["Keep editing", "Replace"]);
  await act(async () => choices[0]!.onPress?.());
  expect(page.find("knowledge-text")?.props.value).toBe("Original");
  await page.press("knowledge-pick");
  await page.confirm();
  expect(page.find("knowledge-text")?.props.value).toBe("Pack.\n");
  await page.press("knowledge-use-steps");
  await page.type("stepsWhen", "Before leaving");
  await page.press("knowledge-pick");
  expect(page.find("knowledge-stepsWhen")?.props.value).toBe("Before leaving");
  await page.confirm();
  expect(page.find("knowledge-stepsWhen")?.props.value).toBe("Pack.");
});

it("#8256: Clear asks before losing a correction or name, keeps steps and ignores an older confirmation", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  await page.press("knowledge-give");
  await page.press("knowledge-pick");
  await page.type("text", "Corrected");
  await page.press("knowledge-clear");
  const [title, message, choices] = alert.mock.calls.at(-1)!;
  expect(title).toBe("Clear this file?");
  expect(message).toBe("You’ll lose your changes to this file.");
  expect(choices.map((each) => each.text)).toEqual(["Keep editing", "Clear file"]);
  expect(page.find("knowledge-text")?.props.value).toBe("Corrected");
  await page.type("text", "Newer");
  await page.confirm();
  expect(page.find("knowledge-text")?.props.value).toBe("Newer");
  await page.press("knowledge-clear");
  await page.confirm();
  expect(page.find("knowledge-text")?.props.value).toBe("");
  await page.press("knowledge-pick");
  await page.type("fileName", "New name");
  await page.press("knowledge-clear");
  expect(page.find("knowledge-fileName")?.props.value).toBe("New name");
  await page.confirm();
  expect(page.find("knowledge-fileName")?.props.value).toBe("notes.txt");
  await page.press("knowledge-pick");
  await page.press("knowledge-use-steps");
  await page.type("stepsName", "guide");
  const count = alert.mock.calls.length;
  await page.press("knowledge-clear");
  expect(alert).toHaveBeenCalledTimes(count);
  expect(page.find("knowledge-stepsName")?.props.value).toBe("guide");
  expect(page.find("knowledge-clear")).toBeUndefined();
});

it("#8256: an oversized, empty or non-text pick cannot replace a passage", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  await page.press("knowledge-give");
  await page.type("text", "Keep this.");
  page.picked.bytes = MAX_REFERENCE_BYTES + 1;
  await page.press("knowledge-pick");
  expect(page.text()).toContain("larger than 1 MB");
  expect(page.pickers.read).not.toHaveBeenCalled();
  page.picked.bytes = 1;
  for (const content of ["", "AA==", "/w=="]) {
    page.pickers.read.mockResolvedValueOnce(content);
    await page.press("knowledge-pick");
    expect(page.text()).toContain(content ? "Only a text file" : "Add a file or paste");
    expect(page.find("knowledge-text")?.props.value).toBe("Keep this.");
  }
  expect(page.pickers.remove).toHaveBeenCalledTimes(4);
  await page.type("text", "é".repeat(MAX_REFERENCE_BYTES / 2 + 1));
  await page.press("knowledge-save");
  expect(page.text()).toContain("at most 1 MB");
  expect(page.write).not.toHaveBeenCalled();
});

it("#8256: memory follows the profile switch and character limit, and steps take their defaults and origin from Files", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  await page.press("knowledge-give");
  await page.press("knowledge-use-memory");
  await page.press("knowledge-scope-personal");
  await page.type("text", "x".repeat(2001));
  await page.press("knowledge-save");
  expect(page.text()).toContain("2,000 characters");
  expect(page.write).not.toHaveBeenCalled();
  page.client.store.update((state) => ({
    ...state,
    bots: [{ ...state.bots[0]!, usesProfile: false }],
  }));
  await page.redraw();
  expect(page.find("knowledge-scope-personal")).toBeUndefined();
  await page.type("text", "  Pack light.  ");
  await page.press("knowledge-save");
  expect(page.write).toHaveBeenCalledWith({
    type: "addMemoryItem",
    botId,
    stamp: page.stamp,
    text: "  Pack light.  ",
    scope: "bot",
    from: { kind: "passage" },
  });
  await page.press("knowledge-give");
  await page.press("knowledge-use-steps");
  await page.press("knowledge-pick");
  expect(page.find("knowledge-stepsName")?.props.value).toBe("cafe-guide");
  expect(page.find("knowledge-stepsWhen")?.props.value).toBe("Pack.");
  await page.type("stepsWhen", "Before leaving");
  await page.press("knowledge-save");
  expect(page.write).toHaveBeenLastCalledWith({
    type: "addBotSkill",
    botId,
    stamp: page.stamp,
    name: "cafe-guide",
    description: "Before leaving",
    text: "Pack.\n",
    from: { kind: "file", name: "Cafe-guide.md" },
  });
});

it("#8256: a replacement is never opened or removed as the file listed before it", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  const started = deferred<{ name: string; text: string }>();
  page.read.mockReturnValueOnce(started.promise);
  await page.press("knowledge-view-trip.txt");
  page.list.files = [{ ...trip, addedAt: 8 }];
  await act(async () => started.resolve({ name: trip.name, text: "Replacement" }));
  expect(page.text()).toContain("trip.txt changed");
  expect(page.text()).not.toContain("Replacement");
  const before = alert.mock.calls.length;
  await page.press("knowledge-remove-trip.txt", true);
  expect(alert).toHaveBeenCalledTimes(before + 1);
  expect(alert.mock.calls.at(-1)?.[0]).toBe("Remove trip.txt?");
  page.list.files = [{ ...trip, addedAt: 9 }];
  await page.confirm();
  expect(page.text()).toContain("trip.txt changed, so it wasn't removed.");
  await page.press("knowledge-remove-trip.txt");
  page.list.files = [];
  await page.confirm();
  expect(page.text()).toContain("trip.txt isn't in Pip's files now.");
  expect(page.write).not.toHaveBeenCalled();
});

it("#8256: removal sends the listed file, memory revision or skill hash only after confirmation", async () => {
  const page = await knowledge();
  const from = { kind: "file", name: trip.name } as const;
  page.list.memory.push({
    id: "m",
    scope: "bot",
    text: "Pack light",
    from,
    updatedAt: 1,
    revision: "one",
    entryId: "entry",
  });
  page.list.steps.push({
    name: "pack",
    description: "Trips",
    from,
    addedAt: 1,
    hash: "hash",
    made: "made",
  });
  await page.press("profile-knowledge");
  await page.press("knowledge-remove-trip.txt");
  expect(alert.mock.calls.at(-1)?.[1]).toContain("The one thing Pip remembers from it stays");
  expect(page.write).not.toHaveBeenCalled();
  await page.confirm();
  await page.press("knowledge-remove-memory:m");
  await page.confirm();
  await page.press("knowledge-remove-pack");
  await page.confirm();
  const here = { stamp: page.stamp, botId };
  expect(page.write.mock.calls.map(([command]) => command)).toEqual([
    {
      type: "removeBotReference",
      ...here,
      name: "trip.txt",
      listed: { addedAt: 7, missing: false },
    },
    { type: "removeMemoryItem", ...here, id: "m", revision: "one", entryId: "entry" },
    { type: "removeBotSkill", ...here, name: "pack", hash: "hash", made: "made" },
  ]);
});

it("#8256: leaving Knowledge or changing bot, computer or foreground retires the removal in flight", async () => {
  for (const change of ["leave", "bot", "computer", "background", "read-only"]) {
    const page = await knowledge();
    await page.press("profile-knowledge");
    await page.press("knowledge-remove-trip.txt");
    const waiting = deferred<BotReferences>();
    page.references.mockReturnValueOnce(waiting.promise);
    await page.confirm();
    const calls = page.references.mock.calls.length;
    try {
      if (change === "leave") await page.redraw(false);
      if (change === "background") AppState.currentState = "background";
      if (change === "bot")
        page.client.store.update((state) => ({
          ...state,
          bots: [{ ...state.bots[0]!, createdAt: 2 }],
        }));
      if (change === "computer")
        page.client.store.update((state) => ({
          ...state,
          connection: { ...state.connection, target: 2 },
        }));
      if (change === "read-only")
        page.client.store.update((state) => ({
          ...state,
          connection: { ...state.connection, canManage: false },
        }));
      await act(async () => waiting.resolve(page.list));
      expect(page.write).not.toHaveBeenCalled();
      expect(page.references).toHaveBeenCalledTimes(calls);
    } finally {
      AppState.currentState = "active";
    }
  }
});

it("#8256: a late read or pick cannot cross to another profile, even when the bot id matches", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  const waiting = deferred<{ name: string; text: string }>();
  page.read.mockReturnValueOnce(waiting.promise);
  await page.press("knowledge-view-trip.txt");
  await page.redraw(false);
  await act(async () => waiting.resolve({ name: trip.name, text: "Left behind" }));
  expect(page.references).toHaveBeenCalledTimes(1);
  await page.redraw();
  await page.press("knowledge-give");
  await page.type("text", "Original");
  const copy = deferred<string>();
  page.pickers.read.mockReturnValueOnce(copy.promise);
  await page.press("knowledge-pick");
  page.client.store.update((state) => ({ ...state, bots: [{ ...state.bots[0]!, createdAt: 2 }] }));
  await page.redraw();
  await act(async () => copy.resolve(Buffer.from("Late").toString("base64")));
  expect(page.pickers.remove).toHaveBeenCalledWith("copy");
  await page.press("knowledge-give");
  expect(page.find("knowledge-text")?.props.value).toBe("");
  expect(page.text()).not.toContain("Left behind");
  expect(page.write).not.toHaveBeenCalled();
});

it("#8256: a personal memory removal warns about every bot and refreshes the profile even after Back", async () => {
  const page = await knowledge();
  page.list.memory.push({
    id: "m",
    scope: "personal",
    text: "Pack light.",
    from: { kind: "passage" },
    updatedAt: 1,
    revision: "one",
  });
  await page.press("profile-knowledge");
  await page.press("knowledge-remove-memory:m");
  const line = alert.mock.calls.at(-1)![1];
  const pending = deferred<void>();
  page.write.mockReturnValueOnce(pending.promise);
  await page.confirm();
  expect(page.memoryReads).toHaveBeenCalledTimes(1);
  const back = page.view.root.findAll((node) => String(node.type) === "BackButton").at(-1)!;
  await act(async () => back.props.onPress({ nativeEvent: {} }));
  expect(page.find("knowledge-give")).toBeUndefined();
  await act(async () => pending.resolve());
  expect(page.memoryReads).toHaveBeenCalledTimes(2);
  expect(line).toContain("every bot that uses your profile");
});

async function pickWhileAway(home: boolean) {
  const listeners = new Set<(state: "active" | "inactive" | "background") => void>();
  const spy = vi.spyOn(AppState, "addEventListener").mockImplementation((_, fn) => {
    listeners.add(fn);
    return { remove: () => listeners.delete(fn) };
  });
  const state = (value: "active" | "inactive" | "background") =>
    act(async () => {
      AppState.currentState = value;
      for (const fn of listeners) fn(value);
    });
  try {
    const page = await knowledge();
    await page.press("profile-knowledge");
    await page.press("knowledge-give");
    const pick = deferred<Awaited<ReturnType<typeof page.pickers.files>>>();
    page.pickers.files.mockReturnValueOnce(pick.promise);
    await page.press("knowledge-pick");
    const sheet = page.find("knowledge-pick");
    await state("inactive");
    if (home) {
      await state("background");
      expect(page.find("knowledge-pick")).toBe(sheet);
      page.client.store.update((s) => ({
        ...s,
        connection: { ...s.connection, status: "disconnected" },
      }));
      await page.redraw();
      expect(page.find("knowledge-pick")).toBe(sheet);
      await state("active");
      page.client.store.update((s) => ({
        ...s,
        connection: { ...s.connection, status: "connected", connectedAt: 2000 },
        discovery: { ...s.discovery, botsRead: { ...page.stamp, connectedAt: 2000 } },
      }));
      await page.redraw();
      expect(page.find("knowledge-pick")).toBe(sheet);
      await state("inactive");
    }
    await act(async () => pick.resolve({ status: "picked", files: [page.picked] }));
    expect(page.find("knowledge-text")?.props.value).toBe("Pack.\n");
    await page.press("knowledge-save");
    expect(page.write).not.toHaveBeenCalled();
    await state("active");
    expect(page.find("knowledge-fileName")?.props.value).toBe("Cafe-guide.md");
    await page.press("knowledge-save");
    expect(page.write).toHaveBeenCalledTimes(1);
  } finally {
    AppState.currentState = "active";
    spy.mockRestore();
  }
}

it("#8256: Files can return while inactive without losing the sheet or sending a write", () =>
  pickWhileAway(false));

it("#8264: Files keeps its presenting sheet through Home and a new connection", () =>
  pickWhileAway(true));

it("#8264: Knowledge says when its computer is away, and never loads for good", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  page.client.store.update((s) => ({
    ...s,
    connection: { ...s.connection, status: "disconnected" },
  }));
  await page.redraw();
  expect(page.text()).toContain("Not connected to");
});

it("#8256: Knowledge asks for one file and keeps the draft if Files returns several", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  await page.press("knowledge-give");
  await page.type("text", "Original");
  page.pickers.files.mockResolvedValueOnce({
    status: "picked",
    files: [page.picked, { ...page.picked, name: "second.txt", uri: "second" }],
  });
  await page.press("knowledge-pick");
  expect(page.pickers.files).toHaveBeenCalledWith(false);
  expect(page.pickers.remove).toHaveBeenCalledTimes(2);
  expect(page.pickers.read).not.toHaveBeenCalled();
  expect(page.find("knowledge-text")?.props.value).toBe("Original");
  expect(page.text()).toContain("Choose one file");
});

it("#8256: an unanswered save leaves files readable and a late answer keeps newer words", async () => {
  const page = await knowledge();
  await page.press("profile-knowledge");
  await page.press("knowledge-give");
  await page.type("text", "Original");
  const pending = deferred<void>();
  page.write.mockReturnValueOnce(pending.promise);
  await page.press("knowledge-save");
  await page.press("knowledge-cancel");
  expect(page.find("knowledge-text")).toBeUndefined();
  await page.redraw(false);
  await page.redraw();
  await page.press("knowledge-view-trip.txt");
  expect(page.find("knowledge-file")?.props.children).toBe("Pack");
  await page.press("knowledge-give");
  expect(page.find("knowledge-text")?.props.value).toBe("Original");
  await page.type("text", "Newer words");
  await page.press("knowledge-save");
  expect(page.write).toHaveBeenCalledTimes(1);
  page.references.mockResolvedValueOnce({ ...page.list, files: [{ ...trip, name: "notes.txt" }] });
  await act(async () => pending.resolve());
  expect(page.find("knowledge-text")?.props.value).toBe("Newer words");
  expect(page.find("knowledge-view-notes.txt")).toBeDefined();
});

const preview: TurnContext = {
  taskId: "main",
  placeholder: "[task name]",
  parts: [
    { kind: "instructions", text: "Café\n" },
    { kind: "job", text: "Plan", fullSize: 2048 },
    { kind: "frame", text: "Start [task name]" },
    { kind: "memory", scope: "personal", text: "Shared" },
    { kind: "memory", file: "USER.md", text: "Local" },
    { kind: "memory", file: "MEMORY.md", text: "Save", cut: true },
    { kind: "memory", scope: "task", text: "Here" },
    { kind: "left-out", text: "More" },
    { kind: "situation", text: "Now" },
  ],
  note: "Next",
  loads: [{ name: "AGENTS.md", size: 42 }],
  skills: [
    { name: "plan", source: "bot" },
    { name: "list", source: "agent" },
  ],
};

async function memoryPreview(read: () => Promise<TurnContext>) {
  const { client } = fixture();
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token: "sample-secret" }));
  const send = vi.fn(async (command: BridgeCommand) => {
    if (command.type === "listMemoryItems") return { items: [], unread: [] };
    if (command.type === "listMemory") return { files: [] };
    if (command.type === "readBotJob")
      return { job: null, stamp: gatewayStamp(client.state.connection) };
    if (command.type === "readTurnContext") return read();
    return refuse(command);
  });
  runtime.mockReturnValue({
    client,
    engine: true,
    send,
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
  });
  client.store.update((state) => ({
    ...state,
    connection: { ...state.connection, engine: true, scopes: ["read"] },
  }));
  const reader = createProfileReader();
  function Profile() {
    const state = useSyncExternalStore(client.store.subscribe, client.store.get);
    return createElement(BotProfile, {
      bot: state.bots[0]!,
      state,
      stamp: gatewayStamp(state.connection),
      reader,
      visible: true,
      left: 0,
      onBack: vi.fn(),
      onRoutines: vi.fn(),
      onUsage: vi.fn(),
      onFiles: vi.fn(),
      onDelete: vi.fn(),
    });
  }
  const view = await mount(
    createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Profile)),
  );
  const press = (label: string) =>
    act(async () => {
      view.root
        .find((node) => pressable(node) && (node.props.testID === label || spoken(node) === label))
        .props.onPress({ nativeEvent: {} });
    });
  await press("profile-memories");
  expect(send.mock.calls.some(([cmd]) => cmd.type === "readTurnContext")).toBe(false);
  send.mockClear();
  const texts = () =>
    view.root
      .findAll((node) => node.type === ("Text" as never))
      .map((node) => node.children.join(""));
  const change = (bot: Partial<Bot>, connection: Partial<ClawtrateState["connection"]> = {}) =>
    act(async () =>
      client.store.update((state) => ({
        ...state,
        connection: { ...state.connection, ...connection },
        bots: [{ ...state.bots[0]!, ...bot }],
      })),
    );
  return { view, send, press, texts, change };
}

it("#8239: a reader can preview context in order with sizes, limits, the note, files and skills, then return to Memory", async () => {
  const { view, press, send, texts } = await memoryPreview(async () => preview);
  await press("Preview context");
  expect(send.mock.calls).toEqual([[{ type: "readTurnContext", botId }]]);
  const lines = texts();
  const start = lines.indexOf("When its session opens, 2 KB");
  expect(start).toBeGreaterThan(0);
  expect(lines.slice(0, start).join(" ")).toContain(
    "Until then, [task name] stands in for the name.",
  );
  expect(lines.slice(start)).toEqual([
    "When its session opens, 2 KB",
    "Instructions",
    "6 bytes",
    "Café",
    "Personality",
    "2 KB",
    "Shortened here. Pip gets all of it.",
    "Plan",
    "Clawtrate's words",
    "17 bytes",
    "Start [task name]",
    "Your profile",
    "6 bytes",
    "Shared",
    "What Pip knows about you",
    "5 bytes",
    "Local",
    "What Pip remembers",
    "4 bytes",
    "Cut to fit the size limit.",
    "Save",
    "Notes from this conversation",
    "4 bytes",
    "Here",
    "Size limit",
    "4 bytes",
    "More",
    "Where it is",
    "3 bytes",
    "Now",
    "Ahead of its next message",
    "Clawtrate's note",
    "4 bytes",
    "Next",
    "Loaded by its agent program itself",
    "AGENTS.md",
    "42 bytes",
    "Skills",
    "plan",
    "Pip's own",
    "list",
    "The program's",
  ]);
  await act(async () =>
    view.root.findByProps({ label: "Back to memory" }).props.onPress({ nativeEvent: {} }),
  );
  expect(texts()).not.toContain("Ahead of its next message");
  expect(texts()).toContain("Preview context");
});

it("#8257: a memory draft survives Preview context but never follows a replacement bot with the same ID", async () => {
  const { view, press, change } = await memoryPreview(async () => preview);
  await change({ createdAt: 1 }, { canManage: true });
  await press("memory-add-personal");
  const field = () => view.root.findAllByProps({ testID: "memory-text" })[0];
  act(() => {
    field()!.props.text.set("Keep this fact.");
    field()!.props.onTextChange("Keep this fact.");
  });
  await press("memory-preview");
  await act(async () =>
    view.root.findByProps({ label: "Back to memory" }).props.onPress({ nativeEvent: {} }),
  );
  expect(field()?.props.text.value).toBe("Keep this fact.");
  await change({ createdAt: 2 });
  expect(field()).toBeUndefined();
});

it("#8239: the preview is absent when the bot's folder is missing", async () => {
  const { change, texts } = await memoryPreview(async () => preview);
  expect(texts()).toContain("Preview context");
  await change({ missingFolder: "missing" });
  expect(texts()).not.toContain("Preview context");
});

it("#8239: a refused preview can retry, goes away offline and reads again on reconnect or changed instructions", async () => {
  const read = vi
    .fn(async () => ({ ...preview, loads: [], skills: null }))
    .mockRejectedValueOnce(new Error("Refused sample-secret"));
  const { press, change, texts } = await memoryPreview(read);
  await press("Preview context");
  expect(texts().join(" ")).toContain("Couldn't read this. Refused");
  expect(texts().join(" ")).not.toContain("sample-secret");
  await press("Try again");
  expect(texts()).toContain("Known after Pip's next turn.");
  expect(texts()).not.toContain("Loaded by its agent program itself");
  await change({}, { status: "reconnecting" });
  expect(texts()).toContain("Connect to your computer to preview what Pip gets.");
  expect(texts()).not.toContain("Next");
  expect(read).toHaveBeenCalledTimes(2);
  await change({}, { status: "connected", hello: 2 });
  await change({ theme: "Other" });
  expect(read).toHaveBeenCalledTimes(3);
  await change({ instructionsRev: 1 });
  expect(read).toHaveBeenCalledTimes(4);
  expect(texts()).toContain("Next");
});

it.each(["bot", "computer", "pairing"])(
  "#8239: a late context answer never appears under another %s",
  async (which) => {
    const old = deferred<TurnContext>();
    const next = deferred<TurnContext>();
    const read = vi.fn(() => next.promise).mockReturnValueOnce(old.promise);
    const { press, change, texts } = await memoryPreview(read);
    await press("Preview context");
    expect(texts()).toContain("Reading…");
    if (which === "bot") await change({ id: "second" });
    else await change({}, which === "computer" ? { gatewayId: "second" } : { pairingId: "second" });
    await act(async () => old.resolve({ ...preview, note: "Old answer" }));
    expect(texts()).not.toContain("Old answer");
    expect(texts()).toContain("Reading…");
    await act(async () => next.resolve(preview));
    expect(texts()).toContain("Next");
  },
);

it.each<[string, Partial<Bot>]>([
  ["its profile access is turned off", { usesProfile: false }],
  ["it moves to another computer", { worksOn: "second" }],
  ["its folder goes missing", { missingFolder: "missing" }],
])("#8239: an answer from before %s isn't shown as what the bot gets", async (_, bot) => {
  const old = deferred<TurnContext>();
  const read = vi.fn(async () => preview).mockReturnValueOnce(old.promise);
  const { press, change, texts } = await memoryPreview(read);
  await press("Preview context");
  await change(bot);
  await act(async () => old.resolve({ ...preview, note: "Old answer" }));
  expect(read).toHaveBeenCalledTimes(2);
  expect(texts()).not.toContain("Old answer");
  expect(texts()).toContain("Next");
});

it("#8239: preview text stays selectable and redacts credentials in parts, the placeholder, note, files and skills", async () => {
  const long = "paragraph\n".repeat(3000);
  const { view, press, texts } = await memoryPreview(async () => ({
    ...preview,
    placeholder: "sample-secret",
    parts: [
      { kind: "instructions", text: long + "sample-\u202esecret" },
      { kind: "job", text: "cut sample-se", fullSize: 48000 },
    ],
    note: "Note sample-secret",
    loads: [{ name: "sample-secret", size: 8 }],
    skills: [{ name: "sample-secret", source: "bot" }],
  }));
  await press("Preview context");
  expect(texts().join(" ")).not.toContain("sample-se");
  expect(
    view.root
      .findAll((node) => node.type === ("Text" as never) && node.props.selectable)
      .map((node) => node.children.join(""))
      .join(""),
  ).toContain(long);
});
