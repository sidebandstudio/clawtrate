import {
  AVATAR_ALL_COLOR_NAMES,
  AVATAR_FACEWEAR,
  AVATAR_FAMILIES,
  AVATAR_HEADWEAR,
  AVATAR_NECKWEAR,
  AVATAR_PARTS,
  avatarScene,
  avatarVariation,
  choiceFromPicture,
  createStore,
  firstChoice,
  halfWords,
  initialState,
  pictureDigest,
  pictureWithChoice,
  PictureSaveRefused,
  renamedElsewhere,
  type AvatarChoice,
  type Bot,
  type BridgeCommand,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { creaturePng } from "./fixtures/creature-png.ts";
import type * as Picker from "../src/components/CreaturePicker.tsx";
import { BotProfile } from "../src/screens/BotProfile.tsx";
import { createDrafts } from "../src/drafts.ts";
import { memoryStorage } from "./fixtures/waits.ts";
import { ProfileIdentity } from "../src/components/ProfileIdentity.tsx";
import type * as MobileRuntime from "../src/runtime.ts";
import type { ProfilePictureSave } from "../src/runtime.ts";
import { S, ThemeContext, themeFor } from "../src/theme/index.ts";

const { capture, runtime, dimensions } = vi.hoisted(() => ({
  capture: vi.fn(),
  runtime: vi.fn(),
  dimensions: { width: 402, height: 874, scale: 3, fontScale: 1 },
}));
vi.mock("../src/components/Markdown.tsx", () => ({ Markdown: "Markdown" }));
vi.mock("react-native-keyboard-controller", async () =>
  (await import("./legend-list-native.ts")).keyboardController(),
);
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: () => ({ remove: () => {} }),
    isReduceMotionEnabled: async () => false,
    announceForAccessibilityWithOptions: () => {},
  },
  View: "View",
  Text: "Text",
  Modal: "Modal",
  RefreshControl: "RefreshControl",
  TextInput: "TextInput",
  Pressable: "Pressable",
  ScrollView: "ScrollView",
  useWindowDimensions: () => dimensions,
}));
vi.mock("expo-clipboard", () => ({ setStringAsync: async () => true }));
vi.mock("react-native-svg", () => ({ default: "Svg", SvgAst: "SvgAst", parse: () => null }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: "SafeAreaView" }));
vi.mock("../src/components/Top.tsx", () => ({ BackButton: "BackButton" }));
vi.mock("../src/components/SwipeBack.tsx", () => ({
  BackLayer: "BackLayer",
  SwipeBack: "SwipeBack",
}));
vi.mock("../src/components/BotJob.tsx", () => ({ BotJob: "BotJob" }));
vi.mock("../src/screens/Usage.tsx", () => ({ Usage: "Usage" }));
vi.mock("../src/components/icons.tsx", () => ({ ChevronIcon: "ChevronIcon" }));
vi.mock("../src/components/Avatar.tsx", () => ({ Avatar: "Avatar" }));
vi.mock("../src/components/Creature.tsx", () => ({ Creature: "Creature" }));
vi.mock("../src/components/CreaturePicker.tsx", async (load) => ({
  ...(await load<typeof Picker>()),
  capturePicture: capture,
}));
vi.mock("../src/host/index.ts", () => ({}));
vi.mock("../src/runtime.ts", async (load) => ({
  ...(await load<typeof MobileRuntime>()),
  useRuntime: runtime,
}));
const shown = { gatewayId: "gateway", target: 1, connectedAt: 12 };
const { gatewayId, target } = shown;
let view: ReactTestRenderer;
afterEach(async () => {
  await act(async () => view.unmount());
  dimensions.fontScale = 1;
});

async function profile(avatarUrl: string | null = null, throughScreen = false) {
  const bot: Bot = {
    id: "meadow",
    name: "Meadow",
    avatarUrl,
    theme: "Gardening",
    emoji: null,
    model: "demo/one",
    isDefault: false,
  };
  let state: ClawtrateState = {
    ...initialState,
    connection: { ...initialState.connection, ...shown, status: "connected", canManage: true },
    discovery: { ...initialState.discovery, botsRead: shown },
    bots: [bot],
  };
  const send = vi.fn<(command: BridgeCommand) => Promise<unknown>>();
  const refreshProfileBot = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const profilePictures = createStore<readonly ProfilePictureSave[]>([]);
  runtime.mockReturnValue({
    profilePictures,
    client: { store: { get: () => state }, refreshProfileBot },
    send,
    redactExcerpt: (s: string) => s,
    redact: (s: string) => s.replaceAll("sensitive", "•••"),
    drafts: createDrafts(memoryStorage()),
  });
  capture.mockReset().mockResolvedValue(creaturePng);
  const otherProfileReads = new Promise<never>(() => {});
  const render = (listed: Bot, admin: boolean, stamp = shown) =>
    createElement(
      ThemeContext.Provider,
      { value: themeFor("dark") },
      throughScreen
        ? createElement(BotProfile, {
            bot: listed,
            stamp: { target, gatewayId },
            state,
            reader: () => otherProfileReads,
            visible: true,
            left: 0,
            onBack: vi.fn(),
            onUsage: vi.fn(),
            onFiles: vi.fn(),
            onDelete: vi.fn(),
            onRoutines: vi.fn(),
          })
        : createElement(ProfileIdentity, {
            key: admin ? listed.id : "readonly",
            bot: listed,
            name: listed.name,
            label: listed.theme,
            shown: admin ? stamp : null,
          }),
    );
  await act(async () => {
    view = create(render(bot, true));
  });
  const host = (id: string) =>
    view.root.find((n) => typeof n.type === "string" && n.props.testID === id);
  return {
    send,
    profilePictures,
    refreshProfileBot,
    bot,
    host,
    press: (id: string) => act(async () => host(id).props.onPress({ nativeEvent: {} })),
    type: (value: string) => act(async () => host("profile-name-field").props.onChangeText(value)),
    text: () => JSON.stringify(view.toJSON()),
    avatars: () => view.root.findAll((n) => (n.type as unknown) === "Avatar").map((n) => n.props),
    change: (patch: Partial<ClawtrateState>) => {
      state = { ...state, ...patch };
    },
    state: () => state,
    show: (listed: Bot, admin = true, stamp = shown) =>
      act(async () => view.update(render(listed, admin, stamp))),
  };
}

/** A creature picture the engine has saved as the bot's file, and the profile drawn on it. */
async function onEngine() {
  const saved = pictureWithChoice(
    `data:image/png;base64,${creaturePng}`,
    firstChoice("lantern", "white"),
  )!;
  const ui = await profile(saved);
  runtime.mockReturnValue({ ...runtime(), engine: true });
  await ui.show(ui.bot);
  return { ui, saved };
}

it("#1985: Change picture takes a tap on the claw tip of every lopsided creature, past its box", async () => {
  // How far each creature, in each outfit, reaches past either side of its box (`overhang`).
  let reach = 0;
  for (const family of AVATAR_FAMILIES) {
    let choices: Array<Record<string, string>> = [{ family }];
    for (const [part, values] of Object.entries(AVATAR_PARTS[family]))
      choices = choices.flatMap((each) =>
        (values as readonly string[]).map((value) => ({ ...each, [part]: value })),
      );
    for (const each of choices)
      for (const color of AVATAR_ALL_COLOR_NAMES)
        for (const head of [undefined, ...AVATAR_HEADWEAR])
          for (const face of [undefined, ...AVATAR_FACEWEAR])
            for (const neck of [undefined, ...AVATAR_NECKWEAR]) {
              const choice = { ...each, color, head, face, neck } as unknown as AvatarChoice;
              const scene = avatarScene(choice, "idle", avatarVariation("meadow"), {
                centred: true,
              });
              reach = Math.max(reach, ((scene.overhang ?? 0) * S["avatar-hero"]) / 40);
            }
  }
  expect(reach).toBeGreaterThan(5);
  const ui = await profile();
  const { hitSlop } = ui.host("profile-change-picture").props;
  expect(hitSlop.left).toBeGreaterThanOrEqual(reach);
  expect(hitSlop.right).toBeGreaterThanOrEqual(reach);
});

it("on the engine, Change picture opens on the saved creature and saves only over that picture", async () => {
  const { ui, saved } = await onEngine();
  expect(ui.host("profile-change-picture").props.accessibilityLabel).toBe(
    "Change Meadow's picture",
  );
  expect(ui.host("profile-edit")).toBeTruthy();
  await ui.press("profile-change-picture");
  expect(ui.host("creature-lantern").props.accessibilityState.checked).toBe(true);
  expect(ui.host("creature-white").props.accessibilityState.checked).toBe(true);
  expect(ui.host("profile-edit-save").props.disabled).toBe(true);
  await ui.press("creature-pink");
  ui.send.mockResolvedValueOnce({ confirmed: true });
  await ui.press("profile-edit-save");
  expect(ui.send).toHaveBeenCalledTimes(1);
  const [cmd] = ui.send.mock.lastCall!;
  if (cmd.type !== "setBotPicture") throw new Error("Expected a picture save");
  // The engine compares its file with the picture the editor opened on.
  expect(cmd).toEqual({
    type: "setBotPicture",
    botId: ui.bot.id,
    stamp: { gatewayId, target },
    avatar: expect.any(String),
    expected: pictureDigest(saved),
    read: pictureDigest(saved),
  });
  expect(choiceFromPicture(cmd.avatar)).toMatchObject({ family: "lantern", color: "pink" });
  expect(ui.text()).not.toContain("profile-edit-save");
});

it("on the engine, a picture that changed since the editor opened is never saved over", async () => {
  const { ui } = await onEngine();
  await ui.press("profile-change-picture");
  await ui.press("creature-pink");
  const other = pictureWithChoice(
    `data:image/png;base64,${creaturePng}`,
    firstChoice("shellfolk", "blue"),
  )!;
  ui.change({ bots: [{ ...ui.bot, avatarUrl: other }] });
  await ui.press("profile-edit-save");
  expect(ui.send).not.toHaveBeenCalled();
  expect(ui.host("profile-edit-error").props.children).toBe(
    "The picture changed. Open it again to edit the current picture.",
  );
});

it.each(["same picture", "changed picture", "admin lost", "different gateway"] as const)(
  "F-037: a picture choice survives a profile reconnect and is checked before Save (%s)",
  async (outcome) => {
    const ui = await profile(null, true);
    await ui.press("profile-change-picture");
    await ui.press("creature-lantern");
    await ui.press("creature-pink");
    const oldSave = ui.host("profile-edit-save").props.onPress;
    const before = ui.state();
    ui.change({
      connection: {
        ...before.connection,
        status: "reconnecting",
        gatewayId: null,
        canManage: false,
      },
      discovery: { ...before.discovery, botsRead: null },
    });
    await ui.show(ui.bot);
    expect(ui.host("profile-edit-save").props.disabled).toBe(true);
    await act(async () => oldSave({ nativeEvent: {} }));
    expect(ui.send).not.toHaveBeenCalled();

    const next = {
      ...shown,
      connectedAt: shown.connectedAt + 1,
      gatewayId: outcome === "different gateway" ? "another" : gatewayId,
    };
    const listed =
      outcome === "changed picture"
        ? { ...ui.bot, avatarUrl: "https://example.org/new.png" }
        : ui.bot;
    ui.change({
      connection: { ...before.connection, ...next, canManage: outcome !== "admin lost" },
      discovery: { ...before.discovery, botsRead: shown },
      bots: [listed],
    });
    await ui.show(listed);
    if (outcome === "admin lost" || outcome === "different gateway") {
      expect(view.root.findAllByProps({ testID: "profile-edit-save" })).toHaveLength(0);
      ui.change(before);
      await ui.show(ui.bot);
      expect(view.root.findAllByProps({ testID: "profile-edit-save" })).toHaveLength(0);
      expect(ui.send).not.toHaveBeenCalled();
      return;
    }
    expect(ui.host("profile-edit-save").props.disabled).toBe(true);
    ui.change({ discovery: { ...before.discovery, botsRead: next } });
    await ui.show(listed);
    expect(ui.host("creature-pink").props.accessibilityState.checked).toBe(true);
    await act(async () => oldSave({ nativeEvent: {} }));
    expect(ui.send).not.toHaveBeenCalled();
    ui.send.mockResolvedValue({ confirmed: true });
    await ui.press("profile-edit-save");
    if (outcome === "changed picture") {
      expect(ui.send).not.toHaveBeenCalled();
      expect(ui.host("profile-edit-error").props.children).toContain("The picture changed.");
    } else {
      expect(ui.send).toHaveBeenCalledTimes(1);
      const [cmd] = ui.send.mock.lastCall!;
      if (cmd.type !== "setBotPicture") throw new Error("Expected a picture save");
      expect(choiceFromPicture(cmd.avatar)).toMatchObject({ family: "lantern", color: "pink" });
      expect(cmd.expected).toBeNull();
    }
  },
);

it.each([
  ["F-038", "profile-edit", "Edit profile", "Done"],
  ["F-037", "profile-change-picture", "Bot picture", "Save"],
])(
  "%s: %s places its title above the actions at the largest text size",
  async (_, opener, title, action) => {
    dimensions.fontScale = 3.12;
    const ui = await profile();
    await ui.press(opener);
    const heading = view.root.find(
      (node) =>
        typeof node.type === "string" &&
        node.props.accessibilityRole === "header" &&
        node.props.children === title,
    );
    const cancel = ui.host("profile-edit-cancel");
    const save = ui.host("profile-edit-save");
    const parents = (node: typeof heading) => {
      const views = [];
      for (let p = node.parent; p; p = p.parent) if (String(p.type) === "View") views.push(p);
      return views;
    };
    const [actions, header] = parents(save);
    expect(parents(cancel)[0]).toBe(actions);
    expect(parents(heading)[0]).toBe(header);
    expect(header!.children.indexOf(actions!)).toBeGreaterThan(0);
    expect(actions!.props.style).toMatchObject({ flexDirection: "row", flexWrap: "wrap" });
    expect(save.props.accessibilityLabel).toBe(action);
    if (opener === "profile-change-picture") {
      const familyRow = parents(ui.host("creature-shellfolk"))[0]!;
      expect(familyRow.props.style).toMatchObject({ flexWrap: "wrap" });
      await ui.press("creature-lantern");
    } else {
      await ui.type("Coral");
    }
    ui.send.mockResolvedValueOnce({ confirmed: true });
    await ui.press("profile-edit-save");
    expect(ui.send).toHaveBeenCalledTimes(1);
  },
);

it("F-038: Edit, Name, Done validates the name and carries only the seen name and its gateway; a refused rename keeps the draft", async () => {
  const ui = await profile("https://example.org/picture.png");
  // The bot's page draws its creature large on the centre line.
  expect(ui.avatars()).toEqual([expect.objectContaining({ size: 64, centred: true })]);
  await ui.press("profile-edit");
  expect(ui.host("profile-name-field").props.value).toBe("Meadow");
  await ui.type(" ");
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("A bot needs a name.");
  expect(ui.send).not.toHaveBeenCalled();
  await ui.type("Coral");
  ui.send.mockRejectedValueOnce(new Error("Refused: sensitive"));
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("Refused: •••");
  expect(ui.host("profile-name-field").props.value).toBe("Coral");
  const other = { ...ui.bot, name: "Aster" };
  ui.change({ bots: [other] });
  ui.send.mockRejectedValueOnce(new Error(renamedElsewhere("Meadow", "Aster")));
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("The bot is now called Aster. Tap Done to use your name.");
  ui.send.mockResolvedValueOnce(undefined);
  await ui.press("profile-edit-save");
  expect(ui.send.mock.calls.map(([cmd]) => cmd)).toEqual(
    ["Meadow", "Meadow", "Aster"].map((seen) => ({
      type: "renameBot",
      botId: ui.bot.id,
      name: "Coral",
      seen,
      stamp: { gatewayId, target },
    })),
  );
  expect(ui.text()).not.toContain("profile-name-field");
  expect(capture).not.toHaveBeenCalled();
});

it("F-038: after the file saves, the name editor keeps the draft and offers Done to finish", async () => {
  const ui = await profile();
  await ui.press("profile-edit");
  await ui.type("Coral");
  ui.send.mockRejectedValueOnce(
    new Error(halfWords("Coral", "Meadow", "enter", "settings-changed")),
  );
  await ui.press("profile-edit-save");
  expect(ui.host("profile-edit-error").props.children).toBe(
    "Its identity file names Coral, but the gateway's settings changed meanwhile, so the gateway still lists it as Meadow. Tap Done to finish.",
  );
  expect(ui.host("profile-name-field").props.value).toBe("Coral");
  expect(ui.send).toHaveBeenCalledTimes(1);
  await ui.press("profile-edit-save");
  expect(ui.send).toHaveBeenCalledTimes(2);
  expect(ui.send.mock.calls[1]).toEqual(ui.send.mock.calls[0]);
  expect(ui.text()).not.toContain("profile-name-field");
});

it("F-037: the picker opens on the saved outfit, keeps accessories through a family change and stays open until the gateway confirms the picture", async () => {
  const outfit = {
    ...firstChoice("lantern", "white"),
    head: "beanie" as const,
    trim: "yellow" as const,
  };
  const ui = await profile(pictureWithChoice(`data:image/png;base64,${creaturePng}`, outfit));
  await ui.press("profile-change-picture");
  expect(ui.host("creature-lantern").props.accessibilityState.checked).toBe(true);
  expect(ui.host("creature-white").props.accessibilityState.checked).toBe(true);
  expect(ui.host("profile-edit-save").props.disabled).toBe(true);
  await ui.press("creature-shellfolk");
  await ui.press("creature-shell-turret");
  await ui.press("creature-pink");
  ui.send.mockResolvedValueOnce({ confirmed: false });
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("The gateway hasn't confirmed this picture yet.");
  expect(ui.host("profile-edit-save").props.accessibilityLabel).toBe("Check picture");
  const [cmd] = ui.send.mock.lastCall!;
  if (cmd.type !== "setBotPicture") throw new Error("Expected a picture save");
  ui.refreshProfileBot.mockImplementationOnce(async () => {
    ui.change({ bots: [{ ...ui.bot, avatarUrl: cmd.avatar }] });
  });
  await ui.press("profile-edit-save");
  expect(capture).toHaveBeenCalledTimes(1);
  expect(ui.send).toHaveBeenCalledTimes(1);
  expect(cmd).toEqual({
    type: "setBotPicture",
    botId: ui.bot.id,
    stamp: { gatewayId, target },
    avatar: expect.any(String),
    expected: pictureDigest(ui.bot.avatarUrl),
  });
  expect(choiceFromPicture(cmd.avatar)).toEqual({
    family: "shellfolk",
    shell: "turret",
    color: "pink",
    head: "beanie",
    trim: "yellow",
  });
  expect(ui.text()).not.toContain("profile-edit-save");
});

it("F-035 F-037: a bot with no saved picture opens on its original default colour", async () => {
  const ui = await profile();
  await ui.press("profile-change-picture");
  expect(ui.host("creature-orchid").props.accessibilityState.checked).toBe(true);
  expect(ui.host("profile-edit-save").props.disabled).toBe(true);
});

it.each([
  { original: null, expected: null },
  {
    original: "  https://example.org/pictures/café.png?color=blue%20sky  ",
    expected: "c2e1cef44dfe9e7290755d592d8bfd88c9033bf9dee01718e63b91336236aeaa",
  },
])("F-037: Save names the trimmed original picture ($original)", async ({ original, expected }) => {
  const ui = await profile(original);
  await ui.press("profile-change-picture");
  await ui.press("creature-lantern");
  ui.send.mockResolvedValueOnce({ confirmed: true });
  await ui.press("profile-edit-save");
  expect(ui.send.mock.calls).toEqual([
    [
      {
        type: "setBotPicture",
        botId: ui.bot.id,
        avatar: expect.any(String),
        expected,
        stamp: { gatewayId, target },
      },
    ],
  ]);
});

it("F-037: checking an unconfirmed save preserves another admin's newer picture while the phone still shows the old one", async () => {
  const ui = await profile();
  let gatewayPicture = ui.bot.avatarUrl;
  ui.refreshProfileBot.mockImplementation(async () => {
    ui.change({ bots: [{ ...ui.bot, avatarUrl: gatewayPicture }] });
  });
  ui.send.mockImplementation(async (command) => {
    if (command.type !== "setBotPicture") throw new Error("Unexpected command");
    gatewayPicture = command.avatar;
    return { confirmed: false };
  });
  await ui.press("profile-change-picture");
  await ui.press("creature-lantern");
  await ui.press("profile-edit-save");
  expect(ui.send).toHaveBeenCalledTimes(1);
  const newer = "https://example.org/newer.png";
  gatewayPicture = newer;
  expect(ui.state().bots[0]?.avatarUrl).toBeNull();
  await ui.press("profile-edit-save");
  expect(gatewayPicture).toBe(newer);
  expect(ui.send).toHaveBeenCalledTimes(1);
  expect(ui.text()).toContain("The picture changed.");
});

it("F-037: after a lost reply, reading the old picture again keeps checks read-only until the submitted picture appears", async () => {
  const ui = await profile();
  await ui.press("profile-change-picture");
  await ui.press("creature-lantern");
  ui.send.mockRejectedValueOnce(new Error("Reply lost."));
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("Reply lost.");
  ui.refreshProfileBot.mockRejectedValueOnce(new Error("Couldn't read the bot list."));
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("Couldn't read the bot list.");
  expect(ui.host("profile-edit-save").props.accessibilityLabel).toBe("Check picture");
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("The gateway still shows the previous picture.");
  expect(ui.host("profile-edit-save").props.accessibilityLabel).toBe("Check picture");
  await ui.press("profile-edit-save");
  expect(ui.host("profile-edit-save").props.accessibilityLabel).toBe("Check picture");
  expect(ui.send).toHaveBeenCalledTimes(1);
  const [submitted] = ui.send.mock.calls[0]!;
  if (submitted.type !== "setBotPicture") throw new Error("Expected a picture save");
  ui.change({ bots: [{ ...ui.bot, avatarUrl: submitted.avatar }] });
  await ui.press("profile-edit-save");
  expect(ui.send).toHaveBeenCalledTimes(1);
  expect(capture).toHaveBeenCalledTimes(1);
  expect(ui.text()).not.toContain("profile-edit-save");
});

it("F-037: an explicit picture refusal leaves the choice editable for a fresh save", async () => {
  const ui = await profile();
  await ui.press("profile-change-picture");
  await ui.press("creature-lantern");
  ui.send.mockRejectedValueOnce(new PictureSaveRefused("Picture uploads are disabled."));
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("Picture uploads are disabled.");
  expect(ui.host("profile-edit-save").props.accessibilityLabel).toBe("Save");
  await ui.press("creature-pink");
  ui.send.mockResolvedValueOnce({ confirmed: true });
  await ui.press("profile-edit-save");
  const [second] = ui.send.mock.calls[1]!;
  if (second.type !== "setBotPicture") throw new Error("Expected a picture save");
  expect(choiceFromPicture(second.avatar)?.color).toBe("pink");
  expect(ui.refreshProfileBot).toHaveBeenCalledTimes(2);
  expect(ui.text()).not.toContain("profile-edit-save");
});

it("F-037: a remounted profile keeps an outstanding save through a lost reply, cancellation and a late confirmation", async () => {
  const ui = await profile();
  const reply = Promise.withResolvers<never>();
  ui.send.mockReturnValueOnce(reply.promise);
  await ui.press("profile-change-picture");
  await ui.press("creature-lantern");
  await ui.press("profile-edit-save");
  const other = { ...ui.bot, id: "coral" };
  ui.change({ bots: [other] });
  await ui.show(other);
  await ui.press("profile-change-picture");
  expect(ui.host("profile-edit-save").props.accessibilityLabel).toBe("Save");
  await ui.show(ui.bot);
  ui.change({ bots: [ui.bot] });
  await ui.press("profile-change-picture");
  expect(ui.host("profile-edit-save").props.disabled).toBe(true);
  await act(async () => reply.reject(new Error("Reply lost.")));
  expect(ui.host("profile-edit-save").props.accessibilityLabel).toBe("Check picture");
  await ui.press("profile-edit-cancel");
  await ui.press("profile-change-picture");
  expect(ui.host("creature-lantern").props.accessibilityState.checked).toBe(true);
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("The gateway still shows the previous picture.");
  const [first] = ui.send.mock.calls[0]!;
  if (first.type !== "setBotPicture") throw new Error("Expected a picture save");
  ui.change({ bots: [{ ...ui.bot, avatarUrl: first.avatar }] });
  await ui.press("profile-edit-save");
  expect(ui.send).toHaveBeenCalledTimes(1);
  expect(capture).toHaveBeenCalledTimes(1);
  expect(ui.text()).not.toContain("profile-edit-save");
});

it("F-037: a superseded picture check keeps an initial save from writing and an unconfirmed save in check-only mode", async () => {
  const ui = await profile();
  await ui.press("profile-change-picture");
  await ui.press("creature-lantern");
  const changed = new Error("The bot list changed while checking the picture.");
  ui.refreshProfileBot.mockRejectedValueOnce(changed);
  await ui.press("profile-edit-save");
  expect(ui.refreshProfileBot).toHaveBeenLastCalledWith(ui.bot.id, { gatewayId, target }, "edit");
  expect(ui.send).not.toHaveBeenCalled();
  ui.send.mockResolvedValueOnce({ confirmed: false });
  await ui.press("profile-edit-save");
  ui.refreshProfileBot.mockRejectedValueOnce(changed);
  await ui.press("profile-edit-save");
  expect(ui.refreshProfileBot).toHaveBeenLastCalledWith(ui.bot.id, { gatewayId, target }, "edit");
  expect(ui.host("profile-edit-save").props.accessibilityLabel).toBe("Check picture");
  expect(ui.text()).toContain(changed.message);
  expect(ui.send).toHaveBeenCalledTimes(1);
});

it("F-037: the editor sends nothing if the gateway changes during its pre-save picture read", async () => {
  const ui = await profile();
  await ui.press("profile-change-picture");
  await ui.press("creature-lantern");
  ui.refreshProfileBot.mockImplementationOnce(async () => {
    ui.change({ connection: { ...ui.state().connection, target: target + 1 } });
  });
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("connection changed");
  expect(ui.send).not.toHaveBeenCalled();
});

it.each(["gateway", "access", "removed bot", "replaced picture", "closed profile"] as const)(
  "F-037: a pending picture capture sends nothing after a change to the %s",
  async (change) => {
    const ui = await profile();
    await ui.press("profile-change-picture");
    await ui.press("creature-lantern");
    const drawing = Promise.withResolvers<string>();
    capture.mockReturnValueOnce(drawing.promise);
    await ui.press("profile-edit-save");
    if (change === "gateway")
      ui.change({ connection: { ...ui.state().connection, target: target + 1 } });
    if (change === "access")
      ui.change({ connection: { ...ui.state().connection, canManage: false } });
    if (change === "removed bot") ui.change({ bots: [] });
    if (change === "replaced picture")
      ui.change({ bots: [{ ...ui.bot, avatarUrl: "https://example.org/new.png" }] });
    if (change === "closed profile") await ui.show({ ...ui.bot, id: "coral" });
    await act(async () => drawing.resolve(creaturePng));
    expect(ui.send).not.toHaveBeenCalled();
  },
);

it("F-038: a stale bot list sends no rename, and a profile below admin shows neither edit control", async () => {
  const ui = await profile(null, true);
  const current = ui.state();
  await ui.press("profile-edit");
  await ui.type("Coral");
  ui.change({ discovery: { ...ui.state().discovery, botsRead: null } });
  await ui.press("profile-edit-save");
  expect(ui.host("profile-edit-error").props.children).toContain("connection changed");
  expect(ui.send).not.toHaveBeenCalled();
  ui.change({
    discovery: current.discovery,
    connection: { ...current.connection, canManage: false, scopes: ["operator.read"] },
  });
  await ui.show(ui.bot);
  expect(view.root.findAllByProps({ testID: "profile-edit" })).toHaveLength(0);
  expect(view.root.findAllByProps({ testID: "profile-change-picture" })).toHaveLength(0);
  expect(ui.host("profile-name").props.children).toBe("Meadow");
});

it("F-037: opening and cancelling keeps a photo; a failed capture never sends a replacement", async () => {
  const ui = await profile("https://example.org/photo.png");
  await ui.press("profile-change-picture");
  expect(ui.host("profile-edit-save").props.disabled).toBe(true);
  await ui.press("profile-edit-cancel");
  expect(capture).not.toHaveBeenCalled();
  await ui.press("profile-change-picture");
  await ui.press("creature-shellfolk");
  capture.mockRejectedValueOnce(new Error("Couldn't draw that picture."));
  await ui.press("profile-edit-save");
  expect(ui.text()).toContain("Couldn't draw that picture.");
  expect(ui.host("creature-shellfolk").props.accessibilityState.checked).toBe(true);
  expect(ui.send).not.toHaveBeenCalled();
});

it.each([
  ["another app was opened", "disconnected"],
  ["the connection dropped", "reconnecting"],
] as const)("#9406: after %s, a name being typed is still there", async (_, status) => {
  const ui = await profile(null, true);
  const { connection, discovery } = ui.state();
  await ui.press("profile-edit");
  await ui.type("Coral");
  for (const now of [status, "connecting"] as const) {
    ui.change({ connection: { ...connection, status: now } });
    await ui.show(ui.bot);
  }
  const next = { ...shown, connectedAt: shown.connectedAt + 1 };
  ui.change({
    connection: { ...connection, ...next },
    discovery: { ...discovery, botsRead: next },
  });
  await ui.show(ui.bot);
  expect(ui.host("profile-name-field").props.value).toBe("Coral");
  await ui.press("profile-edit-save");
  expect(ui.send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "renameBot", name: "Coral", seen: "Meadow" }),
  );
});

it("#9406: a picture being chosen is still there after another app was opened", async () => {
  const ui = await profile(null, true);
  const { connection } = ui.state();
  await ui.press("profile-change-picture");
  await ui.press("creature-lantern");
  ui.change({ connection: { ...connection, status: "disconnected" } });
  await ui.show(ui.bot);
  expect(ui.host("creature-lantern").props.accessibilityState.checked).toBe(true);
});
