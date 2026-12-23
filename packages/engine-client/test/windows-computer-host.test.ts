// #2880: the request the packaged Windows launch check sends (e2e-packaged/computer-host.ts),
// against a real engine on win32. It must tell an engine with a computer host from one without,
// and must leave the host untouched.
import type { ComputerHost } from "@clawtrate/engine";
import { expect, it, vi } from "vitest";
import { stopNoComputer, NO_COMPUTER_HOST } from "../../../e2e-packaged/computer-host.ts";
import { connected, engine, peer, stamp } from "./engine.ts";

async function ask(computerHost?: ComputerHost) {
  const { address } = await engine([], {
    control: { platform: "win32" },
    ...(computerHost && { computerHost }),
  });
  const me = await peer(address);
  await connected(me.client);
  expect(me.client.state.connection.scopes).toContain("manage");
  return me.apply(stopNoComputer(stamp(me.client))).then(
    (value: unknown) => ({ value }),
    (error: unknown) => ({
      refused: error instanceof Error ? `${error.name}: ${error.message}` : error,
    }),
  );
}

it("#2880: the Windows launch check's request finds no computer host on an engine without one", async () => {
  expect(await ask()).toEqual({ refused: expect.stringMatching(NO_COMPUTER_HOST) });
});

it.each([
  ["with a view", true],
  ["without a view", false],
])(
  "#2880: the Windows launch check's request finds a win32 engine's computer host %s, and uses nothing of it",
  async (_, view) => {
    const host: ComputerHost = {
      perform: vi.fn<ComputerHost["perform"]>(),
      close: vi.fn(),
      ...(view && {
        preview: vi.fn<NonNullable<ComputerHost["preview"]>>(),
        controller: vi.fn<NonNullable<ComputerHost["controller"]>>(),
      }),
    };
    const answer = await ask(host);
    expect(answer).toEqual({ value: false });
    expect(answer).not.toEqual({ refused: expect.stringMatching(NO_COMPUTER_HOST) });
    for (const used of Object.values(host)) expect(used).not.toHaveBeenCalled();
  },
);
