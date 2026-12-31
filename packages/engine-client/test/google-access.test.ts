// The owner's Google accounts as the client keeps them, and the owner's choices on them: Allow or
// Off for a bot's abilities, or all of a bot's access removed. On an engine of the test's own with
// a stand-in Google; no account is real.
import { randomUUID } from "node:crypto";
import {
  initialState,
  MAX_BOTS,
  type Bot,
  type ClawtrateState,
  type HelloStamp,
} from "@clawtrate/core";
import type { Shell, ShellConnection } from "@clawtrate/engine/wire";
import { describe, expect, it, onTestFinished } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { googleServer } from "../../engine/test/google-server.ts";
import { welcomed, type Welcome } from "../src/fold/connection.ts";
import { connectionsOf } from "../src/fold/connections.ts";
import { NotAvailable, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, connected, engine, peer, until, type Peer } from "./engine.ts";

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
  it("#6762: an empty list carries the read policy, including an older shared engine", () => {
    const shell = { ...shellWith([]), you: { owner: true as const, you: true as const } };
    const state = as(["owner"]);
    const held = connectionsOf(state, shell, [])!;
    expect(held.readsAsk).toBe(true);
    expect(connectionsOf(state, { ...shell, connectionReadsAsk: true }, [])?.readsAsk).toBe(true);
    expect(
      connectionsOf({ ...state, connections: held }, { ...shell, connectionReadsAsk: false }, [])
        ?.readsAsk,
    ).toBeUndefined();
  });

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
          grantsKnown: true,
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
          grantsKnown: true,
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

  it("#8823: a bot's access is paused while the engine can't open its settings file, and stays as it was set", () => {
    const grants = ["a", "b"].map((botId) => ({
      botId,
      capability: "read" as const,
      mode: "allow" as const,
    }));
    const access = (more: Partial<ShellConnection>) =>
      connectionsOf(as(["owner"]), shellWith([account({ grants, ...more })]), listed("a", "b"))!
        .accounts[0]!.bots;
    const [a, b] = access({});
    expect(access({ heldBots: ["a"] })).toEqual([{ ...a, paused: true }, b]);
    expect(a).toEqual({ botId: "a", allowed: ["read"], renew: [], stored: true });
  });

  it("#3881 review: an account from an engine that sends no confirmed is never called confirmed, and its grants aren't known", () => {
    const shell = shellWith([fromBefore(account({ id: "desk" }))]);
    expect(connectionsOf(as(["owner"]), shell, [])!.accounts[0]).toMatchObject({
      id: "desk",
      confirmed: false,
      grantsKnown: false,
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
});

describe("#4249: what the engine offers for Google, in the state", () => {
  const welcome = (more: Partial<Welcome> = {}): Welcome =>
    ({
      t: "welcome",
      protocol: 1,
      engineId: "e1",
      startId: "s1",
      version: "1",
      scopes: ["owner", "operate", "manage"],
      ...more,
    }) as Welcome;
  const offered = (frame: Welcome, before = initialState.connection) =>
    welcomed(before, frame, 0).google;

  it("#4249: the owner's welcome gives the groups a sign-in may ask for and whether an account can be disconnected", () => {
    expect(
      offered(welcome({ google: { groups: ["mail", "calendar"], disconnect: true } })),
    ).toEqual({ groups: ["mail", "calendar"], disconnect: true });
    // With sign-in off, still said: removal can work with no group offered.
    expect(offered(welcome({ google: { groups: [], disconnect: true } }))).toEqual({
      groups: [],
      disconnect: true,
    });
    expect(offered(welcome({ google: { groups: ["calendar"], disconnect: false } }))).toEqual({
      groups: ["calendar"],
      disconnect: false,
    });
    // Only the groups this app knows, each once.
    const odd = { groups: ["drive", "calendar", "calendar"], disconnect: true };
    expect(offered(welcome({ google: odd as NonNullable<Welcome["google"]> }))).toEqual({
      groups: ["calendar"],
      disconnect: true,
    });
  });

  it("#4249: it is absent for anyone but the owner, from an engine before it, and after a welcome that says nothing of it", () => {
    const google = { groups: ["mail" as const], disconnect: true };
    expect(offered(welcome({ scopes: ["operate", "manage"], google }))).toBeUndefined();
    expect(offered(welcome())).toBeUndefined();
    const before = welcomed(initialState.connection, welcome({ google }), 0);
    expect(before.google).toEqual(google);
    expect(offered(welcome(), before)).toBeUndefined();
    expect("google" in welcomed(before, welcome(), 0)).toBe(false);
  });
});

describe("#4249: what an account needs, in the state", () => {
  const seen = (row: ShellConnection) =>
    connectionsOf(as(["owner"]), shellWith([row]), [])!.accounts[0]!;

  it("#4249: an account says its removal waits, only when the engine says so", () => {
    expect(seen(account({ state: "needs-reconnect", revokePending: true }))).toMatchObject({
      state: "needs-reconnect",
      revokePending: true,
    });
    expect("revokePending" in seen(account())).toBe(false);
  });

  it("#4249: an account says that a read on it asks each time, only when the engine says so", () => {
    expect(seen(account({ readsAsk: true }))).toMatchObject({ readsAsk: true });
    expect("readsAsk" in seen(account())).toBe(false);
  });

  it("#4249: an account that isn't connected offers nothing, and says what its kept sign-in had", () => {
    const scopes: ShellConnection["scopes"] = ["gmail.readonly", "calendar.events.readonly"];
    expect(seen(account({ state: "needs-reconnect", scopes }))).toMatchObject({
      offered: [],
      held: ["read", "calendar-read"],
    });
    // Connected, what it holds is what it offers; ended for good, it had nothing kept.
    const connected = seen(account({ scopes }));
    expect(connected.offered).toEqual(["read", "calendar-read"]);
    expect("held" in connected).toBe(false);
    expect("held" in seen(account({ state: "disconnected", scopes: [] }))).toBe(false);
  });

  it("#4249: each ability its sign-in doesn't hold says whether it was removed or not granted", () => {
    const row = account({
      scopes: ["gmail.readonly"],
      scopeLoss: [
        { scope: "gmail.compose", reason: "not-granted" },
        { scope: "calendar.events.readonly", reason: "removed" },
        // No ability of the app's: nothing to say.
        { scope: "calendar.events", reason: "not-granted" },
      ],
    });
    expect(seen(row).scopeLoss).toEqual([
      { ability: "draft", reason: "not-granted" },
      { ability: "calendar-read", reason: "removed" },
    ]);
    // A permission held again says nothing of an older loss.
    const back = account({
      scopes: ["gmail.readonly", "calendar.events.readonly"],
      scopeLoss: [{ scope: "calendar.events.readonly", reason: "removed" }],
    });
    expect("scopeLoss" in seen(back)).toBe(false);
    // An engine that sends none says nothing.
    expect("scopeLoss" in seen(account({ scopes: [] }))).toBe(false);
  });
});

describe("#4244: a bot's sending in the state", () => {
  const SENDS = ["gmail.readonly", "gmail.compose"] as ShellConnection["scopes"];
  const bots = listed("a", "b", "c", "d", "e");
  const seen = (row: ShellConnection) =>
    connectionsOf(as(["owner"]), shellWith([row]), bots)!.accounts[0]!;
  const ask = { capability: "send", mode: "ask" } as const;

  it("#4244: Ask, a stale Ask and Off read from the recorded grant, never as an allowed ability", () => {
    const held = seen(
      account({
        scopes: SENDS,
        grants: [
          { botId: "a", capability: "draft", mode: "ask" },
          { botId: "a", ...ask },
          { botId: "b", capability: "read", mode: "allow" },
          { botId: "b", ...ask, stale: true },
          { botId: "c", capability: "read", mode: "allow" },
          // No engine writes this. It gives nothing.
          { botId: "d", capability: "send", mode: "allow" },
          // What Ask leaves on drafts once sending is off: it allows nothing, so it is no access.
          { botId: "e", capability: "draft", mode: "ask" },
        ],
      }),
    );
    expect(held.offered).toEqual(["read", "draft"]);
    expect(held.bots).toEqual([
      { botId: "a", allowed: [], renew: [], send: "ask", stored: true },
      { botId: "b", allowed: ["read"], renew: [], send: "stale", stored: true },
      { botId: "c", allowed: ["read"], renew: [], stored: true },
      { botId: "d", allowed: [], renew: [], stored: true },
      { botId: "e", allowed: [], renew: [], stored: false },
    ]);
  });

  it("#4244: an account that isn't connected, confirmed and permitted to send shows every bot's sending off", () => {
    const row = account({
      scopes: SENDS,
      grants: [
        { botId: "a", ...ask },
        { botId: "b", ...ask, stale: true },
      ],
    });
    const off = [
      unconfirmed(row),
      fromBefore(row),
      { ...row, state: "needs-reconnect" as const },
      { ...row, state: "disconnected" as const },
      { ...row, scopes: ["gmail.readonly"] as ShellConnection["scopes"] },
    ];
    for (const each of off)
      expect(seen(each).bots.map(({ send }) => send)).toEqual([undefined, undefined]);
    expect(seen(row).bots.map(({ send }) => send)).toEqual(["ask", "stale"]);
  });
});

describe("the owner's choices on an account", () => {
  it("allows one ability, and turns several off in a row", async () => {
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
  });

  it("#3881 review: a new connection starts with no accounts, and sends nothing for one before its first shell", async () => {
    const remote = await googleServer();
    onTestFinished(remote.close);
    const e = await engine([], { google: { ...remote.google, groups: ["mail", "calendar"] } });
    const me = await peer(e.address);
    const ada = await bot(me, "Ada");
    await until(me.client, () => me.client.bot(ada)?.status === "ready");
    remote.fake.address = "desk@example.com";
    await signInGoogle(
      me.client,
      { kind: "connection.connect", groups: ["mail", "calendar"] },
      { remote: false },
      new AbortController().signal,
      remote.browser,
    );
    const desk = await until(me.client, (state) => state.connections?.accounts[0]);
    const reviewed = me.client.state.connections!.reviewed;
    // The connection drops, and the next one's first shell is held.
    me.hold.when = (frame) => frame.t === "shell";
    me.sockets.at(-1)!.socket.terminate();
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    await until(me.client, (state) => state.connection.status === "connected");
    expect(me.client.state.connections).toBeUndefined();
    const { gatewayId, target, hello } = me.client.state.connection;
    const sent = () =>
      me.sockets.flatMap((each) => each.sent).filter((frame) => frame.t === "command");
    const at = sent().length;
    await expect(
      me.apply({
        type: "setGoogleAccess",
        connectionId: desk.id,
        botId: ada,
        abilities: ["read"],
        mode: "off",
        reviewed,
        stamp: { gatewayId, target, hello },
      }),
    ).rejects.toBeInstanceOf(NotAvailable);
    expect(sent().slice(at)).toEqual([]);
    // This connection's first shell says the account again.
    me.hold.when = null;
    for (const held of me.hold.frames.splice(0)) held.deliver();
    await until(me.client, (state) => state.connections?.accounts[0]?.id === desk.id);
  });

  it("#4249: through the app's own client, Connect again names the kept row and an empty consent keeps nothing", async () => {
    const remote = await googleServer();
    onTestFinished(remote.close);
    const e = await engine([], { google: { ...remote.google, groups: ["mail", "calendar"] } });
    const me = await peer(e.address);
    await connected(me.client);
    const sign = () =>
      signInGoogle(
        me.client,
        { kind: "connection.connect", groups: ["mail", "calendar"] },
        { remote: false },
        new AbortController().signal,
        remote.browser,
      );
    remote.fake.address = "desk@example.com";
    const first = await sign();
    if (first.kind !== "connected") throw new Error(first.kind);
    const desk = await until(me.client, (state) => state.connections?.accounts[0]);
    expect(await sign()).toEqual({ kind: "already-connected", connectionId: first.connectionId });
    expect(desk.id).toBe(first.connectionId);

    remote.fake.subject = randomUUID();
    remote.fake.address = "other@example.com";
    remote.fake.granted = [];
    expect(await sign()).toEqual({ kind: "nothing-granted" });
    remote.fake.granted = undefined;
    const second = await sign();
    expect(second.kind).toBe("connected");
    await until(me.client, (state) => state.connections?.accounts.length === 2);
  });

  it("#4249: through the app's own client, a finishing answer lost with its connection is unknown, and the account shows once reconnected", async () => {
    const remote = await googleServer();
    onTestFinished(remote.close);
    const e = await engine([], { google: { ...remote.google, groups: ["mail", "calendar"] } });
    const me = await peer(e.address);
    await connected(me.client);
    remote.fake.address = "desk@example.com";
    // The engine answers the finish, and the connection drops before the app reads the answer.
    me.hold.when = (frame) =>
      frame.t === "answer" &&
      frame.ok === true &&
      typeof (frame.value as { connectionId?: unknown } | null)?.connectionId === "string";
    me.hold.onHeld = () => me.sockets.at(-1)!.socket.terminate();
    const result = await signInGoogle(
      me.client,
      { kind: "connection.connect", groups: ["mail", "calendar"] },
      { remote: false },
      new AbortController().signal,
      remote.browser,
    );
    expect(result).toEqual({ kind: "unknown" });
    expect(me.hold.frames).toHaveLength(1);
    me.hold.when = null;
    delete me.hold.onHeld;
    me.hold.frames.splice(0);
    await until(me.client, (state) => state.connection.status === "reconnecting");
    me.clock.advance(RETRY_FIRST_MS);
    // Reading the account again, on the next connection, says it was kept.
    const desk = await until(me.client, (state) => state.connections?.accounts[0]);
    expect(desk).toMatchObject({ confirmed: true, bots: [] });
  });
});

describe("#3881 review: a grant write goes on one connection, once", () => {
  /**
   * The owner's viewer with one account signed in and one bot, and a reconnect after which the
   * engine says what one from before receipts of grants says: no `confirmed`, or no accounts at
   * all. `withhold` keeps frames the viewer sends from the engine.
   */
  async function desk({
    withhold,
  }: { withhold?: (frame: Record<string, unknown>) => boolean } = {}) {
    const remote = await googleServer();
    onTestFinished(remote.close);
    const host = await engine([], { google: { ...remote.google, groups: ["mail"] } });
    let older = false;
    let omitAccounts = false;
    const viewer = await peer(host.address, {
      ...(withhold && { withhold }),
      reshape: (frame) => {
        if (older && frame.t === "welcome") frame.version = "0.2.151";
        if (older && frame.t === "shell") {
          if (omitAccounts) delete frame.connections;
          for (const row of (frame.connections ?? []) as Record<string, unknown>[])
            delete row.confirmed;
        }
      },
    });
    const botId = await bot(viewer, "Ledger");
    await until(viewer.client, () => viewer.client.bot(botId)?.status === "ready");
    await signInGoogle(
      viewer.client,
      { kind: "connection.connect", groups: ["mail"] },
      { remote: false },
      new AbortController().signal,
      remote.browser,
    );
    const account = await until(viewer.client, (state) => state.connections?.accounts[0]);
    const stamp = () => {
      const { gatewayId, target, hello } = viewer.client.state.connection;
      return { gatewayId, target, hello };
    };
    const payload = () => ({
      botId,
      connectionId: account.id,
      reviewed: viewer.client.state.connections!.reviewed,
      stamp: stamp(),
    });
    async function reconnect({ holdShell = true, omit = false } = {}) {
      older = true;
      omitAccounts = omit;
      if (holdShell) viewer.hold.when = (frame) => frame.t === "shell";
      viewer.sockets.at(-1)!.socket.terminate();
      await until(viewer.client, (state) => state.connection.status === "reconnecting");
      const accountsWhileDialing = viewer.client.state.connections?.accounts.length ?? 0;
      viewer.clock.advance(RETRY_FIRST_MS);
      await until(viewer.client, (state) => state.connection.status === "connected");
      return { accountsWhileDialing };
    }
    return { viewer, payload, reconnect, stamp };
  }

  for (const kind of ["grant.set"] as const)
    it(`a ${kind} in flight when the socket is cut is never sent again on the next one`, async () => {
      const first = Promise.withResolvers<Record<string, unknown>>();
      let seen = false;
      const { viewer, payload, reconnect } = await desk({
        withhold: (frame) => {
          if (frame.kind !== kind || seen) return false;
          seen = true;
          first.resolve(frame);
          return true;
        },
      });
      const press = payload();
      const pending = viewer.apply({
        type: "setGoogleAccess",
        ...press,
        mode: "allow",
        abilities: ["read"],
      });
      void pending.catch(() => {});
      await first.promise;
      await reconnect();
      expect(viewer.client.state.connections).toBeUndefined();
      await expect(pending).rejects.toThrow();
      expect(viewer.sockets[1]!.sent.filter((frame) => frame.kind === kind)).toEqual([]);
    });

  it("an Off goes only where grants are known, on an older engine's shell none", async () => {
    const { viewer, payload, reconnect } = await desk();
    await reconnect({ holdShell: false });
    await until(viewer.client, (state) => state.connections?.accounts[0]);
    expect(viewer.client.state.connections!.accounts[0]!.grantsKnown).toBe(false);
    await expect(
      viewer.apply({ type: "setGoogleAccess", ...payload(), mode: "off", abilities: ["read"] }),
    ).rejects.toBeInstanceOf(NotAvailable);
    expect(viewer.sockets[1]!.sent.filter((frame) => frame.kind === "grant.set")).toEqual([]);
  });

  it("a dropped connection lets its accounts go while it redials", async () => {
    const { reconnect } = await desk();
    expect((await reconnect()).accountsWhileDialing).toBe(0);
  });

  it("a two-ability Off cut in the middle stops there: the second never goes", async () => {
    const first = Promise.withResolvers<void>();
    let seen = false;
    const { viewer, payload, reconnect } = await desk({
      withhold: (frame) => {
        if (frame.kind !== "grant.set" || seen) return false;
        seen = true;
        first.resolve();
        return true;
      },
    });
    const pending = viewer.apply({
      type: "setGoogleAccess",
      ...payload(),
      mode: "off",
      abilities: ["read", "draft"],
    });
    void pending.catch(() => {});
    await first.promise;
    await reconnect({ holdShell: false });
    await expect(pending).rejects.toThrow();
    const sent = viewer.sockets.flatMap((each) => each.sent) as {
      kind: string;
      payload: { capability?: string };
    }[];
    expect(
      sent.filter(({ kind }) => kind === "grant.set").map(({ payload }) => payload.capability),
    ).toEqual(["read"]);
  });

  for (const replacement of [
    "to the same engine",
    "to another engine at the same address",
  ] as const)
    it(`a deliberate reattach ${replacement} keeps no account from the last connection while its welcome is held`, async () => {
      const { viewer, payload, stamp } = await desk();
      const original = payload();
      const address = viewer.sockets[0]!.requested;
      if (replacement === "to another engine at the same address") viewer.routeTo(await engine([]));
      viewer.hold.when = (frame) => frame.t === "welcome" || frame.t === "shell";
      await viewer.client.connect({ url: address });
      await expect.poll(() => viewer.hold.frames.length).toBeGreaterThan(0);
      expect(viewer.client.state.connection.status).toBe("connecting");
      expect(viewer.client.state.connections).toBeUndefined();
      await expect(
        viewer.apply({
          type: "setGoogleAccess",
          ...original,
          stamp: stamp(),
          mode: "off",
          abilities: ["read"],
        }),
      ).rejects.toThrow();
      expect(
        viewer.sockets
          .slice(1)
          .flatMap((each) => each.sent)
          .filter((frame) => String(frame.kind).startsWith("grant.")),
      ).toEqual([]);
    });

  it("#4187: a deliberate reattach drops the links to Slack and Discord with the accounts", async () => {
    const { viewer } = await desk();
    viewer.client.store.update((state) => ({
      ...state,
      serviceLinks: {
        reviewed: 1,
        offered: ["slack"],
        reachable: true,
        links: [],
        cannotLink: [],
        linking: null,
      },
    }));
    expect(viewer.client.state.serviceLinks).toBeDefined();
    viewer.hold.when = (frame) => frame.t === "welcome" || frame.t === "shell";
    await viewer.client.connect({ url: viewer.sockets[0]!.requested });
    await expect.poll(() => viewer.hold.frames.length).toBeGreaterThan(0);
    expect(viewer.client.state.connection.status).toBe("connecting");
    expect(viewer.client.state.serviceLinks).toBeUndefined();
    expect(viewer.client.state.connections).toBeUndefined();
  });

  it("a shell still on its way from the last connection brings no account back while the next one's welcome is held", async () => {
    const { viewer, payload } = await desk();
    const { stamp: _stamp, ...grant } = payload();
    viewer.hold.when = (frame) => frame.t === "shell";
    const changed = viewer.client.command("grant.set", {
      ...grant,
      capability: "read",
      mode: "allow",
    });
    void changed.catch(() => {});
    await expect.poll(() => viewer.hold.frames.length).toBeGreaterThan(0);
    const late = viewer.hold.frames.splice(0);
    viewer.hold.when = (frame) => frame.t === "welcome" || frame.t === "shell";
    await viewer.client.connect({ url: viewer.sockets[0]!.requested });
    await expect.poll(() => viewer.hold.frames.length).toBeGreaterThan(0);
    expect(viewer.client.state.connection.status).toBe("connecting");
    for (const frame of late) frame.deliver();
    expect(viewer.client.state.connections).toBeUndefined();
  });

  for (const replacement of ["without a connections field", "on a different engine"] as const)
    it(`a write pressed before the next connection's first shell, ${replacement}, sends nothing`, async () => {
      const { viewer, payload, reconnect, stamp } = await desk();
      const original = payload();
      if (replacement === "on a different engine") viewer.routeTo(await engine([]));
      await reconnect({ omit: replacement === "without a connections field" });
      const attempt = async (reason: string | typeof NotAvailable = NotAvailable) => {
        const common = { ...original, stamp: stamp() };
        const refused = (promise: Promise<unknown>) =>
          typeof reason === "string"
            ? expect(promise).rejects.toThrow(reason)
            : expect(promise).rejects.toBeInstanceOf(reason);
        await refused(
          viewer.apply({ type: "setGoogleAccess", ...common, mode: "allow", abilities: ["read"] }),
        );
        await refused(
          viewer.apply({ type: "setGoogleAccess", ...common, mode: "off", abilities: ["read"] }),
        );
      };
      await attempt();
      await expect.poll(() => viewer.hold.frames.length).toBeGreaterThan(0);
      viewer.hold.when = null;
      for (const frame of viewer.hold.frames.splice(0)) frame.deliver();
      await attempt(
        replacement === "on a different engine"
          ? "That account isn't shown here anymore."
          : NotAvailable,
      );
      expect(
        viewer.sockets[1]!.sent.filter((frame) => String(frame.kind).startsWith("grant.")),
      ).toEqual([]);
    });
});

describe("the owner's Ask for sending, and Remove", () => {
  /** What the app sent to change a grant, in order, on every connection. */
  const grantsSent = (viewer: Peer) =>
    viewer.sockets
      .flatMap((each) => each.sent)
      .filter((frame) => String(frame.kind).startsWith("grant."))
      .map((frame) => frame.payload as Record<string, unknown>);

  /**
   * The owner's viewer with two bots, Ledger and Harbour, and one account signed in with `groups`,
   * on an engine that offers mail and Calendar. `reshape` changes what the engine says.
   */
  async function desk(
    options: Parameters<typeof peer>[1] = {},
    groups: ("mail" | "calendar")[] = ["mail", "calendar"],
  ) {
    const remote = await googleServer();
    onTestFinished(remote.close);
    const google = { ...remote.google, groups: ["mail", "calendar"] as ("mail" | "calendar")[] };
    const host = await engine([], { google });
    const viewer = await peer(host.address, options);
    const ledger = await bot(viewer, "Ledger");
    const harbour = await bot(viewer, "Harbour");
    const { client } = viewer;
    await until(client, () => [ledger, harbour].every((id) => client.bot(id)?.status === "ready"));
    const signIn = async (address: string) => {
      remote.fake.address = address;
      remote.fake.subject = randomUUID();
      const result = await signInGoogle(
        client,
        { kind: "connection.connect", groups },
        { remote: false },
        new AbortController().signal,
        remote.browser,
      );
      if (result.kind !== "connected") throw new Error(result.kind);
      await until(client, (state) =>
        state.connections?.accounts.some((each) => each.id === result.connectionId),
      );
      return result.connectionId;
    };
    const connectionId = await signIn("desk@example.com");
    const stamp = () => {
      const { gatewayId, target, hello } = client.state.connection;
      return { gatewayId, target, hello };
    };
    const reviewed = () => client.state.connections!.reviewed;
    const accessOf = (botId: string, id = connectionId) =>
      client.state.connections?.accounts
        .find((each) => each.id === id)
        ?.bots.find((each) => each.botId === botId);
    const send = (
      mode: "off" | "ask",
      more: { connectionId?: string; botId?: string; reviewed?: number } = {},
    ) =>
      viewer.apply({
        type: "setGoogleSend",
        connectionId,
        botId: ledger,
        mode,
        reviewed: reviewed(),
        stamp: stamp(),
        ...more,
      });
    const access = (
      mode: "off" | "allow",
      ability: "read" | "draft" | "calendar-read",
      botId = ledger,
    ) =>
      viewer.apply({
        type: "setGoogleAccess",
        connectionId,
        botId,
        abilities: [ability],
        mode,
        reviewed: reviewed(),
        stamp: stamp(),
      });
    const remove = (
      more: { connectionId?: string; botId?: string; reviewed?: number; stamp?: HelloStamp } = {},
    ) =>
      viewer.apply({
        type: "removeGoogleAccess",
        connectionId,
        botId: ledger,
        reviewed: reviewed(),
        stamp: stamp(),
        ...more,
      });
    return {
      host,
      google,
      viewer,
      ledger,
      harbour,
      connectionId,
      signIn,
      stamp,
      reviewed,
      accessOf,
      send,
      access,
      remove,
    };
  }
  type Desk = Awaited<ReturnType<typeof desk>>;
  const shows = (d: Desk, send: "ask" | "stale" | undefined, botId = d.ledger) =>
    until(d.viewer.client, () => d.accessOf(botId)?.send === send);

  it("#4244: Ask and Off reach one bot on one account, and never turn on a draft or change another ability", async () => {
    const d = await desk();
    const club = await d.signIn("club@example.com");
    await d.access("allow", "calendar-read");
    await d.access("allow", "read");
    await until(d.viewer.client, () => d.accessOf(d.ledger)?.allowed.length === 2);
    const before = grantsSent(d.viewer).length;
    await d.send("ask");
    await shows(d, "ask");
    expect(grantsSent(d.viewer).slice(before)).toEqual([
      {
        connectionId: d.connectionId,
        botId: d.ledger,
        capability: "send",
        mode: "ask",
        reviewed: expect.any(Number),
      },
    ]);
    // The draft row the engine keeps with it is Ask, which allows nothing.
    expect(d.accessOf(d.ledger)?.allowed).toEqual(["read", "calendar-read"]);
    expect(d.accessOf(d.harbour)).toBeUndefined();
    expect(d.accessOf(d.ledger, club)).toBeUndefined();

    await d.send("off");
    await shows(d, undefined);
    expect(d.accessOf(d.ledger)?.allowed).toEqual(["read", "calendar-read"]);
    // And back: Ask again, then Draft's own Allow and Off, which takes sending with it.
    await d.send("ask");
    await shows(d, "ask");
    await d.access("allow", "draft");
    await until(d.viewer.client, () => d.accessOf(d.ledger)?.allowed.includes("draft"));
    expect(d.accessOf(d.ledger)?.send).toBe("ask");
    await d.access("off", "draft");
    await shows(d, undefined);
    expect(d.accessOf(d.ledger)?.allowed).toEqual(["read", "calendar-read"]);
  });

  it("#4244: Allow, an unknown mode and a mixed update are refused by the app before anything is sent", async () => {
    const d = await desk();
    const before = grantsSent(d.viewer).length;
    for (const mode of ["allow", "on", "", null, undefined])
      await expect(d.send(mode as "ask"), String(mode)).rejects.toBeInstanceOf(NotAvailable);
    for (const [mode, abilities] of [
      ["allow", ["send"]],
      ["ask", ["send"]],
      ["off", ["send"]],
      ["off", ["read", "send"]],
      ["ask", ["draft"]],
    ] as const)
      await expect(
        d.viewer.apply({
          type: "setGoogleAccess",
          connectionId: d.connectionId,
          botId: d.ledger,
          abilities: [...abilities] as unknown as ["read"],
          mode: mode as "off",
          reviewed: d.reviewed(),
          stamp: d.stamp(),
        }),
      ).rejects.toBeInstanceOf(NotAvailable);
    expect(grantsSent(d.viewer)).toHaveLength(before);
    // The engine refuses it on its own too, from any client.
    await expect(
      d.viewer.client.command("grant.set", {
        connectionId: d.connectionId,
        botId: d.ledger,
        capability: "send",
        mode: "allow",
        reviewed: d.reviewed(),
      }),
    ).rejects.toThrow("Invalid grant.");
    expect(d.accessOf(d.ledger)).toBeUndefined();
  });

  it("#4244: Ask on an account whose sign-in may not send is refused before anything is sent", async () => {
    const d = await desk({}, ["calendar"]);
    await expect(d.send("ask")).rejects.toBeInstanceOf(NotAvailable);
    expect(grantsSent(d.viewer)).toEqual([]);
    // Taking away what isn't there still goes.
    await d.send("off");
    expect(grantsSent(d.viewer).map(({ mode }) => mode)).toEqual(["off"]);
  });

  for (const [what, mail, reshape] of [
    [
      "an engine from before it said what it offers",
      false,
      (frame: Record<string, unknown>) => {
        if (frame.t === "welcome") delete frame.google;
      },
    ],
    [
      "an engine that doesn't offer mail",
      false,
      (frame: Record<string, unknown>) => {
        if (frame.t === "welcome") frame.google = { groups: ["calendar"], disconnect: true };
      },
    ],
    [
      "an account the engine never confirmed",
      true,
      (frame: Record<string, unknown>) => {
        if (frame.t !== "shell") return;
        for (const row of (frame.connections ?? []) as Record<string, unknown>[])
          row.confirmed = false;
      },
    ],
  ] as const)
    it(`#4244: ${what} takes no Ask, even with a saved permission, and still takes Off`, async () => {
      let changed = false;
      const d = await desk({
        reshape: (frame) => {
          if (changed) reshape(frame);
        },
      });
      const reconnect = async () => {
        d.viewer.sockets.at(-1)!.socket.terminate();
        await until(d.viewer.client, (state) => state.connection.status === "reconnecting");
        d.viewer.clock.advance(RETRY_FIRST_MS);
        await until(d.viewer.client, (state) => state.connection.status === "connected");
        await until(d.viewer.client, (state) => state.connections?.accounts[0]);
      };
      expect(d.viewer.client.state.connection.google?.groups).toContain("mail");
      await d.send("ask");
      await shows(d, "ask");
      changed = true;
      await reconnect();
      expect(d.viewer.client.state.connection.google?.groups.includes("mail") === true).toBe(mail);
      const before = grantsSent(d.viewer).length;
      await expect(d.send("ask")).rejects.toBeInstanceOf(NotAvailable);
      expect(grantsSent(d.viewer)).toHaveLength(before);
      await d.send("off");
      await shows(d, undefined);
      // Offered again on a later connection, Ask is taken again.
      changed = false;
      await reconnect();
      await d.send("ask");
      await shows(d, "ask");
    });

  it("#4244: a build without the mail group refuses Ask itself, and Off still takes a saved one away", async () => {
    const d = await desk();
    await d.send("ask");
    await shows(d, "ask");
    await d.host.close();
    const host = await engine([], {
      home: d.host.home,
      google: { ...d.google, groups: ["calendar"] },
    });
    const viewer = await peer(host.address);
    await until(viewer.client, (state) => state.connections?.accounts[0]);
    expect(viewer.client.state.connection.google?.groups).toEqual(["calendar"]);
    const command = (mode: string) =>
      viewer.client.command("grant.set", {
        connectionId: d.connectionId,
        botId: d.ledger,
        capability: "send",
        mode,
        reviewed: viewer.client.state.connections!.reviewed,
      });
    await expect(command("ask")).rejects.toMatchObject({ kind: "group-unavailable" });
    const { gatewayId, target, hello } = viewer.client.state.connection;
    const choice = {
      type: "setGoogleSend",
      connectionId: d.connectionId,
      botId: d.ledger,
      stamp: { gatewayId, target, hello },
    } as const;
    const reviewed = () => viewer.client.state.connections!.reviewed;
    await expect(
      viewer.apply({ ...choice, mode: "ask", reviewed: reviewed() }),
    ).rejects.toBeInstanceOf(NotAvailable);
    await viewer.apply({ ...choice, mode: "off", reviewed: reviewed() });
    await until(
      viewer.client,
      (state) => !state.connections!.accounts[0]!.bots.some((each) => each.send !== undefined),
    );
  });

  it("#4244: a choice made on an older look is refused, and the recorded Ask stays", async () => {
    const d = await desk();
    await d.send("ask");
    await shows(d, "ask");
    const old = d.reviewed();
    // A later change on the same account makes that look an old one.
    await d.access("allow", "read", d.harbour);
    await until(d.viewer.client, () => d.accessOf(d.harbour)?.allowed.includes("read"));
    await expect(d.send("off", { reviewed: old })).rejects.toThrow(
      "The bot or account has changed.",
    );
    expect(d.accessOf(d.ledger)?.send).toBe("ask");
  });

  it("#4244: a paired device, and a choice drawn on another connection, change nothing", async () => {
    const d = await desk();
    const { code } = (await d.viewer.client.call("device.code.create", {})) as { code: string };
    const phone = await peer(d.host.address, { pair: { code, name: "Phone" } });
    await until(phone.client, (state) => state.connection.status === "connected");
    const { gatewayId, target, hello } = phone.client.state.connection;
    const choice = {
      type: "setGoogleSend",
      connectionId: d.connectionId,
      botId: d.ledger,
      mode: "ask",
      reviewed: d.reviewed(),
    } as const;
    await expect(
      phone.apply({ ...choice, stamp: { gatewayId, target, hello } }),
    ).rejects.toBeInstanceOf(NotAvailable);
    await expect(
      phone.client.command("grant.set", {
        connectionId: d.connectionId,
        botId: d.ledger,
        capability: "send",
        mode: "ask",
        reviewed: d.reviewed(),
      }),
    ).rejects.toThrow("not allowed");
    const before = grantsSent(d.viewer).length;
    const stamp = { ...d.stamp(), hello: d.stamp().hello - 1 };
    await expect(d.viewer.apply({ ...choice, stamp })).rejects.toThrow();
    await expect(d.send("ask", { botId: "no-such-bot" })).rejects.toBeInstanceOf(NotAvailable);
    await expect(d.send("ask", { connectionId: "gone" })).rejects.toThrow(
      "That account isn't shown here anymore.",
    );
    expect(grantsSent(d.viewer)).toHaveLength(before);
    expect(d.accessOf(d.ledger)).toBeUndefined();
  });

  for (const mode of ["ask", "off"] as const)
    it(`#4244: ${mode === "ask" ? "an Ask" : "an Off"} whose answer is lost is never sent again, and the next connection shows what was recorded`, async () => {
      const d = await desk();
      const start = mode === "ask" ? "off" : "ask";
      if (start === "ask") {
        await d.send("ask");
        await shows(d, "ask");
      }
      const before = grantsSent(d.viewer).length;
      // The engine takes it, and the connection drops before the app reads the answer.
      d.viewer.hold.when = (frame) => frame.t === "result";
      d.viewer.hold.onHeld = () => d.viewer.sockets.at(-1)!.socket.terminate();
      await expect(d.send(mode)).rejects.toMatchObject({ name: "OutcomeUnknownError" });
      d.viewer.hold.when = null;
      delete d.viewer.hold.onHeld;
      await until(d.viewer.client, (state) => state.connection.status === "reconnecting");
      d.viewer.clock.advance(RETRY_FIRST_MS);
      await until(d.viewer.client, (state) => state.connection.status === "connected");
      await until(d.viewer.client, (state) => state.connections?.accounts[0]);
      await shows(d, mode === "ask" ? "ask" : undefined);
      expect(grantsSent(d.viewer).slice(before)).toHaveLength(1);
      // The other way goes on the new connection, once.
      await d.send(start);
      await shows(d, start === "ask" ? "ask" : undefined);
      expect(grantsSent(d.viewer).slice(before)).toHaveLength(2);
    });

  it("#4244: the emails a bot asked to send are read with their recorded outcomes, apart from its other attempts", async () => {
    const outcomes = ["ok", "failed", "denied", "asked", "blocked", "pending"];
    const tried = { connectionId: "", botId: "", botSequence: 0 };
    const d = await desk({
      reshape: (frame) => {
        const value = frame.value as { entries?: Record<string, unknown>[] } | undefined;
        if (frame.t !== "answer" || !value?.entries) return;
        const entry = {
          ...tried,
          at: 50,
          agent: "codex",
          count: 0,
          itemIds: [],
        };
        value.entries = [
          ...outcomes.map((outcome, at) => ({
            ...entry,
            id: 20 - at,
            capability: "send",
            outcome,
          })),
          // Another bot has this one's id now: it is never named.
          { ...entry, id: 9, capability: "send", outcome: "ok", botSequence: -1 },
          { ...entry, id: 8, capability: "read", outcome: "ok" },
          { ...entry, id: 7, capability: "bot.remove", outcome: "ok" },
          { ...entry, id: 6, capability: "send", outcome: "ok", at: 10 },
        ];
      },
    });
    const { botSequence } = d.viewer.client.bot(d.ledger)!;
    Object.assign(tried, { connectionId: d.connectionId, botId: d.ledger, botSequence });
    const before = grantsSent(d.viewer).length;
    const asked = { connectionId: d.connectionId, since: 20, stamp: d.stamp() };
    const sends = await d.viewer.apply({ type: "readGoogleSendActivity", ...asked });
    expect(sends.map(({ id, outcome }) => [id, outcome])).toEqual([
      ...outcomes.map((outcome, at) => [20 - at, outcome]),
      [9, "ok"],
    ]);
    expect(sends.every((each) => each.ability === "send")).toBe(true);
    expect(sends.map((each) => each.botName)).toEqual([...outcomes.map(() => "Ledger"), null]);
    // The other read never carries one, so a screen drawn before it shows what it did.
    const others = await d.viewer.apply({ type: "readGoogleActivity", ...asked });
    expect(others.map(({ id, ability }) => [id, ability])).toEqual([[8, "read"]]);
    expect(grantsSent(d.viewer)).toHaveLength(before);
  });

  it("#4177: an email that may have gone and whose press a Send was are read with it, a device by the name it has now", async () => {
    const tried = { connectionId: "", botId: "", botSequence: 0 };
    const more: Record<string, unknown>[] = [
      { outcome: "failed", unconfirmed: true },
      { outcome: "blocked", pressedBy: "device-1" },
      { outcome: "blocked", pressedBy: "device-gone" },
      { outcome: "blocked", pressedBy: "owner" },
      { outcome: "blocked" },
    ];
    let entries = more;
    const d = await desk({
      reshape: (frame) => {
        if (frame.t !== "answer") return;
        if (Array.isArray(frame.value)) frame.value = [{ id: "device-1", name: "Kitchen iPad" }];
        const value = frame.value as { entries?: Record<string, unknown>[] };
        if (!value.entries) return;
        const entry = { ...tried, at: 50, agent: "codex", capability: "send" };
        value.entries = entries.map((each, at) => ({
          ...{ ...entry, id: 20 - at, count: 0, itemIds: [] },
          ...each,
        }));
      },
    });
    const { botSequence } = d.viewer.client.bot(d.ledger)!;
    Object.assign(tried, { connectionId: d.connectionId, botId: d.ledger, botSequence });
    const read = async () => {
      const ask = { connectionId: d.connectionId, since: 20, stamp: d.stamp() };
      const sends = await d.viewer.apply({ type: "readGoogleSendActivity", ...ask });
      return sends.map(
        ({ id: _id, at: _at, botId: _bot, botName: _name, ability: _, ...said }) => said,
      );
    };
    expect(await read()).toEqual([
      { outcome: "failed", unconfirmed: true },
      { outcome: "blocked", pressedBy: { device: "Kitchen iPad" } },
      { outcome: "blocked", pressedBy: { device: null } },
      { outcome: "blocked", pressedBy: "owner" },
      { outcome: "blocked" },
    ]);
    // An engine from before says neither: its entries read as they did, and no device is asked for.
    const devices = () =>
      d.viewer.sockets.flatMap((each) => each.sent).filter(({ kind }) => kind === "devices.list");
    expect(devices()).toHaveLength(1);
    entries = [{ outcome: "failed" }, { outcome: "blocked" }];
    expect(await read()).toEqual(entries);
    expect(devices()).toHaveLength(1);
  });

  it("#4249: tries on an account that isn't connected are read on their own, by the same rules", async () => {
    const tried = { botId: "", botSequence: 0 };
    const asked: unknown[] = [];
    const d = await desk({
      reshape: (frame) => {
        const value = frame.value as { entries?: Record<string, unknown>[] } | undefined;
        if (frame.t !== "answer" || !value?.entries) return;
        asked.push(value.entries.length);
        const entry = { ...tried, at: 50, agent: "codex", outcome: "blocked" };
        value.entries = [
          { ...entry, id: 4, capability: "calendar-read" },
          { ...entry, id: 3, capability: "send" },
          { ...entry, id: 2, capability: "read", botSequence: -1 },
          { ...entry, id: 1, capability: "read", at: 10 },
        ];
      },
    });
    const { botSequence } = d.viewer.client.bot(d.ledger)!;
    Object.assign(tried, { botId: d.ledger, botSequence });
    const ask = { connectionId: null, since: 20, stamp: d.stamp() };
    const used = await d.viewer.apply({ type: "readGoogleActivity", ...ask });
    expect(used.map(({ id, ability, botName }) => [id, ability, botName])).toEqual([
      [4, "calendar-read", "Ledger"],
      [2, "read", null],
    ]);
    const sent = await d.viewer.apply({ type: "readGoogleSendActivity", ...ask });
    expect(sent.map(({ id, outcome }) => [id, outcome])).toEqual([[3, "blocked"]]);
    // The engine took each read as it was sent: it names no account.
    expect(asked).toEqual([0, 0]);
    const reads = d.viewer.sockets
      .flatMap((each) => each.sent)
      .filter((frame) => frame.kind === "connection.log");
    expect(reads.map((frame) => frame.payload)).toEqual([{}, {}]);
  });

  it("#4249: an engine from before is never asked for tries on an account that isn't connected", async () => {
    const d = await desk({
      reshape: (frame) => {
        if (frame.t === "welcome") delete frame.unknownAccounts;
      },
    });
    expect(d.viewer.client.state.connection.unknownAccounts).toBe(false);
    const ask = { connectionId: null, since: 20, stamp: d.stamp() };
    for (const type of ["readGoogleActivity", "readGoogleSendActivity"] as const)
      await expect(d.viewer.apply({ type, ...ask })).rejects.toThrow("available yet");
    const sent = d.viewer.sockets.flatMap((each) => each.sent);
    expect(sent.filter((frame) => frame.kind === "connection.log")).toEqual([]);
  });

  /** Each `grant.remove` the app sent, on every connection. */
  const removesSent = (viewer: Peer) =>
    viewer.sockets
      .flatMap((each) => each.sent)
      .filter((frame) => frame.kind === "grant.remove")
      .map((frame) => frame.payload);
  /** The next connection after a drop, once its own shell has the accounts. */
  const redial = async ({ client, clock }: Peer) => {
    await until(client, (state) => state.connection.status === "reconnecting");
    clock.advance(RETRY_FIRST_MS);
    await until(client, (state) => state.connection.status === "connected");
    await until(client, (state) => state.connections?.accounts[0]);
  };

  it("#4026: Remove takes everything one bot has on one account, Ask included, in one command, and says what went", async () => {
    const d = await desk();
    const club = await d.signIn("club@example.com");
    await d.access("allow", "read");
    await d.access("allow", "calendar-read");
    await d.send("ask");
    await d.send("ask", { botId: d.harbour });
    await d.send("ask", { connectionId: club });
    await until(d.viewer.client, () => d.accessOf(d.ledger, club)?.send === "ask");
    const others = () => [d.accessOf(d.harbour), d.accessOf(d.ledger, club)];
    const kept = others();
    expect(kept.map((each) => each?.send)).toEqual(["ask", "ask"]);
    const before = grantsSent(d.viewer).length;
    const reviewed = d.reviewed();

    const went = await d.remove();
    expect([...went].sort()).toEqual(["calendar-read", "draft", "read", "send"]);
    await until(d.viewer.client, () => d.accessOf(d.ledger) === undefined);
    expect(grantsSent(d.viewer)).toHaveLength(before + 1);
    expect(removesSent(d.viewer)).toEqual([
      { connectionId: d.connectionId, botId: d.ledger, reviewed },
    ]);
    // The same account's other bot, and this bot's other account, keep what they had.
    expect(others()).toEqual(kept);
    // With nothing left, the engine's answer names nothing.
    expect(await d.remove()).toEqual([]);
  });

  it("#4026: after the bot changes, a Remove on the older look is refused, and one on the new look takes its stale Ask", async () => {
    const d = await desk();
    await d.access("allow", "read");
    await d.send("ask");
    await shows(d, "ask");
    const old = d.reviewed();
    await d.viewer.client.command("bot.update", { botId: d.ledger, agent: "claude" });
    await shows(d, "stale");
    await expect(d.remove({ reviewed: old })).rejects.toThrow("The bot or account has changed.");
    expect(d.accessOf(d.ledger)).toMatchObject({ renew: ["read"], send: "stale", stored: true });
    expect([...(await d.remove())].sort()).toEqual(["draft", "read", "send"]);
    await until(d.viewer.client, () => d.accessOf(d.ledger) === undefined);
  });

  it("#4026: a Remove on a look from before the account changed, or for a bot that isn't there, takes nothing", async () => {
    const d = await desk();
    await d.send("ask");
    await shows(d, "ask");
    const old = d.reviewed();
    await d.access("allow", "read", d.harbour);
    await until(d.viewer.client, () => d.accessOf(d.harbour)?.allowed.includes("read"));
    await expect(d.remove({ reviewed: old })).rejects.toThrow("The bot or account has changed.");
    await expect(d.remove({ botId: "no-such-bot" })).rejects.toThrow(
      "The account or bot is unavailable.",
    );
    expect(d.accessOf(d.ledger)?.send).toBe("ask");
    expect(d.accessOf(d.harbour)?.allowed).toEqual(["read"]);
  });

  it("#4026: a paired device, another connection's look, an account not shown and an engine that says nothing of grants send no Remove", async () => {
    let older = false;
    const d = await desk({
      reshape: (frame) => {
        if (!older || frame.t !== "shell") return;
        for (const row of (frame.connections ?? []) as Record<string, unknown>[])
          delete row.confirmed;
      },
    });
    await d.send("ask");
    await shows(d, "ask");
    const { code } = (await d.viewer.client.call("device.code.create", {})) as { code: string };
    const phone = await peer(d.host.address, { pair: { code, name: "Phone" } });
    await until(phone.client, (state) => state.connection.status === "connected");
    const { gatewayId, target, hello } = phone.client.state.connection;
    await expect(
      phone.apply({
        type: "removeGoogleAccess",
        connectionId: d.connectionId,
        botId: d.ledger,
        reviewed: d.reviewed(),
        stamp: { gatewayId, target, hello },
      }),
    ).rejects.toBeInstanceOf(NotAvailable);
    expect(removesSent(phone)).toEqual([]);

    const drawn = d.stamp();
    await expect(d.remove({ stamp: { ...drawn, hello: drawn.hello - 1 } })).rejects.toThrow();
    await expect(d.remove({ connectionId: "gone" })).rejects.toThrow(
      "That account isn't shown here anymore.",
    );
    older = true;
    d.viewer.sockets.at(-1)!.socket.terminate();
    await redial(d.viewer);
    await expect(d.remove({ stamp: drawn })).rejects.toThrow();
    await expect(d.remove()).rejects.toBeInstanceOf(NotAvailable);
    expect(removesSent(d.viewer)).toEqual([]);
    expect(d.accessOf(d.ledger)?.stored).toBe(true);
  });

  it("#4026: Remove still works in a build that offers no sign-in group, on an account shown as unconfirmed and signed out", async () => {
    const d = await desk();
    await d.access("allow", "calendar-read");
    await d.send("ask");
    await shows(d, "ask");
    await d.host.close();
    const host = await engine([], { home: d.host.home, google: { ...d.google, groups: [] } });
    const viewer = await peer(host.address, {
      reshape: (frame) => {
        if (frame.t !== "shell") return;
        for (const row of (frame.connections ?? []) as Record<string, unknown>[])
          Object.assign(row, { confirmed: false, state: "needs-reconnect" });
      },
    });
    const { client } = viewer;
    const account = await until(client, (state) => state.connections?.accounts[0]);
    expect(account).toMatchObject({
      confirmed: false,
      state: "needs-reconnect",
      grantsKnown: true,
    });
    expect(client.state.connection.google?.groups).toEqual([]);
    const { gatewayId, target, hello } = client.state.connection;
    const went = await viewer.apply({
      type: "removeGoogleAccess",
      connectionId: d.connectionId,
      botId: d.ledger,
      reviewed: client.state.connections!.reviewed,
      stamp: { gatewayId, target, hello },
    });
    expect([...went].sort()).toEqual(["calendar-read", "draft", "send"]);
    await until(client, (state) => state.connections?.accounts[0]?.bots.length === 0);
  });

  for (const recorded of [true, false])
    it(`#4026: a Remove cut off ${recorded ? "after" : "before"} the engine took it is unknown and never sent again, and the next connection shows what the engine holds`, async () => {
      const waiting = Promise.withResolvers<void>();
      let withheld = recorded;
      const d = await desk({
        withhold: (frame) => {
          if (withheld || frame.kind !== "grant.remove") return false;
          withheld = true;
          waiting.resolve();
          return true;
        },
      });
      await d.send("ask");
      await shows(d, "ask");
      const { hold, sockets } = d.viewer;
      if (recorded) {
        hold.when = (frame) => frame.t === "result";
        hold.onHeld = () => waiting.resolve();
      }
      const removing = d.remove();
      void removing.catch(() => {});
      await waiting.promise;
      sockets.at(-1)!.socket.terminate();
      await expect(removing).rejects.toMatchObject({ name: "OutcomeUnknownError" });
      hold.when = null;
      delete hold.onHeld;
      await redial(d.viewer);
      // The first connection's answer, arriving now, changes nothing.
      const late = hold.frames.splice(0);
      expect(late).toHaveLength(recorded ? 1 : 0);
      for (const frame of late) frame.deliver();
      await shows(d, recorded ? undefined : "ask");
      expect(removesSent(d.viewer)).toHaveLength(1);
      // Pressed again on the new look, it goes once more, and the answer is what was left to take.
      expect([...(await d.remove())].sort()).toEqual(recorded ? [] : ["draft", "send"]);
      expect(removesSent(d.viewer)).toHaveLength(2);
    });

  /** What the app is handed is taken: one turn of the event loop. */
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  /** Whether a press still waits. */
  const waits = async (press: Promise<unknown>) => {
    let ended = false;
    const end = () => (ended = true);
    void press.then(end, end);
    await turn();
    return !ended;
  };
  /** Holds each frame of these kinds from the app; the first `count` of them once they are there. */
  const holding = ({ hold }: Peer, ...kinds: string[]) => {
    hold.when = (frame) => kinds.includes(String(frame.t));
    return async (count: number) => {
      await expect.poll(() => hold.frames.length).toBeGreaterThanOrEqual(count);
      return hold.frames.slice(0, count);
    };
  };
  const unknown = { name: "OutcomeUnknownError" };
  /** The app waits for no answer. It looks once its clock moves, and a test's own never does alone. */
  const quiet = async ({ client, clock }: Peer) => {
    let idle = false;
    void client.idle().then(() => (idle = true));
    await expect.poll(() => (clock.advance(0), idle)).toBe(true);
  };

  for (const [what, press] of [
    ["an ability's Allow", (d: Desk) => d.access("allow", "read")],
    ["sending's Ask", (d: Desk) => d.send("ask")],
    ["a Remove", (d: Desk) => d.remove()],
  ] as const)
    it(`#3950: ${what} with no answer ends unknown at thirty seconds while other changes go on, and is never sent again`, async () => {
      const taken = Promise.withResolvers<void>();
      let lose = false;
      const d = await desk({
        withhold: (frame) => {
          if (!lose || !String(frame.kind).startsWith("grant.")) return false;
          lose = false;
          taken.resolve();
          return true;
        },
      });
      const { client, clock } = d.viewer;
      lose = true;
      const first = press(d);
      void first.catch(() => {});
      await taken.promise;
      // Another bot's change goes and shows on the same connection meanwhile.
      await d.access("allow", "read", d.harbour);
      expect(d.accessOf(d.harbour)?.allowed).toEqual(["read"]);
      clock.advance(29_999);
      expect(await waits(first)).toBe(true);
      clock.advance(1);
      await expect(first).rejects.toMatchObject(unknown);
      // Nothing of it is still waited for, and nothing shown changed.
      await quiet(d.viewer);
      expect(client.state.connection.status).toBe("connected");
      expect(d.accessOf(d.ledger)).toBeUndefined();
      expect(grantsSent(d.viewer)).toHaveLength(2);
      // Pressed again, it goes once.
      await press(d);
      expect(grantsSent(d.viewer)).toHaveLength(3);
    });

  it("#3950: a change answered but not in the record at thirty seconds ends unknown, and only the record shows it later", async () => {
    const d = await desk();
    const { client, clock, hold } = d.viewer;
    holding(d.viewer, "result", "shell");
    const press = d.access("allow", "read");
    void press.catch(() => {});
    const answer = () => hold.frames.findIndex(({ frame }) => frame.t === "result");
    await expect.poll(answer).toBeGreaterThanOrEqual(0);
    // The answer is read; the shell that shows the change stays held.
    hold.frames.splice(answer(), 1)[0]!.deliver();
    expect(await waits(press)).toBe(true);
    clock.advance(30_000);
    await expect(press).rejects.toMatchObject(unknown);
    await quiet(d.viewer);
    expect(d.accessOf(d.ledger)).toBeUndefined();
    hold.when = null;
    for (const shell of hold.frames.splice(0)) shell.deliver();
    await until(client, () => d.accessOf(d.ledger)?.allowed.includes("read"));
    expect(grantsSent(d.viewer)).toHaveLength(1);
  });

  it("#3950: even a last answer at the deadline cannot announce success before a delayed timer", async () => {
    const d = await desk();
    const { clock, client } = d.viewer;
    const held = holding(d.viewer, "result");
    const press = d.access("allow", "read");
    void press.catch(() => {});
    const [last] = await held(1);
    await until(client, () => d.accessOf(d.ledger)?.allowed.includes("read"));
    const { elapsed } = clock;
    clock.elapsed = () => elapsed!() + 30_000;
    last!.deliver();
    await expect(press).rejects.toMatchObject(unknown);
    expect(grantsSent(d.viewer)).toHaveLength(1);
    expect(d.accessOf(d.ledger)?.allowed).toContain("read");
  });

  it("#3950: a late answer to a change that ended leaves a newer one waiting for its own, with its own thirty seconds", async () => {
    const d = await desk();
    const { client, clock, hold } = d.viewer;
    const held = holding(d.viewer, "result");
    const first = d.access("allow", "read");
    void first.catch(() => {});
    const [late] = await held(1);
    await until(client, () => d.accessOf(d.ledger)?.allowed.includes("read"));
    clock.advance(30_000);
    await expect(first).rejects.toMatchObject(unknown);

    const second = d.send("ask");
    void second.catch(() => {});
    const [, own] = await held(2);
    clock.advance(29_999);
    late!.deliver();
    expect(await waits(second)).toBe(true);
    own!.deliver();
    await second;
    hold.when = null;
    expect(grantsSent(d.viewer)).toHaveLength(2);
  });

  for (const late of ["after the deadline", "before a timer the app was too busy to run"] as const)
    it(`#3950: the steps of one change share thirty seconds, and an answer read ${late} starts no further step`, async () => {
      const d = await desk();
      const { clock } = d.viewer;
      const held = holding(d.viewer, "result");
      const press = d.viewer.apply({
        type: "setGoogleAccess",
        connectionId: d.connectionId,
        botId: d.ledger,
        abilities: ["read", "draft", "calendar-read"],
        mode: "off",
        reviewed: d.reviewed(),
        stamp: d.stamp(),
      });
      void press.catch(() => {});
      const [first] = await held(1);
      clock.advance(20_000);
      first!.deliver();
      const [, second] = await held(2);
      if (late === "after the deadline") {
        clock.advance(10_000);
        await expect(press).rejects.toMatchObject(unknown);
        second!.deliver();
      } else {
        // Ten seconds pass with no timer run, and the answer is read first.
        const { elapsed } = clock;
        clock.elapsed = () => elapsed!() + 10_000;
        second!.deliver();
        await expect(press).rejects.toMatchObject(unknown);
      }
      await turn();
      await quiet(d.viewer);
      expect(grantsSent(d.viewer).map(({ capability }) => capability)).toEqual(["read", "draft"]);
    });
});
