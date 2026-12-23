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
