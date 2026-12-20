// The owner's Google accounts as the client keeps them, and the owner's choices on them: Allow or
// Off for a bot's abilities, and a disconnect held to the bots the owner was told lose access. On
// an engine of the test's own with a stand-in Google; no account is real.
import { initialState, type ClawtrateState } from "@clawtrate/core";
import type { Shell, ShellConnection } from "@clawtrate/engine/wire";
import { describe, expect, it, onTestFinished } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { googleServer } from "../../engine/test/google-server.ts";
import { ACCESS_CHANGED, botsWithAccess } from "../src/commands/connections.ts";
import { connectionsOf } from "../src/fold/connections.ts";
import { NotAvailable } from "../src/index.ts";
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
    expect(connectionsOf(as(["read", "operate", "manage"]), shell)).toBeUndefined();
    expect(connectionsOf(as(["owner"]), shellWith())).toBeUndefined();
    const held = connectionsOf(as(["owner"]), shell)!;
    expect(held).toEqual({
      reviewed: 7,
      accounts: [
        {
          id: "desk",
          address: "desk@example.com",
          state: "connected",
          confirmed: true,
          offered: ["read", "calendar-read"],
          allowed: [{ botId: "a", ability: "calendar-read" }],
          renew: [{ botId: "b", ability: "calendar-read" }],
          // Every grant held, Ask and a scope not held included: what Remove takes.
          stored: [
            { botId: "a", ability: "calendar-read" },
            { botId: "b", ability: "read" },
            { botId: "b", ability: "calendar-read" },
            { botId: "a", ability: "draft" },
          ],
        },
        {
          id: "club",
          address: "club@example.com",
          state: "connected",
          confirmed: false,
          offered: ["read", "calendar-read"],
          allowed: [],
          renew: [],
          stored: [],
        },
      ],
    });
    // The same accounts at the same sequence keep their object.
    expect(connectionsOf({ ...as(["owner"]), connections: held }, shell)).toBe(held);
    // A disconnected account offers nothing.
    const gone = connectionsOf(as(["owner"]), shellWith([account({ state: "disconnected" })]))!;
    expect(gone.accounts[0]!.offered).toEqual([]);
  });

  it("#3881 review: an account from an engine that sends no confirmed is confirmed, as that engine means it", () => {
    const shell = shellWith([fromBefore(account({ id: "desk" }))]);
    expect(connectionsOf(as(["owner"]), shell)!.accounts[0]).toMatchObject({
      id: "desk",
      confirmed: true,
    });
  });

  it("names each bot with access once", () => {
    expect(botsWithAccess([{ botId: "b" }, { botId: "a" }, { botId: "b" }])).toEqual(["a", "b"]);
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
    expect(desk).toMatchObject({ confirmed: true, allowed: [] });
    expect(desk.offered).toEqual(["read", "draft", "calendar-read"]);
    const { gatewayId, target, hello } = me.client.state.connection;
    const stamp = { gatewayId, target, hello };
    const reviewed = () => me.client.state.connections!.reviewed;
    const allowed = () => me.client.state.connections!.accounts[0]!.allowed;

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
    expect(gone).toMatchObject({ offered: [], allowed: [] });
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
});
