// Discord's command, from what a person types to what they see: `chat-both-ends.ts`.
import { expect, it, onTestFinished, vi } from "vitest";
import { soon, underQuestion } from "../../engine/test/chat-service-stand-in.ts";
import { InstallationRoom } from "../src/installation-room.ts";
import { ANSWER, COMMAND, MINUTE, talks, POSTED } from "./chat-both-ends.ts";
import { atDiscord, bothEnds, chosen, losesNext } from "./chat-ends.ts";
import { CHANNEL as SERVER_CHANNEL } from "./listener/server.ts";

talks(COMMAND);

it.each(["by the command alone", "over Discord's page where the service refuses"])(
  "#5460: with direct messages in Discord linked, a channel is linked too and answers there: %s",
  async (way) => {
    const refuses = way !== "by the command alone";
    const ends = await bothEnds();
    const { engine, world } = ends;
    const person = atDiscord(ends, "command");
    const direct = await ends.link(person, "own");
    const signIns = () =>
      world.discord.calls.filter(({ call }) => call === "POST /oauth2/token").length;
    if (refuses) {
      const hold = vi.spyOn(InstallationRoom.prototype, "hold").mockResolvedValueOnce(false);
      onTestFinished(() => hold.mockRestore());
    }
    const { request, url } = await engine.call<{ request: string; url?: string }>("channel", {
      linkId: direct,
    });
    expect(url === undefined).toBe(!refuses);
    if (refuses) {
      expect(engine.links()?.linking).toEqual({ step: "browser", service: "discord" });
      await engine.call("finish", { request, code: await person.opens!(url!) });
    }
    await soon(() =>
      expect(engine.links()?.linking).toMatchObject({ step: "command", service: "discord" }),
    );
    await person.chooses("channel");
    const place = await chosen(ends, request, SERVER_CHANNEL);
    expect(engine.links()?.links).toHaveLength(1);
    await engine.call("confirm", { ...place, botId: "cedar", replaces: null });
    await soon(() =>
      expect(engine.links()?.links).toMatchObject([
        { id: direct, botId: "maple", direct: true },
        { botId: "cedar", placeId: SERVER_CHANNEL, direct: false },
      ]),
    );
    expect(signIns()).toBe(refuses ? 2 : 1);
    const before = ["(only you) Go back to Clawtrate to finish linking this channel."];
    await person.types("Is the light on?", "channel");
    const card = `(only you) ${ANSWER} [Post] [Don't post]`;
    await soon(() => expect(person.sees("channel")).toEqual([...before, card]));
    await person.types("Is the light on?");
    await soon(() => expect(person.sees()).toEqual([`(only you) ${ANSWER}`]));
  },
);

it.each(["live", "held", "reconnected"])(
  "#5897: only the person who begins a new chat sees the channel bot's confirmation (%s)",
  async (how) => {
    const ends = await bothEnds();
    const person = COMMAND.at(ends);
    await ends.link(person, "own");
    await ends.link(person, "channel", "cedar");
    const before = person.sees("channel");
    ends.world.still();
    if (how === "held") await ends.offline();
    if (how === "reconnected") ends.sticks("out");
    await person.types("new chat", "channel", { again: true });
    if (how !== "live") {
      await ends.waits(1);
      if (how === "held") {
        await ends.passes(11_000);
        await ends.online();
      } else await ends.blinks();
      await ends.waits(0);
    }
    const line = "New chat. What should Cedar do?";
    await soon(() => expect(person.sees("channel")).toEqual([...before, COMMAND.own(line)]));
    await ends.quiet();
    expect(ends.given).toEqual([]);
    expect(person.sees()).toEqual([]);
    const calls = ends.world.discord.calls.filter(({ call }) => call.includes("/webhooks/"));
    expect(calls.map(({ call }) => call.split(" ")[0])).toEqual(
      how === "held" ? ["PATCH", "PATCH"] : ["PATCH"],
    );
    expect(calls.at(-1)?.body).toMatchObject({ content: line, components: [] });
    expect(ends.server.gateway.asked.filter(({ call }) => call.startsWith("POST"))).toEqual([]);
  },
);

it.each(["declined", "too long", "failed", "with a file", "approved"])(
  "#5897: only Post makes a command's answer visible in the channel (%s)",
  async (how) => {
    const ends = await bothEnds();
    const person = COMMAND.at(ends);
    await ends.link(person, "channel");
    const before = person.sees("channel");
    let lines = COMMAND.card(ANSWER);
    if (how === "too long") {
      ends.answer = () => "x".repeat(2001);
      lines = [
        COMMAND.own(
          "Maple's answer is too long to show here. Read it in Clawtrate before you post it. [Open Clawtrate]",
        ),
      ];
    } else if (how === "failed") {
      ends.answer = () => [
        {
          type: "end",
          outcome: "failed",
          failure: { kind: "not_signed_in", message: "signed out" },
        },
      ];
      lines = COMMAND.failed.channel;
    } else if (how === "with a file") {
      ends.answer = () => [
        { type: "pause", ms: 300 },
        { type: "say", pieces: [ANSWER] },
      ];
      ends.hands = { "plan.txt": "Nine boats." };
      lines = COMMAND.card(ANSWER, "With plan.txt.");
    }
    await person.types("Is the light on?", "channel");
    await soon(() => expect(person.sees("channel")).toEqual([...before, ...lines]));
    if (how === "declined") {
      await person.presses("Don't post", "channel");
      await soon(() => expect(person.sees("channel")).toEqual(before));
    }
    const publicPosts = () =>
      ends.world.discord.calls.filter(
        ({ call, body }) => call.startsWith("POST /webhooks/") && (Number(body.flags) & 64) === 0,
      );
    expect(publicPosts()).toEqual([]);
    expect(person.files()).toEqual([]);
    if (how === "approved" || how === "with a file") {
      await person.presses("Post", "channel");
      const file = how === "with a file";
      await soon(() =>
        expect(person.sees("channel")).toEqual([
          ...before,
          POSTED,
          ANSWER,
          ...(file ? [COMMAND.posted] : []),
        ]),
      );
      expect(publicPosts()).toHaveLength(file ? 2 : 1);
      expect(publicPosts()[0]?.body.content).toBe(underQuestion(ANSWER));
      expect(person.files()).toEqual(file ? ["plan.txt"] : []);
    }
    expect(ends.server.gateway.asked.filter(({ call }) => call.startsWith("POST"))).toEqual([]);
  },
);

it.each(["all of it", "its second part"])(
  "#9300: where Discord refused %s, Try again in Clawtrate posts what is missing, once",
  async (what) => {
    const ends = await bothEnds();
    const person = COMMAND.at(ends);
    await ends.link(person, "channel");
    // Too long for a card, so it is read and posted in Clawtrate.
    ends.answer = () => "The light is on. ".repeat(200);
    await person.types("Is the light on?", "channel");
    await soon(async () => expect(await ends.engine.waiting()).toHaveLength(1));
    await ends.quiet();
    const [waits] = await ends.engine.waiting();
    const { reply, seq } = waits!;
    const { discord } = ends.world;
    const posts = () =>
      discord.calls.filter(
        ({ call, body }) => call.startsWith("POST /webhooks/") && (Number(body.flags) & 64) === 0,
      );
    // The line that says to read it in Clawtrate goes first.
    discord.next.push(new Response(null, { status: 204 }));
    if (what !== "all of it") discord.next.push(Response.json({ id: "2" }));
    discord.next.push(Response.json({ retry_after: 30 }, { status: 429 }));
    expect(await ends.engine.call("post", { seq, digest: reply!.digest })).toEqual({
      outcome: "failed",
    });
    const before = posts().length;
    expect(before).toBe(what === "all of it" ? 1 : 2);
    await ends.passes(MINUTE);
    expect(await ends.engine.call("again", { seq })).toEqual({ outcome: "posted" });
    // The one that was refused, and what comes after it.
    const all = posts().map(({ body }) => String(body.content));
    expect(all).toHaveLength(3);
    const there = all.filter((_, at) => at !== before - 1);
    expect(there.join(" ")).toBe(reply!.text.trim());
  },
);

it("#5897: after sixteen quiet minutes a command ends by event alone and its answer stays in Clawtrate", async () => {
  const ends = await bothEnds();
  const person = COMMAND.at(ends);
  await ends.link(person, "channel");
  const release = ends.holds(ANSWER);
  const sent = vi.spyOn(InstallationRoom.prototype, "send");
  try {
    const eventId = await person.types("Is the light on?", "channel");
    await soon(() => expect(ends.given).toHaveLength(1));
    await ends.passes(16 * MINUTE);
    await soon(() => expect(ends.engine.links()?.reachable).toBe(true));
    const before = ends.world.discord.calls.length;
    release();
    await soon(() =>
      expect(sent.mock.calls.at(-1)?.[1]).toMatchObject({
        eventId,
        what: { as: "status", status: "done", alone: eventId },
      }),
    );
    await ends.quiet();
    expect(sent.mock.calls.at(-1)?.[1]).not.toHaveProperty("reply");
    expect((await ends.chats()).flat()).toContain(`bot: ${ANSWER}`);
    expect(ends.world.discord.calls.slice(before)).toEqual([]);
    expect(person.files()).toEqual([]);
    expect(ends.server.gateway.shown.size).toBe(0);
  } finally {
    sent.mockRestore();
  }
});

it("#5897: a command can report a failure at its live address after the service restarts", async () => {
  const ends = await bothEnds();
  const person = COMMAND.at(ends);
  await ends.link(person, "channel");
  const before = person.sees("channel");
  const release = ends.holds([
    { type: "end", outcome: "failed", failure: { kind: "not_signed_in", message: "signed out" } },
  ]);
  await person.types("Is the light on?", "channel");
  await soon(() => expect(ends.given).toHaveLength(1));
  await ends.world.restart();
  for (const reachable of [false, true])
    await soon(() => expect(ends.engine.links()?.reachable).toBe(reachable));
  release();
  await soon(() => expect(person.sees("channel")).toEqual([...before, ...COMMAND.failed.channel]));
});

it.each(["while the line is cut", "and its last line is lost"])(
  "#5897: a command that fails %s says so once at its own address, though the service forgot it",
  async (how) => {
    const ends = await bothEnds();
    const person = COMMAND.at(ends);
    await ends.link(person, "channel");
    const before = person.sees("channel");
    const release = ends.holds([
      { type: "end", outcome: "failed", failure: { kind: "not_signed_in", message: "signed out" } },
    ]);
    await person.types("Is the light on?", "channel");
    await soon(() => expect(ends.given).toHaveLength(1));
    await ends.world.host.settled();
    const lost = how === "while the line is cut" ? undefined : losesNext(ends);
    if (!lost) await ends.offline();
    release();
    await (lost?.() ??
      soon(async () => {
        const [task] = ends.engine.tasks();
        expect((await ends.engine.snapshot(task!.id)).turns).toMatchObject([{ status: "failed" }]);
      }));
    await ends.world.restart();
    await ends.online();
    await soon(() =>
      expect(person.sees("channel")).toEqual([...before, ...COMMAND.failed.channel]),
    );
    await ends.quiet();
    expect(person.sees("channel")).toEqual([...before, ...COMMAND.failed.channel]);
  },
);

it.each(["live", "held"])(
  "#5897: a new chat's confirmation that was lost on its way comes once the line is back (%s)",
  async (how) => {
    const ends = await bothEnds();
    const person = COMMAND.at(ends);
    await ends.link(person, "channel");
    const before = person.sees("channel");
    ends.world.still();
    if (how === "held") await ends.offline();
    const lost = losesNext(ends);
    await person.types("new chat", "channel");
    if (how === "held") {
      await ends.waits(1);
      await ends.passes(11_000);
      await ends.online();
    }
    await lost();
    await ends.online();
    const line = COMMAND.own("New chat. What should Maple do?");
    await soon(() => expect(person.sees("channel")).toEqual([...before, line]));
    await ends.quiet();
    expect(person.sees("channel")).toEqual([...before, line]);
    expect(ends.given).toEqual([]);
    expect(await ends.chats()).toEqual([]);
  },
);
