// What the shell says of bots on another computer (#2535): that they can work on one, only while the
// engine runs them there, and only to a connection that manages it, as the computers themselves are.
import { join } from "node:path";
import { ScriptedAgent } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ENGINE_PROTOCOL, startEngine } from "../src/index.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { connect, SECRET } from "./socket.ts";

const OPERATOR = "operator-secret-5c1e-47d0-8a2f-9b6d";
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      credential === OPERATOR
        ? ["read", "operate"]
        : real.credentialScopes(credential, ownerSecret),
  };
});

/** The first shell an engine with remote turns as given sends to whoever holds `credential`. */
async function shellOf(credential: string, remoteTurns?: boolean) {
  const engine = await startEngine({
    home: join(tempDir("bots-elsewhere-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["codex", new ScriptedAgent({ turns: [] })]]),
    env: {},
    ...(remoteTurns !== undefined && { remoteTurns }),
  });
  onTestFinished(() => engine.close());
  const peer = await connect(engine.port);
  peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
  expect(await peer.next()).toMatchObject({ t: "welcome" });
  peer.send({ t: "follow", stream: "shell" });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "shell") return frame;
  }
}

it("#2535: with remote turns on, the shell says bots can work on another computer, only where it lists them", async () => {
  expect(await shellOf(SECRET, true)).toMatchObject({ machines: [], botsElsewhere: true });
  const operator = await shellOf(OPERATOR, true);
  expect(operator).not.toHaveProperty("machines");
  expect(operator).not.toHaveProperty("botsElsewhere");
});

it("#2535: with remote turns off, as every engine the app or serve starts, the shell says nothing of it", async () => {
  for (const off of [undefined, false]) {
    const shell = await shellOf(SECRET, off);
    expect(shell).toMatchObject({ machines: [] });
    expect(shell).not.toHaveProperty("botsElsewhere");
  }
});
