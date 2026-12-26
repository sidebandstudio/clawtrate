// A screen's look at Tailscale as it opens, on the desktop app's own path: a real engine whose tunnel
// is given Tailscale's real starter for the stand-in program, and the app's client and host as the
// main process makes them. Nothing here reaches this computer's own Tailscale. On Windows the starter
// is another one, so these cases run there as well as here.
import type { ClawtrateState } from "@clawtrate/core";
import {
  startEngine,
  TUNNEL_ADD_WAIT_MS,
  TUNNEL_COMMAND_MS,
  TUNNEL_LOOK_AGAIN_MS,
} from "@clawtrate/engine";
import type { EngineClient } from "@clawtrate/engine-client";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { connected, peer, SECRET, until } from "../../../packages/engine-client/test/engine.ts";
import { manualClock } from "../../../packages/engine/test/socket.ts";
import {
  tailscaleHere,
  TAILSCALE_NAME as NAME,
} from "../../../packages/engine/test/tailscale-stand-in.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { phoneWifiHost, type OwnerEngine } from "../src/host/phone-wifi.ts";

function waitFor<T>(client: EngineClient, pick: (state: ClawtrateState) => T | undefined | false) {
  return until(client, (state) => pick(state) || undefined);
}

/** The stand-in's own changes: every command but a look. */
const changes = (stand: ReturnType<typeof tailscaleHere>["stand"]) =>
  stand
    .calls()
    .filter(({ args }) => args[0] === "serve" && args[1] !== "status")
    .map(({ args }) => args);

/**
 * This computer's engine on the stand-in, on a clock of the test's own, with the app's client and
 * host as the main process makes them, once the engine's first look has ended.
 */
async function lookingEngine(people = false) {
  const { stand, starter } = tailscaleHere();
  const clock = manualClock();
  const home = join(tempDir("tailscale-look-"), "home");
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map(),
    env: {},
    clock,
    tunnel: starter,
    people,
  });
  onTestFinished(() => engine.close());
  const address = `ws://127.0.0.1:${engine.port}/ws`;
  const owner = await peer(address);
  await connected(owner.client);
  const host = phoneWifiHost(owner.client as unknown as OwnerEngine);
  onTestFinished(() => host.stop());
  await waitFor(owner.client, (state) => state.connection.tunnel?.looking === false);
  const engineId = owner.client.state.connection.gatewayId!;
  /** How many times the engine has read what Tailscale serves. */
  const looks = () =>
    stand.calls().filter(({ args }) => args.join(" ") === "serve status --json").length;
  return { stand, clock, engine, address, owner, host, engineId, looks };
}

describe("#5138: a screen's look at Tailscale as it opens", () => {
  it("#5138: opening the Sharing card or the phone's sheet makes the engine look at Tailscale, unless it just did", async () => {
    const { stand, clock, owner, host, engineId, looks } = await lookingEngine();
    const page = () => true;
    // The engine looked as the app connected: the screen is answered that look, with none started.
    const first = looks();
    expect(await host.tailscaleLook(engineId, page)).toEqual({ kind: "looked" });
    expect(looks()).toBe(first);
    // Later, opening it looks again, and only once for both screens opened together.
    clock.advance(TUNNEL_LOOK_AGAIN_MS);
    const [sharing, sheet] = await Promise.all([
      host.tailscaleLook(engineId, page),
      host.tailscaleLook(engineId, page),
    ]);
    expect([sharing, sheet]).toEqual([{ kind: "looked" }, { kind: "looked" }]);
    expect(looks()).toBe(first + 1);
    // Only looked: nothing was turned on, off or removed.
    expect(changes(stand)).toEqual([]);
    expect(owner.client.state.connection.tunnel).toEqual({
      looking: false,
      working: false,
      available: true,
      on: false,
    });
  }, 30_000);

  it("#5138: while the look runs the state says so, and a look that can't read Tailscale says it failed", async () => {
    const { stand, clock, owner, host, engineId, looks } = await lookingEngine();
    const page = () => true;
    clock.advance(TUNNEL_LOOK_AGAIN_MS);
    stand.change((state) => {
      state.hang = ["serve status"];
    });
    const first = looks();
    const looked = host.tailscaleLook(engineId, page);
    await waitFor(owner.client, (state) => state.connection.tunnel?.looking === true);
    await vi.waitFor(() => expect(looks()).toBe(first + 1), { timeout: 10_000 });
    // Tailscale took too long: the engine's look ends with nothing known of the entry.
    clock.advance(TUNNEL_COMMAND_MS);
    expect(await looked).toEqual({ kind: "failed", reason: "failed" });
    await waitFor(owner.client, (state) => state.connection.tunnel?.looking === false);
    expect(owner.client.state.connection.tunnel).toMatchObject({ available: false, on: false });
    expect(changes(stand)).toEqual([]);
  }, 30_000);

  it("#5138: an address Tailscale added after the add's two minutes shows as on once the screen opened", async () => {
    const { stand, clock, engine, owner, host, engineId, looks } = await lookingEngine();
    const page = () => true;
    // Turn on, whose add Tailscale doesn't finish in its time: no code, and it shows off.
    stand.change((state) => {
      state.hang = ["serve"];
    });
    const turning = host.tailscaleCode(engineId, page);
    await vi.waitFor(() => expect(changes(stand)).toHaveLength(1), { timeout: 10_000 });
    clock.advance(TUNNEL_COMMAND_MS);
    expect(await turning).toEqual({ kind: "failed", reason: "failed" });
    await waitFor(owner.client, (state) => state.connection.tunnel?.working === false);
    expect(owner.client.state.connection.tunnel).toMatchObject({ on: false });
    // Tailscale finishes the add after its two minutes, and nothing looks for it by itself.
    clock.advance(TUNNEL_ADD_WAIT_MS);
    const target = `http://127.0.0.1:${engine.port}`;
    stand.change((state) => {
      state.hang = [];
      state.served = {
        TCP: { 443: { HTTPS: true } },
        Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: target } } } },
      };
    });
    const before = looks();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(looks()).toBe(before);
    expect(owner.client.state.connection.tunnel).toMatchObject({ on: false });
    // The screen opens: the engine looks, and the address shows as on, as the engine's own.
    expect(await host.tailscaleLook(engineId, page)).toEqual({ kind: "looked" });
    const shown = await waitFor(
      owner.client,
      (state) =>
        state.connection.tunnel?.on === true &&
        state.connection.tunnel.looking === false &&
        state.connection.tunnel,
    );
    expect(shown).toEqual({
      looking: false,
      working: false,
      available: true,
      on: true,
      ours: true,
    });
    // Opening it added and removed nothing: the one add is Turn on's.
    expect(changes(stand)).toEqual([["serve", "--bg", "--https=443", target]]);
  }, 30_000);

  it("#5138: a person who can't manage the engine still gets only whether Tailscale is on and available", async () => {
    // A team's Member, who can't manage the engine.
    const { stand, clock, engine, address, owner, host, engineId } = await lookingEngine(true);
    const page = () => true;
    const invited = (await owner.client.call("person.invite", { name: "Sam", role: "member" })) as {
      code: string;
    };
    const member = await peer(address, { pair: { code: invited.code, name: "Sam's phone" } });
    await connected(member.client);
    expect(member.client.state.connection.scopes).not.toContain("manage");
    await waitFor(member.client, (state) => state.connection.tunnel);
    // Their app can't make the engine look, and asks nothing of it.
    const calls: string[] = [];
    const theirs = phoneWifiHost({
      get state() {
        return member.client.state;
      },
      call(kind, payload) {
        calls.push(kind);
        return member.client.call(kind, payload);
      },
      onDevicePaired: () => () => {},
    });
    onTestFinished(() => theirs.stop());
    expect(await theirs.tailscaleLook(engineId, page)).toEqual({
      kind: "failed",
      reason: "refused",
    });
    expect(calls).toEqual([]);
    // The address shows up, and the owner's screen opens: the member sees it on, and nothing more.
    clock.advance(TUNNEL_LOOK_AGAIN_MS);
    stand.change((state) => {
      state.served = {
        TCP: { 443: { HTTPS: true } },
        Web: {
          [`${NAME}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${engine.port}` } } },
        },
      };
    });
    expect(await host.tailscaleLook(engineId, page)).toEqual({ kind: "looked" });
    const seen = await waitFor(
      member.client,
      (state) => state.connection.tunnel?.on === true && state.connection.tunnel,
    );
    expect(seen).toEqual({ on: true, available: true });
    expect(JSON.stringify(member.client.state)).not.toContain(NAME);
  }, 30_000);
});
