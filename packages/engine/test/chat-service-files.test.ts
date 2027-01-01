// The files a bot hands over with its answer (#4187): they go after its words, or the person is
// told which stay in Clawtrate. Stand-ins only, on loopback.
import type { ChatSend } from "@clawtrate/core/chat-service";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EngineRecord } from "../src/index.ts";
import type { ServiceWaiting } from "../src/wire/frames.ts";
import {
  CHANNEL,
  chatEngine,
  chatService,
  discord,
  DIRECT,
  DISCORD_CHANNEL,
  DISCORD_DIRECT,
  soon,
  underQuestion,
  steppedClock,
} from "./chat-service-stand-in.ts";

/**
 * An engine whose bot hands over `files` in each answer, as its tools do. `wrong`: how far its
 * computer's clock is off.
 */
async function handing(
  files: Record<string, string | number>,
  placeId = DIRECT.placeId,
  wrong = 0,
) {
  const subscribed = vi.spyOn(EngineRecord.prototype, "subscribe");
  const service = await chatService();
  const at = discord();
  const clock = steppedClock();
  clock.advance(wrong);
  const given: string[] = [];
  const engine = await chatEngine(service, {
    clock,
    config: { origin: service.origin, discordKey: at.key },
    // Long enough for the files, which its tools send while it works.
    answer: (question) => {
      given.push(question);
      return [
        { type: "pause", ms: 200 },
        { type: "say", pieces: ["Here it is."] },
      ];
    },
  });
  const record = subscribed.mock.contexts.at(-1) as EngineRecord;
  subscribed.mockRestore();
  mkdirSync(join(engine.home, "files"), { recursive: true });
  const send = (taskId: string, name: string, held: string | number) => {
    const hash = createHash("sha256").update(name).digest("hex");
    if (typeof held === "string") writeFileSync(join(engine.home, "files", hash), held);
    const size = typeof held === "number" ? held : Buffer.byteLength(held);
    const { receipt } = record.commit({
      id: `test:${taskId}:${name}`,
      kind: "file.send",
      at: clock.now(),
      payload: { taskId, name, type: "text/plain", size, hash },
    });
    expect(receipt.error).toBeNull();
  };
  record.subscribe(({ kind, taskId }) => {
    if (kind !== "turn.began") return;
    setImmediate(() => {
      for (const [name, held] of Object.entries(files)) send(taskId!, name, held);
    });
  });
  const linkId = await engine.link(placeId);
  return { at, engine, given, linkId, service };
}

it("#4187: at Slack an answer's files are handed over first and go in one post after its words", async () => {
  const { linkId, service } = await handing({ "plan.txt": "Nine boats.", "list.txt": "Ten." });
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() =>
    expect(service.posted.filter(({ what }) => what.as !== "status")).toMatchObject([
      { threadId: "100.1", what: { as: "post", text: "Here it is." } },
      { threadId: "100.1", what: { as: "files", files: ["F-out-1", "F-out-2"] } },
    ]),
  );
  expect(service.handed).toMatchObject([
    { linkId, name: "plan.txt", text: "Nine boats." },
    { linkId, name: "list.txt", text: "Ten." },
  ]);
});

it("#8612: once a run can't open bot.json, no other file of an answer is handed over until it can be opened", async () => {
  const { engine, linkId, service } = await handing({
    "plan.txt": "Nine boats.",
    "list.txt": "Ten.",
  });
  const file = join(engine.home, "bots", "maple", "bot.json");
  service.filing = async () => {
    service.filing = () => undefined;
    chmodSync(file, 0o000);
    const { made } = await engine.ask("command", "task.create", { botId: "maple", text: "Go" });
    await soon(async () => {
      const { turns } = await engine.snapshot((made as string[])[0]!);
      expect(turns).toMatchObject([{ status: "finished" }]);
    });
    return undefined;
  };
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() =>
    expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "failed", why: "kept" }),
  );
  expect(service.handed.map(({ name }) => name)).toEqual(["plan.txt"]);
  chmodSync(file, 0o600);
  expect(await engine.call("again", { seq: 1 })).toEqual({ outcome: "posted" });
  // The words were there, and the files go together.
  expect(service.texts()).toEqual(["Here it is."]);
  expect(service.posted.filter(({ what }) => what.as === "files")).toMatchObject([
    { what: { files: ["F-out-2", "F-out-3"] } },
  ]);
});

it("#8612: files kept back as bot.json closed aren't said to be refused by Slack", async () => {
  const { engine, linkId, service } = await handing(
    { "plan.txt": "Nine boats.", "list.txt": "Ten." },
    CHANNEL.placeId,
  );
  const file = join(engine.home, "bots", "maple", "bot.json");
  service.filing = async () => {
    service.filing = () => undefined;
    chmodSync(file, 0o000);
    const { made } = await engine.ask("command", "task.create", { botId: "maple", text: "Go" });
    await soon(async () => {
      const { turns } = await engine.snapshot((made as string[])[0]!);
      expect(turns).toMatchObject([{ status: "finished" }]);
    });
    return undefined;
  };
  service.deliver(linkId, { threadId: "100.1" });
  await soon(async () => expect(await engine.waiting()).toHaveLength(1));
  const [{ reply, seq, taskId }] = (await engine.waiting()) as [ServiceWaiting];
  expect(await engine.call("post", { seq, digest: reply!.digest })).toEqual({ outcome: "failed" });
  chmodSync(file, 0o600);
  // The words are there. Slack was asked for nothing more, so there is no reason of its own to show.
  expect(service.texts()).toEqual(["Here it is."]);
  const [kept] = await engine.call<ServiceWaiting[]>("waiting", { taskId });
  expect(kept!.reply).toMatchObject({ part: true, why: null, again: true });
});

it("#5337: at Slack files whose answer was lost are asked for again, and handed over once", async () => {
  const { linkId, service } = await handing({ "plan.txt": "Nine boats." });
  const asked: ChatSend[] = [];
  service.sending = (send) =>
    send.what.as === "files" && asked.push(send) === 1 ? "lost" : { outcome: "posted" };
  service.deliver(linkId);
  await soon(() => expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "done" }));
  const files = service.sends.filter(({ what }) => what.as === "files");
  expect(files).toHaveLength(2);
  expect({ ...files[1], id: "" }).toEqual({ ...files[0], id: "" });
  expect(files[0]!.what).toEqual({ as: "files", files: ["F-out-1"] });
  expect(service.handed).toHaveLength(1);
});

it("#4187: at Discord each file is a post of its own, by the address of its command alone", async () => {
  const { at, linkId, service } = await handing(
    { "plan.txt": "Nine boats." },
    DISCORD_DIRECT.placeId,
  );
  const asked = at.interaction();
  service.deliver(linkId, { ...asked, text: "Is the light on?" });
  await soon(() => expect(service.handed).toHaveLength(1));
  expect(service.handed[0]).toMatchObject({
    name: "plan.txt",
    text: "Nine boats.",
    send: { threadId: asked.threadId, reply: asked.reply.token },
  });
  expect(service.texts()).toEqual(["Here it is."]);
});

it("#5375: at Discord a file names the question it answers", async () => {
  const { at, linkId, service } = await handing(
    { "plan.txt": "Nine boats." },
    DISCORD_DIRECT.placeId,
  );
  const asked = at.interaction();
  service.deliver(linkId, { ...asked, text: "Is the light on?" });
  await soon(() => expect(service.handed).toHaveLength(1));
  expect(service.handed[0]!.send!.eventId).toBe(asked.eventId);
});

it("#4187: a file too large for the place is named, and the rest still goes", async () => {
  const { engine, linkId, service } = await handing({
    "film.mov": 40 * 1024 * 1024,
    "plan.txt": "Nine boats.",
  });
  service.deliver(linkId);
  await soon(() => expect(service.handed.map(({ name }) => name)).toEqual(["plan.txt"]));
  expect(service.texts()).toEqual([
    "Here it is.\n\nfilm.mov can't be sent here. It's in Clawtrate.",
  ]);
  expect(await engine.waiting()).toEqual([]);
});

it("#4187: a card names the files that go with the answer, and they go once it is posted", async () => {
  const { linkId, service } = await handing({ "plan.txt": "Nine boats." }, CHANNEL.placeId);
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() =>
    expect(service.cards()).toMatchObject([{ text: "Here it is.", note: "With plan.txt." }]),
  );
  expect(service.handed).toEqual([]);
  const { card } = service.cards()[0]!;
  service.deliver(linkId, { kind: "press", press: "post", card, threadId: "100.1" } as never);
  await soon(() => expect(service.posted.map(({ what }) => what.as)).toContain("files"));
  expect(service.handed).toMatchObject([{ name: "plan.txt" }]);
});

async function shared(place: typeof CHANNEL) {
  const { at, engine, linkId, service } = await handing(
    { "plan.txt": "Nine boats." },
    place.placeId,
  );
  const signed = place.service === "discord";
  service.deliver(linkId, signed ? at.interaction() : { threadId: "100.1" });
  await soon(() => expect(service.cards()).toHaveLength(1));
  const { card } = service.cards()[0]!;
  const post = () => {
    const press = signed
      ? at.interaction({ type: 3, data: { custom_id: `post ${card}` } })
      : { threadId: "100.1" };
    service.deliver(linkId, { ...press, kind: "press", card, press: "post" });
  };
  return { engine, linkId, service, post };
}

const saidIn = ({ service }: { service: string }) =>
  service === "discord" ? underQuestion("Here it is.") : "Here it is.";

it.each([CHANNEL, DISCORD_CHANNEL])(
  "#6459: when the bot changes after the words went, the private result says only part was posted ($service)",
  async (place) => {
    const { engine, linkId, service, post } = await shared(place);
    const held = Promise.withResolvers<void>();
    service.sending = async ({ what }) => {
      if (what.as === "post") await held.promise;
      return { outcome: "posted" };
    };
    post();
    await soon(() => expect(service.sends.some(({ what }) => what.as === "post")).toBe(true));
    await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
    held.resolve();
    await soon(() => expect(service.posted.at(-1)?.what.as).toBe("card-gone"));
    expect(service.posted.at(-1)?.what).toMatchObject({
      posted: true,
      text: "Only part of this was posted in this channel. Look there before you post the rest.",
    });
    expect(service.texts()).toEqual([saidIn(place)]);
    expect(service.handed).toHaveLength(0);
  },
);

it.each([CHANNEL, DISCORD_CHANNEL])(
  "#6459: a full service gets the private result again under the same id without reposting ($service)",
  async (place) => {
    const { engine, service, post } = await shared(place);
    const ids: string[] = [];
    service.calling = (call) => {
      if (call.kind !== "send" || call.what.as !== "card-gone") return;
      ids.push(call.sendId);
      if (ids.length === 1) return { refused: "full" };
    };
    post();
    await soon(() => expect(ids).toHaveLength(1));
    for (let step = 0; step < 13; step++) {
      engine.clock.advance(5_000);
      await engine.waiting();
    }
    await soon(() =>
      expect(service.posted.at(-1)?.what).toMatchObject({ text: "Posted in this channel." }),
    );
    expect(ids).toEqual([ids[0], ids[0]]);
    expect(service.signedIn).toHaveLength(1);
    expect(service.texts()).toEqual([saidIn(place)]);
    expect(service.handed).toHaveLength(1);
  },
);

it("#4187: a file that can't go is told as one that stays, and Post sends the others", async () => {
  const { engine, linkId, service } = await handing(
    { "film.mov": 40 * 1024 * 1024, "plan.txt": "Nine boats." },
    CHANNEL.placeId,
  );
  service.deliver(linkId, { threadId: "100.1" });
  await soon(async () => expect(await engine.waiting()).toHaveLength(1));
  const [{ reply, seq }] = (await engine.waiting()) as [ServiceWaiting];
  const film = reply!.files.find(({ name }) => name === "film.mov")!;
  expect(reply!.files).toHaveLength(2);
  expect(reply!.stay).toEqual([film.id]);
  // The card says which one stays: the words are the answer's own.
  expect(reply!.text).toBe("Here it is.");
  await engine.call("post", { seq, digest: reply!.digest });
  expect(service.texts()).toEqual(["Here it is."]);
  expect(service.handed.map(({ name }) => name)).toEqual(["plan.txt"]);
});

describe.each([
  ["ahead", 13],
  ["behind", -13],
])("on a computer whose clock is thirteen hours %s", (_, hours) => {
  const wrong = hours * 60 * 60_000;
  const files = [{ id: "F1", name: "notes.txt", type: "text/plain", size: 5 }];

  it("#6396: a file comes in from Slack, and the answer goes out with one", async () => {
    const { given, linkId, service } = await handing(
      { "plan.txt": "Nine boats." },
      CHANNEL.placeId,
      wrong,
    );
    service.files.set("F1", "hello");
    service.deliver(linkId, { files, threadId: "100.1" });
    await soon(() => expect(service.cards()).toMatchObject([{ note: "With plan.txt." }]));
    expect(given[0]).toContain("notes.txt");
    expect(given[0]).not.toContain("couldn't get");
    const { card } = service.cards()[0]!;
    service.deliver(linkId, { kind: "press", press: "post", card, threadId: "100.1" } as never);
    await soon(() => expect(service.posted.map(({ what }) => what.as)).toContain("files"));
    expect(service.texts()).toEqual(["Here it is."]);
    expect(service.handed).toMatchObject([{ name: "plan.txt", text: "Nine boats." }]);
    // What only its person reads after Post goes by the service's time too.
    await soon(() =>
      expect(service.posted.at(-1)?.what).toMatchObject({ text: "Posted in this channel." }),
    );
  });

  it("#6396: a file comes in from Discord, and the answer goes out with one", async () => {
    const { at, given, linkId, service } = await handing(
      { "plan.txt": "Nine boats." },
      DISCORD_CHANNEL.placeId,
      wrong,
    );
    service.files.set("71", "hello");
    const attachment = { id: "71", filename: "notes.txt", content_type: "text/plain", size: 5 };
    const asked = at.interaction({
      data: {
        name: "ask",
        options: [
          { name: "question", value: "Read it" },
          { name: "file", value: "71" },
        ],
        resolved: { attachments: { "71": attachment } },
      },
    });
    service.deliver(linkId, { ...asked, files: [{ ...files[0]!, id: "71" }] });
    await soon(() => expect(service.cards()).toMatchObject([{ note: "With plan.txt." }]));
    expect(given[0]).toContain("notes.txt");
    expect(given[0]).not.toContain("couldn't get");
    const { card } = service.cards()[0]!;
    const pressed = at.interaction({ type: 3, data: { custom_id: `post ${card}` } });
    service.deliver(linkId, { ...pressed, kind: "press", card, press: "post" });
    await soon(() => expect(service.handed).toMatchObject([{ text: "Nine boats." }]));
    expect(service.texts()).toEqual([underQuestion("Here it is.", "Read it")]);
  });
});

/** What its thread hears of an answer that no card there can hold. */
const TOO_LONG = { as: "status", status: "waiting", why: "too-long" };

it("#4187: an answer with more files than a card can name is shown in Clawtrate alone", async () => {
  const names = ["a", "b", "c"].map((letter) => `${letter.repeat(180)}.txt`);
  const { engine, linkId, service } = await handing(
    Object.fromEntries(names.map((name) => [name, "Nine boats."])),
    CHANNEL.placeId,
  );
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() => expect(service.posted.at(-1)?.what).toEqual(TOO_LONG));
  expect(service.cards()).toEqual([]);
  const [waits] = await engine.waiting();
  expect(waits!.reply!.files.map(({ name }) => name).sort()).toEqual(names);
  await engine.call("post", { seq: waits!.seq, digest: waits!.reply!.digest });
  expect(service.handed).toHaveLength(3);
});

it("#4187: a file that isn't taken posts nothing twice, and goes when the person asks again", async () => {
  const { engine, linkId, service } = await handing({ "plan.txt": "Nine boats." });
  service.filing = () => 503;
  service.deliver(linkId);
  await soon(() => expect(service.texts()).toEqual(["Here it is."]));
  await soon(() =>
    expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "failed", why: "kept" }),
  );
  service.filing = () => undefined;
  expect(await engine.call("again", { seq: 1 })).toEqual({ outcome: "posted" });
  expect(service.texts()).toEqual(["Here it is."]);
  expect(service.handed).toMatchObject([{ name: "plan.txt" }]);
});
