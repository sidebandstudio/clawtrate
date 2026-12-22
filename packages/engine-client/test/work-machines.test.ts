// Settings › Computers on the engine: the computers that run its bots, as a real engine in this
// process sends them with the shell, a code for another to join, and Remove.
import { ENGINE_PROTOCOL } from "@clawtrate/engine";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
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
          bots: [],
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
