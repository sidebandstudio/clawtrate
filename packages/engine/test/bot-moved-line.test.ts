// What a bot's main chat says once it has moved here from another computer (#2531): one line, from
// what its home recorded of it. Every name is made up.
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { recordPath, testRecord } from "./helpers.ts";
import { moveTo, otherComputer } from "./moved.ts";

type From = Awaited<ReturnType<typeof otherComputer>>;

/** The lines the main chat of the bot has at its new home, once `set` was done to it here. */
async function moved(set: (from: From) => void, computer?: string | null) {
  const from = await otherComputer();
  set(from);
  const home = { record: testRecord(recordPath()), botsRoot: tempDir("moved-home-") };
  const { botId } = await moveTo(home, from, computer);
  const main = home.record.shell().tasks.find((task) => task.botId === botId && task.isMain)!;
  const lines = home.record
    .snapshot(main.id)
    .messages.filter(({ role }) => role === "system")
    .map(({ text, line }) => ({ text, line }));
  return { botId, lines };
}

const routine = ({ commit, botId }: From, name: string) =>
  commit("checkin.create", {
    botId,
    name,
    text: "Plan the day.",
    schedule: { kind: "cron", expression: "30 7 * * *", timeZone: "UTC" },
  }).receipt.made[0]!;

it("#2531: a bot that asks, has rules and has two routines on says so once in its main chat as it arrives", async () => {
  const { botId, lines } = await moved((from) => {
    const update = { botId: from.botId, permissions: "ask", rules: { deny: ["mcp__mail"] } };
    from.commit("bot.update", update);
    routine(from, "Morning");
    routine(from, "Evening");
    from.commit("checkin.disable", { checkInId: routine(from, "Weekly") });
  });
  expect(lines).toEqual([
    {
      text: "Fern moved here from MacBook, and keeps working there. It asks before changes, has rules of its own, and 2 of its routines are on.",
      line: {
        kind: "bot-moved",
        botId,
        from: "MacBook",
        permissions: "ask",
        rules: true,
        routines: 2,
      },
    },
  ]);
});

it("#2531: a list of what to ask about first counts as rules of its own, and no routine is named when none is on", async () => {
  const { lines } = await moved(({ commit, botId }) =>
    commit("bot.update", {
      botId,
      permissions: "full",
      askFirst: ["mcp__clawtrate__message_bot"],
    }),
  );
  expect(lines.map(({ text }) => text)).toEqual([
    "Fern moved here from MacBook, and keeps working there. It works without asking and has rules of its own.",
  ]);
});

it("#2531: a bot from a computer with no known name says only that it moved here, and how it works", async () => {
  const { botId, lines } = await moved(
    ({ commit, botId }) => commit("bot.update", { botId, permissions: "ask" }),
    null,
  );
  expect(lines).toEqual([
    {
      text: "Fern moved here. It asks before changes.",
      line: { kind: "bot-moved", botId, permissions: "ask", routines: 0 },
    },
  ]);
});
