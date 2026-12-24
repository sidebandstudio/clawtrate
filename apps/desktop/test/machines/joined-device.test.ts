// Another device that joins as the person this app is of, on a computer joined by a code: a real
// engine in this process with people on, and the app's own list of computers in front of it.
import { startEngine } from "@clawtrate/engine";
import { createEngineClient, engineLink, type EngineSocket } from "@clawtrate/engine-client";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocket } from "ws";
import { tempDir } from "../../../../test/temp-dir.ts";
import { withMachines } from "../../src/host/machines.ts";
import { withOtherComputer } from "../../src/host/other-computer.ts";
import { pairedDevicesHost } from "../../src/host/paired-devices.ts";
import { startHostRuntime } from "../../src/host/runtime.ts";
import { agents, boxTransport, engineBox, PKG, until } from "./engine-box.ts";

vi.mock("@clawtrate/engine/people", async (original) => ({
  ...(await original<object>()),
  PEOPLE: true,
}));

const open = (url: string) => new WebSocket(url) as unknown as EngineSocket;
const SECRET = "owner-secret-1c8a-4b2e-9d07-33ff";
/** Nothing of another start, and nothing kept past this one. */
const STORE = { load: async () => null, save: async () => true };

it("#3617: another device that joined as this person is said once, and its Remove ends it there", async () => {
  const local = await startHostRuntime({
    kind: "desktop",
    displayName: "Clawtrate Desktop",
    version: "0.2.0",
    engine: { home: join(tempDir("mac-"), "home"), agents: agents(), env: {} },
  });
  onTestFinished(() => local.stop());
  const engine = await startEngine({
    home: join(tempDir("shared-"), "home"),
    ownerSecret: SECRET,
    agents: agents(),
    env: {},
    computer: { host: "studio", os: "macOS 26.1", arch: "arm64" },
  });
  onTestFinished(() => engine.close());
  const address = `127.0.0.1:${engine.port}`;
  const client = (way: Partial<Parameters<typeof createEngineClient>[0]>) => {
    const made = createEngineClient({ ...way, open } as Parameters<typeof createEngineClient>[0]);
    onTestFinished(() => made.stop());
    void made.connect({ url: `ws://${address}/ws` });
    return made;
  };
  const owner = client({ credential: SECRET });
  await until(owner.store, (state) => state.connection.status === "connected");

  const computers = await withOtherComputer({
    local,
    store: STORE,
    open,
    deviceName: "Studio Mac",
  });
  const runtime = await withMachines({
    ...{ computers, store: STORE, pkg: PKG, deviceName: "Studio Mac" },
    transport: boxTransport(await engineBox()).transport,
  });
  onTestFinished(() => runtime.close());
  const sam = { name: "Sam", role: "member" };
  const invite = (await owner.call("person.invite", sam)) as { code: string; personId: string };
  expect((await runtime.connect(engineLink(address, invite.code))).kind).toBe("connected");
  const shown = () => runtime.client.state.deviceJoined;
  expect(shown()).toBeUndefined();

  const { personId } = invite;
  const { code } = (await owner.call("person.device.code", { personId })) as { code: string };
  client({ pair: { code, name: "Laptop" }, onPaired() {} });
  const said = await until(runtime.client.store, (state) => state.deviceJoined);
  expect(said).toEqual({ id: said.id, name: "Laptop", computer: expect.any(String), by: {} });
  expect(said.computer).not.toBe("");
  const session = runtime.session({});
  await session.apply({ type: "dismissDeviceJoined", id: said.id });
  session.dispose();
  expect(shown()).toBeUndefined();

  const names = async () =>
    ((await owner.read("devices.list", {})) as { name: string }[]).map(({ name }) => name).sort();
  expect(await names()).toEqual(["Laptop", "Studio Mac"]);
  const host = pairedDevicesHost(runtime.devicesOn, runtime.joinedDevice);
  expect(await host.removeJoined(said.id, () => true)).toEqual({ kind: "done" });
  expect(await names()).toEqual(["Studio Mac"]);

  // One removed somewhere else is said no more.
  const next = (await owner.call("person.device.code", { personId })) as { code: string };
  client({ pair: { code: next.code, name: "Tablet" }, onPaired() {} });
  await until(runtime.client.store, (state) => state.deviceJoined?.name === "Tablet");
  const listed = (await owner.read("devices.list", {})) as { id: string; name: string }[];
  await owner.call("device.revoke", {
    deviceId: listed.find((each) => each.name === "Tablet")!.id,
  });
  await until(runtime.client.store, (state) => state.deviceJoined === undefined);
});
