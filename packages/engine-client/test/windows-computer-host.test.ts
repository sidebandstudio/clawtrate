// #2880: the packaged Windows launch check for a computer host (e2e-packaged/computer-host.ts),
// against a real engine on win32. It must pass only when the engine itself has no computer host,
// and must leave a host untouched.
import { parseBridgeCommand, type BridgeCommand } from "@clawtrate/core";
import type { ComputerHost } from "@clawtrate/engine";
import { expect, it, vi } from "vitest";
import { windowSession } from "../../../apps/desktop/src/host/engine-runtime.ts";
import {
  pairedDevicesHost,
  type PairedDevicesHost,
} from "../../../apps/desktop/src/host/paired-devices.ts";
import {
  answerPairedDeviceCommand,
  isPairedDeviceCommand,
} from "../../../apps/desktop/src/main/paired-device-commands.ts";
import { hostCheck, hostCheckProblem, type Answer } from "../../../e2e-packaged/computer-host.ts";
import { NotAvailable, type EngineClient } from "../src/index.ts";
import { connected, engine, peer, stamp } from "./engine.ts";

const computer = (view = true): ComputerHost => ({
  perform: vi.fn<ComputerHost["perform"]>(),
  close: vi.fn(),
  ...(view && {
    preview: vi.fn<NonNullable<ComputerHost["preview"]>>(),
    controller: vi.fn<NonNullable<ComputerHost["controller"]>>(),
  }),
});

/** What the desktop's command handler compares (`originOf`, apps/desktop/src/main/index.ts). */
const originOf = ({ state: { botHomeId, connection } }: EngineClient) =>
  JSON.stringify([botHomeId, connection.gatewayId, connection.target, connection.hello]);

/** The client counts another connection, as after a drop. */
const reconnect = (client: EngineClient) =>
  client.store.update((state) => ({
    ...state,
    connection: { ...state.connection, hello: state.connection.hello + 1 },
  }));

/**
 * The check's answers from a window on an engine. The session and the device list are the app's
 * own. `send` stands in for the desktop's command handler, with its guard. `step` runs before each
 * command: it may change the connection, or bring the page's idea of it up to date.
 */
async function check({
  host,
  devices = (client) => pairedDevicesHost(() => ({ client, self: null })),
  step,
}: {
  host?: ComputerHost;
  devices?: (client: EngineClient) => PairedDevicesHost | null;
  step?: (index: number, client: EngineClient, catchUp: () => void) => void;
} = {}): Promise<Answer[]> {
  const { address } = await engine([], {
    control: { platform: "win32" },
    ...(host && { computerHost: host }),
  });
  const { client } = await peer(address);
  await connected(client);
  expect(client.state.connection.scopes).toContain("manage");
  const session = windowSession(client, {}, true);
  const paired = devices(client);
  let origin = originOf(client);
  const send = async (raw: unknown): Promise<unknown> => {
    const command: BridgeCommand = parseBridgeCommand(raw);
    if (origin !== originOf(client)) throw new NotAvailable();
    if (isPairedDeviceCommand(command))
      return answerPairedDeviceCommand(command, paired, () => true);
    return session.apply(command);
  };
  const answers: Answer[] = [];
  for (const [index, command] of hostCheck(stamp(client)).entries()) {
    step?.(index, client, () => (origin = originOf(client)));
    answers.push(
      await send(command).then(
        (value) => ({ value }),
        (error: unknown) => ({ refused: String(error) }),
      ),
    );
  }
  return answers;
}

const REFUSED = { refused: "NotAvailable: This isn't available yet." };

it("#2880: the Windows launch check passes on an engine without a computer host", async () => {
  const answers = await check();
  expect(answers[1]).toEqual(REFUSED);
  expect(hostCheckProblem(answers)).toBeNull();
  // The window's bridge puts its own words before the refusal.
  const wrapped = `Error invoking remote method 'clawtrate:command': ${REFUSED.refused}`;
  expect(hostCheckProblem([answers[0]!, { refused: wrapped }, answers[2]!])).toBeNull();
  // Any other refusal says nothing of a host.
  expect(hostCheckProblem([answers[0]!, { refused: "Error: not allowed" }, answers[2]!])).toContain(
    "another refusal",
  );
});

it.each([
  ["with a view", true],
  ["without a view", false],
])(
  "#2880: the Windows launch check fails on a computer host %s, and uses nothing of it",
  async (_, view) => {
    const host = computer(view);
    const answers = await check({ host });
    expect(answers[1]).toEqual({ value: false });
    expect(hostCheckProblem(answers)).toContain("the engine has a computer host");
    for (const used of Object.values(host)) expect(used).not.toHaveBeenCalled();
  },
);

it("#2880: the Windows launch check fails when the device list isn't read", async () => {
  const answers = await check({ devices: () => null });
  expect(answers).toEqual([{ value: { kind: "failed" } }, REFUSED, { value: { kind: "failed" } }]);
  expect(hostCheckProblem(answers)).toContain("a device list wasn't read");
});

it("#2880: the Windows launch check fails when the page's connection is out of date", async () => {
  // Each has a computer host, which only the desktop's own refusal hides.
  const before = await check({
    host: computer(),
    step: (index, client) => index === 0 && reconnect(client),
  });
  expect(before).toEqual([REFUSED, REFUSED, REFUSED]);
  expect(hostCheckProblem(before)).toContain("a device list wasn't read");

  const between = await check({
    host: computer(),
    step: (index, client) => index === 1 && reconnect(client),
  });
  expect(between[0]).toMatchObject({ value: { kind: "listed" } });
  expect(between.slice(1)).toEqual([REFUSED, REFUSED]);
  expect(hostCheckProblem(between)).toContain("a device list wasn't read");

  // The page hears of the new connection before its last read.
  const caughtUp = await check({
    host: computer(),
    step(index, client, catchUp) {
      if (index === 1) reconnect(client);
      if (index === 2) catchUp();
    },
  });
  expect(caughtUp[1]).toEqual(REFUSED);
  expect(caughtUp[2]).toMatchObject({ value: { kind: "listed" } });
  expect(hostCheckProblem(caughtUp)).toContain("the connection changed");
});
