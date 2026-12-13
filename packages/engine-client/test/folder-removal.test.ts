// What becomes of a removed subscription's folder, as the app gets it with the removal: read from
// the engine's record after the subscription is gone, never taken as removed unless the engine
// says so. Its own folder, empty, is removed; one holding anything is kept, as a folder the person
// gave always is; a cleanup that hasn't ended in a few reads is unknown.
import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gatewayStamp, initialState } from "@clawtrate/core";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ACCOUNT_COMMANDS, FOLDER_READS } from "../src/commands/accounts.ts";
import { accountIdOf } from "../src/index.ts";
import { connected, engine, peer, stamp, until } from "./engine.ts";

const CONNECTED = {
  ...initialState.connection,
  status: "connected" as const,
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
};

/** An engine, its owner's client, and a Codex subscription added to it with `home` or none. */
async function added(home?: string) {
  const engineHome = join(tempDir("engine-client-"), "home");
  const { address } = await engine([], { home: engineHome });
  const me = await peer(address);
  // A write goes only on a connection the engine has let in.
  await connected(me.client);
  const { made } = await me.client.command("subscription.add", {
    agent: "codex",
    name: "Work",
    ...(home === undefined ? {} : { home }),
  });
  const subscriptionId = made[0]!;
  const profileId = accountIdOf({ agent: "codex", id: subscriptionId });
  await until(me.client, (state) => state.accounts.accounts.some((each) => each.id === profileId));
  const folder = join(realpathSync(engineHome), "subscriptions", subscriptionId);
  const remove = () => me.apply({ type: "disconnectAccount", profileId, stamp: stamp(me.client) });
  return { folder, remove };
}

describe("a removed subscription's folder, as the app is told", () => {
  it("its own, empty: removed", async () => {
    const { folder, remove } = await added();
    expect(await remove()).toEqual({ folder: { outcome: "deleted", home: folder } });
  });

  it("its own, with a file in it: kept, with where it is", async () => {
    const { folder, remove } = await added();
    writeFileSync(join(folder, "auth.json"), "sample");
    expect(await remove()).toEqual({ folder: { outcome: "kept", home: folder } });
  });

  it("one the person gave: theirs, left where it is", async () => {
    const given = realpathSync(tempDir("given-"));
    const { remove } = await added(given);
    expect(await remove()).toEqual({ folder: { outcome: "given", home: given } });
  });

  it("a cleanup still pending after a few reads, or a read that fails: unknown, never removed", async () => {
    vi.useFakeTimers();
    try {
      let reads = 0;
      const pending = {
        state: {
          accounts: { accounts: [{ id: "codex:w", provider: "codex" }] },
          connection: CONNECTED,
        },
        command: async () => ({ made: [] }),
        read: async () => (reads++, { outcome: "pending", home: "/h" }),
      };
      const removing = ACCOUNT_COMMANDS.disconnectAccount(
        {
          type: "disconnectAccount",
          profileId: "codex:w",
          stamp: gatewayStamp(CONNECTED),
        } as never,
        { client: pending } as never,
      );
      await vi.runAllTimersAsync();
      expect(await removing).toEqual({ folder: { outcome: "unknown", home: "/h" } });
      expect(reads).toBe(FOLDER_READS);
      const failing = { ...pending, read: async () => Promise.reject(new Error("gone")) };
      expect(
        await ACCOUNT_COMMANDS.disconnectAccount(
          {
            type: "disconnectAccount",
            profileId: "codex:w",
            stamp: gatewayStamp(CONNECTED),
          } as never,
          { client: failing } as never,
        ),
      ).toEqual({ folder: { outcome: "unknown" } });
    } finally {
      vi.useRealTimers();
    }
  });
});
