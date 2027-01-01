// An answer others would read is its person's to post first (#4187): a card they alone see, there
// and in Clawtrate, where the first press counts and only for exactly those words. Stand-ins only.
import { CHAT_CARD_MAX } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  CHANNEL,
  chatEngine,
  chatService,
  DIRECT,
  soon,
  type ChatStandIn,
} from "./chat-service-stand-in.ts";
import { standInSender } from "./push-sender.ts";

async function asked(over: Parameters<typeof chatEngine>[1] = {}) {
  const service = await chatService();
  const engine = await chatEngine(service, over);
  const linkId = await engine.link(CHANNEL.placeId);
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() => expect(service.cards()).toHaveLength(1));
  const { card } = service.cards()[0]!;
  const [waits] = await engine.waiting();
  return { service, engine, linkId, card, seq: waits!.seq, taskId: waits!.taskId };
}
const press = (
  service: ChatStandIn,
  linkId: string,
  card: string,
  which: "post" | "dont",
  over: object = {},
) => service.deliver(linkId, { kind: "press", card, press: which, threadId: "", ...over } as never);

const missing = {
  id: "F1",
  name: "notes.txt",
  type: "text/plain",
  size: 0,
  unreadable: true as const,
};
const notice = `Clawtrate couldn't get "notes.txt" from Slack.`;

it("#5898: the same missing file notice waits on both cards after a restart and goes once to the approved thread", async () => {
  const service = await chatService();
  const first = await chatEngine(service, { answer: () => "Nine." });
  const { home, clock } = first;
  const linkId = await first.link(CHANNEL.placeId);
  const threadId = "100.1";
  service.deliver(linkId, { threadId, files: [missing] });
  const text = `Nine.\n\n${notice}`;
  await soon(() => expect(service.cards()).toMatchObject([{ text }]));
  const { card } = service.cards()[0]!;
  const [waiting] = await first.waiting();
  expect(waiting).toMatchObject({ linkId, reply: { text, digest: card } });
  const { seq, taskId } = waiting!;
  expect((await first.snapshot(taskId)).messages.filter((row) => row.role === "bot")).toMatchObject(
    [{ text: "Nine." }],
  );
  await first.close();
  const again = await chatEngine(service, { home, clock });
  await soon(() => expect(again.links()?.reachable).toBe(true));
  expect(await again.waiting()).toMatchObject([{ seq, linkId, reply: { text, digest: card } }]);
  expect(service.texts()).toEqual([]);
  const there = press(service, linkId, card, "post");
  const here = again.call("post", { seq, digest: card }).catch((error: Error) => error.message);
  await Promise.all([service.got(there), here]);
  await soon(() => expect(service.texts()).toEqual([text]));
  expect(service.posted.find((each) => each.what.as === "post")).toMatchObject({
    threadId,
    linkId,
  });
  expect(await service.got(press(service, linkId, card, "post"))).toBe("duplicate");
  await again.close();
  const last = await chatEngine(service, { home, clock });
  await soon(() => expect(last.links()?.reachable).toBe(true));
  expect(await last.waiting()).toEqual([]);
  expect(service.texts()).toEqual([text]);
});

it("#5898: a missing file notice that takes the reply past the card limit leaves the whole answer in Clawtrate", async () => {
  const service = await chatService();
  const text = "Nine. ".repeat(Math.floor(CHAT_CARD_MAX.slack / 6)).trim();
  const engine = await chatEngine(service, { answer: () => text });
  service.deliver(await engine.link(CHANNEL.placeId), { files: [missing] });
  await soon(() =>
    expect(service.posted.map((each) => each.what)).toContainEqual({
      as: "status",
      status: "waiting",
      why: "too-long",
    }),
  );
  expect(service.cards()).toEqual([]);
  expect(await engine.waiting()).toMatchObject([{ reply: { text: `${text}\n\n${notice}` } }]);
});

it("#4187: nothing goes to a channel before its person posts it, and then exactly those words", async () => {
  const { card, engine, linkId, service } = await asked();
  expect(service.texts()).toEqual([]);
  expect(service.cards()).toEqual([{ as: "card", card, text: "The light is on." }]);
  expect(await engine.waiting()).toMatchObject([
    { linkId, reply: { text: "The light is on.", digest: card, files: [] } },
  ]);
  expect(await service.got(press(service, linkId, card, "post"))).toBe("running");
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(service.posted.find((each) => each.what.as === "post")).toMatchObject({
    threadId: "100.1",
  });
  await soon(() =>
    expect(service.posted.map(({ what }) => what)).toContainEqual({
      as: "card-gone",
      card,
      posted: true,
      text: "Posted in this channel.",
    }),
  );
  expect(await engine.waiting()).toEqual([]);
  // The working line ended with the card, and isn't ended again.
  await new Promise((resolve) => setTimeout(resolve, 100));
  const signs = service.posted.filter(({ what }) => what.as === "status");
  expect(signs.map(({ what }) => what)).toEqual([{ as: "status", status: "done" }]);
});

it("#4187: an answer's formatting is on the card, in Clawtrate and in the post, each the same", async () => {
  const words = [
    "**Open** at `06:00`.",
    "- [Tides](https://example.com/tides?day=1)\n- *Low* at noon",
    "```sh\ntide --now\n```",
  ].join("\n\n");
  const { card, engine, linkId, service } = await asked({ answer: () => words });
  expect(service.cards()).toEqual([{ as: "card", card, text: words }]);
  expect(await engine.waiting()).toMatchObject([{ reply: { text: words, digest: card } }]);
  expect(await service.got(press(service, linkId, card, "post"))).toBe("running");
  await soon(() => expect(service.texts()).toEqual([words]));
});

it("#4187: a table is given as lines, on the card and in the post alike", async () => {
  const answer = () => "| Lamp | On |\n|---|---|\n| Hall | yes |\n| Attic | no |";
  const { card, linkId, service } = await asked({ answer });
  const lines = "- Lamp: Hall · On: yes\n- Lamp: Attic · On: no";
  expect(service.cards()).toEqual([{ as: "card", card, text: lines }]);
  expect(await service.got(press(service, linkId, card, "post"))).toBe("running");
  await soon(() => expect(service.texts()).toEqual([lines]));
});

it("#4187: a card shows an answer whole that goes as more than one post", async () => {
  const text = Array.from({ length: 80 }, (_, i) =>
    `${i}. ${"The light is on. ".repeat(5)}`.trim(),
  ).join("\n\n");
  const { card, linkId, service } = await asked({ answer: () => text });
  expect(service.cards()).toEqual([{ as: "card", card, text }]);
  expect(await service.got(press(service, linkId, card, "post"))).toBe("running");
  await soon(() => expect(service.texts().join("\n\n")).toBe(text));
  expect(service.texts().length).toBeGreaterThan(1);
});

it("#4187: Post pressed there and in Clawtrate at once posts once", async () => {
  const { card, engine, linkId, seq, service } = await asked();
  const there = press(service, linkId, card, "post");
  const here = engine.call("post", { seq, digest: card }).catch((error: Error) => error.message);
  const results = [await service.got(there), await here];
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(results).toSatisfy(
    ([a, b]) =>
      (a === "running" && b === "This was already settled.") ||
      (a === "duplicate" && (b as { outcome: string }).outcome === "posted"),
  );
  expect(await service.got(press(service, linkId, card, "post"))).toBe("duplicate");
  expect(service.texts()).toHaveLength(1);
});

it("#4187: once Post was pressed no other press changes what becomes of the answer", async () => {
  const { card, engine, linkId, service } = await asked();
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  service.sending = ({ what }) =>
    what.as === "post" ? held.then(() => ({ outcome: "posted" })) : { outcome: "posted" };
  expect(await service.got(press(service, linkId, card, "post"))).toBe("running");
  for (const which of ["dont", "post"] as const)
    expect(await service.got(press(service, linkId, card, which))).toBe("duplicate");
  release();
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  await soon(() =>
    expect(service.posted.map(({ what }) => what)).toContainEqual({
      as: "card-gone",
      card,
      posted: true,
      text: "Posted in this channel.",
    }),
  );
  expect(await engine.waiting()).toEqual([]);
});

it("#4187: Don't post keeps the answer in Clawtrate alone", async () => {
  const { card, engine, linkId, service } = await asked();
  expect(await service.got(press(service, linkId, card, "dont"))).toBe("running");
  expect(await service.got(press(service, linkId, card, "post"))).toBe("duplicate");
  expect(await engine.waiting()).toEqual([]);
  await soon(() =>
    expect(service.posted.map(({ what }) => what)).toContainEqual({
      as: "card-gone",
      card,
      posted: false,
    }),
  );
  expect(service.texts()).toEqual([]);
});

it("#5846: a press on an answer that newer ones let go isn't told that somebody settled it", async () => {
  const { card, engine, linkId, service } = await asked();
  for (let n = 2; n <= 6; n += 1) {
    service.deliver(linkId, { threadId: `100.${n}` });
    await soon(() => expect(service.cards()).toHaveLength(n));
  }
  // At Slack only a press changes the card itself.
  const gone = { as: "card-gone", card, posted: false };
  await soon(() => expect(service.sends.map(({ what }) => what)).toContainEqual(gone));
  for (const which of ["post", "dont"] as const)
    expect(await service.got(press(service, linkId, card, which))).toBe("let-go");
  // A no in Clawtrate did settle its answer.
  const [next, ...rest] = await engine.waiting();
  await engine.call("dismiss", { seq: next!.seq });
  const pressed = press(service, linkId, next!.reply!.digest, "post");
  expect(await service.got(pressed)).toBe("duplicate");
  expect(rest).toHaveLength(4);
  expect(service.texts()).toEqual([]);
});

it("#5846: an answer whose Post was pressed stays settled when Stop ended it before it went", async () => {
  const { card, engine, linkId, service } = await asked();
  service.sending = ({ what }) =>
    what.as === "post" ? new Promise(() => {}) : { outcome: "posted" };
  expect(await service.got(press(service, linkId, card, "post"))).toBe("running");
  service.ready = { stopped: [{ linkId, threadId: "100.1" }] };
  const before = service.signedIn.length;
  service.cut();
  await engine.call("retry");
  await soon(() => expect(service.signedIn).toHaveLength(before + 1));
  expect(await service.got(press(service, linkId, card, "post"))).toBe("duplicate");
  expect(await engine.waiting()).toEqual([]);
  expect(service.texts()).toEqual([]);
});

it("#4187: a press for other words, from someone else or for another place posts nothing", async () => {
  const { card, engine, linkId, service } = await asked();
  for (const over of [{ senderId: "U2" }, { placeId: "C2" }, { workspaceId: "W2" }])
    expect(await service.got(press(service, linkId, card, "post", over))).toBe("duplicate");
  for (const which of ["post", "dont"] as const)
    expect(await service.got(press(service, linkId, "other-words", which))).toBe("let-go");
  await expect(engine.call("post", { seq: 1, digest: "other-words" })).rejects.toThrow(
    "has changed",
  );
  expect(service.texts()).toEqual([]);
  expect(await engine.waiting()).toHaveLength(1);
});

it("#4187: an answer longer than a card holds waits in Clawtrate alone, and its thread hears why", async () => {
  const service = await chatService();
  const text = "Nine boats left. ".repeat(CHAT_CARD_MAX.slack / 16);
  const engine = await chatEngine(service, { answer: () => text });
  service.deliver(await engine.link(CHANNEL.placeId));
  const why = { as: "status", status: "waiting", why: "too-long" };
  await soon(() => expect(service.posted.map(({ what }) => what)).toEqual([why]));
  expect((await engine.waiting())[0]!.reply!.text).toBe(text.trim());
});

it("#4187: a card nobody could be shown stays in Clawtrate, where it can still be posted", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link(CHANNEL.placeId);
  service.sending = ({ what }) =>
    what.as === "card" ? { outcome: "failed", why: "away" } : { outcome: "posted" };
  service.deliver(linkId);
  await soon(() =>
    expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "waiting" }),
  );
  const [waits] = await engine.waiting();
  await expect(
    engine.call("post", { seq: waits!.seq, digest: waits!.reply!.digest }),
  ).resolves.toEqual({ outcome: "posted" });
  expect(service.texts()).toEqual(["The light is on."]);
});

it.each(["is back", "started again"])(
  "#5721: a card that went as the line was cut goes again as the same one once its engine %s",
  async (what) => {
    const service = await chatService();
    const engine = await chatEngine(service);
    const linkId = await engine.link(CHANNEL.placeId);
    const cards = () => service.sends.filter((send) => send.what.as === "card");
    service.sending = (send) => (send.what.as === "card" ? "lost" : { outcome: "posted" });
    service.deliver(linkId, { threadId: "100.1" });
    await soon(() => expect(cards()).toHaveLength(1));
    await soon(() => expect(engine.links()?.reachable).toBe(false));
    service.sending = () => ({ outcome: "posted" });
    if (what === "is back") engine.clock.advance(60_000);
    else {
      await engine.close();
      await chatEngine(service, { home: engine.home });
    }
    await soon(() => expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "done" }));
    // The service takes an id once, and none that is half a day old: it may have forgotten that.
    const [first, again, ...rest] = cards();
    expect(rest).toEqual([]);
    expect(again!.sendId).toBe(first!.sendId);
    expect(again!.at).toBeLessThanOrEqual(first!.at);
    expect(service.cards()).toHaveLength(1);
  },
);

it("#4187: the person's own conversation answers without asking, unless others read there too", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link(DIRECT.placeId);
  service.deliver(linkId);
  await soon(() => expect(service.texts()).toHaveLength(1));
  // Shared with another company: the service says so with the message.
  service.deliver(linkId, { audience: "shared" });
  await soon(async () => expect(await engine.waiting()).toHaveLength(1));
  expect(service.texts()).toHaveLength(1);
});

it("#4187: while its person isn't in the channel, one line where they chat alone says so", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const alone = await engine.link();
  const linkId = await engine.link(CHANNEL.placeId, "cedar");
  service.sending = ({ what }) =>
    what.as === "card" ? { outcome: "failed", why: "away" } : { outcome: "posted" };
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() => expect(service.texts()).toHaveLength(1));
  const said = service.posted.find(({ what }) => what.as === "post");
  expect(said).toMatchObject({
    linkId: alone,
    what: { text: "Cedar has an answer for a channel here. It waits for you in Clawtrate." },
  });
  expect(await engine.waiting()).toMatchObject([{ linkId, reply: { text: "The light is on." } }]);
});

it("#4187: an answer that waits is told to its person's own closed phone, and to no other", async () => {
  const sender = await standInSender();
  const service = await chatService();
  const engine = await chatEngine(service, { pushUrl: sender.url });
  for (const [address, ownerDevice] of [
    ["address-of-a-phone-of-nobodys", false],
    ["address-of-the-persons-own", true],
  ] as const) {
    const phone = await engine.device();
    if (ownerDevice) await phone.marked();
    expect(await phone.ask("call", "device.push.set", { address })).toMatchObject({ ok: true });
    phone.leave();
  }
  await soon(async () => {
    const { value } = await engine.ask("read", "devices.list");
    expect((value as { connected: boolean }[]).map(({ connected }) => connected)).toEqual([
      false,
      false,
    ]);
  });
  const linkId = await engine.link(CHANNEL.placeId);
  service.deliver(linkId);
  await sender.received(1);
  await soon(() => expect(service.cards()).toHaveLength(1));
  const [task] = engine.tasks();
  expect(sender.bodies.map((body) => JSON.parse(body) as object)).toEqual([
    {
      address: "address-of-the-persons-own",
      kind: "approval",
      engineId: expect.any(String),
      botId: "maple",
      taskId: task!.id,
      botName: "",
    },
  ]);
});

describe("a press its person read won't run", () => {
  /** The service takes nothing that names one of `late`, and holds back its word of a post. */
  const pressed = async (which: "post" | "dont" = "post") => {
    const f = await asked();
    const { card, engine, linkId, service } = f;
    const late = new Set<string>();
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let releaseNext = (): void => {};
    const next = new Promise<void>((resolve) => (releaseNext = resolve));
    service.sending = async ({ eventId, what }) => {
      if (what.as === "post") await (eventId === first ? held : next);
      return late.has(eventId ?? "")
        ? { outcome: "failed", why: "too-late" }
        : { outcome: "posted" };
    };
    const first = press(service, linkId, card, which);
    expect(await service.got(first)).toBe("running");
    const waits = () => engine.links()?.waiting?.map(({ stands }) => stands);
    const again = async () => {
      await soon(() => expect(waits()).toEqual(["post"]));
      const second = press(service, linkId, card, "post");
      expect(await service.got(second)).toBe("running");
      release();
      // What the first one came to says nothing of this one.
      await soon(() =>
        expect(service.sends).toContainEqual(
          expect.objectContaining({
            eventId: second,
            what: expect.objectContaining({ as: "post" }),
          }),
        ),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(waits()).toEqual(["posting"]);
      releaseNext();
      await soon(() => expect(service.texts()).toEqual(["The light is on."]));
      await soon(() => expect(waits()).toEqual([]));
      await soon(() => expect(service.posted.at(-1)?.what.as).toBe("card-gone"));
      const named = service.posted.filter(({ what }) => what.as !== "card" && what.as !== "status");
      expect(named.map(({ eventId, what }) => [what.as, eventId])).toEqual(
        expect.arrayContaining([
          ["post", second],
          ["card-gone", second],
        ]),
      );
    };
    return { ...f, again, first, late, release, releaseNext, waits };
  };

  it("#5427: is named by all that comes of it", async () => {
    const { first, release, service } = await pressed();
    await soon(() => expect(service.sends.at(-1)?.what.as).toBe("post"));
    release();
    await soon(() => expect(service.sends.at(-1)?.what.as).toBe("card-gone"));
    expect(
      service.sends.filter(({ eventId }) => eventId === first).map(({ what }) => what.as),
    ).toEqual(["post", "card-gone"]);
  });

  it.each(["post", "dont"] as const)(
    "#5427: leaves the answer waiting with its card, and the next one posts it once (%s)",
    async (which) => {
      const { again, first, late, linkId, service, waits } = await pressed(which);
      await soon(() => expect(waits()).toEqual(which === "post" ? ["posting"] : []));
      late.add(first);
      service.frame({ t: "late", linkId, eventId: first });
      await again();
    },
  );

  it.each(["post", "dont"] as const)(
    "#5427: is told of as the engine connects again, before it sends anything (%s)",
    async (which) => {
      const { again, first, late, linkId, service } = await pressed(which);
      late.add(first);
      service.ready = { late: [{ linkId, eventId: first }] };
      service.cut();
      await soon(() => expect(service.signedIn).toHaveLength(2));
      await again();
    },
  );

  it("#5427: leaves the answer waiting also when its person stopped something else in that thread since", async () => {
    const { again, first, late, linkId, service } = await pressed();
    late.add(first);
    service.ready = {
      late: [{ linkId, eventId: first }],
      stopped: [{ linkId, threadId: "100.1" }],
    };
    service.cut();
    await soon(() => expect(service.signedIn).toHaveLength(2));
    await again();
  });

  it("#5427: changes nothing of a post its person then asked for in Clawtrate", async () => {
    const { card, engine, first, late, linkId, release, releaseNext, seq, service, waits } =
      await pressed();
    late.add(first);
    service.frame({ t: "late", linkId, eventId: first });
    await soon(() => expect(waits()).toEqual(["post"]));
    const posting = engine.call("post", { seq, digest: card });
    await soon(() => expect(waits()).toEqual(["posting"]));
    service.frame({ t: "late", linkId, eventId: first });
    release();
    releaseNext();
    expect(await posting).toEqual({ outcome: "posted" });
    expect(service.texts()).toEqual(["The light is on."]);
  });

  it.each([3, -3])(
    "#5427: isn't taken once its time is over at the service, with this clock %i hours off",
    async (hours) => {
      const { card, engine, linkId, service } = await asked();
      engine.clock.advance(hours * 60 * 60_000);
      service.cut();
      await soon(() => expect(service.signedIn).toHaveLength(2));
      // A minute, since what the sign-in's answer took to arrive isn't counted.
      const over = { until: Date.now() - 60_000 };
      const late = [
        press(service, linkId, card, "post", over),
        press(service, linkId, card, "dont", over),
      ];
      const now = press(service, linkId, card, "post");
      expect(await service.got(now)).toBe("running");
      await soon(() => expect(service.texts()).toEqual(["The light is on."]));
      expect(service.gots.filter(({ eventId }) => late.includes(eventId))).toEqual([]);
      const never = press(service, linkId, card, "post", { until: undefined });
      expect(await service.got(never)).toBe("refused");
    },
  );

  it("#5427: takes nothing back that its person sent again from Clawtrate since", async () => {
    const { card, engine, linkId, seq, service, taskId } = await asked();
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    service.sending = ({ what }) =>
      what.as === "post" ? { outcome: "failed", why: "refused" } : { outcome: "posted" };
    const first = press(service, linkId, card, "post");
    await soon(async () =>
      expect(await engine.call("waiting", { taskId })).toMatchObject([{ stands: "failed" }]),
    );
    service.sending = async ({ what }) => {
      if (what.as === "post") await held;
      return { outcome: "posted" };
    };
    const again = engine.call("again", { seq });
    await soon(() =>
      expect(service.sends.filter(({ what }) => what.as === "post")).toHaveLength(2),
    );
    service.frame({ t: "late", linkId, eventId: first });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(engine.links()?.waiting).toMatchObject([{ stands: "posting" }]);
    release();
    expect(await again).toEqual({ outcome: "posted" });
    expect(service.texts()).toEqual(["The light is on."]);
  });
});

it("#5427: the same press handed over again is taken once, and its card goes again", async () => {
  const { card, linkId, service } = await asked();
  const eventId = press(service, linkId, card, "post");
  await soon(() => expect(service.posted.at(-1)?.what.as).toBe("card-gone"));
  press(service, linkId, card, "post", { eventId });
  await soon(() => expect(service.gots.filter((got) => got.eventId === eventId)).toHaveLength(2));
  expect(service.gots.at(-1)).toMatchObject({ result: "running" });
  await soon(() =>
    expect(service.sends.filter(({ what }) => what.as === "card-gone")).toHaveLength(2),
  );
  expect(service.texts()).toEqual(["The light is on."]);
});
