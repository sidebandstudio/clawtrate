// A bot moved from another computer's record to a home's, both in temporary folders, with no
// engine between them.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { botEffectHandlers } from "../src/bots/work.ts";
import { MOVED_LIMITS, moveLander, moveOut, ownBots } from "../src/move.ts";
import type { EngineRecord } from "../src/record.ts";
import type { From } from "../src/turns/speaker.ts";
import type { Payload } from "../src/types.ts";
import { recordPath, testRecord } from "./helpers.ts";

const OWNERS: From = { allowed: "owner", owner: true };

const working = (record: EngineRecord, botsRoot: string) => {
  const worker = record.startWorker({
    handlers: botEffectHandlers(record, botsRoot, async () => {}),
  });
  onTestFinished(() => worker.stop());
};

/** Another computer's record, with the bot Fern. */
export async function otherComputer() {
  const path = recordPath();
  const record = testRecord(path);
  const db = new DatabaseSync(path);
  onTestFinished(() => db.close());
  const botsRoot = tempDir("moved-from-");
  working(record, botsRoot);
  let at = 1000;
  const commit = (kind: string, payload: Payload, from: From = OWNERS) => {
    const result = record.commit({ id: randomUUID(), kind, payload, at: ++at, from });
    expect(result.receipt.status, `${kind}: ${result.receipt.error}`).toBe("accepted");
    return result;
  };
  const made = commit("bot.create", { name: "Fern", job: "Helps.", agent: "codex" });
  const botId = String(made.receipt.made[0]);
  await vi.waitFor(() => expect(record.view((state) => state.bot(botId)?.status)).toBe("ready"));
  const chat = (title: string) =>
    String(commit("task.create", { botId, title }).events.find(({ taskId }) => taskId)!.taskId);
  /** A message in the chat, its row changed as `set` says, and its run over. */
  const say = (taskId: string, text = "Hello", set?: string, from?: From) => {
    commit("message.send", { taskId, text }, from);
    if (set)
      db.prepare(`UPDATE messages SET ${set} WHERE task_id = ? AND text = ?`).run(taskId, text);
    db.exec("UPDATE turns SET status = 'finished'");
  };
  return { record, botsRoot, db, commit, botId, chat, say };
}

/** The person removes the interrupted copy before moving Fern again, at the home's own time. */
export async function removeUnfinished(record: EngineRecord, at = Date.now()) {
  const botId = record.shell().bots.find((each) => each.name === "Fern")!.id;
  expect(record.view((state) => state.bot(botId)?.arriving)).toBe(true);
  const { receipt } = record.commit({
    id: randomUUID(),
    kind: "bot.remove",
    payload: { botId },
    at,
    from: OWNERS,
  });
  expect(receipt.status).toBe("accepted");
  await vi.waitFor(() => expect(record.view((state) => state.bot(botId)?.status)).toBe("removed"));
}

/**
 * Moves the bot to the home from `computer`, null for one with no name there; `change` is what is
 * sent, before it lands. Its chats there, by title.
 */
export async function moveTo(
  home: { record: EngineRecord; botsRoot: string; working?: true; now?: () => number },
  from: { record: EngineRecord; botsRoot: string; botId: string; now?: () => number },
  computer: string | null = "MacBook",
  change: (body: Payload) => void | Promise<void> = () => {},
) {
  if (!home.working) working(home.record, home.botsRoot);
  const land = moveLander({ ...home, machineName: () => computer ?? undefined });
  const yes = () => true;
  const [moved] = await moveOut(
    ownBots({ ...from, closeBot: async () => {} }),
    async (given) => {
      const body = JSON.parse(JSON.stringify(given)) as Payload;
      await change(body);
      return land("machine-1", body, ["codex"], yes, yes);
    },
    tempDir("moved-work-"),
    "join",
    [from.botId],
    undefined,
    true,
    true,
    [...MOVED_LIMITS, "routineSkip", "readUnproven"],
  );
  const { botId } = moved!;
  const chats = new Map(
    home.record
      .shell()
      .tasks.filter((task) => task.botId === botId)
      .map(({ title, id }) => [title, id]),
  );
  return { botId, chatOf: (title: string) => chats.get(title)! };
}
