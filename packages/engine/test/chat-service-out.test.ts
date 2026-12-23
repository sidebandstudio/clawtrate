// A bot's answer on its way to Slack (#4187): whole, in order, each part at most once, whatever
// happens to the line or the engine on the way. Stand-ins only, on loopback.
import type { ChatSend, ChatSendOutcome } from "@clawtrate/core/chat-service";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { chatEngine, chatService, soon } from "./chat-service-stand-in.ts";

const LONG = ["First part. ".repeat(800).trim(), "Second part. ".repeat(800).trim()].join("\n\n");
const isPost = (send: ChatSend) => send.what.as === "post";
const posts = (sends: readonly ChatSend[]) => sends.filter(isPost);
/** What its place is told of an answer that isn't all there. */
const KEPT = { as: "status", status: "failed", why: "kept" };
/** One of a kind of send, taken over once; every other goes through. */
const once = (
  answer: ChatSendOutcome | "lost" | "silent",
  which: (send: ChatSend) => boolean = isPost,
) => {
  let used = false;
  return (send: ChatSend): ChatSendOutcome | "lost" | "silent" => {
    if (used || !which(send)) return { outcome: "posted" };
    used = true;
    return answer;
  };
};

it("#4187: a long answer goes in parts, each under an id of its own, in order", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => LONG });
  const linkId = await engine.link();
  service.deliver(linkId);
  await soon(() => expect(service.texts().length).toBeGreaterThan(1));
  await soon(() => expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "done" }));
  expect(service.texts().join("\n\n").replace(/\s+/g, " ")).toBe(LONG.replace(/\s+/g, " "));
  const ids = posts(service.sends).map((send) => send.sendId);
  expect(new Set(ids).size).toBe(ids.length);
});

it("#4187: a post whose answer was lost is never sent again, and is in Clawtrate as not sure", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  service.sending = once("lost");
  service.deliver(linkId);
  await soon(() => expect(posts(service.sends)).toHaveLength(1));
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(5_000);
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  expect(await service.got(service.deliver(linkId))).toBe("running");
  await soon(() => expect(posts(service.sends)).toHaveLength(2));
  expect(service.texts()).toHaveLength(2);
});

it("#4187: after a part that surely failed nothing follows, and what is missing goes when the person asks", async () => {
  const three = `${LONG}\n\n${"Third part. ".repeat(800).trim()}`;
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => three });
  const linkId = await engine.link();
  service.sending = once(
    { outcome: "failed", why: "slow-down" },
    (send) => isPost(send) && posts(service.sends).length === 2,
  );
  service.deliver(linkId);
  await soon(() => expect(posts(service.sends)).toHaveLength(2));
  await soon(() => expect(service.posted.at(-1)?.what).toEqual(KEPT));
  expect(service.texts()).toHaveLength(1);
  expect(posts(service.sends)).toHaveLength(2);

  await expect(engine.call("again", { seq: 1 })).resolves.toEqual({ outcome: "posted" });
  expect(service.texts().join("\n\n").replace(/\s+/g, " ")).toBe(three.replace(/\s+/g, " "));
  // Each word is there once, and there is nothing more to send.
  await expect(engine.call("again", { seq: 1 })).rejects.toThrow("already settled");
});

it("#4187: an answer ready while the service is away waits for it and goes once", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, {
    answer: () => {
      service.away = true;
      service.cut();
      // Long enough that the engine knows before the answer is ready.
      return [
        { type: "pause", ms: 300 },
        { type: "say", pieces: ["The light is on."] },
      ];
    },
  });
  const linkId = await engine.link();
  service.deliver(linkId);
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  await soon(async () => {
    const [task] = engine.tasks();
    expect((await engine.snapshot(task!.id)).turns).toMatchObject([{ status: "finished" }]);
  });
  expect(service.sends.filter(isPost)).toEqual([]);
  service.away = false;
  engine.clock.advance(5_000);
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
});

it("#4187: a restart after a post was sent and before its answer never posts it again", async () => {
  const service = await chatService();
  const first = await chatEngine(service);
  const linkId = await first.link();
  service.sending = once("silent");
  service.deliver(linkId);
  await soon(() => expect(posts(service.sends)).toHaveLength(1));
  await first.close();
  const second = await chatEngine(service, { home: first.home });
  await soon(() => expect(second.links()?.reachable).toBe(true));
  await expect(second.call("again", { seq: 1 })).rejects.toThrow("already settled");
  expect(posts(service.sends)).toHaveLength(1);
});

it("#4187: an engine cut off while a post was on its way never posts it again", async () => {
  const service = await chatService();
  const first = await chatEngine(service);
  const linkId = await first.link();
  service.sending = once("silent");
  service.deliver(linkId);
  await soon(() => expect(posts(service.sends)).toHaveLength(1));
  // What is on the disk at that moment is all the next one has.
  const home = join(tempDir("chat-cut-off-"), "home");
  cpSync(first.home, home, { recursive: true });
  await first.close();
  const second = await chatEngine(service, { home });
  await soon(() => expect(second.links()?.reachable).toBe(true));
  await expect(second.call("again", { seq: 1 })).rejects.toThrow("already settled");
  expect(posts(service.sends)).toHaveLength(1);
});

it("#4187: a restart before a post was sent leaves it for the person, who can still send it", async () => {
  const service = await chatService();
  const first = await chatEngine(service, {
    answer: () => {
      service.away = true;
      service.cut();
      // Long enough that the engine knows before the answer is ready.
      return [
        { type: "pause", ms: 300 },
        { type: "say", pieces: ["The light is on."] },
      ];
    },
  });
  const linkId = await first.link();
  service.deliver(linkId);
  await soon(() => expect(first.opened).toHaveLength(1));
  // Written down, and waiting for a service that isn't there.
  await soon(async () => {
    const [task] = first.tasks();
    expect((await first.snapshot(task!.id)).turns).toMatchObject([{ status: "finished" }]);
  });
  await first.close();
  expect(posts(service.sends)).toEqual([]);
  service.away = false;
  const second = await chatEngine(service, { home: first.home });
  await soon(() => expect(second.links()?.reachable).toBe(true));
  await expect(second.call("again", { seq: 1 })).resolves.toEqual({ outcome: "posted" });
  expect(service.texts()).toEqual(["The light is on."]);
});

it("#4187: a link ended while its answer goes out ends the rest of it", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => LONG });
  const linkId = await engine.link();
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  service.sending = (send) =>
    isPost(send) ? held.then(() => ({ outcome: "posted" })) : { outcome: "posted" };
  service.deliver(linkId);
  await soon(() => expect(posts(service.sends)).toHaveLength(1));
  await engine.call("unlink", { linkId });
  release();
  await soon(() => expect(service.links.size).toBe(0));
  await soon(() => expect(engine.links()?.links).toEqual([]));
  expect(posts(service.sends)).toHaveLength(1);
});

it("#4187: once another bot answers there, the rest of the first one's answer isn't sent", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => LONG });
  const linkId = await engine.link();
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  service.sending = (send) =>
    isPost(send) ? held.then(() => ({ outcome: "posted" })) : { outcome: "posted" };
  service.deliver(linkId);
  await soon(() => expect(posts(service.sends)).toHaveLength(1));
  await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
  release();
  await soon(() => expect(service.faces.get(linkId)).toBe("Cedar"));
  await soon(() => expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "done" }));
  expect(posts(service.sends)).toHaveLength(1);
});

it("#4187: once another bot answers there, the first one's answer can't be asked for again", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  service.sending = once({ outcome: "failed", why: "slow-down" });
  service.deliver(linkId);
  await soon(() => expect(service.posted.at(-1)?.what).toEqual(KEPT));
  await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
  await expect(engine.call("again", { seq: 1 })).rejects.toThrow("already settled");
  expect(service.texts()).toEqual([]);
});

it("#4187: a permission Slack took away is said until a post goes there again", async () => {
  const service = await chatService();
  const engine = await chatEngine(service);
  const linkId = await engine.link();
  service.sending = once({ outcome: "failed", why: "permission-missing" });
  service.deliver(linkId);
  await soon(() =>
    expect(engine.links()?.links).toMatchObject([{ id: linkId, trouble: "permission-missing" }]),
  );
  service.deliver(linkId);
  await soon(() => expect(service.texts()).toHaveLength(1));
  await soon(() => expect(engine.links()?.links).toMatchObject([{ id: linkId, trouble: null }]));
});

it("#4187: a picture's web address in an answer goes as the text it is, and as nothing else", async () => {
  const said = "Here: ![Nine boats](https://example.com/boats.png)\n\nhttps://example.com/more.jpg";
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => said });
  service.deliver(await engine.link());
  await soon(() => expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "done" }));
  expect(posts(service.sends).map(({ what }) => what)).toEqual([{ as: "post", text: said }]);
  expect(service.handed).toEqual([]);
});
