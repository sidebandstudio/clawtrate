// "Start a new chat" (#4187): one line with one button, for a chat that is closed to the person's
// accounts. It counts once, from the linked person, and takes along their own request alone.
// Stand-ins only, on loopback.
import { expect, it, vi } from "vitest";
import { ChatServices } from "../src/chat/service.ts";
import { CHANNEL, chatEngine, chatService, DIRECT, soon } from "./chat-service-stand-in.ts";

const LINE = "This chat has read a web page, so it can't use your accounts any more.";

/** A thread whose first message was answered, and whose chat is then offered a new start. */
async function offered(
  first: Parameters<Awaited<ReturnType<typeof chatService>>["deliver"]>[1] = {},
  placeId = DIRECT.placeId,
) {
  const shown = vi.spyOn(ChatServices.prototype, "shown");
  const service = await chatService();
  const seen: string[] = [];
  const engine = await chatEngine(service, {
    answer: (given) => (seen.push(given), `Answer ${seen.length}.`),
  });
  const services = shown.mock.contexts.at(-1) as ChatServices;
  shown.mockRestore();
  const linkId = await engine.link(placeId);
  service.deliver(linkId, { threadId: "100.1", text: "What is on today?", ...first } as never);
  await soon(() => expect(seen).toHaveLength(1));
  await soon(() => expect(service.posted.at(-1)?.what).toMatchObject({ as: "status" }));
  const { snapshot, tasks } = engine;
  const { turns } = await snapshot(tasks()[0]!.id);
  const offers = () => service.posted.filter(({ what }) => what.as === "offer");
  services.offerNewChat(turns[0]!.id, LINE);
  await soon(() => expect(offers()).toHaveLength(1));
  const [{ threadId, what }] = offers() as [ReturnType<typeof offers>[number]];
  const { card } = what as { card: string };
  const press = (over: object = {}) =>
    service.deliver(linkId, {
      kind: "press",
      press: "new-chat",
      card,
      threadId: "100.1",
      ...over,
    } as never);
  return {
    card,
    engine,
    linkId,
    offers,
    press,
    seen,
    service,
    services,
    tasks,
    threadId,
    turns,
    what,
  };
}

it("#4187: the button begins a new chat with the same request and nothing else, once", async () => {
  const f = await offered();
  expect(f.what).toEqual({ as: "offer", card: f.card, text: LINE });
  expect(f.threadId).toBe("100.1");
  // Asked for again by the same turn, it is still one line.
  f.services.offerNewChat(f.turns[0]!.id, LINE);
  // Someone else's press doesn't use it up.
  expect(await f.service.got(f.press({ senderId: "U9" }))).toBe("refused");
  const [one, two] = [f.press(), f.press()];
  expect(await f.service.got(one)).toBe("running");
  expect(await f.service.got(two)).toBe("duplicate");
  await soon(() => expect(f.service.texts()).toEqual(["Answer 1.", "Answer 2."]));
  await soon(() => expect(f.service.running).toEqual(new Set()));
  expect(f.service.sends.filter(({ eventId }) => eventId === one)).not.toEqual([]);
  expect(f.seen[1]).toContain("What is on today?");
  expect(f.seen[1]).not.toContain("Answer 1.");
  expect(f.tasks()).toHaveLength(2);
  expect(f.offers()).toHaveLength(1);
  expect(f.service.posted.map(({ what }) => what)).toContainEqual({
    as: "card-gone",
    card: f.card,
    text: LINE,
  });
});

it("#4187: the button counts from nobody else, and not after the bot was unlinked", async () => {
  const f = await offered();
  expect(await f.service.got(f.press({ senderId: "U9" }))).toBe("refused");
  expect(await f.service.got(f.press({ card: "new-chat-99" }))).toBe("duplicate");
  // Another link keeps the connection, on which one pressed just then still comes.
  await f.engine.link(CHANNEL.placeId);
  await f.engine.call("unlink", { linkId: f.linkId });
  expect(await f.service.got(f.press())).toBe("gone");
  expect(f.tasks()).toHaveLength(1);
  expect(f.seen).toHaveLength(1);
});

it("#4187: when the request was about someone else's words, nothing is carried over", async () => {
  const f = await offered({ kind: "ask", own: false, question: "What do they want?" } as never);
  expect(f.seen[0]).toContain("Someone else wrote this in Slack");
  expect(await f.service.got(f.press())).toBe("running");
  await soon(() =>
    expect(f.service.posted.map(({ what }) => what)).toContainEqual({
      as: "card-gone",
      card: f.card,
      text: "New chat. Ask again here.",
    }),
  );
  expect(f.seen).toHaveLength(1);
  // Nothing runs for that press, and the service is told so once it has it as taken.
  await soon(() => expect(f.service.running).toEqual(new Set()));
  f.service.deliver(f.linkId, { threadId: "100.1", text: "And now?" });
  await soon(() => expect(f.seen).toHaveLength(2));
  expect(f.seen[1]).not.toContain("What is on today?");
  await soon(() => expect(f.tasks()).toHaveLength(2));
});

it("#4187: nor when the request came with someone else's file, whose name is their words", async () => {
  const theirs = { id: "F1", name: "dock.png", type: "image/png", size: 11, others: true as const };
  const f = await offered({ files: [theirs] });
  expect(f.seen[0]).toContain("dock.png");
  expect(await f.service.got(f.press())).toBe("running");
  await soon(() =>
    expect(f.service.posted.map(({ what }) => what)).toContainEqual({
      as: "card-gone",
      card: f.card,
      text: "New chat. Ask again here.",
    }),
  );
  expect(f.seen).toHaveLength(1);
});

it("#4187: the person's own files go along, got again", async () => {
  const f = await offered({
    files: [{ id: "F1", name: "notes.txt", type: "text/plain", size: 11 }],
  });
  // The first time it couldn't be had, which the second request doesn't say.
  expect(JSON.parse(f.seen[0]!).text).toContain('Clawtrate couldn\'t get "notes.txt" from Slack.');
  f.service.files.set("F1", "Nine boats.");
  f.press();
  await soon(() => expect(f.seen).toHaveLength(2));
  expect(f.seen[1]).toContain("notes.txt");
  expect(f.seen[1]).not.toContain("couldn't get");
  await soon(() =>
    expect(f.service.texts()).toEqual([
      `Answer 1.\n\nClawtrate couldn't get "notes.txt" from Slack.`,
      "Answer 2.",
    ]),
  );
});

it('#4187: "new chat" stops nothing that runs, whose answer still comes', async () => {
  const service = await chatService();
  const seen: string[] = [];
  const engine = await chatEngine(service, {
    answer: (given) => {
      seen.push(given);
      const said = { type: "say", pieces: [`Answer ${seen.length}.`] } as const;
      return seen.length === 1 ? [{ type: "pause", ms: 1_500 }, said] : [said];
    },
  });
  const linkId = await engine.link();
  service.deliver(linkId, { threadId: "100.1", text: "The slow one" });
  await soon(() => expect(seen).toHaveLength(1));
  service.deliver(linkId, { threadId: "100.1", text: "new chat" });
  service.deliver(linkId, { threadId: "100.1", text: "The next one" });
  await soon(() => expect(seen).toHaveLength(2));
  expect(service.texts()).not.toContain("Answer 1.");
  expect(seen[1]).not.toContain("The slow one");
  await soon(() => {
    expect(service.texts()).toContain("Answer 1.");
    expect(service.texts()).toContain("Answer 2.");
  });
  expect(engine.tasks()).toHaveLength(2);
});

it("#4187: in a channel the offer is the person's alone, and the new answer asks again", async () => {
  const f = await offered({}, CHANNEL.placeId);
  expect(f.service.texts()).toEqual([]);
  expect(await f.service.got(f.press())).toBe("running");
  await soon(() => expect(f.service.cards()).toHaveLength(2));
  expect(f.service.texts()).toEqual([]);
});
