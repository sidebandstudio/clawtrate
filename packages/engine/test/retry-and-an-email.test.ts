// An email a run asked to send, and that run tried again after a usage limit (#4233): one email,
// one card that can be answered, and never sent twice. Nor is one Gmail never confirmed asked about
// again in its run. And a draft a run saved in Gmail (#4504): the retry saves no second one. Against
// a whole engine on a manual clock and a stand-in for Google: the test calls the tools as the
// agent's program would, the run stops on
// a usage limit when the test says, and the person has it tried again.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ScriptedAgent, type AgentAdapter, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { signInGoogle } from "../../../apps/desktop/src/host/google.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { EngineRecord, startEngine } from "../src/index.ts";
import { ACCESS_CARD, OUTCOME_WAIT_MS } from "../src/tools/google-send.ts";
import type { MailSend } from "../src/wire/frames.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { googleServer, subjectRead } from "./google-server.ts";
import { manualClock, owner, SECRET, type Frame, type Peer } from "./socket.ts";

// No app may schedule a retry yet; this test's owner may.
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  return {
    ...real,
    commandScope: (kind: string) =>
      kind === "turn.retry.schedule" || kind === "turn.retry.move"
        ? "operate"
        : real.commandScope(kind),
  };
});

const MINUTE = 60_000;
const DESK = "desk@example.com";
const EMAIL = {
  to: ["ferry@example.com", "pier@example.com"],
  cc: ["crew@example.com"],
  bcc: ["log@example.com"],
  subject: "Hours",
  body: "Open at noon.",
};

const SENT = { text: `Sent the email from ${DESK}. Gmail confirmed it.`, error: false };
const DECLINED = {
  text: "The person chose not to send this email. Nothing was sent.",
  error: false,
};
const UNKNOWN = {
  text: `Gmail did not confirm whether the email from ${DESK} was sent. It may have gone. Don't send it again.`,
  error: true,
};
const CARD_CLOSED = "That question is no longer open.";

type Card = { turnId: string; requestId: string; status: string; mail: MailSend };
type Told = { text: string; error: boolean };

/** What `look` gives once it no longer throws: asked often, and given up on only by the test. */
const soon = <T>(look: () => T | Promise<T>): Promise<T> =>
  vi.waitFor(look, { interval: 10, timeout: 20_000 });

/** A gate: what waits at it goes on once it opens, and `reached` once something waits. */
function gate() {
  const reached = Promise.withResolvers<void>();
  const open = Promise.withResolvers<void>();
  const wait = () => (reached.resolve(), open.promise);
  return { wait, reached: reached.promise, open: () => open.resolve() };
}

/**
 * An engine with a ready bot, Ada, that may ask to send from the owner's account. `steps`, what
 * each of its runs does before it waits.
 */
async function engine({ permissions = "full", steps = [] as ScriptStep[] } = {}) {
  const remote = await googleServer();
  onTestFinished(remote.close);
  remote.fake.address = DESK;
  const google = { ...remote.google, groups: ["mail"] as const };
  const home = join(tempDir("engine-retry-email-"), "home");
  const clock = manualClock();
  clock.advance(60 * MINUTE);

  // Every run waits until the test ends it.
  let session: { url: string; bearerToken: string } | undefined;
  let limit: string | undefined;
  let interrupt = async (): Promise<void> => {};
  const script: ScriptStep[] = [...steps, { type: "pause", ms: 1 }];
  // It takes a message into the run at work.
  const capabilities = { canSteer: true };
  const adapter: AgentAdapter = {
    kind: "scripted",
    capabilities: () => new ScriptedAgent({ turns: [], capabilities }).capabilities(),
    async openSession(input) {
      const sleep = () => new Promise<void>(() => {});
      const turns = Array.from({ length: 10 }, () => script);
      const opened = await new ScriptedAgent({ turns, clock: { sleep }, capabilities }).openSession(
        input,
      );
      return {
        // An interrupt under a limit ends the turn as the limit does.
        subscribe: (listener) =>
          opened.subscribe((event) =>
            listener(
              limit !== undefined && event.type === "turn_ended"
                ? {
                    type: "turn_ended",
                    turnId: event.turnId,
                    outcome: "failed",
                    failure: { kind: "usage_limit", resetsAt: limit },
                  }
                : event,
            ),
          ),
        startTurn(turn) {
          session = input.toolServer;
          interrupt = () => opened.interruptTurn();
          return opened.startTurn(turn);
        },
        steerTurn: (steer) => opened.steerTurn(steer),
        interruptTurn: () => opened.interruptTurn(),
        respond: (answer) => opened.respond(answer),
        close: () => opened.close(),
      };
    },
  };

  let me!: Peer;
  let close = async (): Promise<void> => {};
  const start = async () => {
    const running = await startEngine({
      home,
      ownerSecret: SECRET,
      agents: new Map([["codex", adapter]]),
      env: {},
      clock,
      google,
    });
    close = () => running.close();
    me = await owner(running.port);
    await asked("call", "connection.understands", { mail: true, mailFiles: true });
  };
  onTestFinished(() => close());

  let ids = 0;
  /** What the engine answers one frame of the owner's. */
  const answered = async (t: string, kind: string, payload: Frame): Promise<Frame> => {
    const id = `${t}-${++ids}`;
    me.send({ t, id, kind, payload });
    for (;;) {
      const frame = await me.next();
      if (frame.id === id) return frame;
    }
  };
  const asked = async (t: string, kind: string, payload: Frame): Promise<Frame> => {
    const answer = await answered(t, kind, payload);
    expect(answer.ok, `${kind}: ${String(answer.reason)}`).toBe(true);
    return answer;
  };
  const command = async (kind: string, payload: Frame) =>
    (await asked("command", kind, payload)).made as string[];
  /** The first frame of `stream` as it is now. */
  const shown = async (stream: string, taskId?: string): Promise<Frame> => {
    const of = { stream, ...(taskId !== undefined && { taskId }) };
    me.send({ t: "follow", ...of });
    let frame: Frame;
    do frame = await me.next();
    while (frame.t !== (stream === "shell" ? "shell" : "task.snapshot"));
    me.send({ t: "unfollow", ...of });
    return frame;
  };

  await start();
  const [botId] = (await command("bot.create", {
    name: "Ada",
    job: "",
    agent: "codex",
    permissions,
  })) as [string];
  await soon(async () =>
    expect((await shown("shell")).bots).toContainEqual(
      expect.objectContaining({ id: botId, status: "ready" }),
    ),
  );
  const signIn = (request: Parameters<typeof signInGoogle>[1]) =>
    signInGoogle(
      { call: async (kind, payload) => (await asked("call", kind, payload)).value },
      request,
      { remote: false },
      new AbortController().signal,
      remote.browser,
    );
  await signIn({ kind: "connection.connect", groups: ["mail"] });
  /** The id of the account now at `address`. */
  const accountAt = async (address: string) =>
    String(
      ((await shown("shell")).connections as Frame[]).find((each) => each.address === address)!.id,
    );
  const connectionId = await accountAt(DESK);
  const grant = async (mode: "ask" | "allow" | "off", capability = "send", of = connectionId) => {
    const reviewed = (await shown("shell")).sequence;
    await command("grant.set", { connectionId: of, botId, capability, mode, reviewed });
  };
  await grant("ask");
  const [taskId] = (await command("task.create", { botId })) as [string];

  const turns = async () => (await shown("task", taskId)).turns as Frame[];
  const cards = async (): Promise<Card[]> =>
    ((await shown("task", taskId)).requests as Frame[]).map((each) => ({
      turnId: String(each.turnId),
      requestId: String(each.id),
      status: String(each.status),
      mail: (each.action as { mail: MailSend }).mail,
    }));
  /** The task's newest run, once it works. */
  const working = (count: number) =>
    soon(async () => {
      const held = await turns();
      expect(held).toHaveLength(count);
      expect(held.at(-1)!.status).toBe("running");
      expect(session).toBeDefined();
      return String(held.at(-1)!.id);
    });
  const run = async () => {
    const before = (await turns()).length;
    session = undefined;
    await command("message.send", { taskId, text: "Tell the ferry our hours" });
    return working(before + 1);
  };
  /** The usage limit, now: the run ends, and the calls its program left open go on. */
  const stopOnLimit = async () => {
    limit = new Date(clock.now() + MINUTE).toISOString();
    await interrupt();
    await soon(async () => expect((await turns()).at(-1)!.status).toBe("failed"));
    limit = undefined;
  };
  /** The run tried again at the reset. */
  const retry = async () => {
    const held = await turns();
    const turnId = String(held.at(-1)!.id);
    await command("turn.retry.schedule", { turnId });
    session = undefined;
    clock.advance(MINUTE);
    const tried = await working(held.length + 1);
    expect((await turns()).at(-1)).toMatchObject({ retryOf: turnId });
    return tried;
  };
  /** The bot moved to another subscription, and the run tried again there at once. */
  const move = async (subscriptionId: string) => {
    const held = await turns();
    session = undefined;
    await command("turn.retry.move", { turnId: String(held.at(-1)!.id), subscriptionId });
    return working(held.length + 1);
  };
  /** The person writes while the run works, and its agent takes the message. */
  const says = async (text: string) => {
    const { length } = await turns();
    await command("message.send", { taskId, text });
    await soon(async () =>
      expect(((await shown("task", taskId)).messages as Frame[]).at(-1)).toMatchObject({
        text,
        status: "steered",
        handed: true,
      }),
    );
    expect(await turns()).toHaveLength(length);
  };
  /** One call of a tool in the run that works now, left open until it is answered. */
  const call = async (email: Frame = EMAIL, name = "send_gmail"): Promise<Told> => {
    const { url, bearerToken } = session!;
    const mcp = new Client({ name: "test", version: "1" });
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${bearerToken}` } },
      }),
    );
    onTestFinished(() => mcp.close());
    const result = await mcp.callTool({
      name,
      arguments: { account: DESK, ...email },
    });
    const text = (result.content as { text: string }[])[0]?.text ?? "";
    return { text, error: result.isError === true };
  };
  /** A call that asks with a new card, and the card. */
  const asks = async (email: Frame = EMAIL) => {
    const before = (await cards()).length;
    const told = call(email);
    // One a restart cuts off is answered by nobody.
    told.catch(() => {});
    const card = await soon(async () => {
      const held = await cards();
      expect(held).toHaveLength(before + 1);
      expect(held.at(-1)).toMatchObject({ status: "open", mail: { state: "waiting" } });
      return held.at(-1)!;
    });
    return { card, told };
  };
  const answer = ({ turnId, requestId, mail }: Card, optionId: string) =>
    answered("command", "request.answer", {
      turnId,
      requestId,
      answer: { optionId },
      ...(optionId === "send" && { digest: mail.digest }),
    });
  const send = async (card: Card) => expect(await answer(card, "send")).toMatchObject({ ok: true });

  return {
    fake: remote.fake,
    home,
    /** Writes `text` at `name` in Ada's folder; without it, removes the file. */
    write: (name: string, text?: string) =>
      text === undefined
        ? rmSync(join(home, "bots", botId, name))
        : writeFileSync(join(home, "bots", botId, name), text),
    clock,
    run,
    limit: stopOnLimit,
    retry,
    move,
    says,
    call,
    asks,
    cards,
    answer,
    send,
    grant,
    command,
    signIn,
    accountAt,
    connectionId,
    taskId,
    turns,
    items: async () => (await shown("task", taskId)).items as Frame[],
    requests: async () => (await shown("task", taskId)).requests as Frame[],
    states: async () => (await cards()).map((each) => each.mail.state),
    /** A call that asks, and the email it asked for sent. */
    async sends(email: Frame = EMAIL) {
      const { card, told } = await asks(email);
      await send(card);
      expect(await told).toEqual(SENT);
      return card;
    },
    disconnect: async () => {
      const reviewed = (await shown("shell")).sequence;
      const of = { connectionId, reviewed };
      const question = await asked("call", "connection.disconnect.ask", {
        ...of,
        action: "disconnect",
      });
      const { confirmation } = question.value as Frame;
      await asked("call", "connection.disconnect", { ...of, confirmation, confirmed: true });
    },
    /** How many attempts the account's access history holds. */
    history: async () =>
      (
        (await asked("read", "connection.log", { connectionId })).value as {
          entries: { outcome: string }[];
        }
      ).entries.map((each) => each.outcome),
    log: async () => (await asked("read", "connection.log", { connectionId })).value,
    async restart(between: () => void = () => {}) {
      await close();
      between();
      await start();
    },
  };
}

type Engine = Awaited<ReturnType<typeof engine>>;

/** The retry's call puts up one new card, which sends the email once the person says so. */
async function asksAgain(e: Engine, email: Frame = EMAIL) {
  const before = await e.cards();
  const sent = e.fake.sent.length;
  const { card, told } = await e.asks(email);
  expect(card.turnId).toBe(String((await e.turns()).at(-1)!.id));
  // The earlier cards stay as they were, and take no Send.
  expect((await e.cards()).slice(0, -1)).toEqual(before);
  for (const each of before)
    expect(await e.answer(each, "send")).toMatchObject({ ok: false, reason: CARD_CLOSED });
  // No yes came with it: nothing goes until this card has its own.
  expect(e.fake.sent).toHaveLength(sent);
  await e.send(card);
  expect(await told).toEqual(SENT);
  expect(e.fake.sent).toHaveLength(sent + 1);
}

/** As `asksAgain`, and only that once: the next retry finds that the email went. */
async function asksOnceMore(e: Engine, email: Frame = EMAIL) {
  await asksAgain(e, email);
  await e.limit();
  await e.retry();
  await tells(e, SENT, email);
}

/** The outcomes with refusals side by side as one: the same again within an hour is one entry. */
const runs = (outcomes: string[]) =>
  outcomes.filter((each, at) => each !== "blocked" || outcomes[at + 1] !== "blocked");

/**
 * The call is told `told` with no new card and nothing sent. The account's history gets a row only
 * for a refusal.
 */
async function tells(e: Engine, told: Told, email: Frame = EMAIL) {
  const before = await e.cards();
  const [api, history] = [e.fake.api.length, await e.history()];
  expect(await e.call(email)).toEqual(told);
  expect(await e.cards()).toEqual(before);
  expect(e.fake.api).toHaveLength(api);
  expect(runs(await e.history())).toEqual(runs(told.error ? ["blocked", ...history] : history));
}

describe("what a retried run does about an email the run before it asked to send (#4233)", () => {
  it("#4233: a card the limit closed before anyone answered is asked again below it", async () => {
    const e = await engine();
    await e.run();
    const { card, told } = await e.asks();
    await e.limit();
    expect((await told).error).toBe(true);
    expect(await e.answer(card, "send")).toMatchObject({ ok: false, reason: CARD_CLOSED });
    await e.retry();
    await asksOnceMore(e);
    expect(await e.states()).toEqual(["waiting", "sent"]);
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: an email approved but not yet with Gmail is stopped, and asked again once that is known", async () => {
    const e = await engine();
    // A sign-in about to end is renewed before each use, and Google holds that.
    e.fake.expires = 30;
    await e.signIn({
      kind: "connection.reconnect",
      connectionId: e.connectionId,
      groups: ["mail"],
    });
    const renewing = gate();
    e.fake.beforeRefresh = renewing.wait;
    await e.run();
    const { card, told } = await e.asks();
    await e.send(card);
    await renewing.reached;
    await e.limit();
    await e.retry();
    e.fake.expires = 3600;
    // The retry waits while the first email may still go, with no card meanwhile.
    const waits = heldWaits();
    const again = e.call();
    await soon(() => expect(waits.held).toHaveLength(1));
    expect(await e.states()).toEqual(["sending"]);
    renewing.open();
    expect(await told).toEqual({
      text: "This was stopped before the email went, so it was not sent.",
      error: true,
    });
    await soon(async () => expect(await e.states()).toEqual(["not-sent", "waiting"]));
    expect(e.fake.sent).toHaveLength(0);
    await e.send((await e.cards())[1]!);
    expect(await again).toEqual(SENT);
    expect(e.fake.sent).toHaveLength(1);
  });

  for (const [what, state, told] of [
    ["sent it", "sent", SENT],
    ["did not confirm it", "unconfirmed", UNKNOWN],
    ["refused it", "not-sent", undefined],
  ] as const)
    it(`#4233: an email with Gmail at the limit is waited for, and once Gmail ${what} the retry ${told ? "is told so" : "asks again"}`, async () => {
      const e = await engine();
      const answering = gate();
      e.fake.beforeApi = answering.wait;
      await e.run();
      const first = await e.asks();
      await e.send(first.card);
      await answering.reached;
      await e.limit();
      await e.retry();
      const waits = heldWaits();
      const again = e.call();
      await soon(() => expect(waits.held).toHaveLength(1));
      expect(await e.states()).toEqual(["sending"]);
      if (state === "unconfirmed") e.fake.dropSend = true;
      if (state === "not-sent") e.fake.apiStatus = 400;
      answering.open();
      await first.told;
      if (told) {
        expect(await again).toEqual(told);
        expect(await e.states()).toEqual([state]);
        expect(e.fake.sent).toHaveLength(1);
        return;
      }
      await soon(async () => expect(await e.states()).toEqual([state, "waiting"]));
      e.fake.apiStatus = 200;
      await e.send((await e.cards())[1]!);
      expect(await again).toEqual(SENT);
      expect(e.fake.sent).toHaveLength(1);
    });

  it("#4233: an email still with Gmail when the wait ends is unknown to the retry, however often it asks, until Gmail answers", async () => {
    const e = await engine();
    const answering = gate();
    e.fake.beforeApi = answering.wait;
    await e.run();
    const first = await e.asks();
    await e.send(first.card);
    await answering.reached;
    await e.limit();
    await e.retry();
    for (let asked = 0; asked < 2; asked += 1) {
      const waits = heldWaits();
      const again = e.call();
      await soon(() => expect(waits.held).toHaveLength(1));
      waits.held[0]!();
      expect(await again).toEqual(UNKNOWN);
      waits.restore();
    }
    expect(await e.states()).toEqual(["sending"]);
    answering.open();
    expect(await first.told).toEqual(SENT);
    await tells(e, SENT);
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: an email that went is not asked about again, and the bot is told it was sent", async () => {
    const e = await engine();
    await e.run();
    await e.sends();
    await e.limit();
    await e.retry();
    await tells(e, SENT);
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: an email the person turned down is not asked about again, by Don't send or a skip", async () => {
    const e = await engine();
    await e.run();
    const first = await e.asks();
    expect(await e.answer(first.card, "decline")).toMatchObject({ ok: true });
    expect(await first.told).toEqual(DECLINED);
    const other = { ...EMAIL, subject: "Tides" };
    const second = await e.asks(other);
    const { turnId, requestId } = second.card;
    await e.command("request.skip", { turnId, requestId });
    expect(await second.told).toEqual(DECLINED);
    await e.limit();
    await e.retry();
    await tells(e, DECLINED);
    await tells(e, DECLINED, other);
    expect(e.fake.sent).toHaveLength(0);
  });

  it("#4233: a card skipped as its call ended counts as turned down", async () => {
    const e = await engine();
    await e.run();
    const { card, told } = await e.asks();
    // The skip is in the record, and what the call would write of it never gets there.
    const spy = failing((command) => command.payload.state === "declined");
    await e.command("request.skip", { turnId: card.turnId, requestId: card.requestId });
    await told;
    await e.limit();
    await e.restart(() => spy.mockRestore());
    expect(await e.cards()).toMatchObject([{ status: "skipped", mail: { state: "waiting" } }]);
    await e.retry();
    await tells(e, DECLINED);
  });

  it("#4233: an email Gmail refused is asked again", async () => {
    const e = await engine();
    e.fake.apiStatus = 400;
    await e.run();
    const { card, told } = await e.asks();
    await e.send(card);
    expect((await told).text).toBe(
      `Gmail refused to send the email from ${DESK}, so it was not sent.`,
    );
    await e.limit();
    e.fake.apiStatus = 200;
    await e.retry();
    await asksOnceMore(e);
    expect(await e.states()).toEqual(["not-sent", "sent"]);
  });

  it("#4233: an email a newer one took the place of is asked again, and the newer one is not", async () => {
    const e = await engine();
    await e.run();
    const { told } = await e.asks();
    const newer = { ...EMAIL, subject: "New hours" };
    await e.sends(newer);
    expect((await told).text).toBe("You asked to send a newer email, so this one was not sent.");
    await e.limit();
    await e.retry();
    await tells(e, SENT, newer);
    await asksAgain(e);
    expect(e.fake.sent.map(subjectRead)).toEqual(["New hours", "Hours"]);
  });

  it("#4233: an email whose answer from Gmail was lost is unknown for the whole retry, also when it went once before", async () => {
    const e = await engine();
    await e.run();
    await e.sends();
    e.fake.dropSend = true;
    const { card, told } = await e.asks();
    await e.send(card);
    expect(await told).toEqual(UNKNOWN);
    e.fake.dropSend = false;
    await e.limit();
    await e.retry();
    for (let asked = 0; asked < 3; asked += 1) await tells(e, UNKNOWN);
    // Another email is not held by it.
    await asksAgain(e, { ...EMAIL, subject: "Tides" });
  });

  it("#4233: an email closed as Send was turned off is refused while it is off, and asked again once it is back", async () => {
    const e = await engine();
    await e.run();
    const { told } = await e.asks();
    await e.grant("off");
    expect(await told).toEqual({
      text: "Not sent. Sending was turned off for Ada.",
      error: true,
    });
    await e.limit();
    await e.retry();
    expect(await e.call()).toEqual({
      text: `No Google account lets you send Gmail. Only the owner can let this bot ask to send. Each email needs approval. ${ACCESS_CARD.button}`,
      error: true,
    });
    expect(await e.states()).toEqual(["refused"]);
    await e.grant("ask");
    await asksOnceMore(e);
    expect(await e.states()).toEqual(["refused", "sent"]);
  });

  it("#4233: an email closed as its account was disconnected is refused while it is gone, and asked again once it is back", async () => {
    const e = await engine();
    await e.run();
    const { told } = await e.asks();
    await e.disconnect();
    expect((await told).error).toBe(true);
    await e.limit();
    await e.retry();
    expect(await e.call()).toEqual({
      text: `No Google account lets you send Gmail. Only the owner can let this bot ask to send. Each email needs approval. ${ACCESS_CARD.button}`,
      error: true,
    });
    expect(await e.states()).toEqual(["refused"]);
    await e.signIn({
      kind: "connection.reconnect",
      connectionId: e.connectionId,
      groups: ["mail"],
    });
    await e.grant("ask");
    await asksOnceMore(e);
  });
});

describe("an email that was answered before a retry (#4233)", () => {
  it("#4233: once sent, the bot is told so with Send off or the account gone since", async () => {
    const e = await engine();
    await e.run();
    await e.sends();
    await e.sends();
    await e.limit();
    await e.grant("off");
    await e.retry();
    await tells(e, SENT);
    await e.disconnect();
    await tells(e, SENT);
    expect(e.fake.sent).toHaveLength(2);
  });

  it("#4233: a message the person sends themselves asks again, also when the same email went before", async () => {
    const e = await engine();
    await e.run();
    await e.sends();
    await e.limit();
    await e.run();
    await asksAgain(e);
    // Nor does it look back once a retry was told of the first.
    await e.limit();
    await e.retry();
    await tells(e, SENT);
    await e.limit();
    await e.run();
    await asksAgain(e);
    expect(e.fake.sent).toHaveLength(3);
  });

  it("#4233: the same email sent twice on purpose is found once for each, and a third asks", async () => {
    const e = await engine();
    await e.run();
    await e.sends();
    await e.sends();
    await e.limit();
    await e.retry();
    await tells(e, SENT);
    await tells(e, SENT);
    await asksAgain(e);
    expect(e.fake.sent).toHaveLength(3);
  });

  it("#4233: an email sent once and turned down once gives the retry each answer once, sent first", async () => {
    const e = await engine();
    await e.run();
    const { card, told } = await e.asks();
    await e.answer(card, "decline");
    await told;
    await e.sends();
    await e.limit();
    await e.retry();
    await tells(e, SENT);
    await tells(e, DECLINED);
    await asksAgain(e);
  });

  it("#4233: two retries in a row each find what every run before them did", async () => {
    const e = await engine();
    await e.run();
    await e.asks();
    await e.limit();
    // The first retry asks again and its email goes; the second finds that one.
    await e.retry();
    await asksAgain(e);
    await e.limit();
    await e.retry();
    await tells(e, SENT);
    await e.limit();
    await e.retry();
    await tells(e, SENT);
    expect(await e.states()).toEqual(["waiting", "sent"]);
    expect(e.fake.sent).toHaveLength(1);
  });

  const others: [string, Frame][] = [
    ["another recipient", { to: ["ferry@example.com", "dock@example.com"] }],
    ["its recipients in another order", { to: ["pier@example.com", "ferry@example.com"] }],
    ["another Cc", { cc: ["mate@example.com"] }],
    ["another Bcc", { bcc: ["mate@example.com"] }],
    ["a name moved from Cc to Bcc", { cc: [], bcc: ["crew@example.com", "log@example.com"] }],
    ["one letter more in the subject", { subject: "Hours." }],
    ["one letter in another case in the text", { body: "open at noon." }],
  ];
  it("#4233: an email with any one difference is another email, with its own card", async () => {
    const e = await engine();
    await e.run();
    await e.sends();
    await e.limit();
    await e.retry();
    for (const [what, change] of others) {
      const { told } = await e.asks({ ...EMAIL, ...change });
      expect((await e.cards()).at(-1)!.mail, what).toMatchObject(change);
      // The next one takes its place, unanswered.
      void told;
    }
    expect(await e.states()).toEqual(["sent", ...others.slice(1).map(() => "voided"), "waiting"]);
    // None of them stands for the one that went.
    expect(await e.call()).toEqual(SENT);
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: with someone else's words in the run, the retry is refused as ever and told nothing of the email", async () => {
    const e = await engine();
    await e.run();
    await e.sends();
    await e.limit();
    await e.retry();
    await tells(e, SENT);
    await e.limit();
    // A stand-in for someone else's words, written into the run's message, as no team exists yet.
    await e.restart(() => {
      const db = new DatabaseSync(join(e.home, "record.sqlite"));
      db.prepare("UPDATE messages SET person_id = 'someone-else' WHERE role = 'person'").run();
      db.close();
    });
    await e.retry();
    const told = await e.call();
    expect(told).toEqual({
      text: "Not everything said in this task is known to be from the person who connected the Google accounts you have access to, so you may not send Gmail here. They can ask you in a new chat with you.",
      error: true,
    });
    expect(await e.states()).toEqual(["sent"]);
  });

  it("#4233: the same email from another account is another email", async () => {
    const e = await engine();
    await e.run();
    await e.sends();
    await e.limit();
    e.fake.address = "harbour@example.com";
    await e.signIn({
      kind: "connection.reconnect",
      connectionId: e.connectionId,
      groups: ["mail"],
    });
    await e.retry();
    const other = { ...EMAIL, account: "harbour@example.com" };
    const { card, told } = await e.asks(other);
    expect(card.mail.from).toBe("harbour@example.com");
    await e.send(card);
    const went = { ...SENT, text: SENT.text.replace(DESK, "harbour@example.com") };
    expect(await told).toEqual(went);
    await e.limit();
    await e.retry();
    await tells(e, went, other);
    expect(e.fake.sent).toHaveLength(2);
  });
});

describe("an email's files and a retry (#4176)", () => {
  const WITH_FILES = { ...EMAIL, files: ["report.csv"] };

  it("#4176: the same words and files that went tell the retry so, and the same name with other bytes asks afresh", async () => {
    const e = await engine();
    e.write("report.csv", "rack,used\nA,61%\n");
    await e.run();
    const card = await e.sends(WITH_FILES);
    expect(card.mail.files).toMatchObject([{ name: "report.csv" }]);
    await e.limit();
    await e.retry();
    await tells(e, SENT, WITH_FILES);
    // The same words with no files are another email.
    const bare = await e.asks(EMAIL);
    expect(bare.card.mail.files).toBeUndefined();
    expect(await e.answer(bare.card, "decline")).toMatchObject({ ok: true });
    expect(await bare.told).toEqual(DECLINED);
    e.write("report.csv", "rack,used\nA,62%\n");
    await asksAgain(e, WITH_FILES);
    expect(e.fake.sent).toHaveLength(2);
  });

  it("#4176: a file gone since an email with the same words and names went tells the retry it went; one turned down is told the file is gone", async () => {
    const e = await engine();
    const declined = { ...EMAIL, subject: "Tides", files: ["notes.txt"] };
    e.write("report.csv", "rack,used\nA,61%\n");
    e.write("notes.txt", "High water at six.\n");
    await e.run();
    await e.sends(WITH_FILES);
    const { card, told } = await e.asks(declined);
    expect(await e.answer(card, "decline")).toMatchObject({ ok: true });
    expect(await told).toEqual(DECLINED);
    e.write("report.csv");
    e.write("notes.txt");
    await e.limit();
    await e.retry();
    await tells(e, SENT, WITH_FILES);
    await tells(
      e,
      { text: "notes.txt isn't in your folder. Nothing was sent.", error: true },
      declined,
    );
    expect(e.fake.sent).toHaveLength(1);
  });
});

describe("the person speaks while a retry works (#4233)", () => {
  const TIDES = { ...EMAIL, subject: "Tides" };
  /** One email sent and another turned down, and the limit. */
  const answered = async (e: Engine) => {
    await e.run();
    await e.sends();
    const { card, told } = await e.asks(TIDES);
    await e.answer(card, "decline");
    expect(await told).toEqual(DECLINED);
    await e.limit();
  };

  it("#4233: an email that went, and one turned down, are asked about again once the person writes in the retry", async () => {
    const e = await engine();
    await answered(e);
    await e.retry();
    await e.says("Send that same email once more, and the other one after all.");
    await asksAgain(e);
    await asksAgain(e, TIDES);
    expect(e.fake.sent.map(subjectRead)).toEqual(["Hours", "Hours", "Tides"]);
  });

  it("#4233: what the person wrote in a retry still counts in the next one", async () => {
    const e = await engine();
    await answered(e);
    await e.retry();
    await e.says("Send that same email once more, and the other one after all.");
    await e.limit();
    await e.retry();
    await asksAgain(e);
    await asksAgain(e, TIDES);
    // And what was answered since stands in the one after.
    await e.limit();
    await e.retry();
    await tells(e, SENT);
    await tells(e, SENT, TIDES);
  });

  it("#4233: an email Gmail never confirmed stays unknown to the retry, whatever the person writes in it", async () => {
    const e = await engine();
    await e.run();
    e.fake.dropSend = true;
    const { card, told } = await e.asks();
    await e.send(card);
    await told;
    e.fake.dropSend = false;
    await e.limit();
    await e.retry();
    await e.says("It is not in Sent. Send it again.");
    await tells(e, UNKNOWN);
    expect(e.fake.sent).toHaveLength(1);
  });
});

describe("a run moved to another subscription and tried again at once (#4233)", () => {
  /** A run whose email the person approved; gives the other subscription. */
  const approved = async (e: Engine) => {
    const [work] = await e.command("subscription.add", {
      agent: "codex",
      name: "Work",
      home: tempDir("engine-retry-email-work-"),
    });
    await e.run();
    const { card, told } = await e.asks();
    await e.send(card);
    // The move may cut the call off.
    told.catch(() => {});
    return work!;
  };

  it("#4233: an email that went before the move is not asked about again", async () => {
    const e = await engine();
    const work = await approved(e);
    await soon(async () => expect(await e.states()).toEqual(["sent"]));
    await e.limit();
    await e.move(work);
    await tells(e, SENT);
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: an email with Gmail at the move is never asked about again", async () => {
    const e = await engine();
    e.fake.holdSend = true;
    const work = await approved(e);
    await soon(() => expect(e.fake.sent).toHaveLength(1));
    await e.limit();
    await e.move(work);
    // The move ends the first run's session, and with it the wait for Gmail's answer.
    await soon(async () => expect(await e.states()).toEqual(["unconfirmed"]));
    await tells(e, UNKNOWN);
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: an email not yet with Gmail at the move is stopped, and asked again", async () => {
    const e = await engine();
    e.fake.expires = 30;
    await e.signIn({
      kind: "connection.reconnect",
      connectionId: e.connectionId,
      groups: ["mail"],
    });
    const renewing = gate();
    e.fake.beforeRefresh = renewing.wait;
    const work = await approved(e);
    await renewing.reached;
    await e.limit();
    await e.move(work);
    e.fake.expires = 3600;
    renewing.open();
    await soon(async () => expect(await e.states()).toEqual(["not-sent"]));
    await asksOnceMore(e);
    expect(e.fake.sent).toHaveLength(1);
  });
});

describe("an email Gmail never confirmed, in one run (#4233)", () => {
  it("#4233: it is not asked about again in that run, and the person's own message asks afresh", async () => {
    const e = await engine();
    e.fake.dropSend = true;
    await e.run();
    const { card, told } = await e.asks();
    await e.send(card);
    expect(await told).toEqual(UNKNOWN);
    e.fake.dropSend = false;
    await tells(e, UNKNOWN);
    // Nor once the person speaks in it: only their next message after the run starts afresh.
    await e.says("It is not in Sent. Send it again.");
    await tells(e, UNKNOWN);
    expect(e.fake.sent).toHaveLength(1);
    // What the history keeps of the refusals has nothing of the email.
    const log = JSON.stringify(await e.log());
    for (const words of [...EMAIL.to, ...EMAIL.cc, ...EMAIL.bcc, EMAIL.subject, EMAIL.body])
      expect(log).not.toContain(words);
    // Another email is not held by it.
    await e.sends({ ...EMAIL, subject: "Tides" });
    await e.limit();
    await e.run();
    await asksAgain(e);
  });

  it("#4233: it is not asked about again in a retry whose own card it was, nor in the next", async () => {
    const e = await engine();
    await e.run();
    await e.asks();
    await e.limit();
    await e.retry();
    e.fake.dropSend = true;
    const { card, told } = await e.asks();
    await e.send(card);
    expect(await told).toEqual(UNKNOWN);
    e.fake.dropSend = false;
    await tells(e, UNKNOWN);
    await e.limit();
    await e.retry();
    await tells(e, UNKNOWN);
    expect(e.fake.sent).toHaveLength(1);
  });

  for (const [what, state, drop] of [
    ["never confirms it", "unconfirmed", true],
    ["confirms it", "sent", false],
  ] as const)
    it(`#4233: asked for again while Gmail has it, the call waits, and once Gmail ${what} it ${drop ? "is refused" : "asks for the second"}`, async () => {
      const e = await engine();
      const answering = gate();
      e.fake.beforeApi = answering.wait;
      e.fake.dropSend = drop;
      await e.run();
      const first = await e.asks();
      await e.send(first.card);
      await answering.reached;
      const waits = heldWaits();
      const again = e.call();
      await soon(() => expect(waits.held).toHaveLength(1));
      expect(await e.states()).toEqual(["sending"]);
      answering.open();
      expect(await first.told).toEqual(drop ? UNKNOWN : SENT);
      if (drop) {
        expect(await again).toEqual(UNKNOWN);
        expect(await e.states()).toEqual([state]);
        return;
      }
      // Sent twice on purpose stays twice, each with its own yes.
      await soon(async () => expect(await e.states()).toEqual([state, "waiting"]));
      await e.send((await e.cards())[1]!);
      expect(await again).toEqual(SENT);
      expect(e.fake.sent).toHaveLength(2);
    });
});

describe("an email, a retry and a restart (#4233)", () => {
  for (const [what, become, told] of [
    ["sent", (e, card) => e.send(card), SENT],
    ["turned down", (e, card) => e.answer(card, "decline"), DECLINED],
  ] as [string, (e: Engine, card: Card) => Promise<unknown>, Told][])
    it(`#4233: an email ${what} before a restart is still ${what} to the retry, also when its digest would be another by now`, async () => {
      const e = await engine();
      await e.run();
      const first = await e.asks();
      await become(e, first.card);
      await first.told;
      await e.limit();
      await e.restart(() => {
        const db = new DatabaseSync(join(e.home, "record.sqlite"));
        db.prepare(
          "UPDATE requests SET action_json = json_set(action_json, '$.mail.digest', ?)",
        ).run("0".repeat(64));
        db.close();
      });
      expect((await e.cards())[0]!.mail.digest).toBe("0".repeat(64));
      await e.retry();
      await tells(e, told);
    });

  it("#4233: a card the limit closed is asked again after a restart", async () => {
    const e = await engine();
    await e.run();
    await e.asks();
    await e.limit();
    await e.restart();
    await e.retry();
    await asksOnceMore(e);
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: an email with Gmail when the engine restarts is unknown to the retry", async () => {
    const e = await engine();
    e.fake.holdSend = true;
    await e.run();
    const { card } = await e.asks();
    await e.send(card);
    await soon(() => expect(e.fake.sent).toHaveLength(1));
    await e.limit();
    expect(await e.states()).toEqual(["sending"]);
    await e.restart();
    e.fake.holdSend = false;
    expect(await e.states()).toEqual(["unconfirmed"]);
    await e.retry();
    await tells(e, UNKNOWN);
    await tells(e, UNKNOWN);
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: an email Gmail sent and the engine could not record as sent is unknown to the retry", async () => {
    const e = await engine();
    await e.run();
    const { card, told } = await e.asks();
    const spy = failing((command) => command.payload.state === "sent");
    const later = vi.spyOn(EngineRecord.prototype, "retryLater").mockImplementation(() => {});
    onTestFinished(() => later.mockRestore());
    await e.send(card);
    expect(await told).toEqual(SENT);
    await e.limit();
    await e.retry();
    const waits = heldWaits();
    const again = e.call();
    await soon(() => expect(waits.held).toHaveLength(1));
    waits.held[0]!();
    expect(await again).toEqual(UNKNOWN);
    expect(await e.states()).toEqual(["sending"]);
    expect(spy).toHaveBeenCalled();
    expect(e.fake.sent).toHaveLength(1);
  });

  it("#4233: a retry stopped while its call waits puts up no card, whatever became of the email", async () => {
    const e = await engine();
    const answering = gate();
    e.fake.beforeApi = answering.wait;
    await e.run();
    const first = await e.asks();
    await e.send(first.card);
    await answering.reached;
    await e.limit();
    await e.retry();
    const waits = heldWaits();
    const again = e.call();
    await soon(() => expect(waits.held).toHaveLength(1));
    await e.limit();
    expect(await again).toEqual(UNKNOWN);
    // The person's own message runs next, and the first email is refused by Gmail only now.
    await e.run();
    e.fake.apiStatus = 400;
    answering.open();
    await first.told;
    expect(await e.states()).toEqual(["not-sent"]);
    expect(e.fake.sent).toHaveLength(0);
  });
});

const DRAFT = {
  to: ["ferry@example.com", "pier@example.com"],
  cc: ["crew@example.com"],
  subject: "Hours",
  body: "Open at noon.",
};
const SAVED = {
  text: `Saved a draft on ${DESK}. It is not sent. The owner can review and send it in Gmail.`,
  error: false,
};
const MAYBE = {
  text: "Gmail didn't say whether it saved the draft, so check Drafts in Gmail.\nDon't save it again unless the person asks.",
  error: true,
};
const REFUSED = { text: `Google refused the request on ${DESK}.`, error: true };

/** An engine whose bot may save drafts in the owner's account. */
async function drafter(options?: Parameters<typeof engine>[0]) {
  const e = await engine(options);
  await e.grant("allow", "draft");
  const draft = (words: Frame = DRAFT) => e.call(words, "save_gmail_draft");
  return {
    ...e,
    draft,
    /** The call saves one draft in Gmail. */
    async saves(words: Frame = DRAFT) {
      const { length } = e.fake.drafts;
      expect(await draft(words)).toEqual({ ...SAVED, text: expect.any(String) });
      expect(e.fake.drafts).toHaveLength(length + 1);
    },
    /**
     * The call is told `told` and nothing reaches Gmail. The account's history gets a row only for
     * a refusal.
     */
    async told(told: Told, words: Frame = DRAFT) {
      const [api, history] = [e.fake.api.length, await e.history()];
      expect(await draft(words)).toEqual(told);
      expect(e.fake.api).toHaveLength(api);
      expect(runs(await e.history())).toEqual(runs(told.error ? ["blocked", ...history] : history));
    },
    /** The call's draft is saved in Gmail, and its answer is lost. */
    async loses(words: Frame = DRAFT) {
      e.fake.dropDraft = true;
      expect(await draft(words)).toEqual(MAYBE);
      e.fake.dropDraft = false;
    },
    /** The limit, and the run tried again. */
    async again() {
      await e.limit();
      await e.retry();
    },
  };
}

describe("a draft the run before a retry saved in Gmail (#4504)", () => {
  it("#4504: the retry saves no second draft, and the bot gets the answer it had", async () => {
    const e = await drafter();
    await e.run();
    await e.saves();
    await e.again();
    await e.told(SAVED);
    expect(e.fake.drafts).toHaveLength(1);
    // Nor does the retry after it, by the account's address in another case.
    await e.again();
    await e.told(SAVED, { ...DRAFT, account: DESK.toUpperCase() });
    expect(e.fake.drafts).toHaveLength(1);
  });

  it("#4504: a draft with any one difference is another draft, and is saved", async () => {
    const e = await drafter();
    await e.run();
    await e.saves();
    await e.again();
    for (const change of [
      { to: ["ferry@example.com", "dock@example.com"] },
      { to: ["pier@example.com", "ferry@example.com"] },
      { cc: ["mate@example.com"] },
      { to: [...DRAFT.to, ...DRAFT.cc], cc: [] },
      { subject: "Hours." },
      { body: "open at noon." },
    ])
      await e.saves({ ...DRAFT, ...change });
    // None of them stands for the first one, which is still found.
    await e.told(SAVED);
  });

  it("#4504: the same draft on another account is saved, and one on an account renamed since is found", async () => {
    const e = await drafter();
    await e.run();
    await e.saves();
    await e.limit();
    const harbour = "harbour@example.com";
    Object.assign(e.fake, { address: harbour, subject: "another-account" });
    await e.signIn({ kind: "connection.connect", groups: ["mail"] });
    await e.grant("allow", "draft", await e.accountAt(harbour));
    await e.retry();
    await e.saves({ ...DRAFT, account: harbour });
    await e.limit();
    const pier = "pier@example.com";
    e.fake.address = pier;
    await e.signIn({
      kind: "connection.reconnect",
      connectionId: await e.accountAt(harbour),
      groups: ["mail"],
    });
    await e.retry();
    // The same mailbox, so the draft is there.
    await e.told({ ...SAVED, text: SAVED.text.replace(DESK, pier) }, { ...DRAFT, account: pier });
    expect(e.fake.drafts).toHaveLength(2);
  });

  it("#4504: a draft saved twice on purpose is found once for each, and a third is saved", async () => {
    const e = await drafter();
    await e.run();
    await e.saves();
    await e.saves();
    await e.again();
    await e.told(SAVED);
    await e.told(SAVED);
    await e.saves();
    expect(e.fake.drafts).toHaveLength(3);
  });

  it("#4504: a saved draft is found with the permission off, the account gone or the engine restarted since", async () => {
    const e = await drafter();
    await e.run();
    await e.saves();
    await e.saves();
    await e.limit();
    await e.grant("off", "draft");
    await e.restart();
    await e.retry();
    await e.told(SAVED);
    await e.disconnect();
    await e.told(SAVED);
  });

  it("#4504: a run moved to another subscription finds the draft too", async () => {
    const e = await drafter();
    const [work] = await e.command("subscription.add", {
      agent: "codex",
      name: "Work",
      home: tempDir("engine-retry-draft-work-"),
    });
    await e.run();
    await e.saves();
    await e.limit();
    await e.move(work!);
    await e.told(SAVED);
    expect(e.fake.drafts).toHaveLength(1);
  });

  it("#4504: the retry's row is kept as one that found its draft already there", async () => {
    const input = { account: DESK, ...DRAFT };
    const step: ScriptStep = { type: "tool", id: "draft", tool: "save_gmail_draft", input };
    const e = await drafter({ steps: [step] });
    const row = (turnId: string) =>
      soon(async () => {
        const item = (await e.items()).find((each) => each.turnId === turnId)!;
        expect(item).toMatchObject({ status: "completed", engineTool: "save_gmail_draft" });
        return item;
      });
    const first = await row(await e.run());
    expect(first).toMatchObject({ engineTitle: "ferry@example.com and 2 others" });
    expect(first).not.toHaveProperty("existed");
    await e.limit();
    const second = await row(await e.retry());
    expect(second).toMatchObject({ existed: true });
    expect(second).not.toHaveProperty("engineTitle");
    expect(e.fake.drafts).toHaveLength(1);
  });

  it("#4504: a draft Gmail refused is asked anew", async () => {
    const e = await drafter();
    await e.run();
    e.fake.apiStatus = 403;
    expect(await e.draft()).toEqual(REFUSED);
    e.fake.apiStatus = 200;
    await e.again();
    await e.saves();
    // And that one is found by the next retry.
    await e.again();
    await e.told(SAVED);
    expect(e.fake.drafts).toHaveLength(1);
  });

  it("#4504: a draft refused before it reached Gmail is asked anew", async () => {
    const e = await drafter();
    await e.grant("off", "draft");
    await e.run();
    expect((await e.draft()).error).toBe(true);
    await e.grant("allow", "draft");
    await e.again();
    await e.saves();
    await e.again();
    await e.told(SAVED);
  });

  it("#4504: with someone else's words in the run, the retry is refused as ever and told nothing of the draft", async () => {
    const e = await drafter();
    await e.run();
    await e.saves();
    await e.again();
    await e.told(SAVED);
    await e.limit();
    // A stand-in for someone else's words, written into the run's message, as no team exists yet.
    await e.restart(() => {
      const db = new DatabaseSync(join(e.home, "record.sqlite"));
      db.prepare("UPDATE messages SET person_id = 'someone-else' WHERE role = 'person'").run();
      db.close();
    });
    await e.retry();
    await e.told({
      text: "Not everything said in this task is known to be from the person who connected the Google accounts you have access to, so you may not save Gmail drafts here. They can ask you in a new chat with you.",
      error: true,
    });
  });

  it("#4504: neither the account's history nor what ties a draft to its run holds a word of it", async () => {
    const e = await drafter();
    await e.run();
    await e.saves();
    await e.again();
    await e.told(SAVED);
    const log = JSON.stringify(await e.log());
    await e.restart(() => {
      const db = new DatabaseSync(join(e.home, "record.sqlite"));
      const kept = db.prepare("SELECT * FROM receipts WHERE kind = 'draft.state'").all();
      db.close();
      expect(kept).toHaveLength(2);
      for (const words of [...DRAFT.to, ...DRAFT.cc, DRAFT.subject, DRAFT.body])
        expect(log + JSON.stringify(kept)).not.toContain(words);
    });
  });
});

describe("a draft Gmail never confirmed (#4504)", () => {
  it("#4504: it is not saved again in that run or its retries, however often the bot asks", async () => {
    const e = await drafter();
    await e.run();
    await e.loses();
    await e.told(MAYBE);
    await e.again();
    await e.told(MAYBE);
    await e.told(MAYBE);
    // Another draft is not held by it.
    await e.saves({ ...DRAFT, subject: "Tides" });
    await e.again();
    await e.told(MAYBE);
    expect(e.fake.drafts).toHaveLength(2);
  });

  it("#4504: a fault at Gmail leaves it unknown too, also when the same draft was saved once before", async () => {
    const e = await drafter();
    await e.run();
    await e.saves();
    e.fake.apiStatus = 503;
    expect(await e.draft()).toEqual(MAYBE);
    e.fake.apiStatus = 200;
    await e.again();
    await e.told(MAYBE);
    expect(e.fake.drafts).toHaveLength(1);
  });

  it("#4504: one with Gmail when the engine restarts is unknown to the retry", async () => {
    const e = await drafter();
    const answering = gate();
    e.fake.beforeApi = answering.wait;
    await e.run();
    e.draft().catch(() => {});
    await answering.reached;
    await e.limit();
    await e.restart();
    await e.retry();
    await e.told(MAYBE);
  });

  it("#4504: one the engine could not record as saved is unknown to the retry", async () => {
    const e = await drafter();
    await e.run();
    const spy = failing(({ payload }) => payload.state === "saved", "draft.state");
    expect(await e.draft()).toEqual(MAYBE);
    spy.mockRestore();
    await e.again();
    await e.told(MAYBE);
    expect(e.fake.drafts).toHaveLength(1);
  });

  for (const [what, status, told] of [
    ["saved it", 200, SAVED],
    ["did not say", 503, MAYBE],
    ["refused it", 403, undefined],
  ] as const)
    it(`#4504: one still with Gmail at the limit is waited for, and once Gmail ${what} the retry ${told ? "is told so" : "saves it"}`, async () => {
      const e = await drafter();
      const answering = gate();
      e.fake.beforeApi = answering.wait;
      await e.run();
      const first = e.draft();
      await answering.reached;
      await e.again();
      const second = e.draft();
      // A later call is answered, so the second one has come by now.
      expect((await e.draft({ ...DRAFT, account: "nobody@example.com" })).error).toBe(true);
      expect(e.fake.api).toHaveLength(1);
      e.fake.beforeApi = async () => {
        e.fake.apiStatus = 200;
      };
      e.fake.apiStatus = status;
      answering.open();
      expect(await first).toEqual(told ?? REFUSED);
      expect(await second).toEqual(told ?? SAVED);
      expect(e.fake.drafts).toHaveLength(told === MAYBE ? 0 : 1);
    });

  it("#4504: a retry that ended while its call waited saves nothing in the run after it", async () => {
    const e = await drafter();
    const answering = gate();
    e.fake.beforeApi = answering.wait;
    await e.run();
    const first = e.draft();
    await answering.reached;
    await e.again();
    const second = e.draft();
    expect((await e.draft({ ...DRAFT, account: "nobody@example.com" })).error).toBe(true);
    await e.limit();
    await e.run();
    answering.open();
    expect(await first).toEqual(SAVED);
    expect(await second).toEqual(MAYBE);
    expect(e.fake.drafts).toHaveLength(1);
  });
});

describe("the person writes after a draft (#4504)", () => {
  it("#4504: once the person writes in the retry, the draft is saved again, whether Gmail saved the first or never said", async () => {
    const e = await drafter();
    const tides = { ...DRAFT, subject: "Tides" };
    await e.run();
    await e.saves();
    await e.loses(tides);
    await e.again();
    await e.says("I deleted them. Save both again.");
    await e.saves();
    await e.saves(tides);
    // What was saved since is found by the next retry.
    await e.again();
    await e.told(SAVED);
    await e.told(SAVED, tides);
  });

  it("#4504: what the person wrote in a retry still counts in the next one", async () => {
    const e = await drafter();
    const tides = { ...DRAFT, subject: "Tides" };
    await e.run();
    await e.saves();
    await e.loses(tides);
    await e.again();
    await e.says("I deleted them. Save both again.");
    await e.again();
    await e.saves();
    await e.saves(tides);
    // And what was saved since stands in the one after.
    await e.again();
    await e.told(SAVED);
    await e.told(SAVED, tides);
  });

  it("#4504: the person's own message after the run starts afresh", async () => {
    const e = await drafter();
    const tides = { ...DRAFT, subject: "Tides" };
    await e.run();
    await e.saves();
    await e.loses(tides);
    await e.again();
    await e.told(SAVED);
    await e.told(MAYBE, tides);
    await e.limit();
    await e.run();
    await e.saves();
    await e.saves(tides);
  });

  it("#4504: a draft Gmail never confirmed is saved again in its own run only for what the person writes after it", async () => {
    const e = await drafter();
    await e.run();
    await e.says("And be quick.");
    e.clock.advance(1);
    await e.loses();
    await e.told(MAYBE);
    e.clock.advance(1);
    await e.says("It is not in Drafts. Save it again.");
    await e.saves();
  });
});

describe("a bot that asks before changes, and a draft (#4504)", () => {
  /** The person's yes to the newest card, once there are `count`. */
  const allows = async (e: Engine, count: number) => {
    const { turnId, id } = await soon(async () => {
      const held = await e.requests();
      expect(held).toHaveLength(count);
      expect(held.at(-1)).toMatchObject({ status: "open" });
      return held.at(-1)!;
    });
    await e.command("request.answer", {
      turnId,
      requestId: id,
      answer: { optionId: "allow_once" },
    });
  };

  it("#4504: nobody is asked about a draft that is there or may be, and any other is asked about", async () => {
    const e = await drafter({ permissions: "ask" });
    const tides = { ...DRAFT, subject: "Tides" };
    await e.run();
    const first = e.draft();
    await allows(e, 1);
    expect(await first).toEqual(SAVED);
    const lost = e.loses(tides);
    await allows(e, 2);
    await lost;
    await e.again();
    await e.told(SAVED);
    await e.told(MAYBE, tides);
    expect(await e.requests()).toHaveLength(2);
    const another = e.draft();
    await allows(e, 3);
    expect(await another).toEqual(SAVED);
  });

  it("#4504: a draft still with Gmail at the limit is asked about, so none is saved without a yes", async () => {
    const e = await drafter({ permissions: "ask" });
    const answering = gate();
    e.fake.beforeApi = answering.wait;
    await e.run();
    const first = e.draft();
    await allows(e, 1);
    await answering.reached;
    await e.again();
    const second = e.draft();
    await allows(e, 2);
    e.fake.beforeApi = async () => {
      e.fake.apiStatus = 200;
    };
    e.fake.apiStatus = 403;
    answering.open();
    expect(await first).toEqual(REFUSED);
    expect(await second).toEqual(SAVED);
    expect(e.fake.drafts).toHaveLength(1);
    // The one with a yes is there now: the next retry asks nobody.
    await e.again();
    await e.told(SAVED);
    expect(await e.requests()).toHaveLength(2);
  });
});

/** The waits for what became of an email, each held until the test ends it. */
function heldWaits() {
  const held: (() => void)[] = [];
  const real = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
    ...given: Parameters<typeof setTimeout>
  ) => {
    if (given[1] !== OUTCOME_WAIT_MS) return real(...given);
    held.push(given[0] as () => void);
    return undefined;
  }) as unknown as typeof setTimeout);
  onTestFinished(() => spy.mockRestore());
  return { held, restore: () => spy.mockRestore() };
}

/** The record can't write what became of an email, or of a draft, where `match` says so. */
function failing(
  match: (command: { payload: Record<string, unknown> }) => boolean,
  kind = "mail.state",
) {
  const real = EngineRecord.prototype.commit;
  const spy = vi.spyOn(EngineRecord.prototype, "commit").mockImplementation(function (
    this: EngineRecord,
    ...given: Parameters<EngineRecord["commit"]>
  ) {
    if (given[0].kind === kind && match(given[0]))
      throw new Error("The record could not be written.");
    return real.apply(this, given);
  });
  onTestFinished(() => spy.mockRestore());
  return spy;
}
