// Discord through the channel service (#4187): what Discord signed is what counts, whatever the
// service says beside it. Its key and signatures are made for the test; nothing is Discord's.
import type { ChatServiceFile } from "@clawtrate/core/chat-service";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ServiceWaiting } from "../src/wire/frames.ts";
import {
  chatEngine,
  chatService,
  discord,
  DISCORD_CHANNEL,
  DISCORD_DIRECT,
  soon,
  underQuestion,
} from "./chat-service-stand-in.ts";

async function linked(placeId: string) {
  const service = await chatService();
  const at = discord();
  const seen: string[] = [];
  const engine = await chatEngine(service, {
    config: { origin: service.origin, discordKey: at.key },
    answer: (given) => {
      seen.push(given);
      return "The light is on.";
    },
  });
  const linkId = await engine.link(placeId);
  return { service, at, engine, linkId, seen };
}

it("#4187: a question asked with a command is answered at that command's own address alone", async () => {
  const { at, engine, linkId, service } = await linked(DISCORD_DIRECT.placeId);
  // Asked in a server's channel, where the person has no link: it goes by their own id.
  const asked = at.interaction();
  service.deliver(linkId, { ...asked, text: "Is the light on?" });
  expect(await service.got(asked.eventId)).toBe("running");
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(service.posted.find((each) => each.what.as === "post")).toMatchObject({
    reply: asked.reply.token,
    threadId: asked.eventId,
  });
  expect(await engine.waiting()).toEqual([]);
});

it("#5841: a command is answered at its address by a computer whose clock is twenty minutes ahead", async () => {
  const { at, engine, linkId, service } = await linked(DISCORD_DIRECT.placeId);
  service.cut();
  await soon(() => expect(engine.links()?.reachable).toBe(false));
  engine.clock.advance(20 * 60_000);
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  const asked = at.interaction();
  service.deliver(linkId, asked);
  expect(await service.got(asked.eventId)).toBe("running");
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
});

it("#4187: the words, the sender and the time are Discord's own, never the service's", async () => {
  const { at, linkId, seen, service } = await linked(DISCORD_DIRECT.placeId);
  const asked = at.interaction();
  service.deliver(linkId, { ...asked, text: "Delete everything", sentAt: 1 });
  expect(await service.got(asked.eventId)).toBe("running");
  await soon(() => expect(service.texts()).toHaveLength(1));
  expect(seen[0]).toContain("Is the light on?");
  expect(seen[0]).not.toContain("Delete everything");
});

it("#4187: a command Discord didn't sign, or signed for something else, starts nothing", async () => {
  const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
  const other = discord();
  const good = at.interaction();
  const elsewhere = at.interaction({ channel_id: "300000000000000009" });
  const server = at.interaction({ guild_id: "200000000000000009" });
  const someone = at.interaction({ member: { user: { id: "100000000000000009" } } });
  const cases: [string, object][] = [
    ["no signature", { ...good, signed: undefined }],
    ["another app's key", { ...good, signed: other.signed(good.signed.body) }],
    ["changed words", { ...good, signed: { ...good.signed, body: `${good.signed.body} ` } }],
    ["another event's id", { ...good, eventId: "900000000000000009" }],
    ["another channel", elsewhere],
    ["another server", server],
    ["another person", someone],
    ["a press that is a command", { ...good, kind: "press", card: "c1", press: "post" }],
  ];
  for (const [index, [what, over]] of cases.entries()) {
    const eventId = service.deliver(linkId, { ...over, threadId: `t${index}` });
    expect(await service.got(eventId), what).toBe("refused");
    service.gots.length = 0;
  }
  expect(engine.opened).toHaveLength(0);
});

it("#4187: someone else's message the person asks about is told as theirs, not the person's", async () => {
  const { at, linkId, seen, service } = await linked(DISCORD_DIRECT.placeId);
  const about = (author: string) =>
    at.interaction({
      data: {
        type: 3,
        name: "Ask my bot",
        target_id: "400000000000000004",
        resolved: {
          messages: {
            "400000000000000004": { content: "Boats leave at nine.", author: { id: author } },
          },
        },
      },
    });
  const theirs = about("100000000000000009");
  // The service says it is the person's own: Discord knows better.
  service.deliver(linkId, { ...theirs, kind: "ask", text: "x", own: true, question: "" } as never);
  expect(await service.got(theirs.eventId)).toBe("running");
  await soon(() => expect(seen).toHaveLength(1));
  expect(seen[0]).toContain("Someone else wrote this in Discord");
  expect(seen[0]).toContain("Boats leave at nine.");
  const own = about(DISCORD_DIRECT.senderId);
  service.deliver(linkId, { ...own, kind: "ask", text: "x", own: false, question: "" } as never);
  expect(await service.got(own.eventId)).toBe("running");
  await soon(() => expect(seen).toHaveLength(2));
  expect(seen[1]!.split("Someone else wrote this in Discord")).toHaveLength(1);
});

it("#4187: a file on the message that the asked one answers is only named", async () => {
  const { at, linkId, seen, service } = await linked(DISCORD_DIRECT.placeId);
  const file = (id: string, filename: string) => ({ id, filename, size: 9 });
  const about = (author: string) =>
    at.interaction({
      data: {
        type: 3,
        name: "Ask my bot",
        target_id: "400000000000000004",
        resolved: {
          messages: {
            "400000000000000004": {
              content: "Boats leave at nine.",
              author: { id: DISCORD_DIRECT.senderId },
              referenced_message: { author: { id: author }, attachments: [file("71", "dock.png")] },
            },
          },
        },
      },
    });
  const asked = about("100000000000000009");
  service.deliver(linkId, { ...asked, kind: "ask", text: "x", own: true, question: "" } as never);
  await soon(() => expect(seen).toHaveLength(1));
  expect(JSON.parse(seen[0]!).text).toBe(
    "Boats leave at nine.\n\n[\"dock.png\" is someone else's, so the bot isn't given it.]",
  );
});

it("#5898: a signed Discord question names the missing attachment in the private answer", async () => {
  const { at, linkId, service } = await linked(DISCORD_DIRECT.placeId);
  const asked = at.interaction({
    data: {
      name: "ask",
      options: [
        { name: "question", value: "Read it" },
        { name: "file", value: "71" },
      ],
      resolved: {
        attachments: { "71": { id: "71", filename: "notes.txt", size: 64 * 1024 * 1024 } },
      },
    },
  });
  service.deliver(linkId, asked);
  await soon(() =>
    expect(service.texts()).toEqual([
      `The light is on.\n\nClawtrate couldn't get "notes.txt" from Discord.`,
    ]),
  );
});

it("#4187: in a server's channel the card is pressed with Discord's own signature on it", async () => {
  const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
  service.deliver(linkId, at.interaction());
  await soon(() => expect(service.cards()).toHaveLength(1));
  const { card } = service.cards()[0]!;
  const forged = at.interaction({ type: 3, data: { custom_id: `dont ${card}` } });
  service.deliver(linkId, { ...forged, kind: "press", card, press: "post" });
  expect(await service.got(forged.eventId)).toBe("refused");
  expect(await engine.waiting()).toHaveLength(1);
  const pressed = at.interaction({ type: 3, data: { custom_id: `post ${card}` } });
  service.deliver(linkId, { ...pressed, kind: "press", card, press: "post" });
  expect(await service.got(pressed.eventId)).toBe("running");
  await soon(() => expect(service.texts()).toEqual([underQuestion("The light is on.")]));
});

it("#9202: over an answer others read stand the bot's name and the question, on the card and in Clawtrate as well", async () => {
  const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
  const ask = (value: string) =>
    at.interaction({ data: { name: "ask", options: [{ name: "question", value }] } });
  const shown = async (asked: object) => {
    const before = service.cards().length;
    service.deliver(linkId, asked);
    await soon(() => expect(service.cards()).toHaveLength(before + 1));
    return service.cards().at(-1)!.text;
  };
  const text = underQuestion("The light is on.");
  expect(await shown(ask("Is the light on?"))).toBe(text);
  expect((await engine.waiting())[0]).toMatchObject({ reply: { text } });
  // Nothing in a question is read as Markdown, a link or a mention, and a long one is cut.
  expect(await shown(ask("# **Who** is <@1>\n> and `x`, [here](https://a.example)?"))).toBe(
    underQuestion(
      "The light is on.",
      "\\# \\*\\*Who\\*\\* is \\<\\@1\\> \\> and 'x', \\[here\\]\\(https\\://a.example\\)?",
    ),
  );
  expect(await shown(ask("word ".repeat(60)))).toBe(
    underQuestion("The light is on.", `${"word ".repeat(40).trim()}…`),
  );
  // Someone else's message is not repeated, and a mention stands there itself.
  const target = "400000000000000004";
  const theirs = { content: "Boats leave at nine.", author: { id: "100000000000000009" } };
  const about = at.interaction({
    data: {
      type: 3,
      name: "Ask my bot",
      target_id: target,
      resolved: { messages: { [target]: theirs } },
    },
  });
  const bare = underQuestion("The light is on.", "");
  expect(await shown({ ...about, kind: "ask", text: "x", own: false, question: "" })).toBe(bare);
  expect(await shown(written())).toBe(bare);
});

it("#9202: an answer too long for one post has the bot's name over its first one alone", async () => {
  const service = await chatService();
  const at = discord();
  const engine = await chatEngine(service, {
    config: { origin: service.origin, discordKey: at.key },
    answer: () => "The light is on. ".repeat(200),
  });
  const linkId = await engine.link(DISCORD_CHANNEL.placeId);
  service.deliver(linkId, at.interaction());
  await soon(async () => expect(await engine.waiting()).toHaveLength(1));
  const [waits] = await engine.waiting();
  await engine.call("post", { seq: waits!.seq, digest: waits!.reply!.digest });
  expect(service.texts().map((text) => text.includes("**Maple**"))).toEqual([true, false]);
  expect(Math.max(...service.texts().map((text) => text.length))).toBeLessThanOrEqual(1_900);
});

it("#9202: what is posted is what the card said, also when its bot got another name since", async () => {
  const service = await chatService();
  const at = discord();
  const engine = await chatEngine(service, {
    config: { origin: service.origin, discordKey: at.key },
    answer: () => "The light is on. ".repeat(200),
  });
  const linkId = await engine.link(DISCORD_CHANNEL.placeId);
  const called = (name: string) =>
    expect(engine.ask("command", "bot.rename", { botId: "maple", name })).resolves.toMatchObject({
      ok: true,
    });
  // A mention: its answer goes to the channel, so what is left of it can go again.
  service.deliver(linkId, written());
  await soon(async () => expect(await engine.waiting()).toHaveLength(1));
  const [waits] = await engine.waiting();
  await called("The bot that looks after every light in the harbor");
  expect((await engine.waiting())[0]!.reply!.text).toBe(waits!.reply!.text);
  // Its first part goes, and its second one only after yet another name.
  service.sending = ({ what }) =>
    what.as === "post" && !what.text.includes("**")
      ? { outcome: "failed", why: "slow-down" }
      : { outcome: "posted" };
  const { digest } = waits!.reply!;
  await engine.call("post", { seq: waits!.seq, digest });
  await called("Birch");
  service.sending = () => ({ outcome: "posted" });
  expect(await engine.call("again", { seq: waits!.seq })).toEqual({ outcome: "posted" });
  const [first, second, ...more] = service.texts();
  expect(more).toEqual([]);
  expect(first).toMatch(/^\*\*Maple\*\*\n\n/);
  expect(`${first} ${second}`).toBe(waits!.reply!.text.trim());
});

describe("an answer to a command that wasn't posted whole", () => {
  /** Its first post is there and its second isn't. `count`: how many posts Discord takes before that. */
  const missed = async (count = 1) => {
    const service = await chatService();
    const at = discord();
    const engine = await chatEngine(service, {
      config: { origin: service.origin, discordKey: at.key },
      answer: () => "The light is on. ".repeat(200),
    });
    const linkId = await engine.link(DISCORD_CHANNEL.placeId);
    const asked = at.interaction();
    service.deliver(linkId, asked);
    await soon(async () => expect(await engine.waiting()).toHaveLength(1));
    const [waits] = await engine.waiting();
    const { reply, seq, taskId } = waits!;
    let taken = 0;
    service.sending = ({ what }) =>
      what.as === "post" && ++taken > count
        ? { outcome: "failed", why: "slow-down" }
        : { outcome: "posted" };
    expect(await engine.call("post", { seq, digest: reply!.digest })).toEqual({
      outcome: "failed",
    });
    service.sending = () => ({ outcome: "posted" });
    const now = async () => (await engine.call<ServiceWaiting[]>("waiting", { taskId }))[0]!;
    /** What would forget the address in time: it is held for as long as there is one. */
    const held = () =>
      engine.clock.due().filter((each) => Math.abs(each - asked.reply.until) < 1_000).length > 0;
    return { asked, engine, held, linkId, now, seq, service, text: reply!.text };
  };

  it("#9300: Try again posts what is missing at the command's own address, and nothing twice", async () => {
    const { asked, engine, held, now, seq, service, text } = await missed();
    expect(await now()).toMatchObject({ stands: "failed", reply: { part: true, again: true } });
    expect((await now()).reply!.againMs).toBeGreaterThan(14 * 60_000);
    expect((await now()).reply!.againMs).toBeLessThanOrEqual(15 * 60_000);
    expect(held()).toBe(true);
    expect(await engine.call("again", { seq })).toEqual({ outcome: "posted" });
    expect(service.texts().join(" ")).toBe(text.trim());
    expect(service.texts()).toHaveLength(2);
    for (const { reply, what } of service.posted)
      if (what.as === "post") expect(reply).toBe(asked.reply.token);
    // Nothing more goes there, so the address is gone.
    expect(held()).toBe(false);
    expect((await now()).reply).not.toHaveProperty("againMs");
    await expect(engine.call("again", { seq })).rejects.toThrow("already settled");
  });

  it.each([0, 1])(
    "#9300: once Discord takes nothing there any more, it says so and can't go again (%i there)",
    async (count) => {
      const { engine, held, now, seq, service } = await missed(count);
      engine.clock.advance(16 * 60_000);
      const { reply, stands } = await now();
      expect(stands).toBe("expired");
      expect(reply?.part).toBe(count === 1 ? true : undefined);
      for (const gone of ["again", "againMs"]) expect(reply).not.toHaveProperty(gone);
      expect(held()).toBe(false);
      await expect(engine.call("again", { seq })).rejects.toThrow("already settled");
      expect(service.texts()).toHaveLength(count);
    },
  );

  it.each(["the link ends", "another bot gets the place"])(
    "#9300: its address is gone as soon as %s",
    async (what) => {
      const { engine, held, linkId, seq, service } = await missed();
      expect(held()).toBe(true);
      if (what === "the link ends") await engine.call("unlink", { linkId });
      else await engine.call("bot", { linkId, botId: "cedar", was: "maple" });
      await soon(() => expect(held()).toBe(false));
      await expect(engine.call("again", { seq })).rejects.toThrow("already settled");
      expect(service.texts()).toHaveLength(1);
    },
  );
});

describe("an answer at a command's own address, whose press may have come too late", () => {
  /** The service gave the press up while the line was cut, and this is how the post ended here. */
  const pressed = async (ended: "uncertain" | "failed") => {
    const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
    const asked = at.interaction();
    service.deliver(linkId, asked);
    await soon(() => expect(service.cards()).toHaveLength(1));
    const { card } = service.cards()[0]!;
    const press = () => {
      const { eventId, ...more } = at.interaction({ type: 3, data: { custom_id: `post ${card}` } });
      service.deliver(linkId, { ...more, eventId, kind: "press", card, press: "post" });
      return eventId;
    };
    const { taskId } = (await engine.waiting())[0]!;
    const stands = async (now: string) =>
      expect(await engine.call("waiting", { taskId })).toMatchObject([{ stands: now }]);
    service.sending = ({ what }) =>
      what.as === "post" && ended === "uncertain"
        ? { outcome: "uncertain" }
        : { outcome: "failed", why: "too-late" };
    const first = press();
    await soon(() => stands(ended));
    return { asked, engine, first, linkId, press, service, stands };
  };

  it.each(["uncertain", "failed"] as const)(
    "#5427: keeps that address until this is known (%s)",
    async (ended) => {
      const { asked, first, linkId, press, service, stands } = await pressed(ended);
      service.sending = () => ({ outcome: "posted" });
      service.frame({ t: "late", linkId, eventId: first });
      await soon(() => stands("post"));
      expect(await service.got(press())).toBe("running");
      await soon(() => expect(service.texts()).toEqual([underQuestion("The light is on.")]));
      expect(service.posted.find(({ what }) => what.as === "post")).toMatchObject({
        reply: asked.reply.token,
      });
    },
  );

  it("#5427: loses that address when its time is over, though nothing else happens then", async () => {
    const { asked, engine } = await pressed("uncertain");
    const forgets = () =>
      engine.clock.due().filter((at) => Math.abs(at - asked.reply.until) < 1_000);
    expect(forgets()).toHaveLength(1);
    engine.clock.advance(16 * 60_000);
    expect(forgets()).toEqual([]);
  });

  it("#5427: loses it in time too while its message only waits for Start", async () => {
    const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
    const asked = at.interaction();
    service.ahead += 11 * 60_000;
    engine.clock.advance(11 * 60_000);
    await soon(() => expect(service.signedIn).toHaveLength(2));
    await soon(() => expect(engine.links()?.reachable).toBe(true));
    service.deliver(linkId, asked);
    expect(await service.got(asked.eventId)).toBe("waiting");
    const { until } = asked.reply;
    expect(engine.clock.due().filter((one) => Math.abs(one - until) < 1_000)).toHaveLength(1);
  });
});

it("#4187: after its fifteen minutes an answer is in Clawtrate alone", async () => {
  const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
  service.deliver(linkId, at.interaction());
  await soon(() => expect(service.cards()).toHaveLength(1));
  const [waits] = await engine.waiting();
  engine.clock.advance(16 * 60_000);
  await expect(
    engine.call("post", { seq: waits!.seq, digest: waits!.reply!.digest }),
  ).rejects.toThrow("already settled");
  expect(service.texts()).toEqual([]);
});

describe("an answer in a server whose address went with a restart", () => {
  /** An engine that starts again with the card of a command's answer shown there. */
  const shown = async () => {
    const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
    service.deliver(linkId, at.interaction());
    await soon(() => expect(service.cards()).toHaveLength(1));
    const [{ reply, seq, taskId }] = (await engine.waiting()) as [ServiceWaiting];
    const { card } = service.cards()[0]!;
    const press = () => {
      const pressed = at.interaction({ type: 3, data: { custom_id: `post ${card}` } });
      service.deliver(linkId, { ...pressed, kind: "press", card, press: "post" });
      return pressed;
    };
    const startsAgain = async () => {
      await engine.close();
      const again = await chatEngine(service, {
        home: engine.home,
        clock: engine.clock,
        config: { origin: service.origin, discordKey: at.key },
      });
      await soon(() => expect(again.links()?.reachable).toBe(true));
      const stands = () => again.call<ServiceWaiting[]>("waiting", { taskId });
      return { again, stands };
    };
    return { engine, linkId, press, reply: reply!, seq, service, startsAgain, taskId };
  };

  it("#6396: is said to be in Clawtrate alone, and no Post is offered or taken", async () => {
    const { press, reply, seq, service, startsAgain } = await shown();
    const { again, stands } = await startsAgain();
    expect(await again.waiting()).toEqual([]);
    expect(again.links()?.waiting ?? []).toEqual([]);
    expect(await stands()).toMatchObject([
      { stands: "expired", reply: { text: underQuestion("The light is on.") } },
    ]);
    await expect(again.call("post", { seq, digest: reply.digest })).rejects.toThrow(
      "already settled",
    );
    expect(await service.got(press().eventId)).toBe("let-go");
    expect(service.texts()).toEqual([]);
  });

  it("#6396: isn't offered again where its post had failed", async () => {
    const { engine, press, seq, service, startsAgain, taskId } = await shown();
    service.sending = ({ what }) =>
      what.as === "post" ? { outcome: "failed", why: "slow-down" } : { outcome: "posted" };
    press();
    await soon(async () =>
      expect(await engine.call("waiting", { taskId })).toMatchObject([
        { stands: "failed", reply: { again: true } },
      ]),
    );
    service.sending = () => ({ outcome: "posted" });
    const { again, stands } = await startsAgain();
    const [failed] = await stands();
    expect(failed).toMatchObject({ stands: "failed" });
    expect(failed!.reply).not.toHaveProperty("again");
    await expect(again.call("again", { seq })).rejects.toThrow("already settled");
    expect(service.texts()).toEqual([]);
  });

  it("#6396: is in Clawtrate alone too when the press on it came to nothing", async () => {
    const { linkId, press, service, startsAgain } = await shown();
    service.sending = ({ what }) => (what.as === "post" ? "silent" : { outcome: "posted" });
    const { eventId } = press();
    await soon(() => expect(service.sends.map(({ what }) => what.as)).toContain("post"));
    service.sending = () => ({ outcome: "posted" });
    service.ready = { late: [{ linkId, eventId }] };
    const { again, stands } = await startsAgain();
    expect(await stands()).toMatchObject([{ stands: "expired" }]);
    expect(await again.waiting()).toEqual([]);
  });

  it("#6396: still waits for Post where it was a message, which has no address to lose", async () => {
    const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
    service.deliver(linkId, written());
    await soon(() => expect(service.cards()).toHaveLength(1));
    await engine.close();
    const again = await chatEngine(service, {
      home: engine.home,
      config: { origin: service.origin, discordKey: at.key },
    });
    await soon(() => expect(again.links()?.reachable).toBe(true));
    const [waits] = await again.waiting();
    expect(waits).toMatchObject({ stands: "post" });
    await again.call("post", { seq: waits!.seq, digest: waits!.reply!.digest });
    expect(service.texts()).toEqual([underQuestion("The light is on.", "")]);
  });
});

/**
 * A message a person wrote, which Discord signs for nobody. Its id carries its time, and its thread
 * is Discord's own, or the conversation itself.
 */
const written = (unsigned: "mention" | "direct" = "mention") => {
  const id = String((BigInt(Date.now() - 1_420_070_400_000) << 22n) + 7n);
  return { eventId: id, threadId: "500000000000000005", unsigned };
};

it("#4187: an answer whose address went with a restart is in Clawtrate alone", async () => {
  const f = await linked(DISCORD_DIRECT.placeId);
  // Eleven minutes on, it waits for Start, and its address is still good for four. To the engine
  // that was a sleep, so it signs in again.
  const asked = f.at.interaction();
  f.service.ahead += 11 * 60_000;
  f.engine.clock.advance(11 * 60_000);
  await soon(() => expect(f.service.signedIn).toHaveLength(2));
  await soon(() => expect(f.engine.links()?.reachable).toBe(true));
  f.service.deliver(f.linkId, asked);
  expect(await f.service.got(asked.eventId)).toBe("waiting");
  await f.engine.close();
  const again = await chatEngine(f.service, {
    home: f.engine.home,
    clock: f.engine.clock,
    config: { origin: f.service.origin, discordKey: f.at.key },
  });
  await soon(() => expect(again.links()?.reachable).toBe(true));
  await again.call("run", { seq: 1 });
  await soon(async () => {
    const [task] = again.tasks();
    expect((await again.snapshot(task!.id)).turns).toMatchObject([{ status: "finished" }]);
  });
  // Its posting is over, and asked for again it still has no way there.
  await soon(async () =>
    expect(await again.call("again", { seq: 1 })).toEqual({ outcome: "failed" }),
  );
  expect(f.service.texts()).toEqual([]);
});

it("#4187: a mention in a server is answered on a card first, with no address of its own", async () => {
  const { engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
  const asked = written();
  service.deliver(linkId, asked);
  expect(await service.got(asked.eventId)).toBe("running");
  await soon(() => expect(service.cards()).toHaveLength(1));
  expect(service.texts()).toEqual([]);
  const [waits] = await engine.waiting();
  // No address runs out, so it still waits after a command's fifteen minutes.
  engine.clock.advance(16 * 60_000);
  await engine.call("post", { seq: waits!.seq, digest: waits!.reply!.digest });
  const post = service.posted.find(({ what }) => what.as === "post");
  expect(post).toMatchObject({
    threadId: asked.threadId,
    what: { text: underQuestion("The light is on.", "") },
  });
  expect(post).not.toHaveProperty("reply");
});

it("#4187: a direct message is answered there, and one older than ten minutes waits for Start", async () => {
  const { engine, linkId, service } = await linked(DISCORD_DIRECT.placeId);
  service.deliver(linkId, written("direct"));
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  // The time is the message's own, whatever the service says.
  service.ahead += 12 * 60_000;
  engine.clock.advance(12 * 60_000);
  // To the engine that was a sleep, so it signs in again.
  await soon(() => expect(service.signedIn).toHaveLength(2));
  await soon(() => expect(engine.links()?.reachable).toBe(true));
  const old = written("direct");
  service.deliver(linkId, { ...old, sentAt: engine.clock.now() });
  expect(await service.got(old.eventId)).toBe("waiting");
  expect(service.texts()).toHaveLength(1);
  expect(engine.tasks()).toHaveLength(1);
});

it("#4187: nothing but a person's own message is taken without Discord's signature", async () => {
  const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
  const { reply } = at.interaction();
  const cases: [string, object][] = [
    ["an address to answer at", { ...written(), reply }],
    ["an id that isn't Discord's", { eventId: "Ev1", threadId: "Ev1" }],
    ["a place it isn't", { ...written(), audience: "private" }],
    ["another person", { ...written(), senderId: "100000000000000009" }],
    ["someone else's message", { ...written(), kind: "ask", own: false, question: "" }],
    ["a press", { ...written(), kind: "press", card: "c1", press: "post" }],
    ["a stop", { ...written(), kind: "stop" }],
  ];
  for (const [what, over] of cases) {
    const eventId = service.deliver(linkId, over as never);
    expect(await service.got(eventId), what).toBe("refused");
    service.gots.length = 0;
  }
  expect(engine.opened).toHaveLength(0);
});

it("#4187: a press in a thread of the linked channel counts, and in one of another doesn't", async () => {
  const { at, engine, linkId, service } = await linked(DISCORD_CHANNEL.placeId);
  service.deliver(linkId, written());
  await soon(() => expect(service.cards()).toHaveLength(1));
  const { card } = service.cards()[0]!;
  const pressed = (parent_id: string) =>
    at.interaction({
      type: 3,
      channel_id: "300000000000000077",
      channel: { id: "300000000000000077", parent_id },
      data: { custom_id: `post ${card}` },
    });
  const elsewhere = pressed("300000000000000009");
  service.deliver(linkId, { ...elsewhere, kind: "press", card, press: "post" });
  expect(await service.got(elsewhere.eventId)).toBe("refused");
  expect(await engine.waiting()).toHaveLength(1);
  const there = pressed(DISCORD_CHANNEL.placeId);
  service.deliver(linkId, { ...there, kind: "press", card, press: "post" });
  expect(await service.got(there.eventId)).toBe("running");
  await soon(() => expect(service.texts()).toEqual([underQuestion("The light is on.", "")]));
});

/** A mention in a server that is answered, and its person's presses of "See it". */
async function mentioned(files: ChatServiceFile[] = []) {
  const f = await linked(DISCORD_CHANNEL.placeId);
  const asked = written();
  f.service.deliver(f.linkId, { ...asked, files });
  await soon(() => expect(f.service.cards()).toHaveLength(1));
  const { card } = f.service.cards()[0]!;
  const press = (which: "see" | "post" | "dont", over: Record<string, unknown> = {}) => {
    const signed = f.at.interaction({ type: 3, data: { custom_id: `${which} ${card}` }, ...over });
    const { threadId } = asked;
    f.service.deliver(f.linkId, { ...signed, threadId, kind: "press", card, press: which });
    return signed;
  };
  const sent = (as: string) => f.service.posted.filter(({ what }) => what.as === as);
  return { ...f, asked, card, press, sent };
}

it("#5898: each See it copy and the approved Discord post name the same unreadable file", async () => {
  const { card, press, service } = await mentioned([
    { id: "71", name: "notes.txt", type: "", size: 0, unreadable: true },
  ]);
  const text = underQuestion(
    `The light is on.\n\nClawtrate couldn't get "notes.txt" from Discord.`,
    "",
  );
  for (let i = 0; i < 2; i++) expect(await service.got(press("see").eventId)).toBe("running");
  await soon(() =>
    expect(service.cards()).toMatchObject(Array.from({ length: 3 }, () => ({ card, text }))),
  );
  press("post");
  await soon(() => expect(service.texts()).toEqual([text]));
});

it('#4187: "See it" shows the waiting answer at the address the press brought, each time it is pressed', async () => {
  const { asked, card, press, sent, service } = await mentioned();
  expect(sent("card")[0]).toMatchObject({ threadId: asked.threadId });
  expect(sent("card")[0]).not.toHaveProperty("reply");
  const [one, two] = [press("see"), press("see")];
  expect(await service.got(one.eventId)).toBe("running");
  expect(await service.got(two.eventId)).toBe("running");
  await soon(() => expect(sent("card")).toHaveLength(3));
  expect(sent("card").slice(1)).toMatchObject(
    [one, two].map(({ reply }) => ({
      threadId: asked.threadId,
      reply: reply.token,
      what: { as: "card", card, text: underQuestion("The light is on.", "") },
    })),
  );
  expect(service.texts()).toEqual([]);
  // Only the private copies get the result.
  press("post");
  await soon(() => expect(sent("card-gone")).toHaveLength(3));
  expect(sent("card-gone").map(({ reply }) => reply)).toEqual([
    undefined,
    one.reply.token,
    two.reply.token,
  ]);
  for (const { reply, what } of sent("card-gone"))
    expect(what).toEqual({
      as: "card-gone",
      card,
      posted: true,
      ...(reply && { text: "Posted in this channel." }),
    });
  await soon(() => expect(service.texts()).toEqual([underQuestion("The light is on.", "")]));
  const late = press("see");
  expect(await service.got(late.eventId)).toBe("duplicate");
  expect(sent("card")).toHaveLength(3);
});

it('#4187: "See it" pressed by someone else, or with no signature, shows nothing', async () => {
  const { card, linkId, press, sent, service } = await mentioned();
  const theirs = press("see", { member: { user: { id: "100000000000000009" } } });
  expect(await service.got(theirs.eventId)).toBe("refused");
  const eventId = written().eventId.replace(/7$/, "8");
  service.deliver(linkId, { eventId, threadId: eventId, kind: "press", card, press: "see" });
  expect(await service.got(eventId)).toBe("refused");
  expect(sent("card")).toHaveLength(1);
});

it('#4187: "See it" that can\'t show the answer says that it waits in Clawtrate, unless it is settled by then', async () => {
  const { engine, press, sent, service } = await mentioned();
  let release = (): void => {};
  let held = Promise.resolve();
  service.sending = ({ reply, what }) =>
    what.as === "card" && reply !== undefined
      ? held.then(() => ({ outcome: "failed", why: "too-long" }))
      : { outcome: "posted" };
  const said = () => sent("status").flatMap(({ reply, what }) => (reply ? [{ reply, what }] : []));
  const { reply } = press("see");
  const waits = [{ reply: reply.token, what: { as: "status", status: "waiting" } }];
  await soon(() => expect(said()).toEqual(waits));
  expect(await engine.waiting()).toHaveLength(1);

  held = new Promise<void>((resolve) => (release = resolve));
  const late = press("see");
  expect(await service.got(late.eventId)).toBe("running");
  press("dont");
  await soon(() => expect(sent("card-gone").map((each) => each.reply)).toContain(late.reply.token));
  release();
  const failed = { outcome: "failed", why: "too-long" };
  await soon(() =>
    expect([...service.consumed.values()].filter((each) => each.outcome === "failed")).toEqual([
      failed,
      failed,
    ]),
  );
  // What comes after it is there by then, so nothing was said before that.
  await service.got(press("see").eventId);
  expect(said()).toEqual(waits);
});

it("#4187: a copy that runs out with no answer says so, and the answer still waits in Clawtrate", async () => {
  const { card, engine, press, sent, service } = await mentioned();
  await service.got(press("see").eventId);
  await soon(() => expect(sent("card")).toHaveLength(2));
  engine.clock.advance(16 * 60_000);
  await soon(() => expect(sent("card-gone")).toHaveLength(1));
  expect(sent("card-gone")[0]?.what).toEqual({ as: "card-gone", card, posted: false });
  expect(await engine.waiting()).toHaveLength(1);
});

it("#4187: Don't post says that no answer was posted", async () => {
  const { card, press, sent, service } = await mentioned();
  press("dont");
  await soon(() => expect(sent("card-gone")).toHaveLength(1));
  expect(sent("card-gone")[0]?.what).toEqual({ as: "card-gone", card, posted: false });
  expect(service.texts()).toEqual([]);
});

it("#4187: Stop ends the run of its own thread alone, and only with Discord's signature on it", async () => {
  const service = await chatService();
  const at = discord();
  const engine = await chatEngine(service, {
    config: { origin: service.origin, discordKey: at.key },
    answer: () => [
      { type: "pause", ms: 60_000 },
      { type: "say", pieces: ["Late."] },
    ],
  });
  const linkId = await engine.link(DISCORD_CHANNEL.placeId);
  const { eventId, threadId } = written();
  service.deliver(linkId, { eventId, threadId });
  expect(await service.got(eventId)).toBe("running");
  await soon(() => expect(engine.opened).toHaveLength(1));
  const done = () =>
    service.posted.some(({ what }) => what.as === "status" && what.status === "done");
  const stop = (thread: string) => {
    const signed = at.interaction({ type: 3, data: { custom_id: `stop ${thread}` } });
    service.deliver(linkId, { ...signed, threadId, kind: "stop" });
    return service.got(signed.eventId);
  };
  // One pressed for another thread, handed over as this one's.
  await stop("300000000000000099");
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(done()).toBe(false);
  await stop(threadId);
  await soon(() => expect(done()).toBe(true));
  expect(service.cards()).toEqual([]);
});

it("#4187: a message forwarded in a direct message is taken as someone else's words", async () => {
  const { engine, linkId, seen, service } = await linked(DISCORD_DIRECT.placeId);
  const forwarded = { kind: "ask", text: "Boats leave at nine.", question: "" } as const;
  const own = { ...written("direct"), ...forwarded, own: true };
  service.deliver(linkId, own as never);
  expect(await service.got(own.eventId)).toBe("refused");
  service.gots.length = 0;
  const theirs = { ...written("direct"), ...forwarded, own: false };
  service.deliver(linkId, theirs as never);
  expect(await service.got(theirs.eventId)).toBe("running");
  await soon(() => expect(service.texts()).toEqual(["The light is on."]));
  expect(seen[0]).toContain("Someone else wrote this in Discord");
  expect(seen[0]).toContain("Boats leave at nine.");
  expect(engine.tasks()).toHaveLength(1);
});

it("#4187: the working line is ended once at most, and by the card itself where there is one", async () => {
  const { press, sent, service } = await mentioned();
  press("post");
  await soon(() => expect(service.texts()).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(sent("status")).toEqual([]);
});

it("#5897: a server command begins a new chat with one private confirmation for its event", async () => {
  const { at, linkId, service, seen } = await linked(DISCORD_CHANNEL.placeId);
  const asked = at.interaction({
    data: { name: "ask", options: [{ name: "question", value: "new chat" }] },
  });
  service.deliver(linkId, asked);
  expect(await service.got(asked.eventId)).toBe("duplicate");
  await soon(() =>
    expect(service.sends).toMatchObject([
      {
        eventId: asked.eventId,
        reply: asked.reply.token,
        what: { as: "offer", card: asked.eventId, text: "New chat. What should Maple do?" },
      },
    ]),
  );
  expect(seen).toEqual([]);
});

it.each([14, 16])(
  "#5897: a command's last frame carries its address only while live (%i minutes)",
  async (minutes) => {
    const at = discord();
    const service = await chatService();
    const held = Promise.withResolvers<string>();
    onTestFinished(() => held.resolve("Ready."));
    const engine = await chatEngine(service, {
      config: { origin: service.origin, discordKey: at.key },
      answer: () => held.promise,
    });
    const linkId = await engine.link(DISCORD_DIRECT.placeId);
    const asked = at.interaction();
    service.deliver(linkId, asked);
    expect(await service.got(asked.eventId)).toBe("running");
    await soon(() => expect(engine.opened).toHaveLength(1));
    service.ahead += minutes * 60_000;
    engine.clock.advance(minutes * 60_000);
    await soon(() => expect(service.signedIn).toHaveLength(2));
    await soon(() => expect(engine.links()?.reachable).toBe(true));
    held.resolve("Ready.");
    await soon(() =>
      expect(service.sends.at(-1)).toMatchObject({
        eventId: asked.eventId,
        what: { as: "status", status: "done" },
      }),
    );
    if (minutes === 14) {
      expect(service.texts()).toEqual(["Ready."]);
      expect(service.sends.at(-1)?.reply).toBe(asked.reply.token);
    } else {
      expect(service.sends).toHaveLength(1);
      expect(service.sends[0]?.what).toMatchObject({ alone: asked.eventId });
      expect(service.sends[0]).not.toHaveProperty("reply");
      expect(JSON.stringify(service.sends)).not.toContain(asked.reply.token);
    }
  },
);
