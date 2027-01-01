// A bot's answer on its way to Slack (#4187): whole, in order, each part at most once, whatever
// happens to the line or the engine on the way. Stand-ins only, on loopback.
import type { ChatSend, ChatSendOutcome } from "@clawtrate/core/chat-service";
import { cpSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { CHAT_HOLD_MS, ChatOut } from "../src/chat/service-out.ts";
import type { ServiceWaiting } from "../src/wire/frames.ts";
import { CHAT_CALL_MS, type ChatCallResult, type ChatSocket } from "../src/chat/service-socket.ts";
import { CHANNEL, chatEngine, chatService, soon } from "./chat-service-stand-in.ts";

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

it("#5841: only the last part of an answer says that all of it is there", async () => {
  const service = await chatService();
  const engine = await chatEngine(service, { answer: () => LONG });
  service.deliver(await engine.link());
  await soon(() => expect(service.posted.at(-1)?.what).toEqual({ as: "status", status: "done" }));
  const last = posts(service.sends).map((send) => send.last);
  expect(last).toEqual([...Array(last.length - 1).fill(undefined), true]);
  expect(last.length).toBeGreaterThan(1);
});

describe("a post whose answer was lost", () => {
  const DONE = { as: "status", status: "done" };
  const sentAs = ({ sendId, at }: ChatSend) => ({ sendId, at });

  it("#5337: is asked for again as the same one, and its place shows it once and nothing of the cut", async () => {
    const service = await chatService();
    const engine = await chatEngine(service, { answer: () => LONG });
    const linkId = await engine.link();
    service.sending = once("lost");
    service.deliver(linkId);
    await soon(() => expect(service.posted.at(-1)?.what).toEqual(DONE));
    const [first, again, ...rest] = posts(service.sends).map(sentAs);
    expect(again).toEqual(first);
    expect(rest).not.toContainEqual(first);
    // The parts after it still go, in order.
    expect(service.texts().join("\n\n").replace(/\s+/g, " ")).toBe(LONG.replace(/\s+/g, " "));
  });

  it("#5337: goes once the service is back when it never had it, however often the line is cut", async () => {
    const service = await chatService();
    const engine = await chatEngine(service);
    const linkId = await engine.link();
    let cuts = 0;
    service.calling = (call) => {
      if (call.kind !== "send" || !isPost(call) || cuts === 2) return undefined;
      cuts += 1;
      service.cut();
      return new Promise(() => {});
    };
    service.deliver(linkId);
    await soon(() => expect(service.posted.at(-1)?.what).toEqual(DONE));
    const asked = service.calls.flatMap((call) =>
      call.kind === "send" && isPost(call) ? [sentAs(call)] : [],
    );
    expect(asked).toHaveLength(3);
    expect(new Set(asked.map((each) => JSON.stringify(each))).size).toBe(1);
    expect(service.texts()).toEqual(["The light is on."]);
  });

  it("#5337: is asked for again on the same line when no answer comes within a minute", async () => {
    const service = await chatService();
    const engine = await chatEngine(service);
    const linkId = await engine.link();
    service.sending = once("silent");
    service.deliver(linkId);
    await soon(() => expect(posts(service.sends)).toHaveLength(1));
    service.consumed.set(service.sends[0]!.sendId, { outcome: "posted" });
    // In steps that the line outlives: each lets a ping be answered.
    for (let passed = 0; passed < CHAT_CALL_MS; passed += 5_000) {
      engine.clock.advance(5_000);
      await engine.waiting();
    }
    await soon(() => expect(service.posted.at(-1)?.what).toEqual(DONE));
    expect(service.signedIn).toHaveLength(1);
    expect(service.texts()).toHaveLength(1);
  });

  it("#5337: isn't asked for any more once its ten minutes are over, and is never sent again", async () => {
    const service = await chatService();
    const engine = await chatEngine(service);
    const linkId = await engine.link();
    service.sending = once("lost");
    service.deliver(linkId, { threadId: "100.1" });
    await soon(() => expect(posts(service.sends)).toHaveLength(1));
    service.away = true;
    service.cut();
    await soon(() => expect(engine.links()?.reachable).toBe(false));
    engine.clock.advance(CHAT_HOLD_MS);
    service.away = false;
    await engine.call("retry");
    await soon(() => expect(service.posted.at(-1)?.what).toEqual(KEPT));
    await expect(engine.call("again", { seq: 1 })).rejects.toThrow("already settled");
    expect(posts(service.sends)).toHaveLength(1);
  });

  it.each(["unlinked", "given to another bot"])(
    "#5337: isn't asked for again once its place was %s, and stays unsure",
    async (what) => {
      const service = await chatService();
      const engine = await chatEngine(service);
      const linkId = await engine.link(CHANNEL.placeId);
      service.deliver(linkId);
      await soon(async () => expect(await engine.waiting()).toHaveLength(1));
      const [{ reply, seq }] = (await engine.waiting()) as [ServiceWaiting];
      service.sending = (send) => {
        if (!isPost(send)) return { outcome: "posted" };
        service.away = true;
        return "lost";
      };
      const posting = engine.call("post", { seq, digest: reply!.digest });
      await soon(() => expect(posts(service.sends)).toHaveLength(1));
      await soon(() => expect(engine.links()?.reachable).toBe(false));
      if (what === "unlinked") await engine.call("unlink", { linkId });
      else await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
      service.away = false;
      await engine.call("retry");
      expect(await posting).toEqual({ outcome: "uncertain" });
      expect(posts(service.sends)).toHaveLength(1);
    },
  );

  it("#5337: isn't waited for once the only place is unlinked", async () => {
    const service = await chatService();
    const engine = await chatEngine(service);
    const linkId = await engine.link(CHANNEL.placeId);
    service.deliver(linkId);
    await soon(async () => expect(await engine.waiting()).toHaveLength(1));
    const [{ reply, seq }] = (await engine.waiting()) as [ServiceWaiting];
    service.sending = once("silent");
    const posting = engine.call("post", { seq, digest: reply!.digest });
    await soon(() => expect(posts(service.sends)).toHaveLength(1));
    await engine.call("unlink", { linkId });
    expect(await posting).toEqual({ outcome: "uncertain" });
    expect(posts(service.sends)).toHaveLength(1);
  });

  /** What sends one answer by itself, and its posts. */
  const sender = (now: Now, ask: ChatSocket["ask"]) => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE chat_posts (send_id, seq, part, digest, state, why)");
    const out = new ChatOut({
      db,
      clock: { now: () => now.ms, after: () => () => {} },
      at: () => now.ms,
      socket: { within: async () => true, ask } as Pick<ChatSocket, "within" | "ask"> as ChatSocket,
      files: { give: async () => "unsent" },
      head: () => "",
      token: () => now.token,
      alone: () => true,
      failed: () => {},
      went: () => {},
      written: () => "",
    });
    const reply = { linkId: "l", threadId: "1", taskId: "t", text: "Yes." };
    const place = { service: "slack", audience: "private", files: [] };
    const how = { seq: 1, holds: () => now.holds };
    const post = (eventId: string) => out.post({ ...reply, ...place, eventId } as never, how);
    return { db, post };
  };
  /** One post by itself, with what the service answers each time. `then` is what happens meanwhile. */
  const alone = async (answers: ChatCallResult[], then = (_now: Now): void => {}) => {
    const now: Now = { ms: 1_000, holds: true, token: { token: "t", until: 2_000 } };
    const asked: unknown[] = [];
    const { db, post } = sender(now, async (body) => {
      asked.push(body);
      if (asked.length === 2) return answers[1]!;
      now.ms += 10;
      then(now);
      return answers[0]!;
    });
    const told = await post("e").catch(() => "unsure");
    return { asked, told, state: db.prepare("SELECT state FROM chat_posts").get()!.state };
  };
  interface Now {
    ms: number;
    holds: boolean;
    token: { token: string; until: number } | undefined;
  }
  const word = (value: ChatSendOutcome): ChatCallResult => ({
    t: "answer",
    id: "1",
    ok: true,
    value,
  });
  const failed = (why: Extract<ChatSendOutcome, { outcome: "failed" }>["why"]) =>
    word({ outcome: "failed", why });

  it.each<[string, ChatCallResult, unknown, string]>([
    ["is there", word({ outcome: "posted" }), true, "posted"],
    ["isn't there, as Slack refused it", failed("permission-missing"), false, "failed"],
    // Each of these three means that it surely didn't go, whether the service had the id or not.
    ["came too late", failed("too-late"), false, "failed"],
    ["has no link any more", failed("not-linked"), false, "failed"],
    ["is one too many", failed("slow-down"), false, "failed"],
    ["may be there", word({ outcome: "uncertain" }), "unsure", "uncertain"],
    // Said before it looked for the id, so it says nothing of the first time.
    ["isn't looked at", { t: "answer", id: "1", ok: false, why: "full" }, "unsure", "uncertain"],
  ])(
    "#5337: is what the service says of it when asked again: that it %s",
    async (_, answer, told, state) => {
      const post = await alone(["lost", answer]);
      expect(post).toMatchObject({ told, state });
      expect(post.asked).toHaveLength(2);
      expect(post.asked[1]).toEqual(post.asked[0]);
    },
  );

  it.each<[string, (now: Now) => void]>([
    ["its time is over", (now) => ((now.ms += CHAT_HOLD_MS), (now.token!.until = Infinity))],
    ["it may no longer go", (now) => (now.holds = false)],
    ["the address it came with ran out", (now) => (now.ms = 2_000)],
    ["that address is gone", (now) => (now.token = undefined)],
  ])("#5337: isn't asked for again when %s, and stays unsure", async (_, then) => {
    const post = await alone(["lost", word({ outcome: "posted" })], then);
    expect(post).toMatchObject({ told: "unsure", state: "uncertain" });
    expect(post.asked).toHaveLength(1);
  });

  it("#5427: goes by its own press alone, also when the next one comes before the first was sent", async () => {
    const asked: [string | undefined, string][] = [];
    const now: Now = { ms: 1_000, holds: true, token: { token: "t", until: 2_000 } };
    const { db, post } = sender(now, async (body) => {
      const { eventId, sendId } = body as unknown as ChatSend;
      asked.push([eventId, sendId]);
      return eventId === "late" ? failed("too-late") : word({ outcome: "posted" });
    });
    const id = () => String(db.prepare("SELECT send_id FROM chat_posts").get()!.send_id);
    // What it says of itself is the next one's by then, and nobody goes by it.
    const late = post("late").catch(() => {});
    const lateId = id();
    db.exec("DELETE FROM chat_posts");
    const next = post("next");
    await late;
    expect(await next).toBe(true);
    expect(asked).toEqual([
      ["late", lateId],
      ["next", id()],
    ]);
  });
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
  const files = [{ id: "F1", name: "notes.txt", type: "", size: 0, unreadable: true as const }];
  service.deliver(linkId, { files });
  await soon(() => expect(posts(service.sends)).toHaveLength(2));
  await soon(() => expect(service.posted.at(-1)?.what).toEqual(KEPT));
  expect(service.texts()).toHaveLength(1);
  expect(posts(service.sends)).toHaveLength(2);

  await expect(engine.call("again", { seq: 1 })).resolves.toEqual({ outcome: "posted" });
  const expected = `${three}\n\nClawtrate couldn't get "notes.txt" from Slack.`;
  expect(service.texts().join("\n\n").replace(/\s+/g, " ")).toBe(expected.replace(/\s+/g, " "));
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
