// What Slack still shows once the engine stopped in the middle of something and is back (#4187): no
// working line stays, and a run that can't go on is told of once. Stand-ins only, on loopback.
import type { ScriptStep } from "@clawtrate/agents";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { chatEngine, chatService, CHANNEL, DIRECT, soon } from "./chat-service-stand-in.ts";

type Engine = Awaited<ReturnType<typeof chatEngine>>;
/** A run that has said something, and goes on for longer than a test. */
const LONG_RUN: ScriptStep[] = [
  { type: "say", pieces: ["Looking."] },
  { type: "pause", ms: 60_000 },
];
const DONE = { as: "status", status: "done" };
const RESTARTED = { as: "status", status: "restarted" };

/** The engine ends with no warning: what is on the disk at that moment is all the next one has. */
const cutOff = async (engine: Engine): Promise<string> => {
  const home = join(tempDir("chat-cut-off-"), "home");
  cpSync(engine.home, home, { recursive: true });
  await engine.close();
  return home;
};

async function working(placeId = DIRECT.placeId, over: object = {}) {
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => LONG_RUN });
  const linkId = await engine.link(placeId);
  service.deliver(linkId, { threadId: "100.1", ...over });
  await soon(() => expect(engine.opened).toHaveLength(1));
  await soon(async () => {
    const { messages, turns } = await engine.snapshot(engine.tasks()[0]!.id);
    expect(turns).toMatchObject([{ status: "running" }]);
    expect(messages.map(({ text }) => text)).toContain("Looking.");
  });
  const start = async (home: string) => {
    const next = await chatEngine(service, { home });
    await soon(() => expect(next.links()?.reachable).toBe(true));
    // A message of now is answered, so whatever was to be said before it has been.
    const answers = () => service.texts().length + service.cards().length;
    const before = answers();
    service.deliver(linkId, { threadId: "200.1" });
    await soon(() => expect(answers()).toBe(before + 1));
    return next;
  };
  const said = () =>
    service.sends.flatMap(({ threadId, what }) => (threadId === "100.1" ? [what] : []));
  return { engine, linkId, said, service, start };
}

it.each([DIRECT.placeId, CHANNEL.placeId])(
  "#4187: a run that ended with its engine is told of once, at the first start after it (%s)",
  async (placeId) => {
    const { engine, said, start } = await working(placeId);
    const second = await start(await cutOff(engine));
    expect(said()).toEqual([RESTARTED]);
    await start(await cutOff(second));
    expect(said()).toEqual([RESTARTED]);
  },
);

it("#4187: it is told of once the service is there again, also after another start without it", async () => {
  const { engine, said, service, start } = await working();
  service.away = true;
  const second = await chatEngine(service, { home: await cutOff(engine) });
  await soon(() => expect(second.links()?.reachable).toBe(false));
  const home = await cutOff(second);
  service.away = false;
  await start(home);
  expect(said()).toEqual([RESTARTED]);
});

it("#4187: where only this person sees the answer, the service is told whose address it is", async () => {
  const ask = { eventId: "EvAsk", kind: "ask", own: true, question: "" } as never;
  const { engine, said, start } = await working(CHANNEL.placeId, ask);
  await start(await cutOff(engine));
  expect(said()).toEqual([{ ...RESTARTED, alone: "EvAsk" }]);
});

it("#4187: a run its person stopped before it is only over, also when the engine had just heard so", async () => {
  const { engine, linkId, said, service, start } = await working();
  // The engine ends before the service has confirmed that the working line is gone.
  service.sending = ({ what }) =>
    what.as === "status" && said().length === 1 ? "silent" : { outcome: "posted" };
  service.deliver(linkId, { kind: "stop", threadId: "100.1" } as never);
  await soon(() => expect(said()).toEqual([DONE]));
  const second = await start(await cutOff(engine));
  expect(said()).toEqual([DONE, DONE]);
  await start(await cutOff(second));
  expect(said()).toEqual([DONE, DONE]);
});

it("#4187: nor is one that they stopped while this engine was away said to have ended with it", async () => {
  const { engine, linkId, said, service, start } = await working();
  const home = await cutOff(engine);
  service.ready = { stopped: [{ linkId, threadId: "100.1" }] };
  await start(home);
  expect(said()).toEqual([]);
});

it("#4187: a run whose link is gone is not told of", async () => {
  const { engine, linkId, said, service } = await working();
  const other = await engine.link(CHANNEL.placeId);
  const home = await cutOff(engine);
  service.end(linkId, "place-gone");
  await chatEngine(service, { home });
  service.deliver(other, { threadId: "200.1" });
  await soon(() => expect(service.cards()).toHaveLength(1));
  expect(said()).not.toContainEqual(RESTARTED);
});

it("#4187: a message whose files were on their way goes on after a restart, and its sign ends", async () => {
  const service = await chatService();
  service.files.set("F1", "Nine boats.");
  let release = (): void => {};
  const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  service.filing = () => held;
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  const files = [{ id: "F1", name: "plan.txt", type: "text/plain", size: 11 }];
  expect(await service.got(service.deliver(linkId, { files, threadId: "100.1" }))).toBe("running");
  const home = await cutOff(engine);
  release();
  service.filing = () => undefined;
  await chatEngine(service, { home });
  await soon(() =>
    expect(service.posted.map(({ what }) => what)).toEqual([
      { as: "post", text: "The light is on." },
      DONE,
    ]),
  );
});

it("#4187: a run that ends while the service is away leaves no working line once it is back", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, {
    answer: () => {
      service.away = true;
      service.cut();
      return [{ type: "pause", ms: 300 }];
    },
  });
  const linkId = await engine.link();
  service.deliver(linkId, { threadId: "100.1" });
  await soon(async () => {
    const [task] = engine.tasks();
    expect((await engine.snapshot(task!.id)).turns).toMatchObject([{ status: "finished" }]);
  });
  expect(service.sends).toEqual([]);
  service.away = false;
  engine.clock.advance(60_000);
  const nothing = { as: "status", status: "failed", why: "again" };
  await soon(() => expect(service.posted.map(({ what }) => what)).toEqual([nothing]));
});

/** An engine that stopped with a press taken and its post on the way, and no word from the service. */
async function pressed() {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link(CHANNEL.placeId);
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() => expect(service.cards()).toHaveLength(1));
  const press = { kind: "press", press: "post", card: service.cards()[0]!.card, threadId: "" };
  const posts = () => service.sends.filter(({ what }) => what.as === "post");
  service.sending = ({ what }) => (what.as === "post" ? "silent" : { outcome: "posted" });
  const eventId = service.deliver(linkId, press as never);
  await soon(() => expect(posts()).toHaveLength(1));
  const home = await cutOff(engine);
  service.sending = () => ({ outcome: "posted" });
  return { eventId, home, linkId, posts, press, service };
}

it("#5427: a press that was given up leaves its answer waiting after a restart, and the next one posts it", async () => {
  const { eventId, home, linkId, posts, press, service } = await pressed();
  service.ready = { late: [{ linkId, eventId }] };
  const engine = await chatEngine(service, { home });
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  expect(await engine.waiting()).toMatchObject([{ stands: "post" }]);
  expect(posts()).toHaveLength(1);
  const next = service.deliver(linkId, press as never);
  expect(await service.got(next)).toBe("running");
  await soon(async () => expect(await engine.waiting()).toEqual([]));
  expect(posts().map((each) => each.eventId)).toEqual([eventId, next]);
});

it("#5427: a press handed over again after a restart is posted, as nothing of it arrived", async () => {
  const { eventId, home, linkId, posts, press, service } = await pressed();
  const engine = await chatEngine(service, { home });
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  service.gots.length = 0;
  service.deliver(linkId, { ...press, eventId } as never);
  expect(await service.got(eventId)).toBe("running");
  await soon(async () => expect(await engine.waiting()).toEqual([]));
  expect(posts()).toHaveLength(2);
});

it("#6459: a press handed over again on restart gets just the final result", async () => {
  const { eventId, home, linkId, press, service } = await pressed();
  service.calling = (call) => {
    if (call.kind === "face") service.deliver(linkId, { ...press, eventId } as never);
    return undefined;
  };
  await chatEngine(service, { home });
  await soon(() =>
    expect(service.sends.at(-1)).toMatchObject({
      eventId,
      what: { as: "card-gone", text: "Posted in this channel." },
    }),
  );
  expect(service.sends.filter(({ what }) => what.as === "card-gone")).toHaveLength(1);
});
