// Settings › Computers on the engine: the computers that run its bots, as a real engine in this
// process sends them with the shell, a code for another to join, and Remove.
import { ENGINE_PROTOCOL } from "@clawtrate/engine";
import { KEY_GONE, KEY_UNREADABLE } from "@clawtrate/engine/key-words";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { WORK_MACHINE_COMMANDS } from "../src/commands/work-machines.ts";
import { EngineRefusal } from "../src/index.ts";
import { connected, engine, peer } from "./engine.ts";

/** A computer that joins the engine at `address` with `code`, its socket open until the test ends. */
async function join(address: string, code: string) {
  const socket = new WebSocket(address);
  onTestFinished(() => socket.terminate());
  await new Promise((resolve) => socket.once("open", resolve));
  const welcome = new Promise<Record<string, unknown>>((resolve) =>
    socket.once("message", (data) => resolve(JSON.parse(String(data)))),
  );
  socket.send(
    JSON.stringify({ t: "hello", protocol: ENGINE_PROTOCOL, join: { code, name: "MacBook Air" } }),
  );
  return { socket, welcome: await welcome };
}

describe("the computers that run the engine's bots", () => {
  it("F-710 lists a computer that joined with the engine's code, and Remove ends it at once", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    await vi.waitFor(() => expect(me.client.state.workMachines).toEqual([]));

    const made = await me.apply({ type: "workCode" });
    expect(made).toMatchObject({
      kind: "made",
      code: expect.any(String),
      engineId: expect.any(String),
    });
    const { socket, welcome } = await join(address, made.kind === "made" ? made.code : "");
    expect(welcome).toMatchObject({ t: "welcome", scopes: ["work"] });

    await vi.waitFor(() =>
      expect(me.client.state.workMachines).toEqual([
        {
          id: expect.any(String),
          name: "MacBook Air",
          lastSeenAt: expect.any(Number),
          connected: true,
        },
      ]),
    );

    const machineId = me.client.state.workMachines![0]!.id;
    const closed = new Promise((resolve) => socket.once("close", resolve));
    expect(await me.apply({ type: "workMachineRemove", machineId })).toEqual({ kind: "removed" });
    await closed;
    await vi.waitFor(() => expect(me.client.state.workMachines).toEqual([]));
    // One that is gone already changes nothing, and says so.
    expect(await me.apply({ type: "workMachineRemove", machineId })).toEqual({ kind: "failed" });
  });

  it("#2535: an engine that runs no bots elsewhere never says it does, while a computer that joined stays listed and can be removed", async () => {
    const on = await engine([], { remoteTurns: true });
    const there = await peer(on.address);
    await vi.waitFor(() => expect(there.client.state.botsElsewhere).toBe(true));

    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const made = await me.apply({ type: "workCode" });
    await join(address, made.kind === "made" ? made.code : "");
    await vi.waitFor(() => expect(me.client.state.workMachines).toHaveLength(1));
    expect(me.client.state).not.toHaveProperty("botsElsewhere");
    const machineId = me.client.state.workMachines![0]!.id;
    expect(await me.apply({ type: "workMachineRemove", machineId })).toEqual({ kind: "removed" });
    await vi.waitFor(() => expect(me.client.state.workMachines).toEqual([]));
  });

  it("F-710 a computer that left is listed as not connected, with when the engine last heard from it", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    await connected(me.client);
    const made = await me.apply({ type: "workCode" });
    const { socket } = await join(address, made.kind === "made" ? made.code : "");
    socket.terminate();
    await vi.waitFor(() =>
      expect(me.client.state.workMachines).toMatchObject([
        { name: "MacBook Air", connected: false, lastSeenAt: expect.any(Number) },
      ]),
    );
  });
});

describe("#4551: a work code while the engine's own key is missing", () => {
  it.each([
    [KEY_GONE, { kind: "no-key", why: "gone" }],
    [KEY_UNREADABLE, { kind: "no-key", why: "unreadable" }],
    ["Something else.", { kind: "failed" }],
  ])("#4551: says so by its kind: %s", async (reason, answer) => {
    const client = {
      state: { connection: { canManage: true } },
      call: () => Promise.reject(new EngineRefusal(reason)),
    };
    const ask = WORK_MACHINE_COMMANDS.workCode as unknown as (
      command: { type: "workCode" },
      session: { client: typeof client },
    ) => Promise<unknown>;
    expect(await ask({ type: "workCode" }, { client })).toEqual(answer);
  });
});

describe("#4551: the engine's key in a work code", () => {
  const KEY = `${"A".repeat(42)}E`;
  const made = { code: "MADEUPCODEABCDEFGHIJ", expiresAt: 1, host: null, engineId: "engine-1" };
  it.each([
    [{}, { kind: "made", ...made }],
    [{ key: KEY }, { kind: "made", ...made, key: KEY }],
    [{ key: "short" }, { kind: "failed" }],
    [{ key: null }, { kind: "failed" }],
  ])("#4551: goes on to the page as the engine writes one: %j", async (key, answer) => {
    const client = {
      state: { connection: { canManage: true } },
      call: () => Promise.resolve({ ...made, ...key }),
    };
    const ask = WORK_MACHINE_COMMANDS.workCode as unknown as (
      command: { type: "workCode" },
      session: { client: unknown },
    ) => Promise<unknown>;
    expect(await ask({ type: "workCode" }, { client })).toEqual(answer);
  });
});
