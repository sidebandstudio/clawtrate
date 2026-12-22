import type { ChatDelivery } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LINES } from "../../src/words.ts";
import { APP, FACE } from "../world.ts";
import { ME } from "./gateway-stand-in.ts";
import { BEA, CHANNEL, createServer, SERVER, soon, type Server } from "./server.ts";

let server: Server;
beforeEach(async () => {
  server = await createServer();
});
afterEach(() => server.close());

const PERSON = `<@${BEA}>`;
/** From a mention to the line that says its answer is ready. */
const ready = async (answer = "canary-answer") => {
  const engine = await server.engine();
  await server.link(engine, "channel");
  await server.ready(server.listen());
  const message = server.message();
  server.gateway.happen("MESSAGE_CREATE", message);
  const delivery = await engine.seen("event");
  const thread = message.id;
  await soon(() => expect(server.gateway.texts(thread)).toEqual([LINES.serverWorking()]));
  const card = { as: "card", card: "card-1", text: answer };
  expect(await server.send(engine, delivery, card)).toMatchObject({
    value: { outcome: "posted" },
  });
  return { engine, delivery, thread, card };
};
const see = async ({ engine, card, thread }: Awaited<ReturnType<typeof ready>>) => {
  const seen = engine.deliveries.length;
  expect(await server.press("see card-1", thread)).toEqual({ type: 5, data: { flags: 64 } });
  await soon(() => expect(engine.deliveries).toHaveLength(seen + 1));
  const pressed = engine.deliveries.at(-1) as ChatDelivery;
  await server.send(engine, pressed, card, { reply: pressed.reply!.token });
  return pressed;
};

describe("A mention in a server", () => {
  it("#4187: opens a thread, says it works, and only its person sees the answer before Post", async () => {
    const at = await ready();
    const { delivery, engine, thread } = at;
    expect(delivery).toMatchObject({
      kind: "message",
      text: "canary-question",
      audience: "shared",
      placeId: CHANNEL,
      workspaceId: SERVER,
      senderId: BEA,
      eventId: thread,
      threadId: thread,
    });
    expect(delivery).not.toHaveProperty("signed");
    expect(delivery).not.toHaveProperty("reply");
    expect(server.gateway.asked[0]).toEqual({
      call: `POST /channels/${CHANNEL}/messages/${thread}/threads`,
      body: { name: FACE.name, auto_archive_duration: 1_440 },
    });
    expect(server.gateway.texts(thread)).toEqual([LINES.ready(PERSON)]);
    expect(JSON.stringify([...server.gateway.shown.values()])).toContain('"see card-1"');

    const pressed = await see(at);
    expect(pressed).toMatchObject({ kind: "press", press: "see", card: "card-1" });
    const copy = server.theirs().at(-1)!;
    expect(copy.call).toBe(`PATCH /webhooks/${APP}/T/messages/@original`);
    expect(copy.body.content).toBe("canary-answer");
    expect(JSON.stringify(copy.body.components)).toContain('"post card-1"');
    // Nobody else has seen a word of it.
    expect(JSON.stringify(server.gateway.asked)).not.toContain("canary-answer");

    expect(await server.press("post card-1", thread)).toEqual({ type: 6 });
    const post = await engine.seen("event", (one) => one.kind === "press" && one.press === "post");
    expect(post.threadId).toBe(thread);
    await server.send(engine, post, { as: "card-gone", card: "card-1" });
    await server.send(engine, post, { as: "post", text: "canary-answer" });
    await soon(() => expect(server.gateway.texts(thread)).toEqual(["canary-answer"]));
    // The copy goes too.
    expect(server.theirs().at(-1)!.call).toBe(`DELETE /webhooks/${APP}/T/messages/@original`);
  });

  it("#4187: Don't post leaves 'No answer was posted.' and no button", async () => {
    const at = await ready();
    await see(at);
    await server.press("dont card-1", at.thread);
    const no = await at.engine.seen("event", (one) => one.kind === "press" && one.press === "dont");
    await server.send(at.engine, no, { as: "card-gone", card: "card-1" });
    await soon(() => expect(server.gateway.texts(at.thread)).toEqual(["No answer was posted."]));
    expect([...server.gateway.shown.values()].at(-1)!.body.components).toEqual([]);
    expect(ME).not.toBe(APP);
  });
});
