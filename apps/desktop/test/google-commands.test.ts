// A Google sign-in and taking an account away, as the desktop host answers the app's own page: on
// an engine of the test's own, with a stand-in Google, its keychain in memory and the browser
// replaced by one that goes to the stand-in. No account, sign-in page or keychain is real.
import { randomUUID } from "node:crypto";
import { initialState } from "@clawtrate/core";
import type { ClawtrateState, GoogleSignInAsk, HelloStamp } from "@clawtrate/core";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { googleHost, type DisconnectQuestion } from "../src/host/google.ts";
import { googleCommands, type GoogleCommand } from "../src/main/google-commands.ts";
import {
  bot,
  engine,
  peer,
  until,
  type Peer,
} from "../../../packages/engine-client/test/engine.ts";
import { googleServer } from "../../../packages/engine/test/google-server.ts";

afterEach(() => vi.restoreAllMocks());

/**
 * A sign-in starts with the engine making an RSA key, which takes anything from a few milliseconds
 * to more than a second. So a wait for what comes after it is longer than vitest's own.
 */
const AFTER_KEY = { timeout: 10_000 };

const BOTH: GoogleSignInAsk = { kind: "connect", groups: ["mail", "calendar"] };

/**
 * A browser that only notes where it was sent: the person goes on to Google's stand-in when the
 * test says so (`finish`). `fails`: the browser can't be opened.
 */
function browserFor(remote: Awaited<ReturnType<typeof googleServer>>, fails = false) {
  const opened: string[] = [];
  return {
    opened,
    browser: {
      testOrigin: remote.browser.testOrigin,
      async open(url: string) {
        opened.push(url);
        if (fails) throw new Error("no browser");
      },
    },
    finish: () => remote.browser.open(opened.at(-1)!),
  };
}

/**
 * The app on an engine that offers `groups`: its owner's client, the four commands on it, the app's
 * page (`page.open`), and which computer the window shows (`page.other`).
 */
async function app(
  options: {
    groups?: ("mail" | "calendar")[];
    fails?: boolean;
    reshape?: (frame: Record<string, unknown>) => void;
  } = {},
) {
  const remote = await googleServer();
  onTestFinished(remote.close);
  const e = await engine([], {
    google: { ...remote.google, groups: options.groups ?? ["mail", "calendar"] },
  });
  const me: Peer = await peer(e.address, options.reshape ? { reshape: options.reshape } : {});
  await until(me.client, (state) => state.connection.status === "connected" && state.connections);
  const browser = browserFor(remote, options.fails);
  const host = googleHost(me.client, browser.browser);
  const page = { open: true, other: false };
  const shown = (): ClawtrateState =>
    page.other
      ? {
          ...me.client.state,
          connection: { ...me.client.state.connection, gatewayId: "another-computer" },
        }
      : me.client.state;
  const commands = googleCommands({ host: () => host, own: () => me.client.state, shown });
  // As the main process does: each change of the engine's connection is looked at.
  onTestFinished(me.client.store.subscribe(commands.check));
  const answers: unknown[] = [];
  const caller = () => page.open;
  const send = async <C extends GoogleCommand>(command: C, from = caller) => {
    const answer = await commands.answer(command, from);
    answers.push(answer);
    return answer;
  };
  const stamp = (): HelloStamp => {
    const { gatewayId, target, hello } = me.client.state.connection;
    return { gatewayId, target, hello };
  };
  const signIn = (ask: GoogleSignInAsk = BOTH, at = stamp()) =>
    send({ type: "googleSignIn", stamp: at, ask });
  const cancel = (at = stamp()) => send({ type: "googleSignInCancel", stamp: at });
  const accounts = () => me.client.state.connections?.accounts ?? [];
  const reviewed = () => me.client.state.connections!.reviewed;
  const ask = (connectionId: string, action: "disconnect" | "forget" = "disconnect") =>
    send({ type: "googleRemovalAsk", stamp: stamp(), connectionId, action, reviewed: reviewed() });
  const answer = (id: string, yes = true, from = caller) =>
    send({ type: "googleRemovalAnswer", id, yes }, from);
  /**
   * A question the engine asked, once the window's look is the engine's latest: a look taken before
   * the last change to the account is refused, and asked again.
   */
  const asked = (connectionId: string, action: "disconnect" | "forget" = "disconnect") =>
    vi.waitFor(async () => {
      const question = await ask(connectionId, action);
      if (question.kind !== "ask") throw new Error("not asked");
      return question;
    });
  /** The calls this client sent the engine, by kind. */
  const called = () =>
    me.sockets.flatMap(({ sent }) =>
      sent.flatMap((frame) => (frame.t === "call" ? [frame.kind as string] : [])),
    );
  /** A connected account, signed in with Google's stand-in. */
  const connect = async (ask: GoogleSignInAsk = BOTH) => {
    const going = signIn(ask);
    await vi.waitFor(() => expect(browser.opened.length).toBeGreaterThan(0), AFTER_KEY);
    await browser.finish();
    const result = await going;
    browser.opened.length = 0;
    if (!("connectionId" in result)) throw new Error(result.kind);
    await until(me.client, () => accounts().find((each) => each.id === result.connectionId));
    return result.connectionId;
  };
  /** Nothing the window was given names an address, a code, a key or Google's words. */
  const nothingLeaked = () => {
    const given = JSON.stringify(answers);
    for (const secret of [...remote.fake.secrets, remote.fake.address, remote.browser.testOrigin])
      expect(given).not.toContain(secret);
    expect(given).not.toMatch(/127\.0\.0\.1|https?:|accounts\.google/);
    for (const each of answers)
      expect(
        Object.keys(each as object).every((key) =>
          ["kind", "connectionId", "reviewed", "id", "waiting", "email"].includes(key),
        ),
      ).toBe(true);
  };
  return {
    remote,
    me,
    browser,
    host,
    page,
    commands,
    send,
    stamp,
    signIn,
    cancel,
    accounts,
    reviewed,
    ask,
    asked,
    answer,
    called,
    connect,
    nothingLeaked,
  };
}

/** Until the browser was sent to Google's stand-in. */
const opened = (a: Awaited<ReturnType<typeof app>>) =>
  vi.waitFor(() => expect(a.browser.opened.length).toBeGreaterThan(0), AFTER_KEY);

describe("#4249: a Google sign-in from the app's own page", () => {
  it("#4249: connects a new account with Gmail and Calendar, and then finds it already connected", async () => {
    const a = await app();
    a.remote.fake.address = "rowan@example.com";
    const first = await a.connect();
    expect(a.accounts()).toMatchObject([
      { id: first, address: "rowan@example.com", state: "connected", bots: [] },
    ]);
    // The same Google account again: its row, as the engine keeps it.
    const again = a.signIn();
    await opened(a);
    await a.browser.finish();
    expect(await again).toEqual({
      kind: "already-connected",
      connectionId: first,
      reviewed: a.reviewed(),
    });
    expect(a.accounts()).toHaveLength(1);
    a.nothingLeaked();
  });

  it("#4249: signs in again on an account and adds a group to it, each on that account alone", async () => {
    const a = await app();
    const id = await a.connect({ kind: "connect", groups: ["mail"] });
    expect(a.accounts()[0]!.offered).toEqual(["read", "draft"]);
    expect(await a.connect({ kind: "add", connectionId: id, group: "calendar" })).toBe(id);
    await until(a.me.client, () => a.accounts()[0]!.offered.includes("calendar-read"));
    expect(await a.connect({ kind: "reconnect", connectionId: id, groups: ["calendar"] })).toBe(id);
    // Only an account listed: nothing is asked for one the window can't have drawn.
    expect(
      await a.signIn({ kind: "reconnect", connectionId: "not-listed", groups: ["mail"] }),
    ).toEqual({ kind: "failed" });
    expect(a.called().filter((kind) => kind === "connection.reconnect")).toHaveLength(1);
    a.nothingLeaked();
  });

  it("#4249: with an account, says which list has it as the sign-in left it, whatever else the engine recorded meanwhile", async () => {
    const a = await app();
    const id = await a.connect({ kind: "connect", groups: ["mail"] });
    /** Each list the window could draw, and what it had of the account. */
    const lists: { reviewed: number; offered: string[] }[] = [];
    onTestFinished(
      a.me.client.store.subscribe(({ connections }) => {
        const account = connections?.accounts.find((each) => each.id === id);
        if (connections && account && lists.at(-1)?.reviewed !== connections.reviewed)
          lists.push({ reviewed: connections.reviewed, offered: account.offered });
      }),
    );
    const pressed = a.reviewed();
    const going = a.signIn({ kind: "add", connectionId: id, group: "calendar" });
    await opened(a);
    // A bot is made while the browser is open: the list moves on with the account as it was.
    await bot(a.me, "Ada");
    await vi.waitFor(() => expect(a.reviewed()).toBeGreaterThan(pressed));
    await a.browser.finish();
    const result = await going;
    if (result.kind !== "connected") throw new Error(result.kind);
    const reached = lists.filter(({ reviewed }) => reviewed >= result.reviewed);
    expect(reached.length).toBeGreaterThan(0);
    for (const { offered } of reached) expect(offered).toContain("calendar-read");
    // A list that only moved on since the press isn't one of them.
    const moved = lists.filter(
      ({ reviewed, offered }) => reviewed > pressed && !offered.includes("calendar-read"),
    );
    expect(moved.length).toBeGreaterThan(0);
    for (const { reviewed } of moved) expect(reviewed).toBeLessThan(result.reviewed);
    a.nothingLeaked();
  });

  it("#4249: says what Google's answer and the engine made of it: cancelled, nothing granted, no identity, another account", async () => {
    const a = await app();
    /** One sign-in, as the person finishes it in the browser. */
    const through = async (ask: GoogleSignInAsk = BOTH) => {
      const going = a.signIn(ask);
      await opened(a);
      await a.browser.finish();
      a.browser.opened.length = 0;
      return going;
    };
    a.remote.fake.consent = false;
    expect(await through()).toEqual({ kind: "cancelled" });
    a.remote.fake.consent = true;
    a.remote.fake.granted = [];
    expect(await through({ kind: "connect", groups: ["mail"] })).toEqual({
      kind: "nothing-granted",
    });
    a.remote.fake.granted = undefined;
    a.remote.fake.claims = { email_verified: false };
    expect(await through()).toEqual({ kind: "identity-unavailable" });
    a.remote.fake.claims = {};
    expect(a.accounts()).toEqual([]);
    const id = await a.connect();
    // Another Google account where this one was asked for.
    a.remote.fake.subject = randomUUID();
    expect(await through({ kind: "reconnect", connectionId: id, groups: ["mail"] })).toEqual({
      kind: "account-mismatch",
    });
    expect(a.accounts()).toHaveLength(1);
    a.nothingLeaked();
  });

  it("#4249: a group this build doesn't offer is refused before the browser opens", async () => {
    const a = await app({ groups: ["calendar"] });
    expect(await a.signIn({ kind: "connect", groups: ["mail"] })).toEqual({
      kind: "group-unavailable",
    });
    expect(a.browser.opened).toEqual([]);
    expect(a.remote.fake.authorizations).toEqual([]);
  });

  it("#4249: says when the browser couldn't be opened, and when the sign-in timed out", async () => {
    const closed = await app({ fails: true });
    expect(await closed.signIn()).toEqual({ kind: "browser-unavailable" });
    expect(closed.accounts()).toEqual([]);

    const a = await app();
    const limit = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(limit.signal);
    const waiting = a.signIn();
    await opened(a);
    limit.abort(new DOMException("The sign-in took too long.", "TimeoutError"));
    expect(await waiting).toEqual({ kind: "timed-out" });
    // The browser's return after that is taken by nothing.
    await a.browser.finish().catch(() => {});
    expect(a.remote.fake.exchanges).toBe(0);
    expect(a.accounts()).toEqual([]);
    a.nothingLeaked();
  });

  it("#4249: Cancel ends it while the engine starts it, while the browser is open, and once the finish went", async () => {
    const a = await app();
    // Before the engine's answer to the start.
    a.me.hold.when = (frame) => frame.t === "answer";
    const held = new Promise<void>((resolve) => (a.me.hold.onHeld = resolve));
    const starting = a.signIn();
    await held;
    expect(await a.cancel()).toEqual({ kind: "ending" });
    expect(await starting).toEqual({ kind: "cancelled" });
    a.me.hold.when = null;
    for (const frame of a.me.hold.frames.splice(0)) frame.deliver();
    // The attempt that answered late is ended by its own id, and the browser never opened.
    await vi.waitFor(() => expect(a.called()).toContain("connection.cancel"), AFTER_KEY);
    expect(a.browser.opened).toEqual([]);

    // While the browser is open: its return after that is taken by nothing.
    const browsing = a.signIn();
    await opened(a);
    expect(await a.cancel()).toEqual({ kind: "ending" });
    expect(await browsing).toEqual({ kind: "cancelled" });
    await a.browser.finish().catch(() => {});
    expect(a.remote.fake.exchanges).toBe(0);
    a.browser.opened.length = 0;

    // Once the finish went: what the engine did isn't known yet, so it says neither.
    const exchanging = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    a.remote.fake.beforeExchange = async () => {
      exchanging.resolve();
      await release.promise;
    };
    const finishing = a.signIn();
    await opened(a);
    const back = a.browser.finish();
    await exchanging.promise;
    expect(await a.cancel()).toEqual({ kind: "ending" });
    expect(await finishing).toEqual({ kind: "unknown" });
    release.resolve();
    await back;
    // Nothing was under way to cancel then.
    expect(await a.cancel()).toEqual({ kind: "failed" });
    a.nothingLeaked();
  });

  it("#4249: a second press while one is under way is refused, never queued", async () => {
    const a = await app();
    const first = a.signIn();
    await opened(a);
    expect(await a.signIn({ kind: "connect", groups: ["calendar"] })).toEqual({ kind: "failed" });
    expect(a.called().filter((kind) => kind === "connection.connect")).toHaveLength(1);
    await a.browser.finish();
    expect(await first).toMatchObject({ kind: "connected" });
    // Once it ended, a press starts afresh.
    a.browser.opened.length = 0;
    const next = a.signIn({ kind: "connect", groups: ["calendar"] });
    await opened(a);
    await a.cancel();
    expect(await next).toEqual({ kind: "cancelled" });
  });

  it("#4249: losing the engine while the browser is open ends the sign-in as failed, not as a cancel", async () => {
    const a = await app();
    const going = a.signIn();
    await opened(a);
    a.me.sockets.at(-1)!.socket.close();
    expect(await going).toEqual({ kind: "failed" });
    await a.browser.finish().catch(() => {});
    expect(a.remote.fake.exchanges).toBe(0);
    a.nothingLeaked();
  });

  it("#4249: closing the window, or turning it to another computer, ends the sign-in under way", async () => {
    const a = await app();
    const closing = a.signIn();
    await opened(a);
    a.page.open = false;
    a.commands.check();
    expect(await closing).toEqual({ kind: "cancelled" });
    a.page.open = true;
    a.browser.opened.length = 0;

    const turning = a.signIn();
    await opened(a);
    a.page.other = true;
    a.commands.check();
    expect(await turning).toEqual({ kind: "cancelled" });
    await a.browser.finish().catch(() => {});
    expect(a.remote.fake.exchanges).toBe(0);
    expect(a.accounts()).toEqual([]);
  });

  it("#4249: a page that isn't the app's own, another computer's engine, or another connection starts nothing", async () => {
    const a = await app();
    expect(
      await a.send({ type: "googleSignIn", stamp: a.stamp(), ask: BOTH }, () => false),
    ).toEqual({
      kind: "failed",
    });
    a.page.other = true;
    expect(await a.signIn()).toEqual({ kind: "failed" });
    a.page.other = false;
    // The same engine on another connection: said apart, as a press on the next one is taken.
    expect(await a.signIn(BOTH, { ...a.stamp(), hello: a.stamp().hello - 1 })).toEqual({
      kind: "moved",
    });
    expect(await a.signIn(BOTH, { ...a.stamp(), gatewayId: "another-engine" })).toEqual({
      kind: "failed",
    });
    // And none of them can cancel the one under way.
    const going = a.signIn();
    await opened(a);
    expect(await a.send({ type: "googleSignInCancel", stamp: a.stamp() }, () => false)).toEqual({
      kind: "failed",
    });
    expect(await a.cancel({ ...a.stamp(), hello: a.stamp().hello + 1 })).toEqual({
      kind: "failed",
    });
    await a.browser.finish();
    expect(await going).toMatchObject({ kind: "connected" });
    expect(a.called().filter((kind) => kind === "connection.connect")).toHaveLength(1);
  });

  it("#4249: an engine from before, which says nothing of Google, is asked nothing", async () => {
    const a = await app({
      reshape: (frame) => {
        if (frame.t === "welcome") delete frame.google;
      },
    });
    expect(a.me.client.state.connection.google).toBeUndefined();
    expect(await a.signIn()).toEqual({ kind: "failed" });
    const google = ["connect", "reconnect", "scope.add", "finish", "cancel", "disconnect.ask"];
    for (const each of [...google, "disconnect", "forget"])
      expect(a.called()).not.toContain(`connection.${each}`);
    expect(a.remote.fake.authorizations).toEqual([]);
  });

  it("#4249: refused on a host without Google, with nothing thrown", async () => {
    const commands = googleCommands({ host: () => null, own: () => null, shown: () => null });
    const stamp = { gatewayId: "engine", target: 1, hello: 1 };
    const each: GoogleCommand[] = [
      { type: "googleSignIn", stamp, ask: BOTH },
      { type: "googleSignInCancel", stamp },
      { type: "googleRemovalAsk", stamp, connectionId: "desk", action: "forget", reviewed: 1 },
      { type: "googleRemovalAnswer", id: "q", yes: true },
    ];
    for (const command of each)
      expect(await commands.answer(command, () => true)).toEqual({ kind: "failed" });
  });
});

describe("#4018: taking a Google account away from the app's own page", () => {
  it("#4018: asks, then disconnects: Google confirmed, didn't confirm, or the sign-in couldn't be deleted", async () => {
    const a = await app();
    const id = await a.connect();
    expect(await a.ask(id)).toEqual({ kind: "ask", id: expect.any(String), waiting: 0 });
    // Nothing went to the engine for the removal itself before the answer.
    expect(a.called()).not.toContain("connection.disconnect");

    a.remote.fake.revokeStatus = 503;
    expect(await a.answer((await a.asked(id)).id)).toEqual({ kind: "google-unconfirmed" });
    await until(a.me.client, () => a.accounts()[0]!.revokePending);

    a.remote.fake.revokeStatus = 200;
    vi.spyOn(a.remote.google.keychain, "delete").mockRejectedValueOnce(new Error("locked"));
    expect(await a.answer((await a.asked(id)).id)).toEqual({ kind: "credential-kept" });

    expect(await a.answer((await a.asked(id)).id)).toEqual({ kind: "disconnected" });
    await until(a.me.client, () => a.accounts()[0]!.state === "disconnected");
    a.nothingLeaked();
  });

  it("#4018: Only on this computer removes it here and never asks Google; No changes nothing", async () => {
    const a = await app();
    const id = await a.connect();
    expect(await a.answer((await a.asked(id, "forget")).id, false)).toEqual({
      kind: "cancelled",
    });
    expect(a.called()).not.toContain("connection.forget");
    const question = await a.asked(id, "forget");
    // The answer is for the action asked: the engine is told forget, and Google nothing.
    expect(await a.answer(question.id)).toEqual({ kind: "removed-here" });
    expect(a.called()).toContain("connection.forget");
    expect(a.called()).not.toContain("connection.disconnect");
    expect(a.remote.fake.revocations).toBe(0);
    a.nothingLeaked();
  });

  it("#4018: a question is good once, for the page that asked, until a new question or another connection", async () => {
    const a = await app();
    const id = await a.connect();
    const disconnects = () => a.called().filter((kind) => kind === "connection.disconnect");

    // Answered twice: the second is refused.
    let question = await a.ask(id, "forget");
    if (question.kind !== "ask") throw new Error();
    const first = question.id;
    expect(await a.answer(first, false)).toEqual({ kind: "cancelled" });
    expect(await a.answer(first)).toEqual({ kind: "failed" });

    // Late: a new question forgets the one before.
    const old = await a.ask(id);
    const now = await a.ask(id);
    if (old.kind !== "ask" || now.kind !== "ask") throw new Error();
    expect(await a.answer(old.id)).toEqual({ kind: "failed" });

    // From another page, or from the same page once it changed: refused, and the question goes.
    expect(await a.answer(now.id, true, () => false)).toEqual({ kind: "failed" });
    a.page.open = false;
    a.commands.check();
    a.page.open = true;
    expect(await a.answer(now.id)).toEqual({ kind: "failed" });

    // The window turned to another computer, or the connection is another.
    question = await a.ask(id);
    if (question.kind !== "ask") throw new Error();
    a.page.other = true;
    a.commands.check();
    a.page.other = false;
    expect(await a.answer(question.id)).toEqual({ kind: "failed" });
    question = await a.ask(id);
    if (question.kind !== "ask") throw new Error();
    a.me.sockets.at(-1)!.socket.terminate();
    await until(a.me.client, (state) => state.connection.status !== "connected");
    expect(await a.answer(question.id)).toEqual({ kind: "failed" });
    expect(disconnects()).toEqual([]);
    a.nothingLeaked();
  });

  it("#4018: asks nothing for an account not listed, on another computer, or where the engine can't disconnect", async () => {
    const a = await app();
    const id = await a.connect();
    expect(await a.ask("not-listed")).toEqual({ kind: "failed" });
    a.page.other = true;
    expect(await a.ask(id)).toEqual({ kind: "failed" });
    expect(a.called()).not.toContain("connection.disconnect.ask");

    // An account changed since the look reviewed: the engine refuses the question.
    a.page.other = false;
    expect(
      await a.send({
        type: "googleRemovalAsk",
        stamp: a.stamp(),
        connectionId: id,
        action: "disconnect",
        reviewed: a.reviewed() + 1,
      }),
    ).toEqual({ kind: "failed" });

    const cannot = await app({
      reshape: (frame) => {
        if (frame.t === "welcome") frame.google = { groups: ["mail"], disconnect: false };
      },
    });
    const kept = await cannot.connect({ kind: "connect", groups: ["mail"] });
    expect(await cannot.ask(kept)).toEqual({ kind: "failed" });
    expect(cannot.called()).not.toContain("connection.disconnect.ask");
  });

  it("#4018: the window is told how many emails wait, and with one only its bot's name and subject", async () => {
    const questions: DisconnectQuestion[] = [
      { waiting: 3 },
      { waiting: 1, email: { bot: "Wren", subject: "Order for Friday" } },
    ];
    const a = await app();
    const id = await a.connect();
    for (const shown of questions) {
      const host = {
        ...a.host,
        disconnect: async (
          _id: string,
          _reviewed: number,
          confirm: (question: DisconnectQuestion) => Promise<boolean>,
        ) => {
          // Whatever more a question could carry, the window is given only what it shows.
          const more = {
            ...shown,
            confirmation: "never-shown",
            ...(shown.email && { email: { ...shown.email, to: "never-shown@example.com" } }),
          };
          return {
            kind: (await confirm(more as DisconnectQuestion))
              ? ("disconnected" as const)
              : ("cancelled" as const),
          };
        },
      };
      const commands = googleCommands({
        host: () => host,
        own: () => a.me.client.state,
        shown: () => a.me.client.state,
      });
      const asked = await commands.answer(
        {
          type: "googleRemovalAsk",
          stamp: a.stamp(),
          connectionId: id,
          action: "disconnect",
          reviewed: a.reviewed(),
        },
        () => true,
      );
      expect(asked).toEqual({ kind: "ask", id: expect.any(String), ...shown });
      expect(JSON.stringify(asked)).not.toContain("never-shown");
    }
  });
});

describe("#4249: what the commands are held to, on a host of the test's own", () => {
  type Host = NonNullable<ReturnType<Parameters<typeof googleCommands>[0]["host"]>>;
  const STAMP: HelloStamp = { gatewayId: "engine", target: 2, hello: 3 };
  const good: ClawtrateState = {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...STAMP,
      status: "connected",
      google: { groups: ["mail", "calendar"], disconnect: true },
    },
    connections: {
      reviewed: 7,
      accounts: [
        {
          id: "desk",
          address: "desk@example.com",
          state: "connected",
          confirmed: true,
          offered: ["read"],
          grantsKnown: true,
          bots: [],
        },
      ],
    },
  };
  const connection = (change: Partial<ClawtrateState["connection"]>): ClawtrateState => ({
    ...good,
    connection: { ...good.connection, ...change },
  });
  /** As the engine's client has it for anyone it tells nothing of Google. */
  const { google: _google, ...untold } = good.connection;
  const notOwner: ClawtrateState = { ...good, connection: untold };
  const SIGN_IN = { type: "googleSignIn", stamp: STAMP, ask: BOTH } as const;
  const ASK = {
    type: "googleRemovalAsk",
    stamp: STAMP,
    connectionId: "desk",
    action: "disconnect",
    reviewed: 7,
  } as const;

  /** The commands on states and a host the test gives; `reached` is every operation it was asked. */
  function held(host: Partial<Host> = {}) {
    const reached: string[] = [];
    const side = { own: good as ClawtrateState | null, shown: good as ClawtrateState | null };
    const all: Host = {
      signIn: async () => ({ kind: "failed" }),
      disconnect: async (_id, _reviewed, confirm) => ({
        kind: (await confirm({ waiting: 0 })) ? "disconnected" : "cancelled",
      }),
      forget: async (_id, _reviewed, confirm) => ({
        kind: (await confirm({ waiting: 0 })) ? "removed-here" : "cancelled",
      }),
      ...host,
    };
    const commands = googleCommands({
      host: () => ({
        signIn: (...given) => (reached.push("signIn"), all.signIn(...given)),
        disconnect: (...given) => (reached.push("disconnect"), all.disconnect(...given)),
        forget: (...given) => (reached.push("forget"), all.forget(...given)),
      }),
      own: () => side.own,
      shown: () => side.shown,
    });
    return { reached, side, commands };
  }
  const page = () => true;

  it("#4249: reaches Google's operations only while every condition holds, each on its own", async () => {
    /** Those a press on the connection drawn next can still be taken after. */
    const moved = [
      "not connected",
      "another target",
      "another welcome",
      "another target shown",
      "another welcome shown",
    ];
    const refused: [string, { own?: ClawtrateState | null; shown?: ClawtrateState | null }][] = [
      ["no engine of its own", { own: null }],
      ["no state shown", { shown: null }],
      ["not connected", { own: connection({ status: "reconnecting" }) }],
      ["not its owner there", { own: notOwner }],
      ["another engine", { own: connection({ gatewayId: "other" }) }],
      ["another target", { own: connection({ target: 9 }) }],
      ["another welcome", { own: connection({ hello: 4 }) }],
      ["another engine shown", { shown: connection({ gatewayId: "other" }) }],
      ["another target shown", { shown: connection({ target: 9 }) }],
      ["another welcome shown", { shown: connection({ hello: 4 }) }],
    ];
    for (const [why, change] of refused) {
      const a = held();
      Object.assign(a.side, change);
      expect(await a.commands.answer(SIGN_IN, page), why).toEqual({
        kind: moved.includes(why) ? "moved" : "failed",
      });
      expect(await a.commands.answer(ASK, page), why).toEqual({ kind: "failed" });
      expect(a.reached, why).toEqual([]);
    }
    const other = held();
    expect(await other.commands.answer(SIGN_IN, () => false)).toEqual({ kind: "failed" });
    expect(await other.commands.answer(ASK, () => false)).toEqual({ kind: "failed" });
    expect(other.reached).toEqual([]);
    // And with all of them, it does.
    const a = held();
    await a.commands.answer(SIGN_IN, page);
    expect(await a.commands.answer(ASK, page)).toMatchObject({ kind: "ask" });
    expect(a.reached).toEqual(["signIn", "disconnect"]);
  });

  it("#4249: the same changes end a sign-in under way and forget the question open", async () => {
    // The engine's own connection going is nobody's cancel.
    const changes: {
      own?: ClawtrateState;
      shown?: ClawtrateState;
      page?: false;
      ends: "cancelled" | "failed";
    }[] = [
      { own: connection({ status: "reconnecting" }), ends: "failed" },
      { own: notOwner, ends: "failed" },
      { own: connection({ hello: 4 }), ends: "failed" },
      { shown: connection({ gatewayId: "other" }), ends: "cancelled" },
      { page: false, ends: "cancelled" },
    ];
    for (const change of changes) {
      let stop: AbortSignal | undefined;
      const a = held({
        signIn: (_request, _destination, signal) => {
          stop = signal;
          return new Promise((resolve) =>
            signal.addEventListener("abort", () => resolve({ kind: "cancelled" })),
          );
        },
      });
      let open = true;
      const going = a.commands.answer(SIGN_IN, () => open);
      const question = await a.commands.answer(ASK, () => open);
      if (question.kind !== "ask") throw new Error();
      a.commands.check();
      expect(stop!.aborted).toBe(false);
      if (change.own) a.side.own = change.own;
      if (change.shown) a.side.shown = change.shown;
      if (change.page === false) open = false;
      a.commands.check();
      expect(await going).toEqual({ kind: change.ends });
      // Back as it was: the question is still gone.
      a.side.own = a.side.shown = good;
      open = true;
      const answer = { type: "googleRemovalAnswer", id: question.id, yes: true } as const;
      expect(await a.commands.answer(answer, () => open)).toEqual({ kind: "failed" });
    }
  });

  it("#4249: a sign-in the person cancelled stays cancelled, though the engine's connection goes after", async () => {
    const ended = Promise.withResolvers<void>();
    const a = held({
      signIn: async () => {
        await ended.promise;
        return { kind: "cancelled" };
      },
    });
    const going = a.commands.answer(SIGN_IN, page);
    const cancel = { type: "googleSignInCancel", stamp: STAMP } as const;
    expect(await a.commands.answer(cancel, page)).toEqual({ kind: "ending" });
    a.side.own = connection({ status: "reconnecting" });
    a.commands.check();
    ended.resolve();
    expect(await going).toEqual({ kind: "cancelled" });
  });

  it("#4249: a page that took the first one's place can neither cancel its sign-in nor answer its question", async () => {
    let stop: AbortSignal | undefined;
    const a = held({
      signIn: (_request, _destination, signal) => {
        stop = signal;
        return new Promise(() => {});
      },
    });
    let first = true;
    void a.commands.answer(SIGN_IN, () => first);
    const question = await a.commands.answer(ASK, () => first);
    if (question.kind !== "ask") throw new Error();
    first = false;
    // Before the host has looked again.
    expect(await a.commands.answer({ type: "googleSignInCancel", stamp: STAMP }, page)).toEqual({
      kind: "failed",
    });
    expect(stop!.aborted).toBe(false);
    expect(
      await a.commands.answer({ type: "googleRemovalAnswer", id: question.id, yes: true }, page),
    ).toEqual({ kind: "failed" });
  });

  it("#4249: only a result's kind, its account and the list's number reach the window, and an error's words never do", async () => {
    const secret = "https://accounts.google.com/?code=never-shown";
    const more = held({
      signIn: async () =>
        ({ kind: "connected", connectionId: "desk", address: secret }) as {
          kind: "connected";
          connectionId: string;
        },
    });
    expect(await more.commands.answer(SIGN_IN, page)).toEqual({
      kind: "connected",
      connectionId: "desk",
      reviewed: 7,
    });
    const fails = held({
      signIn: async () => {
        throw new Error(secret);
      },
      disconnect: async (_id, _reviewed, confirm) => {
        await confirm({ waiting: 0 });
        throw new Error(secret);
      },
    });
    expect(await fails.commands.answer(SIGN_IN, page)).toEqual({ kind: "failed" });
    // It ended: the next press starts afresh.
    await fails.commands.answer(SIGN_IN, page);
    expect(fails.reached).toEqual(["signIn", "signIn"]);
    const question = await fails.commands.answer(ASK, page);
    if (question.kind !== "ask") throw new Error();
    expect(
      await fails.commands.answer(
        { type: "googleRemovalAnswer", id: question.id, yes: true },
        page,
      ),
    ).toEqual({ kind: "failed" });
  });

  it("#4018: a removal whose answer was lost is not known, and never said to have failed", async () => {
    const a = held({
      disconnect: async (_id, _reviewed, confirm) => {
        await confirm({ waiting: 0 });
        throw Object.assign(new Error("lost"), { name: "OutcomeUnknownError" });
      },
    });
    const question = await a.commands.answer(ASK, page);
    if (question.kind !== "ask") throw new Error();
    expect(
      await a.commands.answer({ type: "googleRemovalAnswer", id: question.id, yes: true }, page),
    ).toEqual({ kind: "unknown" });
  });

  it("#4018: a new question forgets the one before, though it is refused or the one before is still being asked", async () => {
    const answered: boolean[] = [];
    const slow = Promise.withResolvers<void>();
    let waits = false;
    const a = held({
      disconnect: async (_id, _reviewed, confirm) => {
        if (waits) await slow.promise;
        const yes = await confirm({ waiting: 0 });
        answered.push(yes);
        return { kind: yes ? "disconnected" : "cancelled" };
      },
    });
    const first = await a.commands.answer(ASK, page);
    if (first.kind !== "ask") throw new Error();
    // Refused: no such account. The question before it goes all the same.
    expect(await a.commands.answer({ ...ASK, connectionId: "gone" }, page)).toEqual({
      kind: "failed",
    });
    expect(
      await a.commands.answer({ type: "googleRemovalAnswer", id: first.id, yes: true }, page),
    ).toEqual({ kind: "failed" });
    // One still being asked when the next comes is never shown, and ends as a no.
    waits = true;
    const late = a.commands.answer(ASK, page);
    waits = false;
    const next = await a.commands.answer({ ...ASK, action: "forget" }, page);
    slow.resolve();
    expect(await late).toEqual({ kind: "failed" });
    if (next.kind !== "ask") throw new Error();
    expect(
      await a.commands.answer({ type: "googleRemovalAnswer", id: next.id, yes: true }, page),
    ).toEqual({ kind: "removed-here" });
    await vi.waitFor(() => expect(answered).toEqual([false, false]));
  });
});
