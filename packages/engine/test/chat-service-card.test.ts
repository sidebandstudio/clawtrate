// An answer others would read is its person's to post first (#4187): a card they alone see, there
// and in Clawtrate, where the first press counts and only for exactly those words. Stand-ins only.
import { CHAT_CARD_MAX } from "@clawtrate/core";
import { expect, it } from "vitest";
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
  return { service, engine, linkId, card, seq: waits!.seq };
}
const press = (
  service: ChatStandIn,
  linkId: string,
  card: string,
  which: "post" | "dont",
  over: object = {},
) => service.deliver(linkId, { kind: "press", card, press: which, threadId: "", ...over } as never);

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

it("#4187: a press for other words, from someone else or for another place posts nothing", async () => {
  const { card, engine, linkId, service } = await asked();
  for (const over of [{ senderId: "U2" }, { placeId: "C2" }, { workspaceId: "W2" }])
    expect(await service.got(press(service, linkId, card, "post", over))).toBe("duplicate");
  for (const which of ["post", "dont"] as const)
    expect(await service.got(press(service, linkId, "other-words", which))).toBe("duplicate");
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
    const { deviceId } = phone;
    expect(await engine.ask("call", "device.owner.set", { deviceId, ownerDevice })).toMatchObject({
      ok: true,
    });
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
