// The Computer view on a whole engine: with no screen to show the owner is told so, and nothing
// else changes; with one, the view opens. The Mac is always a stand-in.
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import type { ComputerHost } from "../src/computer.ts";
import { ENGINE_PROTOCOL, startEngine, type StartEngineOptions } from "../src/index.ts";
import { connect, manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

let ids = 0;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

async function call(peer: Peer, kind: string, payload: Frame = {}) {
  const id = `call-${++ids}`;
  peer.send({ t: "call", id, kind, payload });
  const frame = await until(peer, (each) => each.t === "answer" && each.id === id);
  return frame.ok === true ? { value: frame.value } : { refused: frame.reason };
}

async function command(peer: Peer, kind: string, payload: Frame): Promise<string> {
  const id = `command-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  const frame = await until(peer, (each) => each.t === "result" && each.id === id);
  expect(frame).toMatchObject({ ok: true });
  return (frame.made as string[])[0]!;
}

async function snapshot(peer: Peer, taskId: string): Promise<Frame> {
  peer.send({ t: "follow", stream: "task", taskId });
  return until(peer, (frame) => frame.t === "task.snapshot" && frame.taskId === taskId);
}

/** An engine whose one task has a turn at work, waiting for an answer; its owner and a paired device. */
async function working(options: Partial<StartEngineOptions>) {
  const engine = await startEngine({
    home: join(tempDir("engine-view-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([
      [
        "codex",
        new ScriptedAgent({
          turns: [[{ type: "ask", id: "day", kind: "question", prompt: "Which day?" }]],
        }),
      ],
    ]),
    env: {},
    clock: manualClock(),
    ...options,
  });
  onTestFinished(() => engine.close());
  const me = await owner(engine.port);
  const botId = await command(me, "bot.create", { name: "Ada", job: "", agent: "codex" });
  me.send({ t: "follow", stream: "shell" });
  await until(
    me,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((bot) => bot.id === botId && bot.status === "ready"),
  );
  const taskId = await command(me, "task.create", { botId, title: "Plan" });
  await command(me, "message.send", { taskId, text: "Hello" });
  await vi.waitFor(async () =>
    expect(await snapshot(me, taskId)).toMatchObject({ requests: [{ status: "open" }] }),
  );
  const { value } = await call(me, "device.code.create");
  const peer = await connect(engine.port);
  const { code } = value as { code: string };
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, pair: { code, name: "Ada's laptop" } });
  const welcomes = [JSON.parse(me.texts[0]!) as Frame, await peer.next()];
  return { me, peer, taskId, welcomes };
}

const NO_SCREEN: [string, Partial<StartEngineOptions>][] = [
  ["with no computer host", {}],
  ["in the background on a Mac", { control: { platform: "darwin" } }],
  ["on Linux without a virtual screen", { control: { platform: "linux" } }],
];

it.each(NO_SCREEN)(
  "#4179: an engine %s tells its owner the view is unavailable, and offers no computer use",
  async (_, options) => {
    const { me, peer, taskId, welcomes } = await working(options);
    const before = await snapshot(me, taskId);
    for (const full of [false, true])
      expect(await call(me, "computer.view", { taskId, full })).toEqual({
        refused: "This view is unavailable.",
      });
    // The turn at work and the rest of the task are as they were.
    expect(await snapshot(me, taskId)).toEqual(before);
    // Only the owner is told, and only of the view.
    expect(await call(peer, "computer.view", { taskId, full: true })).toEqual({
      refused: "not allowed",
    });
    for (const kind of ["computer.control", "computer.input", "computer.set", "computer.settings"])
      expect(await call(me, kind)).toEqual({ refused: "unknown call" });
    for (const welcome of welcomes) {
      expect(welcome).toMatchObject({ t: "welcome" });
      for (const offer of ["macComputer", "macAccessOnly", "virtualScreen"])
        expect(welcome).not.toHaveProperty(offer);
    }
  },
);

it("#4179: a Mac host with no view tells its owner so without looking for the app or waking it", async () => {
  const inspect = vi.fn(async () => "ready" as const);
  const install = vi.fn(async () => {});
  const host = {
    perform: vi.fn<ComputerHost["perform"]>(),
    close: vi.fn(),
    activity: vi.fn(),
    installation: { inspect, install },
  } satisfies ComputerHost;
  const { me, peer, taskId, welcomes } = await working({
    control: { platform: "darwin" },
    computerHost: host,
  });
  const before = await snapshot(me, taskId);
  expect(await call(me, "computer.view", { taskId, full: true })).toEqual({
    refused: "This view is unavailable.",
  });
  expect(await call(peer, "computer.view", { taskId, full: true })).toEqual({
    refused: "not allowed",
  });
  expect(await snapshot(me, taskId)).toEqual(before);
  for (const used of [inspect, install, host.perform, host.close, host.activity])
    expect(used).not.toHaveBeenCalled();
  // Access alone is still what it offers.
  for (const welcome of welcomes)
    expect(welcome).toMatchObject({ macComputer: true, macAccessOnly: true });
});

it("#4179: a Mac host with a view still shows it to the owner and a paired manager", async () => {
  const preview = vi.fn(async () => ({ status: "frame" as const, jpeg: "example" }));
  const { me, peer, taskId } = await working({
    control: { platform: "darwin" },
    computerHost: { perform: vi.fn<ComputerHost["perform"]>(), close: vi.fn(), preview },
  });
  for (const viewer of [me, peer])
    expect(await call(viewer, "computer.view", { taskId, full: false })).toMatchObject({
      value: { status: "frame", jpeg: "example" },
    });
  expect(preview).toHaveBeenCalledTimes(2);
});

it("#4179: a Linux virtual screen still answers its own view to the owner and a paired manager", async () => {
  const { me, peer, taskId } = await working({
    control: { platform: "linux" },
    // Without its cookie the screen says it has no display, and no program is started to look.
    env: {
      CLAWTRATE_VIRTUAL_SCREEN: ":99",
      DISPLAY: ":99",
      XAUTHORITY: join(tempDir("engine-screen-"), "missing"),
    },
  });
  for (const viewer of [me, peer])
    expect(await call(viewer, "computer.view", { taskId, full: false })).toEqual({
      value: { status: "display", working: true, control: false },
    });
});

it.each<[string, Partial<StartEngineOptions>]>([
  [
    "a Mac",
    {
      control: { platform: "darwin" },
      computerHost: { perform: vi.fn(), close: vi.fn(), preview: vi.fn() },
    },
  ],
  [
    "a virtual screen",
    {
      control: { platform: "linux" },
      env: { CLAWTRATE_VIRTUAL_SCREEN: ":99", DISPLAY: ":99", XAUTHORITY: "/missing/authority" },
    },
  ],
])("#4488: a refusal names the computer as the welcome does, with %s", async (_, options) => {
  const { me, welcomes } = await working({
    computer: { host: "studio", os: "macOS", arch: "arm64" },
    ...options,
  });
  expect(welcomes[1]).toMatchObject({ computer: { host: "studio" } });
  expect(await call(me, "computer.view", { taskId: "none", full: true })).toEqual({
    refused: "This task isn't on studio.",
  });
});

it("#4509: an engine's welcome gives its computer's full name, and its sentences leave .local out", async () => {
  const { me, welcomes } = await working({
    computer: { host: "studio.local", os: "macOS", arch: "arm64" },
    control: { platform: "darwin" },
    computerHost: { perform: vi.fn(), close: vi.fn(), preview: vi.fn() },
  });
  expect(welcomes[1]).toMatchObject({ computer: { host: "studio.local" } });
  expect(await call(me, "computer.view", { taskId: "none", full: true })).toEqual({
    refused: "This task isn't on studio.",
  });
});
