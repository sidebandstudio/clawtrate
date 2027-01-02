// A new bot a bot suggests (#5686): in a chat that read a Google account, `bot.make` makes nothing and
// leaves a line instead, by the limits every other chat has. A person's `bot.create` answers it once,
// in the write that makes the bot. Against the record, each command committed as the tools and an app
// commit it.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BOT_PROPOSAL_ANSWERED, BOT_PROPOSAL_EARLIER, BOT_PROPOSAL_GONE } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { ONE_SUGGESTED } from "../src/bots/make.ts";
import { botEffectHandlers, checkBots, MAX_UNUSED_MADE } from "../src/index.ts";
import { makeBot } from "../src/tools/make-bot.ts";
import type { ToolContext } from "../src/tools/tool.ts";
import type { Message, TaskLine } from "../src/wire/frames.ts";
import { recordPath, testRecord } from "./helpers.ts";

type Given = Record<string, unknown>;
type Proposed = Extract<TaskLine, { kind: "bot-proposed" }>;

const JOB = "Plans the week around what is on it.";
const MAPLE = { name: "Maple", job: JOB };

/**
 * Ada and Bo, made by a person beside the first bot there is, on a record of their own; with `at`,
 * the same engine opened again. While `disk.full`, a new bot's folder can't be made, or with
 * `disk.whole` is made and said not to be.
 */
async function setUp(at?: { path: string; root: string }) {
  const { path, root } = at ?? { path: recordPath(), root: tempDir("bot-proposal-") };
  const record = testRecord(path, { newId: randomUUID });
  const disk = { full: false, whole: false };
  const handlers = botEffectHandlers(record, root);
  const made = handlers["bot.create"]!;
  handlers["bot.create"] = async (effect) => {
    if (!disk.full) return made(effect);
    if (disk.whole) await made(effect);
    const { botId } = effect.payload;
    return {
      kind: "bot.settle",
      payload: { botId, work: "create", ok: false, failure: "disk-full" },
    };
  };
  const worker = record.startWorker({ handlers });
  let now = 1_000;
  const tried = (kind: string, payload: Given, id: string = randomUUID()) =>
    record.commit({ id, kind, payload, at: ++now });
  const ok = (kind: string, payload: Given, id?: string) => {
    const result = tried(kind, payload, id);
    expect(result.receipt.error, kind).toBeNull();
    return result;
  };
  const refused = (kind: string, payload: Given) => {
    const { receipt, events } = tried(kind, payload);
    expect(receipt.status, kind).toBe("refused");
    expect(events).toEqual([]);
    return receipt.error;
  };
  if (at === undefined) {
    for (const name of ["Ada", "Bo"])
      ok("bot.create", { name, job: "Helps.", agent: "codex", permissions: "full" });
    await worker.drain();
  }
  const main = record.view((state) => state.mainTask("ada"))!.id;
  const names = () => record.shell().bots.map(({ name }) => name);
  const messages = (taskId = main) => record.snapshot(taskId).messages;
  const cards = () =>
    messages().filter(
      (each): each is Message & { line: Proposed } => each.line?.kind === "bot-proposed",
    );
  /** The person writes in the chat, and Ada's run on it begins. */
  const asked = (taskId = main) => {
    const last = record.snapshot(taskId).turns.at(-1);
    if (last?.status === "running") ok("turn.end", { turnId: last.id, status: "finished" });
    ok("message.send", { taskId, text: "Make me a bot that plans my week" });
    const turnId = record.snapshot(taskId).turns.at(-1)!.id;
    ok("turn.begin", { turnId, canSteer: false, subscriptionId: "codex" });
  };
  const reads = (taskId = main) =>
    expect(record.countCalendarRead("one", "ada", taskId)).toBe(true);
  const make = (more: Given = {}) => ({ botId: "ada", taskId: main, ...MAPLE, ...more });
  /** A suggestion in Ada's main chat, which read an account: its card. */
  const suggested = (more: Given = {}) => {
    reads();
    asked();
    ok("bot.make", make(more));
    return cards().at(-1)!;
  };
  /** New bot's Create, from the card. */
  const create = ({ id, line }: { id: string; line: Proposed }, more: Given = {}) => ({
    ...{ ...MAPLE, agent: "codex" },
    ...more,
    proposal: { messageId: id, proposalId: line.proposalId },
  });
  const close = async () => {
    await worker.stop();
    record.close();
  };
  return {
    ...{ path, root, record, worker, disk, tried, ok, refused, main, names, messages, cards },
    ...{ asked, reads, make, suggested, create, close },
  };
}

describe("a new bot a bot suggests", () => {
  it("#5686: it is a line in the chat with the name and the whole job, its text says so too, and no bot is made", async () => {
    const s = await setUp();
    s.reads();
    s.asked();
    const job = "Plans the week.\nSays what to move, and why.";
    const { events, receipt } = s.ok("bot.make", s.make({ job }));
    expect(events.map(({ kind }) => kind)).toEqual(["message.sent"]);
    expect(s.messages().at(-1)).toMatchObject({
      role: "system",
      text: "Suggested a new bot: Maple. It isn't made yet. You can make it in New bot.",
      line: {
        ...{ kind: "bot-proposed", botId: "ada", name: "Maple", receipt: null },
        job: "Plans the week. Says what to move, and why.",
      },
    });
    expect(receipt.made).toContain(s.cards()[0]!.line.proposalId);
    await s.worker.drain();
    expect(s.names()).toEqual(["Bot", "Ada", "Bo"]);
  });

  it("#5686: nothing of it is in another chat, nor in what is listed of the bots", async () => {
    const s = await setUp();
    s.suggested();
    const { bots, tasks } = s.record.shell();
    expect(JSON.stringify(bots)).not.toMatch(/Maple|Plans the week/);
    const others = tasks.filter(({ id }) => id !== s.main);
    expect(others).not.toHaveLength(0);
    for (const { id } of others)
      expect(JSON.stringify(s.record.snapshot(id))).not.toMatch(/Maple|Plans the week/);
  });

  it("#5686: every other chat makes the bot at once, with no such line", async () => {
    const s = await setUp();
    s.reads(String(s.ok("task.create", { botId: "ada" }).events[0]!.taskId));
    s.asked();
    s.ok("bot.make", s.make());
    await s.worker.drain();
    expect(s.names()).toContain("Maple");
    expect(s.cards()).toEqual([]);
    expect(s.messages().at(-1)?.line?.kind).toBe("bot-made");
  });

  it("#5686: it has the limits a bot made in a chat has", async () => {
    const s = await setUp();
    s.reads();
    expect(s.refused("bot.make", s.make())).toMatch(/^You can make a bot only in a turn/);
    const other = String(s.ok("task.create", { botId: "ada" }).events[0]!.taskId);
    s.reads(other);
    expect(s.refused("bot.make", s.make({ taskId: other }))).toMatch(
      /^You can make a bot only in a turn/,
    );
    s.asked();
    for (const job of ["", " ", "\u200b", undefined])
      expect(s.refused("bot.make", s.make({ job }))).toBe(
        "A new bot needs a job: say what it is for.",
      );
    expect(s.refused("bot.make", s.make({ name: "Map\nle" }))).toBe(
      "A bot's name is one line of text.",
    );
    expect(s.cards()).toEqual([]);
  });

  it("#5686: a name another bot has is only filled in, and Create is refused with it as ever", async () => {
    const s = await setUp();
    const card = s.suggested({ name: "BO" });
    expect(card.line.name).toBe("BO");
    expect(s.refused("bot.create", s.create(card, { name: "BO" }))).toBe(
      "Another bot is already called Bo.",
    );
    s.ok("bot.create", s.create(card));
    expect(s.cards()[0]!.line.receipt).toMatchObject({ botId: "maple", name: "Maple" });
  });

  it("#5686: it is an offer: the run ends with nothing asked, and the person just writes on", async () => {
    const s = await setUp();
    s.suggested();
    expect(s.record.snapshot(s.main).requests).toEqual([]);
    s.asked();
    expect(s.record.snapshot(s.main).turns.map(({ status }) => status)).toEqual([
      "finished",
      "running",
    ]);
    expect(s.cards()[0]!.line.receipt).toBeNull();
  });

  it("#5686: a bot with as many unused bots as it may have made suggests none", async () => {
    const s = await setUp();
    for (let n = 1; n <= MAX_UNUSED_MADE; n++) {
      s.asked();
      s.ok("bot.make", s.make({ name: `Maple ${n}` }));
      await s.worker.drain();
    }
    s.reads();
    s.asked();
    expect(s.refused("bot.make", s.make())).toMatch(/^You have made 3 bots/);
  });

  it("#5686: one turn suggests one bot, and the next turn may suggest another", async () => {
    const s = await setUp();
    s.suggested();
    expect(s.refused("bot.make", s.make({ name: "Fern" }))).toBe(ONE_SUGGESTED);
    s.asked();
    s.ok("bot.make", s.make({ name: "Fern" }));
    expect(s.cards().map(({ line }) => line.name)).toEqual(["Maple", "Fern"]);
  });

  it("#5686: a message that waited while a bot was suggested gets a suggestion in its own turn", async () => {
    const s = await setUp();
    s.reads();
    s.asked();
    const first = s.record.snapshot(s.main).turns.at(-1)!.id;
    s.ok("message.send", { taskId: s.main, text: "And one for the garden", queue: true });
    s.ok("bot.make", s.make());
    s.ok("turn.end", { turnId: first, status: "finished" });
    const next = s.record.snapshot(s.main).turns.at(-1)!;
    expect(next.status).toBe("queued");
    s.ok("turn.begin", { turnId: next.id, canSteer: false, subscriptionId: "codex" });
    s.ok("bot.make", s.make({ name: "Fern" }));
    expect(s.cards().map(({ line }) => line.name)).toEqual(["Maple", "Fern"]);
  });

  it("#5686: a run tried again suggests no second bot", async () => {
    const s = await setUp();
    s.suggested();
    const turnId = s.record.snapshot(s.main).turns.at(-1)!.id;
    s.ok("turn.end", {
      ...{ turnId, status: "failed", failureKind: "usage-limit", failureMessage: "Try later." },
      resetsAt: 50_000,
    });
    s.ok("turn.retry.schedule", { turnId });
    const again = s.ok("turn.retry", { turnId }).events.find(({ kind }) => kind === "turn.queued")!;
    const retry = String(again.payload.turnId);
    s.ok("turn.begin", { turnId: retry, canSteer: false, subscriptionId: "codex" });
    expect(s.refused("bot.make", s.make())).toBe(ONE_SUGGESTED);
    expect(s.cards()).toHaveLength(1);
  });

  it("#9502: a bot that suggests again in one run, or as it is tried again, is told whether the person made the first", async () => {
    const s = await setUp();
    const card = s.suggested();
    const again = () =>
      makeBot.run({ name: "Fern", job: JOB }, {
        ...{ botId: "ada", taskId: s.main, record: s.record },
        commit: (kind: string, payload: Given) => s.tried(kind, payload),
      } as unknown as ToolContext);
    const one = "You have already suggested a bot in this turn; one turn suggests at most one.";
    const waits = { text: `${one} Its card is in this chat.`, existed: true };
    const made = { text: `${one} The person has already made it, as Willow.`, existed: true };
    expect(await again()).toEqual(waits);
    // One whose folder couldn't be made leaves the card to be used again.
    s.disk.full = true;
    s.ok("bot.create", s.create(card));
    await s.worker.drain();
    expect(await again()).toEqual(waits);
    s.disk.full = false;
    s.ok("bot.create", s.create(card, { name: "Willow" }));
    await s.worker.drain();
    expect(await again()).toEqual(made);
    const turnId = s.record.snapshot(s.main).turns.at(-1)!.id;
    s.ok("turn.end", {
      ...{ turnId, status: "failed", failureKind: "usage-limit", failureMessage: "Try later." },
      resetsAt: 50_000,
    });
    s.ok("turn.retry.schedule", { turnId });
    const retry = s.ok("turn.retry", { turnId }).events.find(({ kind }) => kind === "turn.queued")!;
    s.ok("turn.begin", {
      ...{ turnId: String(retry.payload.turnId), canSteer: false, subscriptionId: "codex" },
    });
    expect(await again()).toEqual(made);
    expect(s.cards()).toHaveLength(1);
  });

  it("#5686: a job New bot can't hold whole is refused, with how long it may be", async () => {
    const s = await setUp();
    s.reads();
    s.asked();
    expect(s.refused("bot.make", s.make({ job: "a".repeat(401) }))).toBe(
      "The person reads the job before they make the bot: say it in at most 400 characters.",
    );
    s.ok("bot.make", s.make({ job: "😀".repeat(400) }));
    expect(s.cards()[0]!.line.job).toBe("😀".repeat(400));
  });

  it("#5686: the job has no character a person couldn't see on its card", async () => {
    const s = await setUp();
    const { line } = s.suggested({ job: "Plans\u202e the\u{e0041} week\u200b." });
    expect(line.job).toBe("Plans the week .");
  });
});

describe("the bot a person makes from a suggestion", () => {
  it("#5686: its receipt is on the card in the same write, and a second Create is refused with nothing made", async () => {
    const s = await setUp();
    const card = s.suggested();
    const { events, receipt } = s.ok("bot.create", s.create(card, { name: "Willow" }));
    expect(events.map(({ kind }) => kind)).toEqual([
      "bot.reserved",
      "task.created",
      "bot.proposal.receipt",
    ]);
    const createdAt = s.record.view((state) => state.bot("willow"))!.createdAt;
    const made = { botId: receipt.made[0], name: "Willow", createdAt };
    expect(s.cards()[0]!.line).toEqual({ ...card.line, receipt: made });
    expect(s.refused("bot.create", s.create(card, { name: "Fern" }))).toBe(BOT_PROPOSAL_ANSWERED);
    await s.worker.drain();
    expect(s.names()).toEqual(["Bot", "Ada", "Bo", "Willow"]);
    expect(s.cards()[0]!.line.receipt).toEqual(made);
  });

  it("#5686: a Create that is refused leaves the card as it was, to be used again", async () => {
    const s = await setUp();
    const card = s.suggested();
    expect(s.refused("bot.create", s.create(card, { name: "Bo" }))).toBe(
      "Another bot is already called Bo.",
    );
    expect(s.cards()[0]!.line.receipt).toBeNull();
    s.ok("bot.create", s.create(card));
  });

  it("#5686: a bot whose folder couldn't be made leaves the card to be used again", async () => {
    const s = await setUp();
    const card = s.suggested();
    s.disk.full = true;
    s.ok("bot.create", s.create(card));
    expect(s.cards()[0]!.line.receipt).toMatchObject({ botId: "maple", name: "Maple" });
    await s.worker.drain();
    expect(s.record.view((state) => state.bot("maple"))?.status).toBe("failed");
    expect(s.cards()[0]!.line.receipt).toMatchObject({ botId: "maple", failed: true });
    s.disk.full = false;
    s.ok("bot.create", s.create(card, { name: "Willow" }));
    await s.worker.drain();
    expect(s.cards()[0]!.line.receipt).toMatchObject({ botId: "willow", name: "Willow" });
    expect(s.cards()[0]!.line.receipt).not.toHaveProperty("failed");
    expect(s.refused("bot.create", s.create(card, { name: "Fern" }))).toBe(BOT_PROPOSAL_ANSWERED);
  });

  it("#7095: a suggested bot whose folder couldn't be made is made from its card under the same name once there is room", async () => {
    const s = await setUp();
    const card = s.suggested();
    s.disk.full = true;
    s.ok("bot.create", s.create(card));
    await s.worker.drain();
    s.disk.full = false;
    s.ok("bot.create", s.create(card));
    await s.worker.drain();
    expect(s.names()).toEqual(["Bot", "Ada", "Bo", "Maple"]);
    expect(s.record.view((state) => state.bot("maple"))?.status).toBe("ready");
    expect(s.cards()[0]!.line.receipt).toMatchObject({ botId: "maple", name: "Maple" });
    expect(s.cards()[0]!.line.receipt).not.toHaveProperty("failed");
  });

  it("#5686: a later bot with the id of one deleted for good changes nothing on that one's card", async () => {
    const s = await setUp();
    const first = s.suggested();
    s.ok("bot.create", s.create(first));
    await s.worker.drain();
    const used = s.cards()[0]!.line.receipt;
    s.ok("bot.remove", { botId: "maple" });
    await s.worker.drain();
    s.ok("bot.purge", { botId: "maple" });
    await s.worker.drain();
    s.asked();
    s.ok("bot.make", s.make());
    s.disk.full = true;
    s.ok("bot.create", s.create(s.cards()[1]!));
    await s.worker.drain();
    expect(s.cards().map(({ line }) => line.receipt)).toMatchObject([
      used,
      { botId: "maple", failed: true },
    ]);
    expect(s.cards()[0]!.line.receipt).not.toHaveProperty("failed");
  });

  it("#5686: so does one whose making was lost with the engine", async () => {
    const before = await setUp();
    const card = before.suggested();
    await before.worker.stop();
    before.ok("bot.create", before.create(card));
    await before.close();
    const db = new DatabaseSync(before.path);
    db.exec("UPDATE effects SET status = 'failed', payload_json = '{}' WHERE status = 'pending'");
    db.close();
    const s = await setUp(before);
    expect(s.cards()[0]!.line.receipt).toMatchObject({ botId: "maple", name: "Maple" });
    checkBots({ record: s.record, botsRoot: s.root });
    expect(s.record.view((state) => state.bot("maple"))).toMatchObject({
      ...{ status: "failed", failure: "interrupted" },
    });
    expect(s.cards()[0]!.line.receipt).toMatchObject({ botId: "maple", failed: true });
  });

  it("#5686: a bot that failed and is found whole at the next start has its card again", async () => {
    const s = await setUp();
    const card = s.suggested();
    s.disk.full = true;
    s.disk.whole = true;
    s.ok("bot.create", s.create(card));
    await s.worker.drain();
    expect(s.cards()[0]!.line.receipt).toMatchObject({ failed: true });
    await checkBots({ record: s.record, botsRoot: s.root });
    expect(s.record.view((state) => state.bot("maple"))?.status).toBe("ready");
    expect(s.cards()[0]!.line.receipt).not.toHaveProperty("failed");
    expect(s.refused("bot.create", s.create(card, { name: "Fern" }))).toBe(BOT_PROPOSAL_ANSWERED);
  });

  it("#5686: the same Create sent twice makes one bot", async () => {
    const s = await setUp();
    const card = s.suggested();
    const id = randomUUID();
    const first = s.ok("bot.create", s.create(card), id);
    expect(s.ok("bot.create", s.create(card), id).receipt).toEqual(first.receipt);
    await s.worker.drain();
    expect(s.names()).toEqual(["Bot", "Ada", "Bo", "Maple"]);
  });

  it("#5686: only the chat's newest suggestion makes one, and only one that is there", async () => {
    const s = await setUp();
    const first = s.suggested();
    s.asked();
    s.ok("bot.make", s.make({ name: "Fern" }));
    const [, second] = s.cards();
    expect(s.refused("bot.create", s.create(first))).toBe(BOT_PROPOSAL_EARLIER);
    for (const proposal of [
      null,
      { messageId: "none", proposalId: second!.line.proposalId },
      { messageId: second!.id, proposalId: first.line.proposalId },
      { messageId: s.messages()[0]!.id, proposalId: first.line.proposalId },
    ])
      expect(s.refused("bot.create", { ...MAPLE, agent: "codex", proposal })).toBe(
        BOT_PROPOSAL_GONE,
      );
    s.ok("bot.create", s.create(second!));
    expect(s.names()).not.toContain("Fern");
  });

  it("#5686: a restart keeps the card, what it was used for, and that it was", async () => {
    const before = await setUp();
    const card = before.suggested();
    await before.close();
    const s = await setUp(before);
    expect(s.cards()).toEqual([card]);
    s.ok("bot.create", s.create(card));
    await s.worker.drain();
    await s.close();
    const after = await setUp(before);
    expect(after.cards()[0]!.line.receipt).toMatchObject({ botId: "maple", name: "Maple" });
    expect(after.refused("bot.create", after.create(card, { name: "Fern" }))).toBe(
      BOT_PROPOSAL_ANSWERED,
    );
  });

  it("#5686: it is a person's own bot: the job is what they sent, with no mark of the chat it was suggested in", async () => {
    const s = await setUp();
    const card = s.suggested();
    s.ok("bot.create", s.create(card, { job: "Plans my week, Mondays first." }));
    await s.worker.drain();
    expect(readFileSync(join(s.root, "maple", "SOUL.md"), "utf8").trim()).toBe(
      "Plans my week, Mondays first.",
    );
    s.record.view((state) => {
      expect(state.googleReads("ada")).toEqual(["calendar"]);
      expect(state.googleReads("maple")).toEqual([]);
      expect(state.googleReadIn(state.mainTask("maple")!.id)).toEqual([]);
      expect(state.madeDepth("maple")).toBe(0);
    });
  });
});
