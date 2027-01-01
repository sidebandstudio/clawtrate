// An engine that is back after longer than the service remembers a Stop (#6396): nothing from
// before goes on by itself, and whatever its person decided here does. Stand-ins only, on loopback.
import { CHAT_KEPT_MS, CHAT_PROTOCOL } from "@clawtrate/core/chat-service";
import type { ScriptStep } from "@clawtrate/agents";
import { cpSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { WebSocketServer, type WebSocket } from "ws";
import { tempDir } from "../../../test/temp-dir.ts";
import { chatKey } from "../src/chat/service-key.ts";
import { CHAT_LOOK_MS, ChatSocket } from "../src/chat/service-socket.ts";
import type { ServiceWaiting } from "../src/wire/frames.ts";
import {
  CHANNEL,
  chatEngine,
  chatService,
  DIRECT,
  soon,
  steppedClock,
  type Said,
} from "./chat-service-stand-in.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A run that has said something, and goes on for longer than a test. */
const LONG_RUN: ScriptStep[] = [
  { type: "say", pieces: ["Looking."] },
  { type: "pause", ms: 60_000 },
];
const DONE = { as: "status", status: "done" };

/** A linked bot, and the line to the service, which a test takes away and gives back. */
async function linked(placeId = DIRECT.placeId, first: Said | Promise<Said> = LONG_RUN) {
  const service = await chatService();
  const said: (Said | Promise<Said>)[] = [first];
  const options = { answer: () => said.shift() ?? "It is on now." };
  let engine = await chatEngine(service, options);
  let taskId: string | undefined;
  // A run may last for a day, so only the time away ends one.
  await engine.ask("command", "settings.set", { turnLimitMinutes: 24 * 60 });
  const linkId = await engine.link(placeId);
  const reachable = (is: boolean) => soon(() => expect(engine.links()?.reachable).toBe(is));
  /** No engine is heard there from now on. */
  const leaves = async () => {
    service.away = true;
    service.cut();
    await reachable(false);
  };
  const passes = (ms: number) => {
    service.ahead += ms;
    engine.clock.advance(ms);
  };
  const returns = async () => {
    service.away = false;
    await engine.call("retry");
    await reachable(true);
  };
  return {
    service,
    linkId,
    leaves,
    passes,
    returns,
    get engine() {
      return engine;
    },
    async gone(ms: number) {
      await leaves();
      passes(ms);
      await returns();
    },
    /** The engine ends with no warning, and the next one starts so much later. */
    async startsAgain(later: number) {
      const home = join(tempDir("chat-return-"), "home");
      cpSync(engine.home, home, { recursive: true });
      await engine.close();
      service.ahead += later;
      const clock = steppedClock();
      clock.advance(service.ahead);
      engine = await chatEngine(service, { ...options, clock, home });
      await reachable(true);
    },
    /** The first question's turn, also once another question has a task of its own. */
    turn: async () => (await engine.snapshot((taskId ??= engine.tasks()[0]!.id))).turns[0],
    /** What was sent about the first question, but for the line that says the bot works. */
    sent: () =>
      service.sends.flatMap(({ threadId, what }) =>
        threadId === "100.1" && !(what.as === "status" && what.status === "working") ? [what] : [],
      ),
    /** A new question there gets its answer, so whatever was to be said before it has been. */
    async answersNow() {
      const answers = () => service.texts().length + service.cards().length;
      const before = answers();
      service.deliver(linkId, { threadId: "200.1" });
      await soon(() => expect(answers()).toBe(before + 1));
    },
  };
}

/** The first question's run is under way. */
async function working(placeId?: string, first?: Said | Promise<Said>) {
  const f = await linked(placeId, first);
  expect(await f.service.got(f.service.deliver(f.linkId, { threadId: "100.1" }))).toBe("running");
  await soon(() => expect(f.engine.opened).toHaveLength(1));
  return f;
}

/** The same with an answer that the test lets go of. */
async function holding(placeId?: string) {
  const { promise, resolve } = Promise.withResolvers<Said>();
  onTestFinished(() => resolve("The light is on."));
  const f = await working(placeId, promise);
  return { f, release: () => resolve("The light is on.") };
}

it("#6396: a run is stopped once its engine was away for longer than a Stop is kept", async () => {
  const f = await working();
  await soon(async () => expect(await f.turn()).toMatchObject({ status: "running" }));
  await f.gone(CHAT_KEPT_MS + MINUTE);
  await soon(async () => expect(await f.turn()).toMatchObject({ status: "stopped" }));
  await f.answersNow();
  expect(f.sent()).toEqual([DONE]);
  expect(f.service.texts()).toEqual(["It is on now."]);
});

it("#6396: a run goes on and is answered while the service still knows of every Stop", async () => {
  const { f, release } = await holding();
  await f.gone(CHAT_KEPT_MS - HOUR);
  release();
  await soon(() => expect(f.service.texts()).toEqual(["The light is on."]));
  expect(await f.turn()).toMatchObject({ status: "finished" });
});

it.each([
  ["is stopped", "stopped", 0],
  ["goes on a moment before", "running", -1],
])(
  "#6396: a run %s when its engine was away for exactly as long as a Stop is kept",
  async (_, status, more) => {
    // No time passes but what the test lets pass.
    const now = Date.now();
    const frozen = vi.spyOn(Date, "now").mockReturnValue(now);
    onTestFinished(() => void frozen.mockRestore());
    const f = await working();
    await soon(async () => expect(await f.turn()).toMatchObject({ status: "running" }));
    await f.gone(CHAT_KEPT_MS + more);
    await f.answersNow();
    expect(await f.turn()).toMatchObject({ status });
  },
);

it("#6396: a question is answered though this computer's clock is more than a month ahead", async () => {
  const f = await linked(DIRECT.placeId, "The light is on.");
  await f.leaves();
  f.engine.clock.advance(31 * 24 * HOUR);
  await f.returns();
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await soon(() => expect(f.service.texts()).toEqual(["The light is on."]));
});

it("#6396: two shorter times away don't add up to a long one", async () => {
  const { f, release } = await holding();
  await f.gone(CHAT_KEPT_MS / 2 + MINUTE);
  await f.gone(CHAT_KEPT_MS / 2 + MINUTE);
  release();
  await soon(() => expect(f.service.texts()).toEqual(["The light is on."]));
});

it("#6396: the time away counts from the last ping that was answered, not from the sign-in", async () => {
  const { f, release } = await holding();
  const signedIn = f.service.signedIn.length;
  for (let step = 0; step < 100; step++) {
    f.passes(MINUTE / 4);
    // Its answers come after the pong to a ping that went out with this step.
    f.service.deliver("none", { eventId: `none-${step}` });
    await f.service.got(`none-${step}`);
  }
  expect(f.service.signedIn).toHaveLength(signedIn);
  await f.gone(CHAT_KEPT_MS - 10 * MINUTE);
  release();
  await soon(() => expect(f.service.texts()).toEqual(["The light is on."]));
});

it("#6396: a long time away is told by the service's clock, whatever this computer's reads", async () => {
  const f = await working();
  await f.leaves();
  // The computer's own clock stands still meanwhile, as with a battery that ran out.
  f.service.ahead += CHAT_KEPT_MS + MINUTE;
  await f.returns();
  await soon(async () => expect(await f.turn()).toMatchObject({ status: "stopped" }));
  await f.answersNow();
  expect(f.sent()).toEqual([DONE]);
});

it("#6396: a clock that was only put forward ends nothing", async () => {
  const { f, release } = await holding();
  await f.leaves();
  f.engine.clock.advance(CHAT_KEPT_MS + MINUTE);
  await f.returns();
  release();
  await soon(() => expect(f.service.texts()).toEqual(["The light is on."]));
});

it("#6396: an answer whose card nobody saw stays in Clawtrate, and one that was shown still waits", async () => {
  const { f, release } = await holding(CHANNEL.placeId);
  await f.leaves();
  release();
  await soon(async () => expect(await f.turn()).toMatchObject({ status: "finished" }));
  await soon(async () => expect(await f.engine.waiting()).toMatchObject([{ stands: "post" }]));
  f.passes(CHAT_KEPT_MS + MINUTE);
  await f.returns();
  await f.answersNow();
  expect(f.sent()).toEqual([DONE]);
  const [waits, ...more] = await f.engine.waiting();
  expect(more).toEqual([]);
  expect(waits!.reply!.text).toBe("It is on now.");

  await f.gone(CHAT_KEPT_MS + MINUTE);
  const { card } = f.service.cards()[0]!;
  f.service.deliver(f.linkId, { kind: "press", press: "post", card, threadId: "200.1" } as never);
  await soon(() => expect(f.service.texts()).toEqual(["It is on now."]));
});

it("#6396: such an answer is shown for Post while the service still knows of every Stop", async () => {
  const { f, release } = await holding(CHANNEL.placeId);
  await f.leaves();
  release();
  await soon(async () => expect(await f.engine.waiting()).toMatchObject([{ stands: "post" }]));
  f.passes(CHAT_KEPT_MS - HOUR);
  await f.returns();
  await soon(() => expect(f.service.cards()).toMatchObject([{ text: "The light is on." }]));
});

it("#6396: what its person approves here meanwhile is posted", async () => {
  const f = await linked(CHANNEL.placeId, "The light is on.");
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await soon(() => expect(f.service.cards()).toHaveLength(1));
  const [waits] = await f.engine.waiting();
  const { reply, seq, taskId } = waits!;
  await f.leaves();
  f.passes(CHAT_KEPT_MS + HOUR);
  const posted = f.engine.call("post", { seq, digest: reply!.digest });
  await soon(async () =>
    expect(await f.engine.call("waiting", { taskId })).toMatchObject([{ stands: "posting" }]),
  );
  await f.returns();
  expect(await posted).toEqual({ outcome: "posted" });
  expect(f.service.texts()).toEqual(["The light is on."]);
});

it.each([
  ["goes on when they started it after that", true],
  ["is stopped when they started it before", false],
])("#6396: a message its person starts here meanwhile %s", async (_, after) => {
  const held = Promise.withResolvers<Said>();
  onTestFinished(() => held.resolve("The light is on."));
  const f = await linked(DIRECT.placeId, after ? held.promise : LONG_RUN);
  // It came late, so it waits for Start.
  await f.gone(20 * MINUTE);
  const sentAt = f.engine.clock.now() - 15 * MINUTE;
  const eventId = f.service.deliver(f.linkId, { sentAt, threadId: "100.1" });
  expect(await f.service.got(eventId)).toBe("waiting");
  const [{ seq }] = (await f.engine.waiting()) as [ServiceWaiting];
  await f.leaves();
  if (after) f.passes(CHAT_KEPT_MS + HOUR);
  await f.engine.call("run", { seq });
  await soon(() => expect(f.engine.opened).toHaveLength(1));
  if (!after) f.passes(CHAT_KEPT_MS + MINUTE);
  await f.returns();
  if (after) {
    held.resolve("The light is on.");
    await soon(() => expect(f.service.texts()).toEqual(["The light is on."]));
  } else {
    await soon(async () => expect(await f.turn()).toMatchObject({ status: "stopped" }));
    await f.answersNow();
    expect(f.service.texts()).toEqual(["It is on now."]);
  }
});

it.each([
  ["is dropped", CHAT_KEPT_MS + MINUTE],
  ["goes on while the service still knows of every Stop", CHAT_KEPT_MS - HOUR],
])(
  "#6396: a message whose files were on their way as its engine stopped %s when that is back",
  async (_, later) => {
    const f = await linked(DIRECT.placeId, "It is on now.");
    f.service.files.set("F1", "Nine boats.");
    f.service.filing = () => new Promise<undefined>(() => {});
    const files = [{ id: "F1", name: "plan.txt", type: "text/plain", size: 11 }];
    const eventId = f.service.deliver(f.linkId, { files, threadId: "100.1" });
    expect(await f.service.got(eventId)).toBe("running");
    const goes = later < CHAT_KEPT_MS;
    // The engine that ends lets go of its request only now.
    const again = f.startsAgain(later);
    f.service.filing = () => undefined;
    await again;
    if (goes) await soon(() => expect(f.sent()).toHaveLength(2));
    await f.answersNow();
    expect(f.sent()).toEqual([...(goes ? [{ as: "post", text: "It is on now." }] : []), DONE]);
    expect(await f.engine.waiting()).toEqual([]);
  },
);

/** One line to a service whose every word, and every look at it, the test gives. */
async function line() {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", autoPong: false });
  await once(wss, "listening");
  const origin = `http://127.0.0.1:${(wss.address() as AddressInfo).port}`;
  const key = chatKey(tempDir("chat-key-"));
  /** Each answer to a ping, held until the test gives it. */
  const pongs: (() => void)[] = [];
  const peers: WebSocket[] = [];
  const heard: unknown[] = [];
  wss.on("connection", (peer) => {
    peers.push(peer);
    const nonce = "n".repeat(22);
    peer.send(JSON.stringify({ t: "hello", protocol: CHAT_PROTOCOL, origin, nonce }));
    peer.on("ping", (sent) => pongs.push(() => peer.pong(sent)));
    peer.on("message", () => {
      const said = { t: "ready", engineId: key.engineId, at: 0, links: [], ended: [], stopped: [] };
      peer.send(JSON.stringify(said));
    });
  });
  let now = 1_000;
  /** Each look at the line, which only the test calls. */
  let look = (): void => {};
  const socket = new ChatSocket({
    origin,
    key: () => key,
    clock: {
      now: () => now,
      after(ms, fn) {
        if (ms === CHAT_LOOK_MS) look = fn;
        return () => {};
      },
    },
    wanted: () => true,
    ready: () => {},
    heard: (frame) => void heard.push(frame),
    changed: () => {},
  });
  onTestFinished(() => {
    socket.close();
    wss.close();
  });
  socket.update();
  await soon(() => expect(socket.proved).toBe(1_000));
  const passes = (ms: number) => void (now += ms);
  return { heard, look: () => look(), passes, peers, pongs, socket };
}

it("#6396: a ping proves when it went out, also when its answer is read only after a sleep", async () => {
  const { look, passes, pongs, socket } = await line();
  passes(20_000);
  look();
  await soon(() => expect(pongs).toHaveLength(1));
  passes(24 * HOUR);
  pongs[0]!();
  await soon(() => expect(socket.proved).toBe(21_000));
});

it.each(["a frame", "the answer to a ping"])(
  "#6396: after a sleep the service's time is asked for anew, also when %s comes before the next look",
  async (first) => {
    const { heard, look, passes, peers, pongs, socket } = await line();
    passes(20_000);
    look();
    await soon(() => expect(pongs).toHaveLength(1));
    passes(20 * MINUTE);
    if (first === "a frame")
      peers[0]!.send(JSON.stringify({ t: "late", linkId: "l", eventId: "e" }));
    else pongs[0]!();
    await soon(() => expect(socket.reachable).toBe(false));
    expect(heard).toEqual([]);
  },
);
