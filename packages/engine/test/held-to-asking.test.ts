// A bot that asks before changes, on an engine with an agent that decides by itself when it asks:
// it changes to that agent only with the person's yes to it, wherever the change comes from, and
// asking is never turned on there. Its setting stays in the record and counts again on an agent
// that is held to it.
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { BOT_DECIDERS, heldToAsking } from "../src/bots/record.ts";
import { moveSaid } from "../src/move.ts";
import type { Payload } from "../src/types.ts";
import { recordPath, testRecord } from "./helpers.ts";

const asksFirst = (agent: unknown) => agent !== "kiro";
const ASKS =
  "Fern asks before changes, but Kiro decides that by itself. To use Kiro, turn off Ask before changes first. Nothing was changed.";
const DECIDES = "Kiro decides by itself when it asks. Nothing was changed.";
const there = {
  known: true,
  name: "Mac mini",
  runs: true,
  connected: true,
  reported: true,
  ready: ["claude", "codex", "kiro"],
};

/** Fern on Codex, asking before changes unless `permissions` says otherwise. */
function fern(permissions: "ask" | "full" = "ask") {
  const path = recordPath();
  const held = heldToAsking(asksFirst);
  const record = testRecord(path, {
    deciders: {
      "bot.update": held(BOT_DECIDERS["bot.update"]!),
      "bot.relocate": held(BOT_DECIDERS["bot.relocate"]!),
      "bot.runs-on.undo": held(BOT_DECIDERS["bot.runs-on.undo"]!),
      "move.said": moveSaid(asksFirst),
    },
  });
  const db = new DatabaseSync(path);
  db.exec(
    `UPDATE bots SET name = 'Fern', permissions = '${permissions}', subscription = 'codex' WHERE id = 'bot-1'`,
  );
  db.close();
  record.commit({
    id: "listed",
    kind: "subscription.models",
    at: 1,
    payload: { subscriptionId: "kiro", models: [{ id: "auto", isDefault: true }] },
  });
  let n = 0;
  const commit = (kind: string, payload: Payload, id = `test-${++n}`) => {
    const { status, error } = record.commit({
      ...{ id, kind, at: 5000 + n },
      payload: { botId: "bot-1", ...payload },
    }).receipt;
    return status === "accepted" ? "accepted" : error;
  };
  const bot = () => record.view((state) => state.bot("bot-1"))!;
  return { record, commit, bot };
}

it("#5918: declining a program that decides when to ask leaves the chat's choices alone", () => {
  const { record, commit } = fern();
  const made = record.commit({
    id: "chat",
    kind: "task.create",
    at: 3,
    payload: { botId: "bot-1" },
  });
  const taskId = made.receipt.made[0]!;
  expect(commit("task.model.set", { taskId, model: "small", effort: "high" })).toBe("accepted");
  const before = record.snapshot(taskId);
  expect(commit("bot.update", { agent: "kiro", subscription: "kiro" })).toBe(ASKS);
  expect(record.snapshot(taskId)).toEqual(before);
});

it("#2990: a bot that asks before changes changes to Kiro only with a yes to Kiro, and asks again back on Codex", () => {
  const { commit, bot } = fern();
  const kiro = { agent: "kiro", subscription: "kiro", model: null, effort: null };
  const before = bot();
  expect(commit("bot.update", kiro)).toBe(ASKS);
  // A yes to another agent, or one that names none, is none to this one.
  for (const withoutAsking of ["copilot", true, null])
    expect(commit("bot.update", { ...kiro, withoutAsking })).toBe(ASKS);
  expect(bot()).toEqual(before);
  expect(commit("bot.update", { ...kiro, withoutAsking: "kiro" })).toBe("accepted");
  expect(bot()).toMatchObject({ agent: "kiro", permissions: "ask" });
  expect(commit("bot.update", { agent: "codex", subscription: "codex" })).toBe("accepted");
  expect(bot()).toMatchObject({ agent: "codex", permissions: "ask" });
  // The yes was to that one change.
  expect(commit("bot.update", kiro)).toBe(ASKS);
});

it("#2990: a bot that works without asking changes to Kiro, and one that asks to Claude Code, with no yes", () => {
  const free = fern("full");
  expect(free.commit("bot.update", { agent: "kiro", subscription: "kiro" })).toBe("accepted");
  const asks = fern();
  expect(asks.commit("bot.update", { agent: "claude", subscription: "claude" })).toBe("accepted");
  // Turned off in the same change, there is nothing to say yes to.
  const both = fern();
  expect(
    both.commit("bot.update", { agent: "kiro", subscription: "kiro", permissions: "full" }),
  ).toBe("accepted");
  expect(both.bot()).toMatchObject({ agent: "kiro", permissions: "full" });
});

it("#2990: Ask before changes isn't turned on for a bot on Kiro, and the setting sent as it is refuses nothing else", () => {
  const { commit, bot } = fern("full");
  expect(commit("bot.update", { agent: "kiro", subscription: "kiro" })).toBe("accepted");
  expect(commit("bot.update", { permissions: "ask" })).toBe(DECIDES);
  expect(commit("bot.update", { permissions: "ask", withoutAsking: "kiro" })).toBe(DECIDES);
  expect(bot().permissions).toBe("full");
  expect(commit("bot.update", { permissions: "full", label: "Garden" })).toBe("accepted");
  // On since before it came to Kiro: another change that sends it along goes through.
  const asks = fern();
  asks.commit("bot.update", { agent: "kiro", subscription: "kiro", withoutAsking: "kiro" });
  expect(asks.commit("bot.update", { permissions: "ask", label: "Garden" })).toBe("accepted");
  expect(asks.commit("bot.update", { agent: "kiro", model: "auto" })).toBe("accepted");
  expect(asks.bot()).toMatchObject({ label: "Garden", model: "auto", permissions: "ask" });
  // Off, it stays off there.
  expect(asks.commit("bot.update", { permissions: "full" })).toBe("accepted");
  expect(asks.commit("bot.update", { permissions: "ask" })).toBe(DECIDES);
});

it("#2990: a bot that asks before changes moves to another computer on Kiro only with a yes to Kiro", () => {
  const { commit, bot } = fern();
  const move = { worksOn: "machine-1", subscription: "kiro", there };
  expect(commit("bot.relocate", move)).toBe(ASKS);
  expect(bot()).toMatchObject({ agent: "codex", worksOn: null });
  expect(commit("bot.relocate", { ...move, withoutAsking: "kiro" })).toBe("accepted");
  expect(bot()).toMatchObject({ agent: "kiro", worksOn: "machine-1", permissions: "ask" });
  // Back here on the agent it has: nothing changes about its asking.
  expect(commit("bot.relocate", { ...move, worksOn: null })).toBe("accepted");
  const other = fern();
  expect(other.commit("bot.relocate", { ...move, subscription: "claude" })).toBe("accepted");
});

it("#2990: Undo of a bot's own move puts a bot that asks before changes back on Kiro only with a yes to Kiro", () => {
  const { record, commit, bot } = fern("full");
  const taskId = record.commit({
    ...{ id: "chat", kind: "task.create", at: 5000 },
    payload: { botId: "bot-1", title: "Plan" },
  }).receipt.made[0]!;
  commit("bot.update", { agent: "kiro", subscription: "kiro" });
  const own = { agent: "codex", subscription: "codex", by: "bot", taskId };
  expect(commit("bot.update", own, "effect:move")).toBe("accepted");
  expect(commit("bot.update", { permissions: "ask" })).toBe("accepted");
  const undo = { changeId: "effect:move" };
  expect(commit("bot.runs-on.undo", undo)).toBe(ASKS);
  expect(bot().agent).toBe("codex");
  expect(commit("bot.runs-on.undo", { ...undo, withoutAsking: "kiro" })).toBe("accepted");
  expect(bot()).toMatchObject({ agent: "kiro", permissions: "ask" });
});

it("#2990: a bot on Kiro that moved here says in its main chat that Kiro decides when it asks", () => {
  for (const permissions of ["ask", "full"] as const) {
    const { record, commit } = fern(permissions);
    commit("task.main.check", {});
    const main = record.view((state) => state.mainTask("bot-1"))!.id;
    const said = () =>
      record
        .snapshot(main)
        .messages.filter(({ role }) => role === "system")
        .map(({ text, line }) => ({ text, line }));
    commit("bot.update", { agent: "kiro", subscription: "kiro", withoutAsking: "kiro" });
    commit("move.said", { from: "MacBook" });
    expect(said()).toEqual([
      {
        text: "Fern moved here from another computer, and keeps working there. Kiro decides by itself when it asks.",
        line: {
          ...{ kind: "bot-moved", botId: "bot-1", from: "MacBook" },
          ...{ permissions, decides: "Kiro", routines: 0 },
        },
      },
    ]);
  }
});
