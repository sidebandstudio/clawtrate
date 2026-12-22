// The owner's Google accounts as the client keeps them, and the owner's choices on them: Allow or
// Off for a bot's abilities, or all of a bot's access removed. On an engine of the test's own with
// a stand-in Google; no account is real.
import { randomUUID } from "node:crypto";
import { initialState, MAX_BOTS, type Bot, type ClawtrateState } from "@clawtrate/core";
import type { Shell, ShellConnection } from "@clawtrate/engine/wire";
import { describe, expect, it, onTestFinished } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { googleServer } from "../../engine/test/google-server.ts";
import { connectionsOf } from "../src/fold/connections.ts";
import { NotAvailable, RETRY_FIRST_MS } from "../src/index.ts";
import { bot, connected, engine, peer, until } from "./engine.ts";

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
