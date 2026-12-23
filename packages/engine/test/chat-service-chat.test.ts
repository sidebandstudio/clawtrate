// A thread's chat with a bot (#4187): files that come with a message, the order in a thread, and
// a new chat. Stand-ins only, on loopback.
import { expect, it } from "vitest";
import { CHANNEL, chatEngine, chatService, DIRECT, soon } from "./chat-service-stand-in.ts";

const NOTES = { id: "F1", name: "notes.txt", type: "text/plain", size: 11 };

it("#4187: a person's files are in the task before its turn begins, and go with it", async () => {
  const service = await chatService();
  service.files.set("F1", "Nine boats.");
  const seen: string[] = [];
  const engine = await chatEngine(service, { answer: (given) => (seen.push(given), "Nine.") });
  const linkId = await engine.link();
  const eventId = service.deliver(linkId, { text: "How many?", files: [NOTES] });
  expect(await service.got(eventId)).toBe("running");
  await soon(() => expect(service.texts()).toEqual(["Nine."]));
  expect(seen[0]).toContain("notes.txt");
  const [task] = engine.tasks();
  const { messages } = await engine.snapshot(task!.id);
  expect(messages.filter(({ role }) => role === "person")).toMatchObject([
    { text: "How many?", files: [{ name: "notes.txt", size: 11 }] },
  ]);
});

it("#4187: a file that can't be had is named, to the bot and in Clawtrate", async () => {
  const service = await chatService();
  service.files.set("F1", "Nine boats.");
  const seen: string[] = [];
  const engine = await chatEngine(service, { answer: (given) => (seen.push(given), "Nine.") });
  const linkId = await engine.link();
  const big = { ...NOTES, id: "F3", name: "big.zip", size: 64 * 1024 * 1024 };
  service.deliver(linkId, { files: [NOTES, { ...NOTES, id: "F2", name: "gone.txt" }, big] });
  await soon(() => expect(service.gots).toHaveLength(1));
  await soon(async () => {
    engine.clock.advance(4_000);
    expect(seen).toHaveLength(1);
  });
  expect(seen[0]).toContain("Clawtrate couldn't get gone.txt, big.zip from Slack.");
  expect(seen[0]).toContain("notes.txt");
});

it("#4187: messages of a thread run in the order they were sent, though a file comes slowly", async () => {
  const service = await chatService();
  service.files.set("F1", "Nine boats.");
  let release = (): void => {};
  const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  service.filing = () => held;
  const seen: string[] = [];
  const engine = await chatEngine(service, { answer: (given) => (seen.push(given), "Yes.") });
  const linkId = await engine.link();
  service.deliver(linkId, { threadId: "100.1", text: "First", files: [NOTES] });
  const second = service.deliver(linkId, { threadId: "100.1", text: "Second" });
  expect(await service.got(second)).toBe("running");
  expect(seen).toEqual([]);
  release();
  await soon(() => expect(seen).toHaveLength(2));
  expect(seen[0]).toContain("First");
  expect(seen[1]).toContain("Second");
});

it("#4187: a restart while a file is on its way gets it again, and the message still runs once", async () => {
  const service = await chatService();
  service.files.set("F1", "Nine boats.");
  service.filing = () => new Promise<undefined>(() => {});
  const first = await chatEngine(service);
  const linkId = await first.link();
  expect(await service.got(service.deliver(linkId, { files: [NOTES] }))).toBe("running");
  await first.close();
  service.filing = () => undefined;
  const second = await chatEngine(service, { home: first.home });
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(second.tasks()).toHaveLength(1);
});

it("#4187: all the files of a message have ten minutes together, and then it goes on without them", async () => {
  const service = await chatService();
  service.filing = () => new Promise<undefined>(() => {});
  const seen: string[] = [];
  const engine = await chatEngine(service, { answer: (given) => (seen.push(given), "Yes.") });
  const linkId = await engine.link();
  const files = ["one", "two", "three"].map((id) => ({ ...NOTES, id, name: `${id}.txt` }));
  expect(await service.got(service.deliver(linkId, { files }))).toBe("running");
  engine.clock.advance(9 * 60_000);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(seen).toEqual([]);
  engine.clock.advance(60_000);
  await soon(() => expect(seen).toHaveLength(1));
  expect(seen[0]).toContain("Clawtrate couldn't get one.txt, two.txt, three.txt from Slack.");
});

it("#4187: a link's files are a gibibyte in a day at most, and a message past that goes on without its own", async () => {
  const service = await chatService();
  service.files.set("F1", "Nine boats.");
  const seen: string[] = [];
  const engine = await chatEngine(service, { answer: (given) => (seen.push(given), "Yes.") });
  const linkId = await engine.link();
  const large = (count: number) =>
    Array.from({ length: count }, (_, n) => ({
      ...NOTES,
      id: `L${n}`,
      name: `${n}.zip`,
      size: 32 * 1024 * 1024,
    }));
  service.filing = () => new Promise<undefined>(() => {});
  // The last one is too large for any message, so it counts for nothing.
  const sent = [large(10), large(10), large(10), large(2), [{ ...large(1)[0]!, size: 1024 ** 3 }]];
  for (const files of sent)
    expect(await service.got(service.deliver(linkId, { files }))).toBe("running");
  /** To the engine so long a step was a sleep, so it signs in again. */
  const later = async (ms: number, signedIn: number) => {
    engine.clock.advance(ms);
    await soon(() => expect(service.signedIn).toHaveLength(signedIn));
    await soon(() => expect(engine.links()?.reachable).toBe(true));
  };
  await later(10 * 60_000, 2);
  await soon(() => expect(seen).toHaveLength(5));
  let requests = 0;
  service.filing = () => {
    requests++;
    return undefined;
  };
  service.deliver(linkId, { files: [NOTES], sentAt: engine.clock.now() });
  await soon(() => expect(seen).toHaveLength(6));
  expect(seen[5]).toContain("Clawtrate couldn't get notes.txt from Slack.");
  expect(requests).toBe(0);
  await later(25 * 60 * 60_000, 3);
  service.deliver(linkId, { files: [NOTES], sentAt: engine.clock.now() });
  await soon(() => expect(seen).toHaveLength(7));
  expect(seen[6]).not.toContain("couldn't get");
  expect(requests).toBe(1);
});

it("#4187: Stop also ends a message that waits for its files, and what waits behind it", async () => {
  const service = await chatService();
  service.files.set("F1", "Nine boats.");
  let release = (): void => {};
  const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)));
  service.filing = () => held;
  const seen: string[] = [];
  const engine = await chatEngine(service, { answer: (given) => (seen.push(given), "Yes.") });
  const linkId = await engine.link();
  service.deliver(linkId, { threadId: "100.1", text: "First", files: [NOTES] });
  service.deliver(linkId, { threadId: "100.1", text: "Second" });
  const other = service.deliver(linkId, { threadId: "100.2", text: "Third", files: [NOTES] });
  expect(await service.got(other)).toBe("running");
  service.deliver(linkId, { threadId: "100.1", kind: "stop" });
  await soon(() =>
    expect(service.posted).toMatchObject([
      { threadId: "100.1", what: { as: "status", status: "done" } },
      { threadId: "100.1", what: { as: "status", status: "done" } },
    ]),
  );
  release();
  await soon(() => expect(service.texts()).toEqual(["Yes."]));
  expect(seen).toHaveLength(1);
  expect(seen[0]).toContain("Third");
});

it("#4187: Stop counts where someone from another company reads along too", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, {
    answer: () => [
      { type: "pause", ms: 60_000 },
      { type: "say", pieces: ["Late."] },
    ],
  });
  const linkId = await engine.link();
  const shared = { threadId: "100.1", audience: "shared" } as const;
  expect(await service.got(service.deliver(linkId, shared))).toBe("running");
  service.deliver(linkId, { ...shared, kind: "stop" });
  await soon(() => expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "done" }));
  const [task] = engine.tasks();
  await soon(async () =>
    expect((await engine.snapshot(task!.id)).turns).toMatchObject([{ status: "stopped" }]),
  );
});

it('#4187: each "new chat" counts as one of the sixty messages a link may have in an hour', async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  const typed = (over: object = {}) =>
    service.got(service.deliver(linkId, { text: "new chat", ...over }));
  expect(await typed({ eventId: "Ev-first" })).toBe("duplicate");
  for (let n = 2; n <= 60; n++) expect(await typed()).toBe("duplicate");
  expect(await typed()).toBe("full");
  expect(await service.got(service.deliver(linkId))).toBe("full");
  // One it had is still that one.
  service.gots.length = 0;
  expect(await typed({ eventId: "Ev-first" })).toBe("duplicate");
  await soon(() => expect(service.texts()).toHaveLength(60));
});

it("#4187: each thread is a chat of its own, and a new one in a thread leaves the other alone", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => "Yes." });
  const linkId = await engine.link();
  const said = async (threadId: string, text: string) => {
    const before = service.texts().length;
    service.deliver(linkId, { threadId, text });
    await soon(() => expect(service.texts()).toHaveLength(before + 1));
  };
  const words = async () => {
    const all = await Promise.all(
      engine.tasks().map(async ({ id }) => {
        const { messages } = await engine.snapshot(id);
        return messages.filter(({ role }) => role === "person").map(({ text }) => text);
      }),
    );
    return all.sort();
  };
  await said("100.1", "A boat");
  await said("100.2", "B lamp");
  await said("100.1", "And its colour?");
  await soon(async () =>
    expect(await words()).toEqual([["A boat", "And its colour?"], ["B lamp"]]),
  );
  await said("100.1", "new chat");
  await said("100.1", "C map");
  await said("100.2", "And its price?");
  await soon(async () =>
    expect(await words()).toEqual([
      ["A boat", "And its colour?"],
      ["B lamp", "And its price?"],
      ["C map"],
    ]),
  );
});

it('#4187: "new chat" begins one, in any case, and is no message to the bot', async () => {
  const service = await chatService();
  const seen: string[] = [];
  const engine = await chatEngine(service, { answer: (given) => (seen.push(given), "Yes.") });
  const linkId = await engine.link();
  service.deliver(linkId, { threadId: "100.1" });
  await soon(() => expect(service.texts()).toHaveLength(1));
  const typed = service.deliver(linkId, { threadId: "100.1", text: "<@U9> New chat." });
  expect(await service.got(typed)).toBe("duplicate");
  await soon(() => expect(service.texts().at(-1)).toBe("New chat. What should Maple do?"));
  // Handed over twice, it counts once.
  service.deliver(linkId, { threadId: "100.1", text: "new chat", eventId: typed });
  service.deliver(linkId, { threadId: "100.1", text: "And now?" });
  await soon(() => expect(seen).toHaveLength(2));
  expect(service.texts().filter((text) => text.startsWith("New chat"))).toHaveLength(1);
  await soon(() => expect(engine.tasks()).toHaveLength(2));
  expect(seen[1]).not.toContain("Is the light on?");
  service.deliver(linkId, { threadId: "100.1", text: "new chat", eventId: typed });
  service.deliver(linkId, { threadId: "100.1", text: "And then?" });
  await soon(() => expect(seen).toHaveLength(3));
  expect(engine.tasks()).toHaveLength(2);
  expect(service.texts().filter((text) => text.startsWith("New chat"))).toHaveLength(1);
  service.deliver(linkId, { threadId: "100.2", text: "Start a new chat about boats" });
  await soon(() => expect(seen).toHaveLength(4));
});

it("#4187: in a channel, the line about a new chat is the person's alone", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link(CHANNEL.placeId);
  service.deliver(linkId, { text: "new chat" });
  await soon(() =>
    expect(service.posted.map(({ what }) => what)).toMatchObject([
      { as: "offer", text: "New chat. What should Maple do?" },
    ]),
  );
  expect(DIRECT.placeId).not.toBe(CHANNEL.placeId);
});
