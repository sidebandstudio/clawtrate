// Linking a bot to Slack or Discord (#4187): who may, on which device, and one step at a time.
// Stand-ins only, on loopback.
import type { Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, onTestFinished } from "vitest";
import { stableWorkspace } from "../src/chat/chat.ts";
import type { ShellServiceLinks } from "../src/wire/frames.ts";
import {
  CHANNEL,
  chatEngine,
  chatService,
  DIRECT,
  discord,
  DISCORD_APP,
  DISCORD_CHANNEL,
  DISCORD_DIRECT,
  soon,
} from "./chat-service-stand-in.ts";
import { addPerson } from "./helpers.ts";

const start = (engine: Awaited<ReturnType<typeof chatEngine>>) =>
  engine.call<{ request: string; url: string }>("start", { service: "slack" });

it("#4187: linking ends with nothing linked when it is cancelled, refused or takes too long", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await start(engine);
  await soon(() => expect(engine.links()?.linking).toEqual({ step: "browser", service: "slack" }));
  await engine.cancel();
  await soon(() => expect(engine.links()?.linking).toBeNull());
  await soon(() => expect(service.calls.at(-1)).toMatchObject({ kind: "cancel" }));

  const { request } = await start(engine);
  await expect(engine.call("finish", { request, code: "bad" })).rejects.toThrow("Nothing was");
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "refused" }),
  );

  // Too late at the service, which the engine learns when it asks.
  const late = await start(engine);
  service.calling = (call) => (call.kind === "finish" ? { refused: "expired" } : undefined);
  await expect(engine.call("finish", { request: late.request, code: "good" })).rejects.toThrow(
    "can't be finished",
  );
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "expired" }),
  );

  // Whoever runs the workspace has to allow the app first.
  const asked = await start(engine);
  service.calling = (call) => (call.kind === "finish" ? { refused: "admin" } : undefined);
  await expect(engine.call("finish", { request: asked.request, code: "good" })).rejects.toThrow(
    "Nothing was",
  );
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "admin" }));

  await start(engine);
  engine.clock.advance(11 * 60_000);
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "expired" }),
  );
  expect(engine.links()?.links).toEqual([]);
  expect(service.links.size).toBe(0);
});

it("#9167: linking ends here as soon as the person cancels in the browser, and no later word of it ends the next one", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const ended = (why: string) =>
    soon(() => expect(engine.links()?.linking).toMatchObject({ step: "ended", why }));
  const first = await start(engine);
  const over = { t: "declined", request: first.request };
  service.frame({ ...over, why: "declined" });
  await ended("cancelled");
  const second = await start(engine);
  service.frame({ ...over, why: "declined" });
  service.frame({ t: "declined", request: second.request, why: "admin" });
  await ended("admin");
  // Its word was missed, and the button on that page says the same. Anything else is no choice.
  for (const [why, as] of [
    ["declined", "cancelled"],
    ["refused", "refused"],
  ] as const) {
    const { request } = await start(engine);
    service.calling = ({ kind }) => (kind === "finish" ? { refused: why } : undefined);
    await expect(engine.call("finish", { request, code: "no" })).rejects.toThrow();
    await ended(as);
  }
  service.calling = () => undefined;

  // Allowed after all, in the same browser: what came back first says nothing of that.
  const third = await start(engine);
  await engine.call("finish", { request: third.request, code: "good" });
  service.frame({ t: "declined", request: third.request, why: "refused" });
  service.mention(third.request, CHANNEL);
  const chosen = { step: "confirm", placeId: CHANNEL.placeId };
  await soon(() => expect(engine.links()?.linking).toMatchObject(chosen));
});

it("#9523: a bot that can't be linked any more is named, and another is asked for", async () => {
  const service = await chatService();
  let can: object = {};
  const engine = await chatEngine(service, { can: () => can });
  const linkId = await engine.link();
  can = { answersOnly: undefined };
  await expect(engine.call("bot", { linkId, botId: "cedar", was: "maple" })).rejects.toThrow(
    "Cedar can't be linked any more. Choose another bot.",
  );
  await expect(engine.call("bot", { linkId, botId: "gone", was: "maple" })).rejects.toThrow(
    "That bot can't be linked any more. Choose another bot.",
  );
  expect(engine.links()?.links).toMatchObject([{ id: linkId, botId: "maple" }]);
});

it("#4187: once direct messages in Slack are linked, the card has the app's id where the service gave it, and a channel's has none", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const direct = await engine.link();
  const card = { step: "linked", service: "slack", linkId: direct };
  await soon(() => expect(engine.links()?.linking).toEqual({ ...card, appId: "A0CLAWTRATE" }));
  const channelId = await engine.link(CHANNEL.placeId);
  await soon(() => expect(engine.links()?.linking).toEqual({ ...card, linkId: channelId }));

  // A service that doesn't say it yet, and one that says something else.
  for (const said of [undefined, "A0 & more"]) {
    const other = await chatService();
    other.appId = said;
    const its = await chatEngine(other);
    const linkId = await its.link();
    await soon(() => expect(its.links()?.linking).toEqual({ ...card, linkId }));
  }
});

it("#5450: once direct messages in Discord are linked, the card has the app's id", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, {
    config: { origin: service.origin, discordKey: discord().key },
  });
  const linkId = await engine.link(DISCORD_DIRECT.placeId);
  await soon(() =>
    expect(engine.links()?.linking).toEqual({
      ...{ step: "linked", service: "discord" },
      ...{ linkId, appId: DISCORD_APP },
    }),
  );
});

it("#5450: a channel in Discord goes by its name, on one line, for whoever links it and for no other Owner", async () => {
  const service = await chatService();
  service.placeName = "#ro\u2028ta";
  const config = { origin: service.origin, discordKey: discord().key };
  const first = await chatEngine(service, { config });
  const { request } = await first.call<{ request: string }>("start", { service: "discord" });
  await first.call("finish", { request, code: "good" });
  service.mention(request, DISCORD_CHANNEL);
  const { placeId } = DISCORD_CHANNEL;
  const place = "#ro ta";
  await soon(() =>
    expect(first.links()?.linking).toMatchObject({ step: "confirm", placeId, place }),
  );
  await first.call("confirm", { request, placeId, botId: "maple", replaces: null });
  await soon(() => expect(first.links()?.links).toMatchObject([{ by: null, placeId, place }]));
  await first.close();
  const db = new DatabaseSync(join(first.home, "record.sqlite"));
  addPerson(db, "sam", "owner");
  db.exec("UPDATE chat_links SET person_id = 'sam'");
  db.exec("UPDATE chat_service_links SET person_id = 'sam'");
  db.close();
  const engine = await chatEngine(service, { home: first.home, config });
  await soon(() => expect(engine.links()?.links).toMatchObject([{ by: "sam", place: null }]));
});

it("#5485: a channel's Discord server goes by its name, on one line, for whoever linked it alone, and until the link goes", async () => {
  const service = await chatService();
  const config = { origin: service.origin, discordKey: discord().key };
  const first = await chatEngine(service, { config });
  const { home } = first;
  const links = () => first.links()?.links;
  service.placeName = "#general";
  // With no name, or nothing it can read, the channel is linked all the same.
  for (const said of [null, undefined, 5, "Bandsite", {}, { server: 5 }, { server: "\u2028" }]) {
    service.linkedAs = said;
    const linkId = await first.link(DISCORD_CHANNEL.placeId);
    await soon(() => expect(links()).toMatchObject([{ place: "#general", workspace: null }]));
    await first.call("unlink", { linkId });
    await soon(() => expect(links()).toEqual([]));
  }
  service.linkedAs = { server: "Band\u2028site" };
  const linkId = await first.link(DISCORD_CHANNEL.placeId);
  const named = { place: "#general", workspace: "Band site" };
  await soon(() => expect(links()).toMatchObject([{ id: linkId, ...named }]));
  await first.call("unlink", { linkId });
  await soon(() => expect(links()).toEqual([]));
  await first.close();
  const record = () => new DatabaseSync(join(home, "record.sqlite"));
  const gone = record();
  expect(gone.prepare("SELECT * FROM chat_service_links").all()).toEqual([]);
  gone.close();

  const again = await chatEngine(service, { home, config });
  await again.link(DISCORD_CHANNEL.placeId);
  await again.close();
  const db = record();
  addPerson(db, "sam", "owner");
  db.exec("UPDATE chat_links SET person_id = 'sam'");
  db.exec("UPDATE chat_service_links SET person_id = 'sam'");
  expect(db.prepare("SELECT workspace FROM chat_service_links").all()).toEqual([
    { workspace: "Band site" },
  ]);
  db.close();
  const other = await chatEngine(service, { home, config });
  await soon(() =>
    expect(other.links()?.links).toMatchObject([{ by: "sam", place: null, workspace: null }]),
  );
});

it("#4187: the engine says of each link what can be changed there beside its bot: real work, in a private conversation alone", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await engine.link();
  await engine.link(CHANNEL.placeId, "cedar");
  await soon(() => expect(engine.links()?.links).toHaveLength(2));
  expect(engine.links()?.links).toMatchObject([
    { direct: true, offers: ["use"], use: "off", read: null },
    { direct: false, offers: [], use: null, read: null },
  ]);
});

it("#4187: a second start takes the place of the first, whose code is then worth nothing", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const first = await start(engine);
  const second = await start(engine);
  await expect(engine.call("finish", { request: first.request, code: "good" })).rejects.toThrow(
    "can't be finished",
  );
  await engine.call("finish", { request: second.request, code: "good" });
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({
      step: "confirm",
      request: second.request,
      placeId: DIRECT.placeId,
      direct: true,
    }),
  );
});

it("#4187: only the service's own address is ever opened in the browser", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const answer = service.frame;
  service.calling = (call) => {
    if (call.kind !== "start") return undefined;
    const value = { request: "r1", url: "https://other.example/link", until: Date.now() + 60_000 };
    answer({ t: "answer", id: call.id, ok: true, value });
    return new Promise<undefined>(() => {});
  };
  await expect(start(engine)).rejects.toThrow("Nothing was linked");
});

it("#4187: the place is the one the person used the app in, and stays that one", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  const at = Date.now() - 60_000;
  service.mention(request, CHANNEL, at + 0.25);
  // The service gives the place no name, and Slack's time has parts of a millisecond.
  const first = { step: "confirm", placeId: "C1", place: null, chosenAt: at };
  await soon(() => expect(engine.links()?.linking).toMatchObject(first));
  // The service says the first again after each cut: no other place yet.
  service.cut();
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(2_000);
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(engine.links()?.linking).toMatchObject({ ...first, laterIgnored: false });
  // It says that there was a later one, and never which place that is.
  service.mention(request, { ...CHANNEL, placeId: "C2" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ ...first, laterIgnored: true }));
  await expect(
    engine.call("confirm", { request, placeId: "C2", botId: "maple", replaces: null }),
  ).rejects.toThrow("can't be finished");
  await engine.call("confirm", { request, placeId: "C1", botId: "maple", replaces: null });
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([
      { placeId: "C1", place: null, audience: "shared", use: null },
    ]),
  );
});

it("#4187: a later mention made while the engine was away is said too", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  service.cut();
  service.mention(request, CHANNEL);
  service.mention(request, { ...CHANNEL, placeId: "C2" });
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(2_000);
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ placeId: "C1", laterIgnored: true }),
  );
});

it("#4187: the first place stays the one to confirm, even if the service names another after it", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  const at = Date.now() - 60_000;
  service.mention(request, CHANNEL, at);
  const first = { step: "confirm", placeId: "C1", chosenAt: at };
  await soon(() => expect(engine.links()?.linking).toMatchObject(first));
  const other = { t: "place", request, name: "", place: { ...CHANNEL, placeId: "C2" } };
  service.frame({ ...other, at: at + 1_000 });
  service.frame({ ...other, at: at + 2_000, later: true });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ laterIgnored: true }));
  expect(engine.links()?.linking).toMatchObject(first);
  await expect(
    engine.call("confirm", { request, placeId: "C2", botId: "maple", replaces: null }),
  ).rejects.toThrow("can't be finished");
  await engine.call("confirm", { request, placeId: "C1", botId: "maple", replaces: null });
  await soon(() => expect(engine.links()?.links).toMatchObject([{ placeId: "C1" }]));
});

it("#4187: a link in the same place goes to another bot only when the person saw it there", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const first = await engine.link(CHANNEL.placeId);
  await expect(engine.link(CHANNEL.placeId, "cedar")).rejects.toThrow("has changed");
  await engine.cancel();
  expect(engine.links()?.links).toMatchObject([{ id: first, botId: "maple" }]);
  expect(await engine.link(CHANNEL.placeId, "cedar", first)).toBe(first);
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([{ id: first, botId: "cedar", trouble: null }]),
  );
  expect([...service.links.keys()]).toEqual([first]);
  expect(service.ended.size).toBe(0);
});

/** A channel that Maple answers in, and the person about to confirm Cedar there. */
const moving = async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { placeId } = CHANNEL;
  const linkId = await engine.link(placeId);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  service.mention(request, CHANNEL);
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId }));
  const confirm = { request, placeId, botId: "cedar", replaces: linkId, was: "maple" };
  /** Whose task the next message there begins. */
  const answers = async () => {
    const before = new Set(engine.tasks().map(({ id }) => id));
    service.deliver(linkId);
    const added = () => engine.tasks().filter(({ id }) => !before.has(id));
    await soon(() => expect(added()).toHaveLength(1));
    return added()[0]!.botId;
  };
  /** The next link waits at the service until the promise is over. */
  const holds = () => {
    const held = Promise.withResolvers<{ refused: "refused" } | undefined>();
    onTestFinished(() => held.resolve(undefined));
    service.calling = ({ kind }) => (kind === "link" ? held.promise : undefined);
    return held;
  };
  return { answers, confirm, engine, holds, linkId, service };
};

it("#6414: the bot in a place answers until the engine has the next one there", async () => {
  const { answers, confirm, engine, holds, linkId, service } = await moving();
  const held = holds();
  const made = engine.call("confirm", confirm);
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "linking" }));
  expect(engine.links()?.links).toMatchObject([{ id: linkId, botId: "maple", trouble: null }]);
  expect(await answers()).toBe("maple");
  held.resolve(undefined);
  expect(await made).toEqual({ linkId });
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([{ id: linkId, botId: "cedar", trouble: null }]),
  );
  await soon(() => expect(service.faces.get(linkId)).toBe("Cedar"));
  expect(service.calls.findLast(({ kind }) => kind === "link")).toMatchObject({
    linkId,
    keeps: true,
  });
  expect(await answers()).toBe("cedar");
  expect(service.calls.map(({ kind }) => kind)).not.toContain("end");
});

it.each(["is lost", "is no", "comes once another device chose the bot"])(
  "#6414: the bot in a place stays when the service's answer %s",
  async (how) => {
    const { answers, confirm, engine, holds, linkId, service } = await moving();
    const held = holds();
    const other = how.startsWith("comes");
    const made = engine.call("confirm", confirm);
    void made.catch(() => {});
    await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "linking" }));
    if (how === "is lost") {
      service.cut();
      await soon(() => expect(engine.links()?.reachable).toBe(false));
      await engine.call("retry");
    }
    // With Cedar there by now, it isn't what the person saw as they pressed Link.
    if (other) await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
    held.resolve(how === "is no" ? { refused: "refused" } : undefined);
    await expect(made).rejects.toThrow("Nothing was");
    await soon(() => expect(engine.links()?.reachable).toBe(true));
    await soon(() => expect(engine.links()?.linking).toMatchObject({ why: "refused" }));
    const botId = other ? "cedar" : "maple";
    expect(engine.links()?.links).toMatchObject([{ id: linkId, botId, trouble: null }]);
    expect([...service.links.keys()]).toEqual([linkId]);
    expect(await answers()).toBe(botId);
    expect(service.calls.map(({ kind }) => kind)).not.toContain("end");
  },
);

it("#6414: a place goes to another bot only from the one the person saw there", async () => {
  const { confirm, engine, linkId, service } = await moving();
  const { was: _, ...unsaid } = confirm;
  for (const each of [unsaid, { ...confirm, was: "cedar" }, { ...confirm, replaces: null }])
    await expect(engine.call("confirm", each)).rejects.toThrow("has changed");
  expect(service.calls.filter(({ kind }) => kind === "link")).toHaveLength(1);
  expect(engine.links()?.links).toMatchObject([{ id: linkId, botId: "maple" }]);
});

it("#6414: a channel linked with another account of theirs is another link, and the first one ends once it is made", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { placeId } = CHANNEL;
  const first = await engine.link(placeId);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  service.mention(request, { ...CHANNEL, senderId: "U0SECOND" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId }));
  const confirm = { request, placeId, botId: "cedar", replaces: first, was: "maple" };
  const { linkId } = await engine.call<{ linkId: string }>("confirm", confirm);
  expect(linkId).not.toBe(first);
  await soon(() => expect([...service.links.keys()]).toEqual([linkId]));
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([{ id: linkId, botId: "cedar", trouble: null }]),
  );
  const link = service.calls.findLast(({ kind }) => kind === "link");
  expect(link).toMatchObject({ linkId });
  expect(link).not.toHaveProperty("keeps");
});

it("#6414: a place that another computer has is linked only after a yes to that", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { placeId } = DIRECT;
  service.elsewhere.add(placeId);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId }));
  expect(engine.links()?.linking).not.toHaveProperty("elsewhere");
  const confirm = { request, placeId, botId: "maple", replaces: null };
  const asks = { step: "confirm", request, placeId, elsewhere: true };
  // A yes from before the question is none.
  for (const more of [{ instead: true }, {}, { instead: "true" }]) {
    expect(await engine.call("confirm", { ...confirm, ...more })).toBeNull();
    await soon(() => expect(engine.links()?.linking).toMatchObject(asks));
    expect(service.calls.at(-1)).toMatchObject({ kind: "link", placeId });
    expect(service.calls.at(-1)).not.toHaveProperty("instead");
    // Nothing is left of the try, also not as a link that is being removed.
    expect(engine.links()?.links).toEqual([]);
  }
  await engine.call("confirm", { ...confirm, instead: true });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "linked" }));
  expect(engine.links()?.links).toMatchObject([{ placeId, botId: "maple", trouble: null }]);
  const kinds = service.calls.map(({ kind }) => kind);
  for (const kind of ["end", "cancel"]) expect(kinds).not.toContain(kind);
});

it.each([
  ["comes as a no", "refused"],
  ["got lost inside the service", "unsure"],
  ["is lost", "unsure"],
])(
  "#6414: a yes to that whose answer %s says no more than the engine knows (%s)",
  async (how, why) => {
    const service = await chatService();
    const engine = await chatEngine(service);
    const { placeId } = DIRECT;
    service.elsewhere.add(placeId);
    const { request } = await start(engine);
    await engine.call("finish", { request, code: "good" });
    await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId }));
    const confirm = { request, placeId, botId: "maple", replaces: null };
    await engine.call("confirm", confirm);
    await soon(() => expect(engine.links()?.linking).toMatchObject({ elsewhere: true }));
    const { promise, resolve } = Promise.withResolvers<{ refused: "refused" | "unsure" }>();
    onTestFinished(() => resolve({ refused: "refused" }));
    service.calling = ({ kind }) => (kind === "link" ? promise : undefined);
    const made = engine.call("confirm", { ...confirm, instead: true });
    void made.catch(() => {});
    await soon(() => expect(service.calls.at(-1)).toMatchObject({ kind: "link", instead: true }));
    if (how === "is lost") service.cut();
    else resolve({ refused: why as "refused" | "unsure" });
    await expect(made).rejects.toThrow("Nothing was");
    await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "ended", why }));
  },
);

it("#6414: once the person said yes, neither another linking nor the ten minutes end it before its answer", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { placeId } = DIRECT;
  service.elsewhere.add(placeId);
  const asks = async () => {
    const { request } = await start(engine);
    await engine.call("finish", { request, code: "good" });
    await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId }));
    const confirm = { request, placeId, botId: "maple", replaces: null };
    await engine.call("confirm", confirm);
    await soon(() => expect(engine.links()?.linking).toMatchObject({ elsewhere: true }));
    return { ...confirm, instead: true };
  };
  // Until then the time runs on.
  await asks();
  engine.clock.advance(11 * 60_000);
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "expired" }),
  );

  const mine = await phone(engine);
  const yes = await asks();
  engine.clock.advance(10 * 60_000 - 20_000);
  await soon(() => expect(service.signedIn).toHaveLength(3));
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  const { promise, resolve } = Promise.withResolvers<undefined>();
  onTestFinished(() => resolve(undefined));
  service.calling = ({ kind }) => (kind === "link" ? promise : undefined);
  const made = engine.call("confirm", yes);
  await soon(() => expect(service.calls.at(-1)).toMatchObject({ kind: "link", instead: true }));
  engine.clock.advance(25_000);
  const busy = { ok: false, reason: "A bot is being linked right now. Try again in a moment." };
  for (const { ask } of [engine, mine])
    expect(await ask("call", "serviceLinks.start", { service: "slack" })).toMatchObject(busy);
  expect(engine.links()?.linking).toMatchObject({ step: "linking" });
  resolve(undefined);
  await made;
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "linked" }));
  expect(engine.links()?.links).toMatchObject([{ placeId, botId: "maple", trouble: null }]);
});

it("#6414: that question is of the one place, and not of another they choose instead", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  service.elsewhere.add(DIRECT.placeId);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
  const confirm = { request, botId: "maple", replaces: null };
  await engine.call("confirm", { ...confirm, placeId: DIRECT.placeId });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ elsewhere: true }));
  service.mention(request, CHANNEL);
  const { placeId } = CHANNEL;
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId }));
  expect(engine.links()?.linking).not.toHaveProperty("elsewhere");
  await engine.call("confirm", { ...confirm, placeId, instead: true });
  expect(service.calls.at(-1)).not.toHaveProperty("instead");
  await soon(() => expect(engine.links()?.links).toMatchObject([{ placeId }]));
});

it("#4187: signing in again for a permission asks about the direct messages that lack it, and linking them repairs it", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const signIn = async () => {
    const { request } = await start(engine);
    await engine.call("finish", { request, code: "good" });
    return request;
  };
  const first = await engine.link();
  // With nothing to repair, the place still to choose is a channel.
  await signIn();
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "command" }));

  service.sending = () => ({ outcome: "failed", why: "permission-missing" });
  service.deliver(first);
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([{ id: first, trouble: "permission-missing" }]),
  );
  const request = await signIn();
  const { placeId } = DIRECT;
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId, direct: true }),
  );
  const confirm = { request, placeId, botId: "maple", replaces: first, was: "maple" };
  await engine.call("confirm", confirm);
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([{ id: first, botId: "maple", trouble: null }]),
  );
});

it("#4187: only a conversation on Discord is in no workspace", () => {
  expect(stableWorkspace("discord", "@me")).toBe(true);
  for (const id of ["@everyone", "@me ", "", null])
    expect(stableWorkspace("discord", id)).toBe(false);
  expect(stableWorkspace("slack", "@me")).toBe(false);
});

it("#4187: another bot answers in the place from the next message on, under its own name", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  const say = async (posted: number) => {
    service.deliver(linkId, { threadId: "100.1" });
    await soon(() => expect(service.texts()).toHaveLength(posted));
    return engine
      .tasks()
      .map(({ botId }) => botId)
      .sort();
  };
  expect(await say(1)).toEqual(["maple"]);
  await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
  await soon(() => expect(service.faces.get(linkId)).toBe("Cedar"));
  expect(await say(2)).toEqual(["cedar", "maple"]);
  // Back with the first, the thread doesn't go on where that one left it.
  await engine.call("bot", { linkId, botId: "maple", was: "cedar" });
  expect(await say(3)).toEqual(["cedar", "maple", "maple"]);
  // Nor when nothing was said to the other meanwhile.
  await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
  await engine.call("bot", { linkId, botId: "maple", was: "cedar" });
  expect(await say(4)).toEqual(["cedar", "maple", "maple", "maple"]);
});

it("#4187: a device that isn't an Owner's sees no links and can change none", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  const device = await engine.device();
  for (const [kind, payload] of [
    ["start", { service: "slack" }],
    ["unlink", { linkId }],
    ["bot", { linkId, botId: "cedar", was: "maple" }],
    ["retry", {}],
  ] as const)
    expect((await device.ask("call", `serviceLinks.${kind}`, payload)).ok).toBe(false);
  expect(device.shell().serviceLinks).toBeUndefined();
  expect(service.links.size).toBe(1);
});

/** The person's own phone, beside the app on this computer. */
async function phone(engine: Awaited<ReturnType<typeof chatEngine>>) {
  const device = await engine.device();
  await device.marked();
  const links = () => device.shell().serviceLinks as ShellServiceLinks | undefined;
  await soon(() => expect(links()).toBeDefined());
  return { ...device, links };
}

it("#9534: a device that isn't marked as the owner's is told what it could link once it is", async () => {
  const service = await chatService();
  const config = { origin: service.origin, discordKey: discord().key };
  const engine = await chatEngine(service, { config });
  await soon(() => expect(engine.links()).toBeDefined());
  expect(engine.shell()).not.toHaveProperty("servicesOnceMarked");
  const device = await engine.device();
  await soon(() =>
    expect(device.shell()).toMatchObject({ servicesOnceMarked: ["slack", "discord"] }),
  );
  expect(device.shell()).not.toHaveProperty("serviceLinks");
  await device.marked();
  await soon(() => expect(device.shell()).toHaveProperty("serviceLinks"));
  expect(device.shell()).not.toHaveProperty("servicesOnceMarked");
});

it("#6401: Cancel ends the linking it was pressed beside, and none that began since", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const other = await phone(engine);
  const under = async (not?: string) => {
    await soon(() => {
      expect(engine.links()).toMatchObject({ linking: { step: "browser" } });
      expect(engine.links()!.linkingId).not.toBe(not);
    });
    return engine.links()!.linkingId;
  };
  await start(engine);
  const first = await under();
  expect(first).toEqual(expect.any(String));
  const { request } = await start(engine);
  const linkingId = await under(first);
  // The first one's end is said to the service, and nothing of the second.
  await soon(() => expect(service.calls.map(({ kind }) => kind)).toContain("cancel"));
  const before = service.calls.length;
  for (const payload of [{ linkingId: first }, {}, { linkingId: null }])
    await expect(engine.call("cancel", payload)).rejects.toThrow("can't be finished");
  // It is said on its own device alone, and ends there alone.
  expect(other.links()).not.toHaveProperty("linkingId");
  expect((await other.ask("call", "serviceLinks.cancel", { linkingId })).ok).toBe(false);
  expect(service.calls).toHaveLength(before);
  expect(engine.links()).toMatchObject({ linking: { step: "browser" }, linkingId });

  // The same one until it ends, whatever its step.
  await engine.call("finish", { request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
  expect(engine.links()!.linkingId).toBe(linkingId);
  await engine.call("cancel", { linkingId });
  await soon(() => expect(engine.links()?.linking).toBeNull());
  expect(engine.links()).not.toHaveProperty("linkingId");
  await expect(engine.call("cancel", { linkingId })).rejects.toThrow("can't be finished");
});

it("#6401: an engine lets go of the linkings the service names that it isn't at", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await engine.link();
  const { request } = await start(engine);
  const signsInAgain = async (ready: Record<string, unknown>) => {
    const times = service.signedIn.length;
    service.ready = ready;
    service.cut();
    await soon(() => expect(engine.links()?.reachable).toBe(false));
    await engine.call("retry");
    await soon(() => expect(service.signedIn).toHaveLength(times + 1));
    await soon(() => expect(engine.links()?.reachable).toBe(true));
  };
  await signsInAgain({ requests: [request, "gone.r1", null, "gone.r2"] });
  const cancels = () => service.calls.filter(({ kind }) => kind === "cancel");
  await soon(() =>
    expect(cancels()).toMatchObject([{ request: "gone.r1" }, { request: "gone.r2" }]),
  );
  // A service that names none has nothing taken away.
  await signsInAgain({});
  await engine.call("finish", { request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "command" }));
  expect(cancels()).toHaveLength(2);
});

it("#6401: a late Cancel leaves how the linking after it ended", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  await start(engine);
  await soon(() => expect(engine.links()?.linkingId).toBeDefined());
  const { linkingId } = engine.links()!;
  const { request } = await start(engine);
  await expect(engine.call("finish", { request, code: "bad" })).rejects.toThrow("Nothing was");
  const ended = { step: "ended", service: "slack", why: "refused" };
  await soon(() => expect(engine.links()?.linking).toEqual(ended));
  await expect(engine.call("cancel", { linkingId })).rejects.toThrow("can't be finished");
  expect(engine.links()?.linking).toEqual(ended);
});

it("#6401: a link that is being made is made, whatever Cancel says meanwhile", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
  const held = Promise.withResolvers<undefined>();
  onTestFinished(() => held.resolve(undefined));
  service.calling = ({ kind }) => (kind === "link" ? held.promise : undefined);
  const { placeId } = DIRECT;
  const made = engine.call("confirm", { request, placeId, botId: "maple", replaces: null });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "linking" }));
  expect(await engine.cancel()).toBeNull();
  held.resolve(undefined);
  await made;
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "linked" }));
  expect(engine.links()?.links).toMatchObject([{ placeId, botId: "maple", trouble: null }]);
  expect(service.calls.map(({ kind }) => kind)).not.toContain("cancel");
});

it("#5898: only the device linking Discord sees the signed-in name and cancelling lets it choose a different account", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, {
    config: { origin: service.origin, discordKey: discord().key },
  });
  const other = await phone(engine);
  const confirm = async () => {
    const { request } = await engine.call<{ request: string }>("start", { service: "discord" });
    await engine.call("finish", { request, code: "good" });
    const {
      person,
      place: { placeId },
    } = service.discordAccount;
    await soon(() =>
      expect(engine.links()?.linking).toMatchObject({ step: "confirm", request, person, placeId }),
    );
    expect(other.links()?.linking).toBeNull();
    return { request, placeId, botId: "maple", replaces: null };
  };
  await confirm();
  await engine.cancel();
  await soon(() => expect(engine.links()?.linking).toBeNull());
  expect(service.links.size).toBe(0);
  const id = "100000000000000009";
  service.discordAccount = {
    person: "Sky",
    place: { ...DISCORD_DIRECT, senderId: id, placeId: id, installationId: `discord:${id}` },
  };
  await engine.call("confirm", await confirm());
  expect([...service.links.values()]).toEqual([service.discordAccount.place]);
  await soon(() => expect(other.links()?.links).toMatchObject([{ placeId: id }]));
  expect(other.links()?.linking).toBeNull();
});

it("#4187: a linking is shown and finished on the device it began on, and the links on each", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const mine = await phone(engine);
  const { request } = await start(engine);
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "browser" }));
  expect((await mine.ask("call", "serviceLinks.finish", { request, code: "good" })).ok).toBe(false);
  await engine.call("finish", { request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
  expect(mine.links()).toMatchObject({ linking: null, links: [] });
  const payload = { request, placeId: DIRECT.placeId, botId: "maple", replaces: null };
  expect((await mine.ask("call", "serviceLinks.confirm", payload)).ok).toBe(false);
  await engine.call("confirm", payload);
  await soon(() => expect(mine.links()?.links).toMatchObject([{ botId: "maple", by: null }]));
  expect(engine.links()?.linking).toMatchObject({ step: "linked" });
  expect(mine.links()?.linking).toBeNull();
});

it("#4187: of two phones of one person each is shown only the linking it began", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const phones = [await phone(engine), await phone(engine)] as const;
  for (const [mine, other] of [phones, [phones[1], phones[0]]] as const) {
    expect((await mine.ask("call", "serviceLinks.start", { service: "slack" })).ok).toBe(true);
    // Each frame comes in order, so with an answer all that was sent before it is there.
    for (const each of phones) await each.ask("call", "serviceLinks.retry");
    expect(mine.links()?.linking).toMatchObject({ step: "browser" });
    expect(other.links()?.linking?.step).not.toBe("browser");
  }
});

it("#4187: a second start on another device ends the first, which says so where it began", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const mine = await phone(engine);
  await start(engine);
  expect((await mine.ask("call", "serviceLinks.start", { service: "slack" })).ok).toBe(true);
  await soon(() => {
    expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "cancelled" });
    expect(mine.links()?.linking).toMatchObject({ step: "browser" });
  });
});

it("#9531: started again where it began, the older try ends and only the new one can be finished", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const first = await start(engine);
  const second = await start(engine);
  await soon(() =>
    expect(service.calls).toContainEqual(
      expect.objectContaining({ kind: "cancel", request: first.request }),
    ),
  );
  await expect(engine.call("finish", { request: first.request, code: "good" })).rejects.toThrow();
  expect(engine.links()?.linking).toEqual({ step: "browser", service: "slack" });
  await engine.call("finish", { request: second.request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
});

it("#4187: a bot is changed only from the one the person saw there", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  await expect(engine.call("bot", { linkId, botId: "maple", was: "cedar" })).rejects.toThrow(
    "has changed",
  );
  await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
  await expect(engine.call("bot", { linkId, botId: "maple", was: "maple" })).rejects.toThrow(
    "has changed",
  );
  expect(engine.links()?.links).toMatchObject([{ botId: "cedar" }]);
});

it("#9205: direct messages unlinked beside a channel can be linked again, and the channel stays as it was", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const shared = await engine.link(CHANNEL.placeId, "cedar");
  const first = await engine.link();
  await engine.call("unlink", { linkId: first });
  const channel = { id: shared, placeId: CHANNEL.placeId, botId: "cedar", trouble: null };
  await soon(() => expect(engine.links()?.links).toMatchObject([channel]));
  expect(engine.links()?.links).toHaveLength(1);
  const again = await engine.link();
  expect(again).not.toBe(first);
  const direct = { id: again, placeId: DIRECT.placeId, botId: "maple", trouble: null };
  await soon(() => expect(engine.links()?.links).toMatchObject([channel, direct]));
  await soon(() =>
    expect([...service.links.keys()].toSorted()).toEqual([shared, again].toSorted()),
  );
});

it("#4187: a service this build no longer offers stays while a link to it does, to be unlinked", async () => {
  const service = await chatService();
  const config = { origin: service.origin, discordKey: discord().key };
  const first = await chatEngine(service, { config });
  const linkId = await first.link(DISCORD_DIRECT.placeId);
  expect(first.links()?.addToServer).toBe(`${service.origin}/discord/server`);
  await first.close();
  const second = await chatEngine(service, { home: first.home });
  await soon(() => expect(second.links()?.offered).toEqual(["slack", "discord"]));
  expect(second.links()).not.toHaveProperty("addToServer");
  await expect(second.call("start", { service: "discord" })).rejects.toThrow("doesn't offer");
  await expect(second.call("channel", { linkId })).rejects.toThrow("doesn't offer");
  await second.call("unlink", { linkId });
  await soon(() => expect(second.links()).toMatchObject({ offered: ["slack"], links: [] }));
  await soon(() => expect(service.links.size).toBe(0));
});

it("#4187: another Owner sees whose a link is, and can't change or end it", async () => {
  const service = await chatService();
  const first = await chatEngine(service);
  const linkId = await first.link();
  await first.close();
  const db = new DatabaseSync(join(first.home, "record.sqlite"));
  addPerson(db, "sam", "owner");
  db.exec("UPDATE chat_links SET person_id = 'sam'");
  db.exec("UPDATE chat_service_links SET person_id = 'sam'");
  db.close();
  const engine = await chatEngine(service, { home: first.home });
  await soon(() => expect(engine.links()?.links).toMatchObject([{ id: linkId, by: "sam" }]));
  // A private conversation goes by its person's own id, which is nobody else's to see.
  expect(engine.links()?.links[0]).not.toHaveProperty("placeId");
  await expect(engine.call("unlink", { linkId })).rejects.toThrow("has changed");
  await expect(engine.call("bot", { linkId, botId: "cedar", was: "maple" })).rejects.toThrow(
    "has changed",
  );
  expect(engine.links()?.links).toMatchObject([{ id: linkId, botId: "maple" }]);
});

const channel = (engine: Awaited<ReturnType<typeof chatEngine>>, linkId: string) =>
  engine.call<{ request: string; url?: string }>("channel", { linkId });

it("#4187: with direct messages linked, a channel is linked by a mention alone, with no page", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const direct = await engine.link();
  const asked = await channel(engine, direct);
  expect(asked).toEqual({ request: expect.any(String) });
  const { request } = asked;
  await soon(() =>
    expect(engine.links()?.linking).toEqual({ step: "command", service: "slack", person: null }),
  );
  service.mention(request, CHANNEL);
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({
      step: "confirm",
      placeId: "C1",
      direct: false,
      workspace: "Harbour",
      laterIgnored: false,
    }),
  );
  // The place stays the first here too.
  service.mention(request, { ...CHANNEL, placeId: "C2" });
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ placeId: "C1", laterIgnored: true }),
  );
  await engine.call("confirm", { request, placeId: "C1", botId: "cedar", replaces: null });
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([
      { id: direct, botId: "maple", direct: true },
      { botId: "cedar", placeId: "C1", workspace: "Harbour" },
    ]),
  );
  expect(service.calls.filter(({ kind }) => kind === "start")).toHaveLength(1);
});

it("#9165: a Slack channel goes by its name as soon as Slack says it, in the question and once linked", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const { request } = await start(engine);
  await engine.call("finish", { request, code: "good" });
  const at = Date.now();
  const asks = (place: string | null) =>
    soon(() =>
      expect(engine.links()?.linking).toMatchObject({
        placeId: CHANNEL.placeId,
        place,
        chosenAt: at,
      }),
    );
  service.placeName = "";
  service.mention(request, CHANNEL, at);
  await asks(null);
  service.frame({ t: "place", request, place: CHANNEL, name: "#rota", at });
  await asks("#rota");
  const { placeId } = CHANNEL;
  const yes = { request, placeId, botId: "maple", replaces: null };
  const { linkId } = await engine.call<{ linkId: string }>("confirm", yes);
  const called = (place: string) =>
    soon(() => expect(engine.links()?.links).toMatchObject([{ id: linkId, place }]));
  await called("#rota");
  // It was renamed since. What was pressed is settled already, and that changes nothing of this.
  const press = { kind: "press", card: "card-1", press: "dont", until: at + 60_000 } as const;
  service.deliver(linkId, { ...press, placeName: "#rota-2027" });
  await called("#rota-2027");

  // Another Owner may not see that channel in Slack.
  await engine.close();
  const db = new DatabaseSync(join(engine.home, "record.sqlite"));
  addPerson(db, "sam", "owner");
  db.exec("UPDATE chat_links SET person_id = 'sam'");
  db.exec("UPDATE chat_service_links SET person_id = 'sam'");
  db.close();
  const other = await chatEngine(service, { home: engine.home });
  await soon(() => expect(other.links()?.links).toMatchObject([{ by: "sam", place: null }]));
  expect(JSON.stringify(other.links())).not.toContain("rota");
});

it("#4187: a mention that comes with the answer to that request counts", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const direct = await engine.link();
  service.calling = (call) => {
    if (call.kind !== "channel") return undefined;
    const value = { request: "r9", until: Date.now() + 60_000 };
    const { socket } = service;
    // Both in one piece, as when the line was slow.
    const tcp = (socket as unknown as { _socket: Socket })._socket;
    tcp.cork();
    service.frame({ t: "answer", id: call.id, ok: true, value });
    service.frame({ t: "place", request: "r9", place: CHANNEL, name: "", at: Date.now() });
    tcp.uncork();
    return new Promise<undefined>(() => {});
  };
  await channel(engine, direct);
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
});

it("#4187: only a shared place of the same person in the same workspace is taken for it", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const direct = await engine.link();
  const { request } = await channel(engine, direct);
  const told = (place: object) =>
    service.frame({
      t: "place",
      request,
      name: "",
      at: Date.now(),
      place: { ...CHANNEL, ...place },
    });
  told({ senderId: "U2" });
  told({ workspaceId: "W2" });
  told({ installationId: "slack:W2" });
  told({ placeId: "D9", audience: "private" });
  // Each frame comes in order, so with this answer they were all read.
  await engine.call("retry");
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(engine.links()?.linking).toMatchObject({ step: "command" });
  told({});
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
});

it("#4187: linking a channel that way ends with the direct-message link it goes by", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const over = { step: "ended", service: "slack", why: "refused" };
  // Unlinked here, and ended at the service.
  for (const end of [
    (linkId: string) => engine.call("unlink", { linkId }),
    async (linkId: string) => service.end(linkId, "app-removed"),
  ]) {
    const direct = await engine.link();
    const { request } = await channel(engine, direct);
    service.mention(request, CHANNEL);
    await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
    await end(direct);
    await soon(() => expect(engine.links()?.linking).toEqual(over));
    const confirm = { request, placeId: "C1", botId: "maple", replaces: null };
    await expect(engine.call("confirm", confirm)).rejects.toThrow("can't be finished");
    await soon(() => expect(service.links.size).toBe(0));
  }
});

it("#4187: it goes by the person's own direct-message link alone, on the device that asked", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const direct = await engine.link();
  const shared = await engine.link("C1");
  for (const linkId of [shared, "nothing"])
    await expect(channel(engine, linkId)).rejects.toThrow("has changed");
  const stranger = await engine.device();
  expect((await stranger.ask("call", "serviceLinks.channel", { linkId: direct })).ok).toBe(false);
  expect(service.calls.filter(({ kind }) => kind === "channel")).toEqual([]);

  const mine = await phone(engine);
  const { request } = await channel(engine, direct);
  service.mention(request, { ...CHANNEL, placeId: "C2" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
  const confirm = { request, placeId: "C2", botId: "maple", replaces: null };
  expect((await mine.ask("call", "serviceLinks.confirm", confirm)).ok).toBe(false);
  // Too late.
  engine.clock.advance(11 * 60_000);
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ step: "ended", why: "expired" }),
  );
  await expect(engine.call("confirm", confirm)).rejects.toThrow("can't be finished");
});

it("#4187: another Owner's direct-message link proves nobody but them", async () => {
  const service = await chatService();
  const first = await chatEngine(service);
  const direct = await first.link();
  await first.close();
  const db = new DatabaseSync(join(first.home, "record.sqlite"));
  addPerson(db, "sam", "owner");
  db.exec("UPDATE chat_links SET person_id = 'sam'");
  db.exec("UPDATE chat_service_links SET person_id = 'sam'");
  db.close();
  const engine = await chatEngine(service, { home: first.home });
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  await expect(channel(engine, direct)).rejects.toThrow("has changed");
  expect(service.calls.filter(({ kind }) => kind === "channel")).toEqual([]);
});

it("#4187: where the service can't do that yet, the person signs in as for a first link", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const direct = await engine.link();
  service.calling = (call) => (call.kind === "channel" ? { refused: "refused" } : undefined);
  const { request, url } = await channel(engine, direct);
  expect(url).toBe(`${service.origin}/link/${request}`);
  await soon(() => expect(engine.links()?.linking).toEqual({ step: "browser", service: "slack" }));
  await engine.call("finish", { request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "command" }));
  service.mention(request, CHANNEL);
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
  await engine.call("confirm", { request, placeId: "C1", botId: "maple", replaces: null });
  expect(service.links.size).toBe(2);
});

it("#4187: while the service is asked nothing is said of a page or a mention yet", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const direct = await engine.link();
  let go: () => void = () => {};
  service.calling = (call) =>
    call.kind === "channel"
      ? new Promise<undefined>((resolve) => (go = () => resolve(undefined)))
      : undefined;
  const asked = channel(engine, direct);
  await soon(() => expect(service.calls.at(-1)).toMatchObject({ kind: "channel" }));
  await engine.call("retry");
  expect(engine.links()?.linking).toBeNull();
  // A newer one takes its place, and what the service then gives is given back.
  const { request } = await start(engine);
  go();
  await expect(asked).rejects.toThrow("can't be finished");
  await soon(() => expect(service.calls.at(-1)).toMatchObject({ kind: "cancel" }));
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "browser" }));
  await engine.call("finish", { request, code: "good" });
});

/** An engine that offers Discord, with the person's direct messages there linked. */
async function discordLinked(changes: object = {}) {
  const service = await chatService();
  const config = { origin: service.origin, discordKey: discord().key };
  const engine = await chatEngine(service, { config, ...changes });
  return { service, engine, config, direct: await engine.link(DISCORD_DIRECT.placeId) };
}
const COMMAND = { step: "command", service: "discord", person: null };

it("#5460: with direct messages in Discord linked, a server's channel is linked by the command alone, with no page", async () => {
  const { direct, engine, service } = await discordLinked();
  const asked = await channel(engine, direct);
  expect(asked).toEqual({ request: expect.any(String) });
  expect(service.calls.at(-1)).toEqual({
    t: "call",
    id: expect.any(String),
    kind: "channel",
    linkId: direct,
  });
  const { request } = asked;
  await soon(() => expect(engine.links()?.linking).toEqual(COMMAND));
  service.mention(request, DISCORD_CHANNEL);
  const { placeId } = DISCORD_CHANNEL;
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({ step: "confirm", placeId, direct: false }),
  );
  // Nothing is linked before the person says so.
  expect(service.links.size).toBe(1);
  await engine.call("confirm", { request, placeId, botId: "cedar", replaces: null });
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([
      { id: direct, botId: "maple", direct: true },
      { botId: "cedar", placeId, direct: false },
    ]),
  );
  expect(service.calls.filter(({ kind }) => kind === "start")).toHaveLength(1);
});

it("#5460: only a server's channel, chosen by the same person in Discord, is taken for it", async () => {
  const { direct, engine, service } = await discordLinked();
  const { request } = await channel(engine, direct);
  const told = (place: object) =>
    service.frame({
      t: "place",
      request,
      name: "",
      at: Date.now(),
      place: { ...DISCORD_CHANNEL, ...place },
    });
  const other = "100000000000000009";
  // The first place that is taken stays, and a later one is only noted. So any of these would show.
  for (const [n, place] of [
    { senderId: other },
    { installationId: `discord:${other}` },
    { workspaceId: "@me" },
    { audience: "private" },
    CHANNEL,
  ].entries())
    told({ placeId: `30000000000000010${n}`, ...place });
  told({});
  await soon(() =>
    expect(engine.links()?.linking).toMatchObject({
      ...{ step: "confirm", laterIgnored: false },
      placeId: DISCORD_CHANNEL.placeId,
    }),
  );
});

it("#5460: a channel's link in Discord proves nobody, nor does another Owner's", async () => {
  const { config, direct, engine: first, service } = await discordLinked();
  const shared = await first.link(DISCORD_CHANNEL.placeId);
  for (const linkId of [shared, "nothing"])
    await expect(channel(first, linkId)).rejects.toThrow("has changed");
  await first.close();
  const db = new DatabaseSync(join(first.home, "record.sqlite"));
  addPerson(db, "sam", "owner");
  db.exec("UPDATE chat_links SET person_id = 'sam'");
  db.exec("UPDATE chat_service_links SET person_id = 'sam'");
  db.close();
  const engine = await chatEngine(service, { config, home: first.home });
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  await expect(channel(engine, direct)).rejects.toThrow("has changed");
  expect(service.calls.filter(({ kind }) => kind === "channel")).toEqual([]);
});

it("#5460: linking a channel in Discord ends with the direct-message link it goes by", async () => {
  const { direct, engine, service } = await discordLinked();
  const { request } = await channel(engine, direct);
  await soon(() => expect(engine.links()?.linking).toEqual(COMMAND));
  await engine.call("unlink", { linkId: direct });
  await soon(() =>
    expect(engine.links()?.linking).toEqual({ step: "ended", service: "discord", why: "refused" }),
  );
  service.mention(request, DISCORD_CHANNEL);
  await engine.call("retry");
  expect(engine.links()?.linking).toMatchObject({ step: "ended" });
  await soon(() => expect(service.links.size).toBe(0));
});

it("#5460: begun on two devices at once, the question comes only where the later one began", async () => {
  const { direct, engine, service } = await discordLinked();
  const mine = await phone(engine);
  const devices = [
    { links: engine.links, ask: engine.ask },
    { links: mine.links, ask: mine.ask },
  ];
  const answers = await Promise.all(
    devices.map(({ ask }) => ask("call", "serviceLinks.channel", { linkId: direct })),
  );
  expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
  const won = answers.findIndex(({ ok }) => ok);
  const [on, off] = [devices[won]!, devices[1 - won]!];
  const { request } = answers[won]!.value as { request: string };
  service.mention(request, DISCORD_CHANNEL);
  await soon(() => {
    expect(on.links()?.linking).toMatchObject({ step: "confirm", request });
    expect(off.links()?.linking).toMatchObject({ step: "ended", why: "cancelled" });
  });
  const { placeId } = DISCORD_CHANNEL;
  const confirm = { request, placeId, botId: "maple", replaces: null };
  expect((await off.ask("call", "serviceLinks.confirm", confirm)).ok).toBe(false);
  expect(service.links.size).toBe(1);
  expect((await on.ask("call", "serviceLinks.confirm", confirm)).ok).toBe(true);
});

it("#5460: where the service can't do that in Discord, the person signs in as for a first link", async () => {
  const { direct, engine, service } = await discordLinked();
  service.calling = (call) => (call.kind === "channel" ? { refused: "refused" } : undefined);
  const { request, url } = await channel(engine, direct);
  expect(url).toBe(`${service.origin}/link/${request}`);
  await soon(() =>
    expect(engine.links()?.linking).toEqual({ step: "browser", service: "discord" }),
  );
  await engine.call("finish", { request, code: "good" });
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "command" }));
  service.mention(request, DISCORD_CHANNEL);
  await soon(() => expect(engine.links()?.linking).toMatchObject({ step: "confirm" }));
  const { placeId } = DISCORD_CHANNEL;
  await engine.call("confirm", { request, placeId, botId: "maple", replaces: null });
  expect(service.links.size).toBe(2);
});
