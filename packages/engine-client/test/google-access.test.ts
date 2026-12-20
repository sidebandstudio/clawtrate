// The owner's Google accounts as the client keeps them, and the owner's choices on them: Allow or
// Off for a bot's abilities, and a disconnect held to the bots the owner was told lose access. On
// an engine of the test's own with a stand-in Google; no account is real.
import { initialState, MAX_BOTS, type Bot, type ClawtrateState } from "@clawtrate/core";
import type { Shell, ShellConnection } from "@clawtrate/engine/wire";
import { describe, expect, it, onTestFinished } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { googleServer } from "../../engine/test/google-server.ts";
import { ACCESS_CHANGED, botsWithAccess } from "../src/commands/connections.ts";
import { connectionsOf } from "../src/fold/connections.ts";
import { NotAvailable } from "../src/index.ts";
import { EngineRefusal } from "../src/requests.ts";
import { bot, engine, peer, until } from "./engine.ts";

const account = (more: Partial<ShellConnection> = {}): ShellConnection => ({
  id: "desk",
  provider: "google",
  address: "desk@example.com",
  state: "connected",
  scopes: ["gmail.readonly", "calendar.events.readonly"],
  connectedAt: 1,
  confirmed: true,
  grants: [],
  ...more,
});
/** An account the engine never confirmed: `confirmed` false. */
const unconfirmed = (row: ShellConnection): ShellConnection => ({ ...row, confirmed: false });
/** An account as an engine from before the identity check sends it: no `confirmed`, meaning so. */
const fromBefore = ({ confirmed: _confirmed, ...rest }: ShellConnection): ShellConnection => rest;
const shellWith = (connections?: ShellConnection[], sequence = 7) =>
  ({
    sequence,
    tasks: [],
    bots: [],
    subscriptions: [],
    ...(connections && { connections }),
  }) as Shell;
/** The bots the state lists, by id. */
const listed = (...ids: string[]) => ids.map((id) => ({ id }) as Bot);
const as = (scopes: string[]): ClawtrateState => ({
  ...initialState,
  connection: { ...initialState.connection, scopes },
});

describe("the owner's Google accounts in the state", () => {
  it("are the owner's alone, with Ask and a stale Allow as off, and only what the sign-in holds", () => {
    const shell = shellWith([
      account({
        grants: [
          { botId: "a", capability: "calendar-read", mode: "allow" },
          { botId: "b", capability: "read", mode: "ask" },
          // Set before the bot last changed: off until the owner allows it again.
          { botId: "b", capability: "calendar-read", mode: "allow", stale: true },
          // Its scope is not held: never shown as allowed.
          { botId: "a", capability: "draft", mode: "allow" },
        ],
      }),
      unconfirmed(account({ id: "club", address: "club@example.com" })),
    ]);
    const bots = listed("a", "b", "c");
    expect(connectionsOf(as(["read", "operate", "manage"]), shell, bots)).toBeUndefined();
    expect(connectionsOf(as(["owner"]), shellWith(), bots)).toBeUndefined();
    const held = connectionsOf(as(["owner"]), shell, bots)!;
    expect(held).toEqual({
      reviewed: 7,
      accounts: [
        {
          id: "desk",
          address: "desk@example.com",
          state: "connected",
          confirmed: true,
          offered: ["read", "calendar-read"],
          // One entry for each listed bot with any grant, Ask and a scope not held counted.
          bots: [
            { botId: "a", allowed: ["calendar-read"], renew: [], stored: true },
            { botId: "b", allowed: [], renew: ["calendar-read"], stored: true },
          ],
        },
        {
          id: "club",
          address: "club@example.com",
          state: "connected",
          confirmed: false,
          offered: ["read", "calendar-read"],
          bots: [],
        },
      ],
    });
    // The same accounts at the same sequence keep their object.
    expect(connectionsOf({ ...as(["owner"]), connections: held }, shell, bots)).toBe(held);
    // A disconnected account offers nothing.
    const gone = connectionsOf(
      as(["owner"]),
      shellWith([account({ state: "disconnected" })]),
      bots,
    )!;
    expect(gone.accounts[0]!.offered).toEqual([]);
  });

  it("#3881 review: an account from an engine that sends no confirmed is confirmed, as that engine means it", () => {
    const shell = shellWith([fromBefore(account({ id: "desk" }))]);
    expect(connectionsOf(as(["owner"]), shell, [])!.accounts[0]).toMatchObject({
      id: "desk",
      confirmed: true,
    });
  });

  it("#3881 review: keeps one entry for each listed bot, so other bots' grants never push one out", () => {
    // Every listed bot but the last holds three Asks; the last holds a Calendar Ask and a Gmail Allow.
    const ids = Array.from({ length: MAX_BOTS }, (_, at) => `bot-${String(at).padStart(2, "0")}`);
    const crowd = ids.slice(0, -1).flatMap((botId) =>
      (["calendar-read", "draft", "read"] as const).map((capability) => ({
        botId,
        capability,
        mode: "ask" as const,
      })),
    );
    const last = ids.at(-1)!;
    const shell = shellWith([
      account({
        grants: [
          ...crowd,
          { botId: last, capability: "calendar-read", mode: "ask" },
          { botId: last, capability: "read", mode: "allow" },
          { botId: "not-listed", capability: "read", mode: "allow" },
        ],
      }),
    ]);
    const { bots } = connectionsOf(as(["owner"]), shell, listed(...ids))!.accounts[0]!;
    expect(bots).toHaveLength(MAX_BOTS);
    expect(bots.at(-1)).toEqual({ botId: last, allowed: ["read"], renew: [], stored: true });
    expect(bots.some((each) => each.botId === "not-listed")).toBe(false);
  });

  it("names each bot with access once, and none that holds only an Ask", () => {
    const entry = (botId: string, allowed: ("read" | "draft")[]) => ({
      botId,
      allowed,
      renew: [],
      stored: true,
    });
    expect(botsWithAccess([entry("b", ["read"]), entry("a", ["draft"]), entry("c", [])])).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("the owner's choices on an account", () => {
  it("allows one ability, turns several off in a row, and disconnects only as told", async () => {
    const remote = await googleServer();
    onTestFinished(remote.close);
    const e = await engine([], { google: { ...remote.google, groups: ["mail", "calendar"] } });
    const me = await peer(e.address);
    const ada = await bot(me, "Ada");
    const bea = await bot(me, "Bea");
    const ready = (id: string) => me.client.bot(id)?.status === "ready";
    await until(me.client, () => ready(ada) && ready(bea));
    remote.fake.address = "desk@example.com";
    const signedIn = await signInGoogle(
      me.client,
      { kind: "connection.connect", groups: ["mail", "calendar"] },
      { remote: false },
      new AbortController().signal,
      remote.browser,
    );
    expect(signedIn.kind).toBe("connected");
    const desk = await until(me.client, (state) => state.connections?.accounts[0]);
    // A sign-in alone gives no bot anything.
    expect(desk).toMatchObject({ confirmed: true, bots: [] });
    expect(desk.offered).toEqual(["read", "draft", "calendar-read"]);
    const { gatewayId, target, hello } = me.client.state.connection;
    const stamp = { gatewayId, target, hello };
    const reviewed = () => me.client.state.connections!.reviewed;
    const allowed = () =>
      me.client.state.connections!.accounts[0]!.bots.flatMap((each) =>
        each.allowed.map((ability) => ({ botId: each.botId, ability })),
      );

    // Allow takes one ability at a time.
    for (const ability of ["calendar-read", "read", "draft"] as const)
      await me.apply({
        type: "setGoogleAccess",
        connectionId: desk.id,
        botId: ada,
        abilities: [ability],
        mode: "allow",
        reviewed: reviewed(),
        stamp,
      });
    await until(me.client, () => allowed().length === 3);
    expect(allowed().every((each) => each.botId === ada)).toBe(true);

    // A choice made on an older look is refused by the engine.
    const before = reviewed();
    await me.apply({
      type: "setGoogleAccess",
      connectionId: desk.id,
      botId: bea,
      abilities: ["read"],
      mode: "allow",
      reviewed: before,
      stamp,
    });
    await until(me.client, () => reviewed() > before);
    await expect(
      me.apply({
        type: "setGoogleAccess",
        connectionId: desk.id,
        botId: bea,
        abilities: ["calendar-read"],
        mode: "allow",
        reviewed: before,
        stamp,
      }),
    ).rejects.toThrow("The bot or account has changed.");

    // All of Ada's abilities off in one press: each change is held to the one before it.
    await me.apply({
      type: "setGoogleAccess",
      connectionId: desk.id,
      botId: ada,
      abilities: ["read", "draft", "calendar-read"],
      mode: "off",
      reviewed: reviewed(),
      stamp,
    });
    await until(me.client, () => allowed().every((each) => each.botId === bea) && allowed());
    expect(allowed()).toEqual([{ botId: bea, ability: "read" }]);

    // Disconnect names who loses access: anyone else, or no one, is asked again.
    await expect(
      me.apply({ type: "disconnectGoogle", connectionId: desk.id, losing: [ada], stamp }),
    ).rejects.toThrow(ACCESS_CHANGED);
    await expect(
      me.apply({ type: "disconnectGoogle", connectionId: desk.id, losing: [], stamp }),
    ).rejects.toThrow(ACCESS_CHANGED);
    await me.apply({ type: "disconnectGoogle", connectionId: desk.id, losing: [bea], stamp });
    const gone = await until(me.client, (state) =>
      state.connections?.accounts.find((each) => each.state === "disconnected"),
    );
    expect(gone).toMatchObject({ offered: [], bots: [] });
    expect(remote.fake.revocations).toBe(1);
    // Nothing is offered on a disconnected account.
    await expect(
      me.apply({
        type: "setGoogleAccess",
        connectionId: desk.id,
        botId: ada,
        abilities: ["read"],
        mode: "allow",
        reviewed: reviewed(),
        stamp,
      }),
    ).rejects.toBeInstanceOf(NotAvailable);
  });

  it("#3881 review: Remove takes every grant the bot holds in one command, also from an engine without it", async () => {
    const remote = await googleServer();
    onTestFinished(remote.close);
    const e = await engine([], { google: { ...remote.google, groups: ["mail", "calendar"] } });
    const me = await peer(e.address);
    const ada = await bot(me, "Ada");
    const bea = await bot(me, "Bea");
    await until(me.client, () => [ada, bea].every((id) => me.client.bot(id)?.status === "ready"));
    remote.fake.address = "desk@example.com";
    await signInGoogle(
      me.client,
      { kind: "connection.connect", groups: ["mail", "calendar"] },
      { remote: false },
      new AbortController().signal,
      remote.browser,
    );
    const desk = await until(me.client, (state) => state.connections?.accounts[0]);
    const { gatewayId, target, hello } = me.client.state.connection;
    const stamp = { gatewayId, target, hello };
    const reviewed = () => me.client.state.connections!.reviewed;
    const entry = (botId: string) =>
      me.client.state.connections!.accounts[0]!.bots.find((each) => each.botId === botId);
    const grant = async (botId: string, capability: string, mode: "allow" | "ask") =>
      me.client.command("grant.set", {
        connectionId: desk.id,
        botId,
        capability,
        mode,
        reviewed: reviewed(),
      });
    const give = async () => {
      await grant(ada, "read", "allow");
      await grant(ada, "draft", "ask");
      await grant(ada, "send", "ask");
      await until(me.client, () => entry(ada)?.allowed.length === 1);
    };
    await give();
    await grant(bea, "read", "allow");
    await until(me.client, () => entry(bea)?.allowed.length === 1);

    // The engine takes every grant of Ada's, its Asks and the send one the screen never shows.
    const remove = () =>
      me.apply({
        type: "removeGoogleAccess",
        connectionId: desk.id,
        botId: ada,
        reviewed: reviewed(),
        stamp,
      });
    await remove();
    await until(me.client, () => entry(ada) === undefined);
    // No entry: the engine's shell holds no grant of Ada's at all.
    expect(entry(bea)).toEqual({ botId: bea, allowed: ["read"], renew: [], stored: true });

    // An engine from before refuses the command it doesn't know: each capability goes as an Off.
    await give();
    const command = me.client.command.bind(me.client);
    me.client.command = (async (kind: string, payload: Record<string, unknown>) => {
      if (kind === "grant.remove") throw new EngineRefusal("unknown command");
      return command(kind, payload);
    }) as typeof me.client.command;
    await remove();
    await until(me.client, () => entry(ada) === undefined);
    expect(entry(bea)).toEqual({ botId: bea, allowed: ["read"], renew: [], stored: true });
  });
});
