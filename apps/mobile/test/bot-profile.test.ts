import {
  ADMIN_SCOPES,
  INTERACTIVE_SCOPES,
  ClawtrateClient,
  createBridgeSession,
  gatewayStamp,
  NO_FAST_MODE,
  halfWords,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, useSyncExternalStore } from "react";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { FAST, URL_A, identifiedGateway } from "../../../packages/core/test/client-harness.ts";
import {
  GatewayError,
  deferred,
  memoryStorage,
  tokenKey,
  testHost,
  until,
} from "../../../packages/core/test/fake-gateway.ts";
import { PHONE_CLIENT } from "../src/client-options.ts";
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
import { themeFor, ThemeContext, TOUCH } from "../src/theme/index.ts";
import { startSwipe, swipeHandlers } from "./swipe-back-native.ts";

vi.mock("react-native", async () => ({
  ...(await import("./swipe-back-native.ts")).swipeBackNative(),
  View: "View",
  Text: "Text",
  Switch: "Switch",
  TextInput: "TextInput",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  RefreshControl: "RefreshControl",
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => true,
    sendAccessibilityEvent: vi.fn(),
    announceForAccessibilityWithOptions: vi.fn(),
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/Top.tsx", () => ({ BackButton: "BackButton" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/icons.tsx", () => ({ ChevronIcon: "ChevronIcon", EyeIcon: "EyeIcon" }));
vi.mock("../src/screens/Usage.tsx", () => ({ Usage: "Usage" }));
const runtime = vi.hoisted(() => vi.fn());
vi.mock("../src/runtime.ts", () => ({ useRuntime: runtime }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const botId = "pip";

function fixture(admin = false) {
  const gateway = identifiedGateway();
  gateway.handlers["agents.list"] = () => ({
    agents: [
      { id: botId, identity: { name: "Pip", theme: "Research" }, model: { primary: "demo/one" } },
    ],
  });
  const storage = admin
    ? memoryStorage({
        connection: JSON.stringify({ url: "wss://gateway.example", token: null }),
        [tokenKey("wss://gateway.example")]: JSON.stringify({
          token: "device-token",
          grantedScopes: INTERACTIVE_SCOPES,
          heldScopes: INTERACTIVE_SCOPES,
        }),
      })
    : undefined;
  const client = new ClawtrateClient(testHost(gateway, storage), { ...FAST, ...PHONE_CLIENT });
  const open = async () => {
    if (admin) {
      gateway.handlers["device.scopes.requestUpgrade"] = () => ({ requestId: "upgrade" });
      gateway.handlers["device.scopes.waitUpgrade"] = () => ({
        status: "approved",
        requestId: "upgrade",
        deviceToken: "admin-token",
        scopes: ADMIN_SCOPES,
      });
      await client.start();
      await until(() => client.state.connection.canWrite);
      await client.requestAccess("admin");
      await until(() => client.state.connection.canAdmin);
    } else await client.connect({ url: URL_A, token: "fixture" });
    await until(
      () => client.state.discovery.status === "ready" && client.state.connection.gatewayId !== null,
    );
    return gatewayStamp(client.state.connection);
  };
  return { gateway, client, open };
}

it("F-040 F-042 F-043 F-242: refreshes identity and reads confirmed settings and instruction text on a read connection", async () => {
  const { gateway, client, open } = fixture();
  gateway.handlers["config.get"] = () => ({
    config: {
      agents: {
        defaults: { model: "demo/default", thinkingDefault: "low" },
        entries: {
          pip: { model: { primary: "demo/one" }, thinkingDefault: "high" },
        },
      },
    },
  });
  gateway.handlers["agents.files.get"] = () => ({
    agentId: botId,
    file: { name: "AGENTS.md", content: "Keep a log." },
  });
  try {
    const stamp = await open();
    expect(client.state.connection.scopes).toEqual(["operator.read"]);
    gateway.handlers["agents.list"] = () => ({
      agents: [{ id: botId, identity: { name: "Pip", theme: "Updated label" }, model: "demo/two" }],
    });
    await client.refreshProfileBot(botId, stamp);
    expect(client.state.bots[0]).toMatchObject({
      name: "Pip",
      model: "demo/two",
      theme: "Updated label",
    });
    await expect(client.readProfileSettings(botId, stamp)).resolves.toMatchObject({
      model: { text: "demo/one" },
      effort: { text: "high" },
    });
    await expect(client.readProfileInstruction(botId, stamp, "AGENTS.md")).resolves.toEqual({
      text: "Keep a log.",
      cut: false,
    });
    gateway.handlers["agents.files.get"] = () => ({
      agentId: botId,
      file: { name: "SOUL.md", missing: true },
    });
    await expect(client.readProfileInstruction(botId, stamp, "SOUL.md")).resolves.toBeNull();
    gateway.handlers["agents.files.get"] = () => ({
      agentId: "other",
      file: { name: "SOUL.md", content: "Other bot." },
    });
    await expect(client.readProfileInstruction(botId, stamp, "SOUL.md")).rejects.toThrow(
      "instruction file",
    );
    expect(gateway.calls("agents.files.set")).toHaveLength(0);
    expect(gateway.calls("config.patch")).toHaveLength(0);
  } finally {
    client.stop();
  }
});

it("F-037: a picture edit refuses a roster reply overtaken by a config-change refresh", async () => {
  const { gateway, client, open } = fixture();
  try {
    const stamp = await open();
    const pending = deferred<unknown>();
    const started = deferred<void>();
    gateway.handlers["agents.list"] = () => {
      started.resolve();
      return pending.promise;
    };
    const checking = client.refreshProfileBot(botId, stamp, "edit");
    await started.promise;
    gateway.handlers["agents.list"] = () => ({
      agents: [{ id: botId, identity: { name: "Pip", theme: "New label" } }],
    });
    gateway.emit("config.changed", { path: "openclaw.json", hash: "h2", ts: 2 });
    await until(() => client.state.bots[0]?.theme === "New label");
    pending.resolve({
      agents: [
        { id: botId, identity: { name: "Pip", avatarUrl: "https://example.org/replacement.png" } },
      ],
    });
    await expect(checking).rejects.toThrow("The bot list changed while checking the picture.");
    expect(client.state.bots[0]?.avatarUrl).toBeNull();
    expect(gateway.calls("agents.update")).toHaveLength(0);
  } finally {
    client.stop();
  }
});

it("F-199 F-361: reports the bot's skill availability and reads its own card by key", async () => {
  const { gateway, client, open } = fixture();
  gateway.handlers["skills.status"] = () => ({
    agentId: botId,
    skills: [
      {
        skillKey: "one",
        name: "One",
        description: "Find notes.",
        disabled: false,
        blockedByAllowlist: false,
        skillCard: {},
      },
      { skillKey: "two", name: "Two", disabled: false, blockedByAllowlist: true },
      { skillKey: "three", name: "Three", disabled: true, blockedByAllowlist: false },
      { skillKey: "four", name: "Four" },
    ],
  });
  gateway.handlers["skills.skillCard"] = () => ({
    skillKey: "one",
    content: "Find notes by title.",
  });
  try {
    const stamp = await open();
    const report = await client.readProfileSkills(botId, stamp);
    expect(report.rows).toMatchObject([
      {
        key: "one",
        name: { text: "One" },
        description: { text: "Find notes." },
        enabled: true,
        hasCard: true,
      },
      { key: "two", enabled: false, hasCard: false },
      { key: "three", enabled: false },
      { key: "four", enabled: null },
    ]);
    await expect(client.readProfileSkillCard(botId, stamp, "one")).resolves.toEqual({
      text: "Find notes by title.",
      cut: false,
    });
    expect(gateway.calls("skills.skillCard")).toEqual([{ agentId: botId, skillKey: "one" }]);
    await expect(client.readProfileSkillCard(botId, stamp, "two")).rejects.toThrow("instructions");
    gateway.handlers["skills.status"] = () => ({ agentId: "other", skills: [] });
    await expect(client.readProfileSkills(botId, stamp)).rejects.toThrow("this bot's skills");
  } finally {
    client.stop();
  }
});

it("F-211 F-242: a refused notes list leaves root memory and the other parts usable", async () => {
  const { gateway, client, open } = fixture();
  const session = createBridgeSession(client);
  gateway.handlers["clawtrate-memory.list"] = () => {
    throw new GatewayError({
      code: "INVALID_REQUEST",
      message: "Unknown method: clawtrate-memory.list",
    });
  };
  gateway.handlers["agents.files.get"] = () => ({
    file: {
      content: "Remember the weekly review.",
      hash: "f".repeat(64),
      updatedAtMs: 1_700_000_000_000,
    },
  });
  gateway.handlers["skills.status"] = () => ({ agentId: botId, skills: [] });
  try {
    const stamp = await open();
    const notes = await session.apply({ type: "listMemory", botId });
    expect(notes.files).toEqual([]);
    expect(profileIssue(notes.notesError!, "notes")).toBe("This gateway doesn't report notes.");
    expect(profileIssue("Refused with private detail", "notes")).toBe("Couldn't load notes.");
    await expect(
      session.apply({ type: "readMemory", botId, path: "MEMORY.md" }),
    ).resolves.toMatchObject({
      content: "Remember the weekly review.",
      modifiedAt: 1_700_000_000_000,
    });
    await expect(client.readProfileSkills(botId, stamp)).resolves.toEqual({
      rows: [],
      truncated: false,
    });
  } finally {
    client.stop();
  }
});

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
      await expect(client.readProfileSettings(botId, gatewayStamp(connection))).rejects.toThrow(
        "unavailable",
      );
    }
    const removed = { ...state, bots: [] };
    expect(profileConnection(removed, stamp, botId)).toBeNull();
    expect(settled(route, removed)).toBe(HOME);
    await expect(client.readProfileSettings("other", stamp)).rejects.toThrow("unavailable");
  } finally {
    client.stop();
  }
});

it("F-040 F-361: an instruction excerpt hides a credential piece at the core bound", async () => {
  const { gateway, client, open } = fixture();
  const secrets = createSecrets();
  secrets.learn("connection", JSON.stringify({ token: "token-prefix-tail" }));
  gateway.handlers["agents.files.get"] = () => ({
    agentId: botId,
    file: { name: "AGENTS.md", content: "a".repeat(65_522) + " token-prefix-tail" },
  });
  try {
    const stamp = await open();
    const value = await client.readProfileInstruction(botId, stamp, "AGENTS.md");
    expect(value?.cut).toBe(true);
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
  } finally {
    client.stop();
  }
});

it("F-034 F-627: the profile restores its draft only after the same bot and job are read on the new connection", async () => {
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
    const session = createBridgeSession(client);
    const send = (command: BridgeCommand) =>
      command.type === "readBotJob"
        ? read()
        : command.type === "setBotJob"
          ? write(command.job)
          : session.apply(command);
    runtime.mockReturnValue({ client, send, redact: String, redactExcerpt: String });
    // draw supplies the roster from each hello, including the interval before the new one arrives.
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    const bot = client.state.bots[0]!;
    const route: ProfileRoute = { ...stamp, botId: bot.id, name: "profile", page: "overview" };
    const hello = { ...client.state.connection, scopes: ["operator.admin"], canAdmin: true };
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
          preview: null,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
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
    await draw({ ...hello, status: "reconnecting", gatewayId: null, canAdmin: false, scopes: [] });
    expect(field()).toBeUndefined();
    const next = { ...hello, connectedAt: hello.connectedAt! + 1 };
    await draw(next, hello.connectedAt);
    expect(read).toHaveBeenCalledTimes(1);
    expect(field()).toBeUndefined();
    await draw(next);
    expect(field()).toBeUndefined();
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
    expect(field()).toBeUndefined();
    expect(find("bot-job-value")?.props.children).toBe("Someone else's change.");
    await press("bot-job-change");
    await act(async () => field()!.props.onChangeText(edited));
    const left = find("bot-job-save")!.props.onPress;
    await draw(changed, changed.connectedAt, false);
    await act(async () => left({ nativeEvent: {} }));
    await draw(changed);
    expect(field()).toBeUndefined();
    await press("bot-job-change");
    await act(async () => field()!.props.onChangeText(edited));
    await draw({ ...changed, scopes: ["operator.read"], canAdmin: false });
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
    const session = createBridgeSession(client);
    runtime.mockReturnValue({
      client,
      send: session.apply.bind(session),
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
          preview: null,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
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
  const { gateway, client, open } = fixture();
  const session = createBridgeSession(client);
  const secrets = createSecrets();
  const token = "private-fixture-token";
  secrets.learn("connection", JSON.stringify({ token }));
  runtime.mockReturnValue({
    client,
    send: session.apply.bind(session),
    redact: secrets.redact,
    redactExcerpt: secrets.excerpt,
  });
  const first = deferred<object>();
  const hash = "f".repeat(64);
  const modifiedAt = 1_700_000_000_000;
  gateway.handlers["config.get"] = () => first.promise;
  gateway.handlers["agents.files.get"] = (params) => {
    const { name } = params as { name: string };
    if (name === "SOUL.md") throw new GatewayError({ code: "FORBIDDEN", message: token });
    return {
      agentId: botId,
      file: { name, content: `Plan with ${token}`, hash, updatedAtMs: modifiedAt },
    };
  };
  gateway.handlers["clawtrate-memory.list"] = () => ({
    files: [{ path: "memory/review.md", hash, modifiedAt }],
  });
  gateway.handlers["clawtrate-memory.read"] = () => ({
    content: "Review notes.",
    hash,
    modifiedAt,
  });
  gateway.handlers["skills.status"] = () => ({
    agentId: botId,
    skills: [
      {
        skillKey: "demo",
        name: "Demo",
        description: "Find notes",
        disabled: false,
        blockedByAllowlist: false,
        filePath: "skills/demo/SKILL.md",
      },
    ],
  });
  gateway.handlers["skills.files.get"] = () => ({
    path: "skills/demo/SKILL.md",
    content: "Search the notes.",
  });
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
        preview: null,
        onBack,
        onRoutines,
        onUsage,
        onFiles,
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
      act(async () => node("Pressable", match).props.onPress({ nativeEvent: {} }));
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
    // VoiceOver's Headings rotor stops at Model and Effort, as before they shared a row (#1947),
    // while Effort loads as well as once it is read: two rows, each a heading (#2210).
    const headings = () =>
      view!.root
        .findAll(
          (node) =>
            node.type === ("Text" as ReactTestInstance["type"]) &&
            node.props.accessibilityRole === "header",
        )
        .map((node) => node.children.join(""));
    expect(tree()).toContain("Loading ");
    expect(tree()).toContain("demo/one");
    expect(headings()).toEqual(expect.arrayContaining(["Model", "Effort"]));
    await act(async () =>
      first.resolve({ config: { agents: { defaults: { thinkingDefault: "medium" } } } }),
    );
    expect(tree()).toContain("Medium");
    expect(headings()).toEqual(expect.arrayContaining(["Model", "Effort"]));
    expect(tree()).toContain("Couldn't load personality.");
    expect(tree()).not.toContain(token);
    gateway.handlers["agents.files.get"] = (params) => {
      const { name } = params as { name: string };
      return {
        agentId: botId,
        file: { name, content: `Plan with ${token}`, hash, updatedAtMs: modifiedAt },
      };
    };
    await press((node) => node.props.accessibilityLabel === "Try again");
    expect(tree()).toContain("profile-SOUL.md");
    // #2433: the first level names each file as the desktop does; its file name is one level down.
    const rowNames = view!.root
      .findAll((node) => node.type === ("Pressable" as ReactTestInstance["type"]))
      .map((node) => String(node.props.accessibilityLabel));
    expect(rowNames).toEqual(
      expect.arrayContaining([
        "How it works",
        "Personality",
        expect.stringMatching(/^What Pip remembers, /),
        expect.stringMatching(/^What Pip knows about you, /),
      ]),
    );
    expect(rowNames.filter((name) => /\b(AGENTS|SOUL|MEMORY|USER)\.md\b/.test(name))).toEqual([]);

    const scroll = node("ScrollView", (node) => !!node.props.refreshControl);
    const count = gateway.calls("config.get").length;
    await act(async () => scroll.props.refreshControl.props.onRefresh());
    expect(gateway.calls("config.get")).toHaveLength(count + 1);
    expect(
      node("SafeAreaView", (node) => node.props.testID === "bot-profile").props.style
        .backgroundColor,
    ).toBe(themeFor("dark").c.bg);
    const instruction = node("Pressable", (node) => node.props.testID === "profile-AGENTS.md");
    expect(instruction.props.accessibilityRole).toBe("button");
    expect(instruction.props.style({ pressed: false }).minHeight).toBe(TOUCH.taskRow);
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

    await press((node) => node.props.accessibilityLabel.startsWith("memory/review.md, "));
    await act(() => until(() => tree().includes("Review notes.")));
    await backDetail();
    await press((node) => node.props.accessibilityLabel === "Demo, On · Find notes");
    await act(() =>
      until(
        () =>
          gateway.calls("skills.files.get").length > 0 || tree().includes("This file is empty."),
      ),
    );
    expect(gateway.calls("skills.files.get")).toEqual([
      { agentId: botId, path: "skills/demo/SKILL.md" },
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
    expect(gateway.calls("agents.files.set")).toHaveLength(0);
  } finally {
    await act(async () => view?.unmount());
    client.stop();
  }
});

it.each([true, false])(
  "F-043: a mounted profile edits advertised effort with catalogue available=%s and preserves the configured account",
  checkProfileEffort,
);

async function checkProfileEffort(available: boolean) {
  const { gateway, client, open } = fixture(true);
  const boundModel = "demo/one@demo:work";
  const entry = { model: boundModel, thinkingDefault: "low" };
  // agents.list reports demo/one; only config.get includes the shared account.
  gateway.handlers["config.get"] = () => ({
    hash: "revision",
    config: { agents: { entries: { pip: entry } } },
  });
  gateway.handlers["models.list"] = () => ({
    models: [
      { provider: "other", id: "one", thinkingLevels: ["off"] },
      {
        provider: "demo",
        id: "one",
        available,
        ...(available ? { name: "Demo One" } : {}),
        thinkingLevels: [{ id: "low" }, { id: "high" }, "high"],
      },
      { provider: "demo", id: "two", thinkingLevels: ["medium"] },
    ],
  });
  const session = createBridgeSession(client);
  const send = vi.fn(session.apply.bind(session));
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
      preview: null,
      onBack: vi.fn(),
      onRoutines: vi.fn(),
      onUsage: vi.fn(),
      onFiles: vi.fn(),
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
    const modelName = () => hosts("profile-model-value")[0]?.props.children;
    const choices = () => hosts("profile-effort-choice");
    const press = async (n: ReactTestInstance) =>
      act(async () => n.props.onPress({ nativeEvent: {} }));
    for (const changed of [
      { bot: { ...bot, id: "other" } },
      { stamp: { ...stamp, gatewayId: "elsewhere" } },
      { bot: { ...bot, model: "demo/two" } },
      { state: { ...state, connection: { ...state.connection, canAdmin: false } } },
      { visible: false },
    ]) {
      await draw();
      // #2433: the Effort row itself opens the choices; there is no second button for it.
      expect(change()).toHaveLength(1);
      expect(change()[0]!.props.accessibilityLabel).toBe("Effort, Low");
      expect(change()[0]!.props.accessibilityState.expanded).toBe(false);
      expect(change()[0]!.findAllByType("ChevronIcon" as ReactTestInstance["type"])).toHaveLength(
        1,
      );
      expect(view!.root.findAll((n) => n.props.accessibilityLabel === "Change effort")).toEqual([]);
      await press(change()[0]!);
      expect(change()[0]!.props.accessibilityState.expanded).toBe(true);
      expect(
        choices().map((n) => [n.props.accessibilityLabel, n.props.accessibilityState.checked]),
      ).toEqual([
        ["Low", true],
        ["High", false],
      ]);
      const stale = choices()[1]!.props.onPress;
      await draw(changed);
      expect(change()).toHaveLength(0);
      expect(choices()).toHaveLength(0);
      await act(async () => stale({ nativeEvent: {} }));
      expect(send.mock.calls.filter(([c]) => c.type === "setBotEffort")).toEqual([]);
    }
    await draw();
    expect(gateway.calls("models.list")).toContainEqual({
      agentId: "pip",
      provider: "demo",
      includeDetails: true,
    });
    await press(change()[0]!);
    const before = await client.readProfileSettings(botId, stamp);
    expect(before.model.text).toBe(boundModel);
    expect(modelName()).toBe(available ? "Demo One" : "one");
    expect(before.effort.text).toBe("low");
    const reads = gateway.calls("config.get").length;
    // An acknowledged write alone doesn't establish the displayed value.
    gateway.handlers["config.patch"] = () => ({ ok: true });
    await press(choices()[1]!);
    expect(send).toHaveBeenCalledWith({
      type: "setBotEffort",
      botId: "pip",
      provider: "demo",
      model: "one",
      effort: "high",
      stamp,
    });
    expect(gateway.calls("config.patch")).toEqual([
      {
        baseHash: "revision",
        raw: JSON.stringify({ agents: { entries: { pip: { thinkingDefault: "high" } } } }),
      },
    ]);
    expect(gateway.calls("config.get").length).toBeGreaterThan(reads + 1);
    expect(hosts("profile-effort-value")[0]!.props.children).toBe("Low");
    await press(change()[0]!);
    gateway.handlers["config.patch"] = (params) => {
      const patch = JSON.parse((params as { raw: string }).raw);
      Object.assign(entry, patch.agents.entries.pip);
      return { ok: true };
    };
    const patches = gateway.calls("config.patch").length;
    vi.spyOn(client, "readProfileSettings").mockRejectedValueOnce(new Error("Read timed out."));
    await press(choices()[1]!);
    expect(hosts("profile-effort-value")).toHaveLength(0);
    await press(hosts("profile-effort-retry")[0]!);
    expect(hosts("profile-effort-value")[0]!.props.children).toBe("High");
    const after = await client.readProfileSettings(botId, stamp);
    expect(after.model.text).toBe(boundModel);
    expect(after.effort.text).toBe("high");
    await act(async () => view!.unmount());
    view = undefined;
    await draw();
    expect(hosts("profile-effort-value")[0]!.props.children).toBe("High");
    expect(gateway.calls("config.patch").slice(patches)).toEqual([
      {
        baseHash: "revision",
        raw: JSON.stringify({ agents: { entries: { pip: { thinkingDefault: "high" } } } }),
      },
    ]);
    // Another admin changed the configured model before this phone's menu caught up.
    await press(change()[0]!);
    entry.model = "demo/two";
    await press(choices()[0]!);
    expect(gateway.calls("config.patch")).toHaveLength(2);
    expect(hosts("profile-effort-error")[0]!.props.children).toContain("model has changed");

    const reopen = async () => {
      await act(async () => view!.unmount());
      view = undefined;
      await draw();
    };
    gateway.handlers["config.get"] = () => ({
      config: { agents: { entries: { pip: { model: boundModel } } } },
    });
    await reopen();
    expect(hosts("profile-effort-value")[0]!.props.children).toBe("Not reported");
    await press(change()[0]!);
    expect(choices().every((n) => !n.props.accessibilityState.checked)).toBe(true);

    for (const models of [[], [{ provider: "demo", id: "one", thinkingLevels: [] }]]) {
      gateway.handlers["models.list"] = () => ({ models });
      await reopen();
      expect(change()).toHaveLength(0);
    }
    gateway.handlers["config.get"] = () => ({
      config: { agents: { defaults: { model: boundModel, thinkingDefault: "medium" } } },
    });
    const catalogs = gateway.calls("models.list").length;
    await reopen();
    expect(hosts("profile-effort-value")[0]!.props.children).toBe("Medium");
    // The default model still has a catalogue read for the bot switch.
    expect(gateway.calls("models.list").slice(catalogs)).toEqual([
      { agentId: botId, provider: "demo", includeDetails: true },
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
    const { gateway, client, open } = fixture(true);
    const entry = { model: "demo/one", thinkingDefault: "low" };
    const write = deferred<void>();
    const reading = deferred<void>();
    let hold = false;
    gateway.handlers["config.get"] = async () => {
      const answer = { hash: "revision", config: { agents: { entries: { pip: { ...entry } } } } };
      if (hold) {
        hold = false;
        await reading.promise;
      }
      return answer;
    };
    gateway.handlers["config.patch"] = async (params) => {
      await write.promise;
      if (!saved) throw new GatewayError({ code: "INVALID_REQUEST", message: "Config refused." });
      Object.assign(entry, JSON.parse((params as { raw: string }).raw).agents.entries.pip);
      return { ok: true };
    };
    gateway.handlers["models.list"] = () => ({
      models: [
        { provider: "demo", id: "one", thinkingLevels: ["low", "high"] },
        { provider: "demo", id: "two", thinkingLevels: ["low", "high"] },
      ],
    });
    const session = createBridgeSession(client);
    runtime.mockReturnValue({
      client,
      send: session.apply.bind(session),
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
          preview: null,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
        });
      }
      await act(async () => {
        view = create(
          createElement(ThemeContext.Provider, { value: themeFor("light") }, createElement(Live)),
        );
      });
      const hosts = (id: string) =>
        view!.root.findAll((n) => typeof n.type === "string" && n.props.testID === id);
      const press = async (n: ReactTestInstance) =>
        act(async () => n.props.onPress({ nativeEvent: {} }));
      const saving = () =>
        view!.root.findAll(
          (n) => typeof n.type === "string" && n.props.children === "Saving effort…",
        );
      const refresh = () =>
        act(async () =>
          view!.root
            .find((n) => typeof n.type === "string" && !!n.props.refreshControl)
            .props.refreshControl.props.onRefresh(),
        );
      await press(hosts("profile-effort")[0]!);
      await press(hosts("profile-effort-choice")[1]!);
      expect(gateway.calls("config.patch")).toHaveLength(1);

      // Read again before the write lands: the save is still under way and takes no second choice.
      await refresh();
      expect(hosts("profile-effort-value")[0]!.props.children).toBe("Low");
      expect(saving()).toHaveLength(1);
      expect(
        hosts("profile-effort-choice").map((n) => n.props.accessibilityState.disabled),
      ).toEqual([true, true]);
      await press(hosts("profile-effort-choice")[0]!);
      expect(gateway.calls("config.patch")).toHaveLength(1);

      // Read again, still unanswered when the write lands.
      hold = true;
      await refresh();
      expect(hosts("profile-effort-choice")).toHaveLength(0);
      await act(async () => write.resolve());
      await act(async () => reading.resolve());
      if (saved) {
        await act(() => until(() => hosts("profile-effort-value")[0]?.props.children === "High"));
        expect(hosts("profile-effort")[0]!.props.accessibilityState.expanded).toBe(false);
      } else {
        expect(hosts("profile-effort-value")[0]!.props.children).toBe("Low");
        expect(hosts("profile-effort-error")[0]!.props.children).toContain("Config refused.");
        expect(saving()).toHaveLength(0);

        // Closing the choices on the level that is set ends the refusal: a later read keeps them closed.
        await press(hosts("profile-effort-choice")[0]!);
        await refresh();
        await act(() =>
          until(() => hosts("profile-effort")[0]?.props.accessibilityState.expanded === false),
        );
        expect(hosts("profile-effort-error")).toHaveLength(0);

        // A refusal for one model doesn't open the next model's choices.
        await press(hosts("profile-effort")[0]!);
        await press(hosts("profile-effort-choice")[1]!);
        await act(() => until(() => hosts("profile-effort-error").length === 1));
        entry.model = "demo/two";
        await act(async () =>
          client.store.update((state) => ({
            ...state,
            bots: state.bots.map((row) => ({ ...row, model: "demo/two" })),
          })),
        );
        await act(() =>
          until(() => hosts("profile-effort")[0]?.props.accessibilityState.expanded === false),
        );
        expect(hosts("profile-effort-error")).toHaveLength(0);
      }
    } finally {
      if (view) await act(async () => view!.unmount());
      client.stop();
    }
  },
);

it("on the engine the profile has no Usage row, since one bot's usage is counts the engine doesn't keep", async () => {
  const { client, open } = fixture();
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    const session = createBridgeSession(client);
    const bot = client.state.bots[0]!;
    const rows = async (engine: boolean) => {
      runtime.mockReturnValue({
        client,
        send: (command: BridgeCommand) => session.apply(command),
        redact: String,
        redactExcerpt: String,
        ...(engine && { engine: true }),
      });
      const element = createElement(
        ThemeContext.Provider,
        { value: themeFor("dark") },
        createElement(BotProfile, {
          bot,
          state: client.state,
          stamp,
          reader: createProfileReader(),
          visible: true,
          left: 0,
          preview: null,
          onBack: vi.fn(),
          onRoutines: vi.fn(),
          onUsage: vi.fn(),
          onFiles: vi.fn(),
        }),
      );
      await act(async () => {
        if (view) view.update(element);
        else view = create(element);
      });
      return view!.root
        .findAll((n) => typeof n.type === "string" && typeof n.props.testID === "string")
        .map((n) => n.props.testID as string);
    };
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    const engine = await rows(true);
    expect(engine).not.toContain("profile-usage");
    expect(engine).toContain("profile-routines");
    expect(engine).toContain("profile-files");
    expect(await rows(false)).toContain("profile-usage");
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
  }
});

it("F-040: on the engine the profile reads what the bot is for and shows it under its heading", async () => {
  const { client, open } = fixture();
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    // A device the engine lets in holds the engine's own scopes, none of the gateway's.
    client.store.update((state) => ({
      ...state,
      connection: { ...state.connection, scopes: ["read", "operate", "manage"], engine: true },
    }));
    const session = createBridgeSession(client);
    const send = vi.fn((command: BridgeCommand) =>
      command.type === "readBotJob"
        ? Promise.resolve({ job: "Pip looks after the garden.", stamp })
        : session.apply(command),
    );
    runtime.mockReturnValue({ client, send, redact: String, redactExcerpt: String, engine: true });
    await act(async () => {
      view = create(
        createElement(
          ThemeContext.Provider,
          { value: themeFor("dark") },
          createElement(BotProfile, {
            bot: client.state.bots[0]!,
            state: client.state,
            stamp,
            reader: createProfileReader(),
            visible: true,
            left: 0,
            preview: null,
            onBack: vi.fn(),
            onRoutines: vi.fn(),
            onUsage: vi.fn(),
            onFiles: vi.fn(),
          }),
        ),
      );
    });
    const job = () =>
      view!.root.findAll(
        (node) => typeof node.type === "string" && node.props.testID === "bot-job-value",
      )[0]?.props.children;
    await act(() => until(() => job() !== undefined));
    expect(job()).toBe("Pip looks after the garden.");
    expect(send).toHaveBeenCalledWith({ type: "readBotJob", botId });
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
  }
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
    const session = createBridgeSession(client);
    const hash = "a".repeat(64);
    let roots: string[] = [];
    const send = vi.fn((command: BridgeCommand) =>
      command.type === "readBotJob"
        ? Promise.resolve({ job: null, stamp })
        : command.type === "listMemory"
          ? Promise.resolve({ files: [], notesError: null, truncated: false })
          : command.type === "readMemory"
            ? Promise.resolve(
                roots.includes(command.path)
                  ? { path: command.path, content: "Likes ferns.", hash, modifiedAt: 1 }
                  : { path: command.path, content: "", hash: null, modifiedAt: null },
              )
            : session.apply(command),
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
              preview: null,
              onBack: vi.fn(),
              onRoutines: vi.fn(),
              onUsage: vi.fn(),
              onFiles: vi.fn(),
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

    await draw();
    const value = view!.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "bot-job-value",
    );
    expect(value.children).toEqual(["Not set yet"]);
    expect(JSON.stringify(value.props.style)).toContain(muted);
    // No memory file and no notes: the one line says so.
    expect(texts().filter((text) => text === "No notes yet")).toHaveLength(1);

    // A memory file is shown by its row alone, with no "No notes yet" under it.
    roots = ["MEMORY.md"];
    await draw();
    expect(texts()).toContain("What Pip remembers");
    expect(texts()).not.toContain("No notes yet");

    // With the bot list not read on this connection, there's no job to show, and no heading.
    await draw({ ...client.state, discovery: { ...client.state.discovery, botsRead: null } });
    expect(texts()).not.toContain("What it's for");
    expect(texts()).toContain("Routines");
  } finally {
    if (view) await act(async () => view!.unmount());
    client.stop();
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
    const session = createBridgeSession(client);
    // As the engine refuses it: another device's change of model has already reached the store.
    const send = vi.fn(async (command: BridgeCommand) => {
      if (command.type !== "setBotFastMode") return session.apply(command);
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
        preview: null,
        onBack: vi.fn(),
        onRoutines: vi.fn(),
        onUsage: vi.fn(),
        onFiles: vi.fn(),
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
    await act(async () => byId("bot-fast-mode")[0]!.props.onValueChange(true));
    await act(() => until(() => byId("bot-fast-mode-refused").length > 0));
    expect(byId("bot-fast-mode")).toHaveLength(0);
    const refusal = () => byId("bot-fast-mode-refused")[0]?.props.children as string | undefined;
    expect(refusal()).toBe(
      "This model doesn't offer fast mode. In Clawtrate on your computer, choose a model that offers fast mode.",
    );
    await act(async () => named.resolve());
    await act(() => until(() => refusal()?.startsWith("Garden Small") === true));
    expect(refusal()).toBe(
      "Garden Small doesn't offer fast mode. In Clawtrate on your computer, choose a model that offers fast mode.",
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
    await act(() => until(() => view!.root.findAllByProps({ value: "Garden Small" }).length > 0));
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
    const session = createBridgeSession(client);
    // The engine client refuses from the bot's model as its store holds it: another device's change
    // has reached the store, and the profile still shows the model it replaced.
    const send = vi.fn(async (command: BridgeCommand) => {
      if (command.type !== "setBotFastMode") return session.apply(command);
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
        preview: null,
        onBack: vi.fn(),
        onRoutines: vi.fn(),
        onUsage: vi.fn(),
        onFiles: vi.fn(),
      });
    }
    await act(async () => {
      view = create(
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Live)),
      );
    });
    const byId = (id: string) =>
      view!.root.findAll((node) => typeof node.type === "string" && node.props.testID === id);
    const refusal = () => byId("bot-fast-mode-refused")[0]?.props.children as string | undefined;
    await act(() => until(() => byId("bot-fast-mode").length > 0));
    await act(async () => byId("bot-fast-mode")[0]!.props.onValueChange(true));
    await act(() => until(() => byId("bot-fast-mode-refused").length > 0));
    // While the refused model's details load the line names no model, never the one it replaced.
    await act(() => until(() => readModel.mock.calls.some(([, , ref]) => ref.model === "two")));
    expect(byId("bot-fast-mode")).toHaveLength(0);
    expect(refusal()).toMatch(/^This model doesn't offer fast mode\./);
    await act(async () => named.resolve());
    await act(() => until(() => refusal()?.startsWith("Garden Small") === true));
    await change({ name: "Otto Two", avatarUrl: "https://example.invalid/otto.png" });
    expect(refusal()).toMatch(/^Garden Small doesn't offer fast mode\./);
    expect(byId("bot-fast-mode")).toHaveLength(0);
    // Another change of model ends it, though that model's read fails.
    await change({ model: "demo/three" });
    await act(() => until(() => readModel.mock.calls.some(([, , ref]) => ref.model === "three")));
    await act(async () => {});
    expect(byId("bot-fast-mode-refused")).toHaveLength(0);
    // Back on the refused model, with no press since, the profile reads it and offers nothing.
    await change({ model: "demo/two" });
    await act(() => until(() => view!.root.findAllByProps({ value: "Garden Small" }).length > 0));
    expect(byId("bot-fast-mode-refused")).toHaveLength(0);
    expect(byId("bot-fast-mode")).toHaveLength(0);
  } finally {
    await act(async () => view?.unmount());
    client.stop();
  }
});

it("on the engine, the profile names the model, shows no Effort it doesn't report, shows the bot's own skill with its text and the agent's with one line", async () => {
  const { client, open } = fixture();
  let view: ReactTestRenderer | undefined;
  try {
    const stamp = await open();
    // What `engine-profile.ts` answers: the engine's model by its name, a skill with no state.
    vi.spyOn(client, "refreshProfileBot").mockResolvedValue();
    vi.spyOn(client, "readProfileSettings").mockResolvedValue({
      model: { text: "codex/garden-small", cut: false },
      hasOwnModel: true,
      fast: false,
      gatewayFast: null,
      effort: { text: "", cut: false },
    });
    vi.spyOn(client, "readProfileModel").mockResolvedValue({
      provider: "codex",
      id: "garden-small",
      name: "Garden Small",
      available: true,
      levels: [],
      defaultLevel: null,
      supportsFast: false,
    });
    vi.spyOn(client, "readProfileInstruction").mockResolvedValue({ text: "Water.", cut: false });
    vi.spyOn(client, "readProfileSkills").mockResolvedValue({
      rows: [
        {
          key: "prune",
          name: { text: "prune", cut: false },
          description: { text: "Cuts back what has overgrown.", cut: false },
          enabled: null,
          hasCard: true,
          path: null,
        },
        {
          key: "seed",
          name: { text: "seed", cut: false },
          description: { text: "Sows the next row.", cut: false },
          enabled: null,
          hasCard: false,
          path: null,
        },
      ],
      truncated: false,
    });
    const card = vi
      .spyOn(client, "readProfileSkillCard")
      .mockResolvedValue({ text: "Cut back to the second bud.", cut: false });
    // The bot's agent, as the engine's accounts bind it.
    client.store.update((state) => ({
      ...state,
      accounts: {
        ...state.accounts,
        bindings: [{ ...state.accounts.bindings[0]!, botId, provider: "claude" }],
      },
    }));
    const file = vi.spyOn(client, "readProfileSkillFile");
    const session = createBridgeSession(client);
    runtime.mockReturnValue({
      client,
      send: session.apply.bind(session),
      redact: String,
      redactExcerpt: String,
      engine: true,
    });
    function Live() {
      const state = useSyncExternalStore(client.store.subscribe, client.store.get);
      return createElement(BotProfile, {
        bot: { ...state.bots[0]!, model: "garden-small" },
        state,
        stamp,
        left: 0,
        reader: createProfileReader(),
        visible: true,
        preview: null,
        onBack: vi.fn(),
        onRoutines: vi.fn(),
        onUsage: vi.fn(),
        onFiles: vi.fn(),
      });
    }
    await act(async () => {
      view = create(
        createElement(ThemeContext.Provider, { value: themeFor("dark") }, createElement(Live)),
      );
    });
    const tree = () =>
      JSON.stringify(view!.toJSON(), (key, value: unknown) =>
        key === "refreshControl" ? undefined : value,
      );
    await act(() => until(() => tree().includes("Garden Small")));
    const value = view!.root.find(
      (node) => typeof node.type === "string" && node.props.testID === "profile-model-value",
    );
    expect(value.props.children).toBe("Garden Small");
    expect(tree()).not.toContain('"Effort"');
    expect(tree()).not.toContain("bot-fast-mode");
    const openSkill = (label: string) =>
      act(async () =>
        view!.root
          .find(
            (node) =>
              node.type === ("Pressable" as ReactTestInstance["type"]) &&
              node.props.accessibilityLabel === label,
          )
          .props.onPress({ nativeEvent: {} }),
      );
    const back = () =>
      act(async () =>
        view!.root
          .find(
            (node) =>
              node.type === ("BackButton" as ReactTestInstance["type"]) &&
              node.props.label === "Back to profile",
          )
          .props.onPress({ nativeEvent: {} }),
      );
    expect(tree()).not.toContain("Status unavailable");
    // The bot's own: its name, description and text, read from the engine.
    await openSkill("prune, Cuts back what has overgrown.");
    await act(() => until(() => tree().includes("Cut back to the second bud.")));
    expect(tree()).toContain("Use when…");
    expect(card).toHaveBeenCalledExactlyOnceWith(botId, stamp, "prune");
    await back();
    // The agent's own: its name and description, and one grey line; nothing is read for it.
    await openSkill("seed, Sows the next row.");
    expect(tree()).toContain("Sows the next row.");
    expect(tree()).toContain("One of Claude Code's own skills. Its text stays with Claude Code.");
    expect(tree()).not.toContain("doesn't include instructions");
    expect(card).toHaveBeenCalledOnce();
    expect(file).not.toHaveBeenCalled();
  } finally {
    await act(async () => view?.unmount());
    client.stop();
  }
});
