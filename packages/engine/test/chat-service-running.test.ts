// What the channel service has as running (#4187): it asks whether this engine is there, and hears
// of each run by its event until that is over. Stand-ins only, on loopback.
import type { ScriptStep } from "@clawtrate/agents";
import { expect, it } from "vitest";
import { CHANNEL, chatEngine, chatService, DIRECT, soon } from "./chat-service-stand-in.ts";

it("#4187: an engine that is asked whether it is there says so", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await engine.link();
  service.frame({ t: "here" });
  await soon(() => expect(service.here).toBe(1));
  expect(engine.links()?.reachable).toBe(true);
});

it.each([
  ["an answer in a private conversation", DIRECT.placeId],
  ["a card in a channel", CHANNEL.placeId],
])("#4187: the service hears by its event what came of a run: %s", async (_, placeId) => {
  const service = await chatService();
  const engine = await chatEngine(service, {
    answer: () => [
      { type: "pause", ms: 200 },
      { type: "say", pieces: ["The light is on."] },
    ],
  });
  const eventId = service.deliver(await engine.link(placeId));
  await service.got(eventId);
  expect(service.running).toEqual(new Set([eventId]));
  await soon(() => expect(service.running).toEqual(new Set()));
  expect(service.sends.length).toBeGreaterThan(0);
  for (const send of service.sends) expect(send).toMatchObject({ eventId });
});

it("#4187: also of one whose engine stopped, from the engine after it", async () => {
  const service = await chatService();
  const answer = () => [{ type: "pause", ms: 60_000 } as const];
  const engine = await chatEngine(service, { answer });
  const eventId = service.deliver(await engine.link());
  await service.got(eventId);
  await engine.close();
  await chatEngine(service, { home: engine.home, answer });
  await soon(() => expect(service.running).toEqual(new Set()));
  expect(service.sends.at(-1)).toMatchObject({ eventId, what: { status: "restarted" } });
});

it.each([
  ["a run that goes on", DIRECT.placeId, 60_000],
  ["an answer that is ready", DIRECT.placeId, 300],
  ["an answer whose card nobody saw", CHANNEL.placeId, 300],
])("#4187: what was stopped while the engine was away is over: %s", async (_, placeId, ms) => {
  const service = await chatService();
  const answers: ScriptStep[][] = [
    [
      { type: "pause", ms },
      { type: "say", pieces: ["The light is on."] },
    ],
  ];
  const engine = await chatEngine(service, { answer: () => answers.shift() ?? "It is." });
  const linkId = await engine.link(placeId);
  await service.got(service.deliver(linkId, { threadId: "100.1" }));
  await soon(() => expect(answers).toEqual([]));
  service.away = true;
  service.cut();
  const status = ms === 300 ? "finished" : "running";
  await soon(async () => {
    const { turns } = await engine.snapshot(engine.tasks()[0]!.id);
    expect(turns).toMatchObject([{ status }]);
  });
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  service.away = false;
  service.ready = { stopped: [{ linkId, threadId: "100.1" }] };
  engine.clock.advance(60_000);
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  // The next question there is a new one.
  service.deliver(linkId, { threadId: "100.1" });
  const said = () => [...service.texts(), ...service.cards().map(({ text }) => text)];
  await soon(() => expect(said()).toEqual(["It is."]));
  const signs = service.sends.flatMap(({ what }) => (what.as === "status" ? [what.status] : []));
  expect(signs.filter((sign) => sign !== "done")).toEqual([]);
});
