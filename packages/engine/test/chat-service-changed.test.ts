// What the service is told of a message that ends because its person changed the place's settings
// in Clawtrate (#4187): the switch for real work, or which bot is there. Stand-ins only.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { chatEngine, chatService, CHANNEL, DIRECT, soon } from "./chat-service-stand-in.ts";

const CHANGED = { as: "status", status: "failed", why: "changed" };
const DONE = { as: "status", status: "done" };
const say = (text: string): ScriptStep => ({ type: "say", pieces: [text] });
const LONG_RUN: ScriptStep[] = [say("Looking."), { type: "pause", ms: 60_000 }];
const CARD: ScriptStep[] = [
  {
    type: "ask",
    id: "card",
    kind: "approval",
    prompt: "https://example.com",
    options: [{ id: "allow_once", label: "Allow" }],
    action: { kind: "tool", tool: "WebFetch" },
  },
];

/** A bot whose first run is `steps`, and that answers any after it. */
async function linked(
  steps: readonly ScriptStep[],
  { placeId = DIRECT.placeId, on = placeId === DIRECT.placeId, ...more }: Setup = {},
) {
  const service = await chatService();
  const runs = [steps];
  const answer = () => runs.shift() ?? [say("The light is on.")];
  const engine = await chatEngine(service, { answer, ...more });
  const linkId = await engine.link(placeId);
  if (on) {
    await engine.call("use", { linkId, on });
    await soon(() => expect(engine.links()?.links[0]?.use).toBe("on"));
  }
  /** The last words said in the thread. */
  const said = () =>
    service.sends.flatMap(({ threadId, what }) =>
      threadId === "100.1" && what.as === "status" && !["waiting", "working"].includes(what.status)
        ? [what]
        : [],
    );
  const task = async () => (await engine.snapshot(engine.tasks()[0]!.id)) as unknown as Task;
  const turns = (...status: string[]) =>
    soon(async () => {
      expect(engine.tasks()).toHaveLength(1);
      expect((await task()).turns.map((turn) => turn.status)).toEqual(status);
    });
  /** A message sent afterwards is answered: whatever was to be said before it has been. */
  const answered = async (to = engine) => {
    const answers = () => service.texts().length + service.cards().length;
    const before = answers();
    service.deliver(linkId, { sentAt: to.clock.now(), threadId: "200.1" });
    await soon(() => expect(answers()).toBe(before + 1));
    expect(to.links()?.reachable).toBe(true);
  };
  const changes = {
    "the switch": () => engine.call("use", { linkId, on: false }),
    "the bot": () => engine.call("bot", { linkId, botId: "cedar", was: "maple" }),
  };
  return { answered, changes, engine, linkId, said, service, task, turns };
}
interface Setup {
  placeId?: string;
  on?: boolean;
  program?: NonNullable<NonNullable<Parameters<typeof chatEngine>[1]>["program"]>;
}
interface Task {
  turns: { id: string; status: string }[];
  requests: { status: string }[];
}
type Linked = Awaited<ReturnType<typeof linked>>;

/** Each way a message is still open, up to the moment its place changes. */
const OPEN: Record<string, () => Promise<Linked>> = {
  "it runs": async () => {
    const f = await linked(LONG_RUN);
    f.service.deliver(f.linkId, { threadId: "100.1" });
    await f.turns("running");
    return f;
  },
  "it waits for a yes": async () => {
    const f = await linked(CARD);
    f.service.deliver(f.linkId, { threadId: "100.1" });
    await f.turns("running");
    await soon(async () => expect((await f.task()).requests).toMatchObject([{ status: "open" }]));
    return f;
  },
  "its files are on their way": async () => {
    const f = await linked([say("The light is on.")]);
    f.service.files.set("F1", "Nine boats.");
    f.service.filing = () => new Promise<undefined>(() => {});
    const files = [{ id: "F1", name: "plan.txt", type: "text/plain", size: 11 }];
    const eventId = f.service.deliver(f.linkId, { files, threadId: "100.1" });
    expect(await f.service.got(eventId)).toBe("running");
    return f;
  },
  "it came late and asks to start": async () => {
    const f = await linked([say("The light is on.")]);
    const { clock } = f.engine;
    f.service.ahead += 20 * 60_000;
    clock.advance(20 * 60_000);
    await soon(() => expect(f.service.signedIn).toHaveLength(2));
    await soon(() => expect(f.engine.links()?.reachable).toBe(true));
    f.service.deliver(f.linkId, { sentAt: clock.now() - 15 * 60_000, threadId: "100.1" });
    await soon(async () => expect(await f.engine.waiting()).toMatchObject([{ stands: "start" }]));
    return f;
  },
};

it.each(
  Object.keys(OPEN).flatMap((when) =>
    (["the switch", "the bot"] as const).map((what) => ({ when, what })),
  ),
)("#4187: $what changes while $when, and its thread says so, once", async ({ when, what }) => {
  const f = await OPEN[when]!();
  expect(f.said()).toEqual([]);
  await f.changes[what]();
  await soon(() => expect(f.said()).toEqual([CHANGED]));
  await f.answered();
  expect(f.said()).toEqual([CHANGED]);
  // The first run posted nothing.
  expect(f.service.texts()).toEqual(["The light is on."]);
});

it("#4187: a message that waits behind another in its thread is told of as well", async () => {
  const f = await linked(LONG_RUN);
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await f.turns("running");
  const second = f.service.deliver(f.linkId, { threadId: "100.1", text: "And the door?" });
  expect(await f.service.got(second)).toBe("running");
  await f.changes["the switch"]();
  await soon(() => expect(f.said()).toEqual([CHANGED, CHANGED]));
});

it("#4187: another bot in a channel ends a run there with the same word", async () => {
  const f = await linked(LONG_RUN, { placeId: CHANNEL.placeId });
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await f.turns("running");
  await f.changes["the bot"]();
  await soon(() => expect(f.said()).toEqual([CHANGED]));
});

it("#4187: an answer that waits for its person only goes when another bot comes", async () => {
  const f = await linked([say("The light is on.")], { placeId: CHANNEL.placeId });
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await soon(() => expect(f.service.cards()).toHaveLength(1));
  await f.changes["the bot"]();
  await soon(() => expect(f.service.sends.map(({ what }) => what.as)).toContain("card-gone"));
  await f.answered();
  expect(f.said()).not.toContainEqual(CHANGED);
});

it("#4187: a message that was answered hears nothing of a later change", async () => {
  const f = await linked([say("The light is on.")]);
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await soon(() => expect(f.said()).toEqual([DONE]));
  await f.changes["the switch"]();
  await f.changes["the bot"]();
  await f.answered();
  expect(f.said()).toEqual([DONE]);
});

it.each(["there", "in Clawtrate"])(
  "#4187: a run its person stopped is only over, also when they change the place before it ends (%s)",
  async (where) => {
    // Its program takes the Stop and goes on for longer than a test.
    const clock = {
      sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref()),
    };
    const program = {
      openSession: async (input: Parameters<ScriptedAgent["openSession"]>[0]) =>
        Object.assign(await new ScriptedAgent({ turns: [LONG_RUN], clock }).openSession(input), {
          interruptTurn: () => new Promise<never>(() => {}),
        }),
    };
    const f = await linked([], { program });
    f.service.deliver(f.linkId, { threadId: "100.1" });
    await f.turns("running");
    if (where === "there")
      f.service.deliver(f.linkId, { kind: "stop", threadId: "100.1" } as never);
    else {
      const { turns } = await f.task();
      const stop = await f.engine.ask("command", "turn.stop", { turnId: turns[0]!.id });
      expect(stop.ok).toBe(true);
    }
    if (where === "there") await soon(() => expect(f.said()).toEqual([DONE]));
    await f.changes["the switch"]();
    await soon(() => expect(f.said()).toEqual([DONE]));
    expect(f.engine.links()?.links).toMatchObject([{ use: "off" }]);
  },
);

it("#4187: a message that only answers goes on when the switch is turned on", async () => {
  const f = await linked([{ type: "pause", ms: 400 }, say("It is on.")], { on: false });
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await f.turns("running");
  await f.engine.call("use", { linkId: f.linkId, on: true });
  await soon(() => expect(f.service.texts()).toEqual(["It is on."]));
  await soon(() => expect(f.said()).toEqual([DONE]));
});

it("#4187: unlinking and removing the bot keep their own words", async () => {
  for (const how of ["unlink", "remove"]) {
    const f = await linked(LONG_RUN);
    f.service.deliver(f.linkId, { threadId: "100.1" });
    await f.turns("running");
    // Another place keeps the connection open.
    const other = await f.engine.link(CHANNEL.placeId, "cedar");
    if (how === "unlink") await f.engine.call("unlink", { linkId: f.linkId });
    else {
      const removed = await f.engine.ask("command", "bot.remove", {
        botId: "maple",
        stopWork: true,
      });
      expect(removed.ok).toBe(true);
    }
    f.service.deliver(other, { threadId: "200.1" });
    await soon(() => expect(f.service.cards()).toHaveLength(1));
    expect(f.said(), how).not.toContainEqual(CHANGED);
  }
});

it("#4187: a change is told of once, also over a cut and a restart of the engine", async () => {
  const f = await linked(LONG_RUN);
  f.service.deliver(f.linkId, { threadId: "100.1" });
  await f.turns("running");
  // It gets there, but the line is cut before the engine hears so.
  f.service.sending = ({ what }) =>
    what.as === "status" && what.status === "failed" ? "lost" : { outcome: "posted" };
  await f.changes["the switch"]();
  await soon(() => expect(f.said()).toEqual([CHANGED]));
  const cutOff = async (engine: Linked["engine"]) => {
    const home = join(tempDir("chat-cut-off-"), "home");
    cpSync(engine.home, home, { recursive: true });
    await engine.close();
    return home;
  };
  const second = await chatEngine(f.service, { home: await cutOff(f.engine) });
  await soon(() => expect(second.links()?.reachable).toBe(true));
  await f.answered(second);
  const third = await chatEngine(f.service, { home: await cutOff(second) });
  await soon(() => expect(third.links()?.reachable).toBe(true));
  await f.answered(third);
  // The service takes an id once, so the person reads it once. The message after it can have a last
  // word of its own: its engine may have ended before it knew of the post.
  const words = f.service.sends.filter(
    ({ threadId, what }) => threadId === "100.1" && what.as === "status" && "why" in what,
  );
  expect(words.length).toBeGreaterThan(0);
  expect(new Set(words.map(({ sendId }) => sendId)).size).toBe(1);
  expect(new Set(f.said().map((what) => JSON.stringify(what)))).toEqual(
    new Set([JSON.stringify(CHANGED)]),
  );
});

it.each([
  ["a message", 2],
  // Each line there stays, and nothing took the place of this one.
  ["an Ask at Slack", 1],
] as const)(
  "#5721: %s that waits for its person and is handed over again says so after that",
  async (what, times) => {
    const f = await linked(CARD);
    const waits = () =>
      f.service.sends.filter(({ what }) => what.as === "status" && what.status === "waiting");
    const more = what === "a message" ? {} : ({ kind: "ask", own: true, question: "" } as const);
    const eventId = f.service.deliver(f.linkId, more);
    await soon(() => expect(waits()).toHaveLength(1));
    f.service.deliver(f.linkId, { ...more, eventId });
    await soon(() =>
      expect(f.service.gots.map(({ result }) => result)).toEqual(["running", "duplicate"]),
    );
    if (times === 2) await soon(() => expect(waits()).toHaveLength(2));
    await f.answered();
    expect(waits()).toHaveLength(times);
  },
);

it.each([true, false])(
  "#5721: a message from before the switch changed never runs, also after a restart (turned on: %s)",
  async (on) => {
    const f = await linked([say("It is on.")], { on: !on });
    // From after the link, and well before the change: the two clocks are only as near as a message
    // between them is quick.
    f.service.ahead += 2_000;
    f.engine.clock.advance(2_000);
    const sentAt = f.engine.clock.now() - 1_000;
    await f.engine.call("use", { linkId: f.linkId, on });
    expect(await f.service.got(f.service.deliver(f.linkId, { sentAt }))).toBe("changed");
    const { clock, home } = f.engine;
    await f.engine.close();
    const again = await chatEngine(f.service, { home, clock, answer: () => [say("It is on.")] });
    await soon(() => expect(again.links()?.reachable).toBe(true));
    expect(await f.service.got(f.service.deliver(f.linkId, { sentAt }))).toBe("changed");
    clock.advance(1_000);
    f.service.ahead += 1_000;
    const now = clock.now();
    expect(await f.service.got(f.service.deliver(f.linkId, { sentAt: now }))).toBe("running");
  },
);

it.each([
  ["ahead", -90_000],
  ["behind", 90_000],
])(
  "#5841: whether a message is from before the switch changed goes by the service's clock, on a computer whose own is %s",
  async (_, ahead) => {
    const service = await chatService();
    service.ahead = ahead;
    const engine = await chatEngine(service);
    const linkId = await engine.link();
    const goOn = (ms: number) => {
      service.ahead += ms;
      engine.clock.advance(ms);
    };
    goOn(2_000);
    const before = Date.now() + service.ahead - 1_000;
    await engine.call("use", { linkId, on: true });
    expect(await service.got(service.deliver(linkId, { sentAt: before }))).toBe("changed");
    goOn(1_000);
    const sentAt = Date.now() + service.ahead;
    expect(await service.got(service.deliver(linkId, { sentAt }))).toBe("running");
  },
);
