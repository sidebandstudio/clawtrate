// "Show what bots say" (F-724, docs/design/push.md, option B): the phone gives the engine its key
// only while the switch is on, the extension opens what the engine sealed to it, and the build adds
// that extension only when asked. A newer engine names the bot by a code made from the key (#6376).

import { createECDH, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createStore, type ClawtrateState } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  pushKeyFrom,
  sealBrief,
  type PushKey,
} from "../../../packages/engine/src/devices/brief.ts";
import { botCodeOf, pushBody } from "../../../packages/engine/src/devices/push.ts";
import { BOT_CODE_EXAMPLE } from "../../../packages/engine/test/bot-code-example.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import type { Briefs, PushHost } from "../src/host/push.ts";
import { createPush } from "../src/push.ts";

const VECTOR = JSON.parse(
  readFileSync(new URL("./fixtures/brief-vector.json", import.meta.url), "utf8"),
) as Record<
  "phonePrivate" | "p256dh" | "auth" | "enginePrivate" | "salt" | "text" | "sealed",
  string
>;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const engineStore = (gatewayId: string, name: string, botId = "bot-otto", pushBotCode?: true) =>
  createStore({
    connection: { gatewayId, pushBotCode },
    tasksByBot: {},
    bots: [{ id: botId, name }],
  } as unknown as ClawtrateState);

/** An engine that names the bot by a code. */
const coded = () => engineStore("engine-1", "Otto", "bot-otto", true);

function setUp(
  briefs: Briefs | null,
  settings = new Map<string, string>(),
  store = engineStore("engine-1", "Otto"),
) {
  vi.stubGlobal("fetch", async () => Response.json({ address: "address-1" }));
  const calls: { kind: string; payload: Record<string, unknown> }[] = [];
  const host: PushHost = {
    sender: "https://push.example.invalid",
    system: {
      permission: async () => "granted",
      ask: async () => "granted",
      registration: async () => ({ apnsToken: "a1b2c3", environment: "development" }),
    },
    briefs,
    keychain: { get: async () => null, set: async () => {}, delete: async () => {} },
  };
  const kept = {
    get: (key: string) => settings.get(key) ?? null,
    set: settings.set.bind(settings),
  };
  const call = async (kind: string, payload: Record<string, unknown>) => {
    calls.push({ kind, payload });
    return null;
  };
  const pair = (engineId?: string, on = store) =>
    createPush(
      host,
      { bot: () => undefined, call, store: on, onShell: () => () => {} },
      kept,
      engineId,
    );
  const push = pair();
  const lastSet = () => calls.findLast(({ kind }) => kind === "device.push.set")?.payload;
  return { push, kept, lastSet, pair, store };
}

const fakeBriefs = () => ({
  key: vi.fn(async () => ({ p256dh: VECTOR.p256dh, auth: VECTOR.auth })),
  names: vi.fn(async (_engineId: string, _json: string) => {}),
  forgetNames: vi.fn(async (_engineId: string) => {}),
  forget: vi.fn(async () => {}),
});

const written = (briefs: ReturnType<typeof fakeBriefs>) =>
  briefs.names.mock.calls.map(([engineId, json]) => [engineId, JSON.parse(json)]);

/** The names an engine's bot is kept under: its id, and its code from the key's `auth`. */
const both = (engineId: string, name: string, auth = VECTOR.auth, botId = "bot-otto") => ({
  [botId]: name,
  [botCodeOf(auth, engineId, botId)]: name,
});

describe("#5925: the bots' names the extension titles a notification with", () => {
  it("are written by each paired engine's connection under its own id, side by side", async () => {
    const briefs = fakeBriefs();
    const { push, pair, store } = setUp(briefs);
    push.showWords!.set(true);
    await vi.waitFor(() => expect(written(briefs)).toHaveLength(1));
    pair("engine-2", engineStore("engine-2", "Iris"));
    store.set({ ...store.get(), bots: [{ id: "bot-otto", name: "Otto Two" }] } as ClawtrateState);
    await vi.waitFor(() =>
      expect(written(briefs)).toEqual([
        ["engine-1", { engineId: "engine-1", names: both("engine-1", "Otto") }],
        ["engine-2", { engineId: "engine-2", names: both("engine-2", "Iris") }],
        ["engine-1", { engineId: "engine-1", names: both("engine-1", "Otto Two") }],
      ]),
    );
  });

  it("go when their engine is removed, which writes none again, and the other engine's stay", async () => {
    const briefs = fakeBriefs();
    const { push, pair, store } = setUp(briefs);
    push.showWords!.set(true);
    await vi.waitFor(() => expect(written(briefs)).toHaveLength(1));
    const other = engineStore("engine-2", "Iris");
    // Removed while its first names were still being written: those are never written.
    pair("engine-2", other).forget("engine-2");
    expect(briefs.forgetNames.mock.calls).toEqual([["engine-2"]]);
    other.set({ ...other.get(), bots: [{ id: "bot-otto", name: "Iris Two" }] } as ClawtrateState);
    store.set({ ...store.get(), bots: [{ id: "bot-otto", name: "Otto Two" }] } as ClawtrateState);
    await vi.waitFor(() => expect(written(briefs)).toHaveLength(2));
    expect(briefs.forget).not.toHaveBeenCalled();
    // The switch is one for every engine: turned on again, only the engine still paired writes.
    push.showWords!.set(false);
    push.showWords!.set(true);
    await vi.waitFor(() =>
      expect(written(briefs).map(([engineId]) => engineId)).toEqual([
        "engine-1",
        "engine-1",
        "engine-1",
      ]),
    );
  });
});

it("#3721: the phone shares preview consent while keeping matching bot notification choices separate", () => {
  const { pair } = setUp(fakeBriefs());
  const first = pair("one");
  const second = pair("two");
  first.setBot("bot-otto", false);
  expect(second.choices.get().off).toEqual([]);
  expect(pair("one").choices.get().off).toEqual(["bot-otto"]);
  first.showWords!.set(true);
  expect(second.showWords!.on.get()).toBe(true);
  second.showWords!.set(false);
  expect(first.showWords!.on.get()).toBe(false);
});

describe("F-724: Show what bots say", () => {
  it("is off by default, sends no key while off, sends the key the engine takes when on, and clears it when off again", async () => {
    const briefs = fakeBriefs();
    const { push, lastSet, kept } = setUp(briefs);
    const words = push.showWords!;
    expect(words.on.get()).toBe(false);
    push.connected();
    await vi.waitFor(() => expect(lastSet()).toEqual({ address: "address-1" }));
    expect(briefs.key).not.toHaveBeenCalled();
    expect(briefs.names).not.toHaveBeenCalled();

    words.set(true);
    expect(words.on.get()).toBe(true);
    await vi.waitFor(() => expect(lastSet()?.key).toBeDefined());
    expect(pushKeyFrom(lastSet()!.key)).toEqual({ p256dh: VECTOR.p256dh, auth: VECTOR.auth });
    await vi.waitFor(() =>
      expect(written(briefs)).toEqual([
        ["engine-1", { engineId: "engine-1", names: both("engine-1", "Otto") }],
      ]),
    );
    expect(kept.get("clawtrate.push.words")).toBe("on");

    words.set(false);
    await vi.waitFor(() => expect(lastSet()).toEqual({ address: "address-1" }));
    expect(briefs.forget).toHaveBeenCalledOnce();
    expect(kept.get("clawtrate.push.words")).not.toBe("on");
  });

  it("stays on across a launch, which sends the key at its first connection", async () => {
    const briefs = fakeBriefs();
    const settings = new Map<string, string>();
    setUp(briefs, settings).push.showWords!.set(true);
    const { push, lastSet } = setUp(briefs, settings);
    expect(push.showWords!.on.get()).toBe(true);
    push.connected();
    await vi.waitFor(() =>
      expect(lastSet()?.key).toEqual({ p256dh: VECTOR.p256dh, auth: VECTOR.auth }),
    );
  });

  it("is not offered in a build without briefs, which sends no key", async () => {
    const { push, lastSet } = setUp(null);
    expect(push.showWords).toBeNull();
    push.connected();
    await vi.waitFor(() => expect(lastSet()).toEqual({ address: "address-1" }));
  });

  it("the test vector is what the engine's own sealBrief makes", () => {
    const engine = createECDH("prime256v1");
    engine.setPrivateKey(Buffer.from(VECTOR.enginePrivate, "base64url"));
    const key = pushKeyFrom({ p256dh: VECTOR.p256dh, auth: VECTOR.auth })!;
    expect(sealBrief(key, VECTOR.text, engine, Buffer.from(VECTOR.salt, "base64url"))).toBe(
      VECTOR.sealed,
    );
  });
});

/** The briefs module over the Keychain items in `items`: its key is made once and kept there. */
const keychainBriefs = (items: Map<string, string>): Briefs => ({
  key: async () => {
    if (!items.has("key")) items.set("key", randomBytes(16).toString("base64url"));
    return { p256dh: VECTOR.p256dh, auth: items.get("key")! };
  },
  names: async (engineId, json) => void items.set(`names.${engineId}`, json),
  forgetNames: async (engineId) => void items.delete(`names.${engineId}`),
  forget: async () => items.clear(),
});

/**
 * The title of a notification the engine sealed to `sealedTo` (`NotificationService`): the name
 * kept under the `botId` the engine sent, once its brief opens with the key held now; else the
 * sender's fixed one.
 */
function titleOf(items: Map<string, string>, sealedTo: PushKey | undefined) {
  const moment = { kind: "finished", engineId: "engine-1", botId: "bot-otto", taskId: "task-1" };
  const { botId } = JSON.parse(pushBody("address-1", moment as never, sealedTo ?? null, true)) as {
    botId: string;
  };
  const kept = items.get("names.engine-1");
  const opens = sealedTo !== undefined && items.get("key") === sealedTo.auth;
  const names =
    kept === undefined ? {} : (JSON.parse(kept) as { names: Record<string, string> }).names;
  return (opens && names[botId]) || "Clawtrate";
}

describe("#6376: a notification names the bot by a code only this phone can match", () => {
  it("#7632: a paused bot’s code silences a local approval note before its task arrives", async () => {
    const { push } = setUp(fakeBriefs(), new Map(), coded());
    push.showWords!.set(true);
    const note = {
      engineId: "engine-1",
      taskId: "task",
      botId: botCodeOf(VECTOR.auth, "engine-1", "bot-otto"),
    };
    push.setBot("bot-otto", Date.now() + 60_000);
    expect(await push.allowsApprovalNote(note)).toBe(false);
    expect(await push.allowsApprovalNote({ ...note, botId: "other" })).toBe(true);
  });

  it("asks for the code only from an engine whose welcome says it takes it", async () => {
    const sent = [
      [coded(), { address: "address-1", botCode: true }],
      [engineStore("engine-1", "Otto"), { address: "address-1" }],
    ] as const;
    for (const [store, set] of sent) {
      const { push, lastSet } = setUp(null, new Map(), store);
      push.connected();
      await vi.waitFor(() => expect(lastSet()).toEqual(set));
    }
  });

  it("keeps the fixed example's bot under the engine's code for it, and under its id", async () => {
    const { auth, engineId, botId, code } = BOT_CODE_EXAMPLE;
    const briefs = { ...fakeBriefs(), key: vi.fn(async () => ({ p256dh: VECTOR.p256dh, auth })) };
    const store = engineStore(engineId, "Ada", botId, true);
    setUp(briefs, new Map(), store).push.showWords!.set(true);
    await vi.waitFor(() =>
      expect(written(briefs)).toEqual([
        [engineId, { engineId, names: { ada: "Ada", [code]: "Ada" } }],
      ]),
    );
  });

  it("off drops the key and names, and on titles with a new key's codes, never the old one's", async () => {
    const items = new Map<string, string>();
    const briefs = keychainBriefs(items);
    const { push, lastSet, store } = setUp(briefs, new Map(), coded());
    const sealedTo = () => pushKeyFrom(lastSet()?.key);
    push.connected();
    push.showWords!.set(true);
    await vi.waitFor(() => expect(titleOf(items, sealedTo())).toBe("Otto"));
    const first = sealedTo()!;

    // A write under way when the switch goes off writes nothing after the key went.
    let release!: () => void;
    vi.spyOn(briefs, "key").mockImplementationOnce(
      () => new Promise((resolve) => (release = () => resolve(first))),
    );
    store.set({ ...store.get(), bots: [{ id: "bot-otto", name: "Otto Two" }] } as ClawtrateState);
    push.showWords!.set(false);
    release();
    await vi.waitFor(() => expect(lastSet()).toEqual({ address: "address-1", botCode: true }));
    expect(items.size).toBe(0);
    expect(titleOf(items, first)).toBe("Clawtrate");

    push.showWords!.set(true);
    await vi.waitFor(() => expect(titleOf(items, sealedTo())).toBe("Otto Two"));
    const second = sealedTo()!;
    expect(second.auth).not.toBe(first.auth);
    expect(JSON.parse(items.get("names.engine-1")!).names).toEqual(
      both("engine-1", "Otto Two", second.auth),
    );
    // Still on its way under the old key: the fixed words, never a wrong name.
    expect(titleOf(items, first)).toBe("Clawtrate");
  });

  // The app's settings go with it, so "Show what bots say" is off again until it is turned on.
  it("removed and installed again with the Keychain kept, the same key goes and its codes still name the bot", async () => {
    const items = new Map<string, string>();
    const before = setUp(keychainBriefs(items), new Map(), coded());
    before.push.showWords!.set(true);
    await vi.waitFor(() => expect(titleOf(items, pushKeyFrom(before.lastSet()?.key))).toBe("Otto"));
    const first = pushKeyFrom(before.lastSet()!.key)!;

    const after = setUp(keychainBriefs(items), new Map(), coded());
    expect(after.push.showWords!.on.get()).toBe(false);
    after.push.showWords!.set(true);
    await vi.waitFor(() => expect(pushKeyFrom(after.lastSet()?.key)).toEqual(first));
    expect(titleOf(items, first)).toBe("Otto");
  });

  it("removed and installed again with the Keychain gone, a computer paired again gets a new key", async () => {
    const before = new Map<string, string>();
    const old = setUp(keychainBriefs(before), new Map(), coded());
    old.push.showWords!.set(true);
    await vi.waitFor(() => expect(titleOf(before, pushKeyFrom(old.lastSet()?.key))).toBe("Otto"));
    const first = pushKeyFrom(old.lastSet()!.key)!;

    const items = new Map<string, string>();
    const { push, lastSet } = setUp(keychainBriefs(items), new Map(), coded());
    push.connected();
    push.showWords!.set(true);
    await vi.waitFor(() => expect(titleOf(items, pushKeyFrom(lastSet()?.key))).toBe("Otto"));
    expect(pushKeyFrom(lastSet()!.key)!.auth).not.toBe(first.auth);
    expect(titleOf(items, first)).toBe("Clawtrate");
  });

  it("logs neither the key's auth nor a code", async () => {
    const levels = ["log", "info", "warn", "error", "debug"] as const;
    const spies = levels.map((level) => vi.spyOn(console, level));
    const items = new Map<string, string>();
    const { push, lastSet } = setUp(keychainBriefs(items), new Map(), coded());
    push.connected();
    push.showWords!.set(true);
    await vi.waitFor(() => expect(titleOf(items, pushKeyFrom(lastSet()?.key))).toBe("Otto"));
    const { auth } = pushKeyFrom(lastSet()!.key)!;
    const said = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
    spies.forEach((spy) => spy.mockRestore());
    expect(said).not.toContain(auth);
    expect(said).not.toContain(botCodeOf(auth, "engine-1", "bot-otto"));
  });
});

describe("F-724: the build adds the notification extension only when asked", () => {
  const PLUGIN = "../config/with-briefs.mjs";
  type Plugin = { default: (config: object) => ExpoConfig; EXTENSION: string };
  type Mod = (config: object) => Promise<ExpoConfig>;
  type ExpoConfig = {
    mods?: { ios?: Record<string, Mod> };
    modResults: Record<string, unknown> & { pbxTargetByName(name: string): unknown };
  };
  const config = () => ({
    name: "Clawtrate",
    slug: "clawtrate",
    version: "0.2.0",
    ios: { bundleIdentifier: "dev.clawtrate.mobile" },
  });

  it("adds nothing with the flag off", async () => {
    vi.stubEnv("EXPO_PUBLIC_CLAWTRATE_BRIEFS", "");
    const { default: withBriefs } = (await import(PLUGIN)) as Plugin;
    expect(withBriefs(config())).toEqual(config());
  });

  it("adds the extension target, the entitlements and the keychain group with it on", async () => {
    vi.stubEnv("EXPO_PUBLIC_CLAWTRATE_BRIEFS", "1");
    const { default: withBriefs, EXTENSION } = (await import(PLUGIN)) as Plugin;
    const ios = withBriefs(config()).mods!.ios!;
    expect(Object.keys(ios).sort()).toEqual(["entitlements", "infoPlist", "xcodeproj"]);
    const group = "$(AppIdentifierPrefix)dev.clawtrate.mobile.briefs";
    const modRequest = { platform: "ios", introspect: false };
    const info = await ios.infoPlist!({ ...config(), modResults: {}, modRequest });
    expect(info.modResults).toEqual({ ClawtrateBriefsGroup: group });
    const entitlements = await ios.entitlements!({ ...config(), modResults: {}, modRequest });
    expect(entitlements.modResults).toEqual({
      "keychain-access-groups": ["$(AppIdentifierPrefix)dev.clawtrate.mobile", group],
    });

    // Expo's own template project, as prebuild starts from it.
    const root = tempDir("briefs-prebuild-");
    const expo = createRequire(import.meta.url).resolve("expo/template.tgz");
    mkdirSync(join(root, "ios"));
    execFileSync("tar", ["-xzf", expo, "-C", root, "--strip-components=1", "package/ios"]);
    const { IOSConfig } = (await import("expo/config-plugins")).default;
    const project = IOSConfig.XcodeUtils.getPbxproj(root);
    const xcode = await ios.xcodeproj!({
      ...config(),
      modResults: project,
      modRequest: { ...modRequest, projectRoot: root, platformProjectRoot: join(root, "ios") },
    });
    expect(xcode.modResults.pbxTargetByName(`"${EXTENSION}"`)).toMatchObject({
      productType: '"com.apple.product-type.app-extension"',
    });
    // A prebuild over a project it made before adds it once.
    await ios.xcodeproj!({
      ...xcode,
      modRequest: { ...modRequest, platformProjectRoot: join(root, "ios") },
    });
    const targets = Object.values(project.pbxNativeTargetSection()).filter(
      (each) => (each as { name?: string }).name === `"${EXTENSION}"`,
    );
    expect(targets).toHaveLength(1);
    // Embedded in the app's PlugIns folder.
    expect(project.writeSync()).toMatch(
      /ClawtrateNotifications\.appex in Copy Files \*\/,\s*\);[^}]*dstSubfolderSpec = 13;/,
    );
    const settings = Object.values(project.pbxXCBuildConfigurationSection())
      .map((each) => (each as { buildSettings?: Record<string, string> }).buildSettings)
      .filter((each) => each?.PRODUCT_NAME === `"${EXTENSION}"`);
    expect(settings).toHaveLength(2);
    for (const each of settings) {
      expect(each).toMatchObject({
        PRODUCT_BUNDLE_IDENTIFIER: '"dev.clawtrate.mobile.notifications"',
        CODE_SIGN_ENTITLEMENTS: `${EXTENSION}/${EXTENSION}.entitlements`,
        INFOPLIST_FILE: `${EXTENSION}/Info.plist`,
      });
    }
    const folder = join(root, "ios", EXTENSION);
    for (const file of ["NotificationService.swift", "Brief.swift", "BriefKeychain.swift"])
      expect(existsSync(join(folder, file)), file).toBe(true);
    expect(readFileSync(join(folder, `${EXTENSION}.entitlements`), "utf8")).toContain(group);
    const plist = readFileSync(join(folder, "Info.plist"), "utf8");
    expect(plist).toContain("com.apple.usernotifications.service");
    expect(plist).toContain(`<key>ClawtrateBriefsGroup</key><string>${group}</string>`);
  });
});
