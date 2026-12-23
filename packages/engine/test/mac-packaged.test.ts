// The build inputs, native connection and archive transfer are stand-ins. Use the
// real engine and app protocol between them, with no running app or Mac permissions.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { ComputerActivity, ComputerHost } from "../src/computer.ts";
import { macConnection } from "../src/mac/connection.ts";
import { DEFAULT_FEED } from "../src/version.ts";
import { withMacArchive } from "../src/mac/download.ts";
import { packagedMac } from "../src/mac/packaged.ts";
import { computerTool } from "../src/tools/computer.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import { macSocket } from "./mac-session.ts";

const build = vi.hoisted(() => ({ enabled: false, team: "", version: "", feed: "" }));
vi.mock("../src/mac/enabled.ts", () => ({
  get MAC_COMPUTER_LINK() {
    return build.enabled;
  },
}));
vi.mock(import("../src/version.ts"), async (original) => ({
  ...(await original()),
  get ENGINE_TEAM_ID() {
    return build.team;
  },
  get ENGINE_FEED() {
    return build.feed;
  },
  get ENGINE_VERSION() {
    return build.version;
  },
}));
vi.mock("../src/mac/connection.ts", () => ({ macConnection: vi.fn() }));
vi.mock(import("../src/mac/download.ts"), async (original) => ({
  ...(await original()),
  withMacArchive: vi.fn(),
}));

const origin = "https://trial.test";
const version = "0.3.0-beta.20261219.1";
const team = "ABCDE12345";
const selected = { enabled: true, team, version, feed: origin + "/engine/feed.json" };

beforeEach(() => {
  Object.assign(build, selected);
  vi.resetAllMocks();
});
afterEach(() => vi.unstubAllEnvs());

function machine() {
  const lib = join(tempDir("mac-engine-"), "lib");
  const node = join(lib, "node");
  const entry = join(lib, "engine.mjs");
  return { lib, node, entry, start: () => packagedMac("darwin", node, entry).computerHost };
}

it("#3348: a regular engine ignores trial settings and both old Mac helper locations", () => {
  build.enabled = false;
  vi.stubEnv("CLAWTRATE_MAC_COMPUTER_PROOF", "1");
  vi.stubEnv("CLAWTRATE_MAC_PROOF_ORIGIN", origin);
  const { start, lib } = machine();
  for (const old of ["computer.noindex", "staged.noindex"]) {
    const dir = join(lib, old, "Clawtrate.app/Contents/MacOS");
    mkdirSync(dir, { recursive: true });
    for (const name of ["Clawtrate", "cua-driver"])
      writeFileSync(join(dir, name), "", { mode: 0o700 });
  }
  writeFileSync(join(lib, "ClawtrateLink"), "", { mode: 0o700 });
  expect(start()).toBeUndefined();
  expect(macConnection).not.toHaveBeenCalled();
  expect(withMacArchive).not.toHaveBeenCalled();
});

it("#3348: only the selected Mac release with its own Node and engine can offer the app", () => {
  const { start, node, entry } = machine();
  for (const invalid of [
    { team: "" },
    { team: "other" },
    { version: "source" },
    { version: "0.3.0" },
    { feed: "no feed" },
    { feed: "http://trial.test/engine/feed.json" },
    { feed: origin + "/other/feed.json" },
    { feed: selected.feed + "?override=1" },
  ]) {
    Object.assign(build, selected, invalid);
    expect(start()).toBeUndefined();
  }
  Object.assign(build, selected);
  expect(packagedMac("linux", node, entry)).toEqual({});
  expect(packagedMac("darwin", process.execPath, entry)).toEqual({});
  expect(packagedMac("darwin", node, entry + ".other")).toEqual({});
  expect(packagedMac("darwin", "lib/node", "lib/engine.mjs")).toEqual({});
  expect(macConnection).not.toHaveBeenCalled();
});

function fixture() {
  const { start, lib } = machine();
  type Peer = ReturnType<typeof macConnection>;
  const inspect = vi.fn<Peer["inspect"]>().mockResolvedValue("ready");
  const install = vi.fn<Peer["install"]>().mockResolvedValue(undefined);
  const picture = { status: "picture" as const, width: 800, height: 600, png: "test" };
  const perform = vi.fn<ComputerHost["perform"]>().mockResolvedValue(picture);
  const close = vi.fn();
  const menu = vi.fn<(actor: ComputerActivity | null) => void>();
  const open = vi.fn<Peer["open"]>(() => macSocket({ perform, close, activity: menu }));
  vi.mocked(macConnection).mockReturnValue({ inspect, install, open });
  const host = start()!;
  expect(macConnection).toHaveBeenCalledWith(lib, team);
  expect(inspect).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(withMacArchive).not.toHaveBeenCalled();
  return { host, inspect, install, open, perform, close, menu, picture };
}

it("#3348: a Mac check alone never wakes the app or downloads an installer", async () => {
  const { host, inspect, install, open } = fixture();
  const signal = new AbortController().signal;
  for (const state of [
    "ready",
    "missing",
    "absent",
    "old",
    "copies",
    "outside",
    "failed",
    "locked",
    "display",
  ] as const) {
    inspect.mockResolvedValue(state);
    expect(await host.installation!.inspect(signal)).toBe(state === "missing" ? "absent" : state);
    expect(await host.perform({ action: "check" }, signal)).toEqual({
      status: state === "missing" ? "absent" : state,
    });
  }
  expect(host.preview).toBeUndefined();
  expect(host.controller).toBeUndefined();
  expect(await host.perform({ action: "screenshot" }, signal)).toEqual({ status: "failed" });
  expect(withMacArchive).not.toHaveBeenCalled();
  expect(install).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it("#3348: the installed connection never offers a download or a viewer, including on a numbered release", async () => {
  Object.assign(build, { version: "0.3.0", feed: DEFAULT_FEED });
  const { host, inspect, install, open } = fixture();
  const signal = new AbortController().signal;
  inspect.mockResolvedValue("missing");
  expect(await host.installation!.inspect(signal)).toBe("absent");
  expect(host.installation!.install).toBeUndefined();
  expect(host.controller).toBeUndefined();
  expect(host.preview).toBeUndefined();
  expect(install).not.toHaveBeenCalled();
  expect(withMacArchive).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
});

it.each([
  [
    "missing",
    "Clawtrate isn't installed on studio. Put it in the Applications folder there and open it once, then ask again.",
  ],
  [
    "absent",
    "Clawtrate isn't installed on studio. Put it in the Applications folder there and open it once, then ask again.",
  ],
  ["old", "Clawtrate on studio is too old for this. Update it there, then ask again."],
  ["failed", "Computer use is unavailable on studio."],
] as const)(
  "#4747: a bot on a background engine whose Mac answers %s is told so, with no card, app or installer",
  async (answer, text) => {
    Object.assign(build, { version: "0.3.0", feed: DEFAULT_FEED });
    const { host, inspect, install, open } = fixture();
    inspect.mockResolvedValue(answer);
    const { tool } = computerTool(host, () => "studio");
    const commit = vi.fn();
    const state = {
      bot: () => ({ name: "Ada", canUseMac: true }),
      canUseMac: () => true,
      message: () => undefined,
      team: () => false,
    };
    const context = {
      record: {
        snapshot: () => ({ turns: [{ id: "turn", status: "running" }] }),
        view: (read: (now: typeof state) => unknown) => read(state),
      },
      taskId: "task",
      botId: "ada",
      signal: new AbortController().signal,
      commit,
    } as unknown as ToolContext;
    await expect(tool.run({ action: "screenshot" }, context)).rejects.toThrow(text);
    expect(commit).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(withMacArchive).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  },
);

it("#3348: the packaged engine uses the installed app and local Stop retires that session", async () => {
  const { host, open, menu, close, perform, picture } = fixture();
  const signal = new AbortController().signal;
  expect(await host.installation!.inspect(signal)).toBe("ready");
  const actor = { kind: "bot" as const, name: "Otto", stop: vi.fn() };
  host.activity!(actor);
  const shot = { action: "screenshot" } as const;
  expect(await host.perform(shot, signal)).toEqual(picture);
  expect(menu.mock.calls[0]?.[0]).toMatchObject({ kind: "bot", name: "Otto" });
  menu.mock.calls[0]![0]!.stop();
  expect(close).toHaveBeenCalledOnce();
  expect(menu).toHaveBeenLastCalledWith(null);
  await vi.waitFor(() => expect(actor.stop).toHaveBeenCalledOnce());
  host.activity!(actor);
  expect(await host.perform({ action: "type", text: "late" }, signal)).toEqual({
    status: "failed",
  });
  expect(perform).toHaveBeenCalledOnce();
  expect(open).toHaveBeenCalledOnce();
  expect(open.mock.calls[0]![0].aborted).toBe(true);
});
