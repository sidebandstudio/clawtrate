import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { madeUpBox } from "../e2e-engine/machine-box.ts";
import { startMachine } from "../e2e-engine/starting-machine.ts";

const clients = vi.hoisted(() => ({ createEngineClient: vi.fn(), createEngineSession: vi.fn() }));
vi.mock("../packages/engine-client/src/index.ts", () => clients);

const startEngine = vi.hoisted(() => vi.fn());
vi.mock("../packages/engine/src/index.ts", () => ({ startEngine }));
vi.mock("../apps/desktop/src/engine/scripted-agents.ts", () => ({
  scriptedAgents: () => new Map(),
}));

function fixture(failAt?: string, failCleanup = false) {
  const events: string[] = [];
  const failure = new Error(failAt);
  function step(name: string) {
    events.push(name);
    if (name === failAt) throw failure;
    if (failCleanup && ["dispose", "stop", "closed"].includes(name)) throw new Error(name);
  }

  clients.createEngineClient.mockImplementation(() => {
    step("client");
    return {
      get state() {
        step("welcome");
        return { connection: { status: "connected" } };
      },
      connect: async () => step("connect"),
      stop: () => step("stop"),
      async call(kind: string) {
        expect(kind).toBe("device.code.create");
        step("pair");
        return { code: "sample" };
      },
    };
  });
  clients.createEngineSession.mockImplementation(() => {
    step("session");
    return { dispose: () => step("dispose") };
  });
  const engine = {
    engineId: "sample",
    port: 4321,
    async close() {
      await setImmediate();
      step("closed");
    },
  };
  const start = () =>
    startMachine(
      engine,
      "sample",
      async () => step("welcome"),
      async () => step("seed"),
    );
  return { events, failure, start, engine };
}

it.each([
  ["client", ["closed"]],
  ["connect", ["stop", "closed"]],
  ["welcome", ["stop", "closed"]],
  ["session", ["stop", "closed"]],
  ["seed", ["dispose", "stop", "closed"]],
  ["pair", ["dispose", "stop", "closed"]],
] as const)(
  "#2110: a failure at %s releases the machine before directory cleanup",
  async (step, cleanup) => {
    const { events, failure, start } = fixture(step);
    await expect(start().finally(() => events.push("remove"))).rejects.toBe(failure);
    expect(events.slice(events.indexOf(step))).toEqual([step, ...cleanup, "remove"]);
  },
);

it("#2110: teardown errors do not hide a pairing failure or prevent later cleanup", async () => {
  const { events, failure, start } = fixture("pair", true);
  await expect(start()).rejects.toBe(failure);
  expect(events.slice(-3)).toEqual(["dispose", "stop", "closed"]);
});

it("#2110: a paired machine stays open until the caller closes it", async () => {
  const { events, start } = fixture();
  const machine = await start();
  expect(machine).toMatchObject({ port: 4321, code: "sample" });
  expect(events).toEqual(["client", "connect", "welcome", "session", "seed", "pair"]);
  await machine.close();
  expect(events.slice(-3)).toEqual(["dispose", "stop", "closed"]);
});

it.each(["client", "connect", "welcome"])(
  "#2110: the box releases its engine if owner setup fails at %s",
  async (step) => {
    const { engine, events, failure } = fixture(step, true);
    startEngine.mockResolvedValueOnce(engine);
    await expect(madeUpBox("box")).rejects.toBe(failure);
    expect(events.slice(events.indexOf(step))).toEqual(
      step === "client" ? [step, "closed"] : [step, "stop", "closed"],
    );
  },
);

it("#2110: stopping a box closes a pending forward before releasing the owner and engine", async () => {
  const { engine, events } = fixture();
  startEngine.mockResolvedValueOnce(engine);
  const dir = mkdtempSync(join(tmpdir(), "box-"));
  try {
    const box = await madeUpBox(dir);
    const open = () => box.transport.forward("box", engine.port, { timeoutMs: 1000 });
    const pending = open().then((forward) => {
      if (forward.state !== "forwarded") throw new Error("the forward did not open");
      void forward.ended.then(({ code }) => events.push(`ended: ${code}`));
      return forward;
    });
    const stopped = box.stop();
    const forward = await pending;
    try {
      await stopped;
      expect(events).toEqual(["client", "connect", "welcome", "ended: null", "stop", "closed"]);
      const late = await open();
      if (late.state === "forwarded") await late.close();
      expect(late.state).toBe("forward-failed");
    } finally {
      await forward.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
