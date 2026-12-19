// Repeat this brief on the engine: a bot asked for a brief in its chat writes one with no routine
// behind it, and under it the person turns it into a brief routine that names this chat. The page
// is a viewer of a web host on an engine of this file's own (own-engine.ts). The web host's
// scripted agent writes the brief when asked for one.

import { expect, test } from "@playwright/test";
import { ASKED_BRIEF_TITLE } from "../apps/desktop/src/engine/scripted-agents.ts";
import type {
  BotRoutines,
  BridgeClientMessage,
  BridgeServerMessage,
  RoutineWrite,
} from "../packages/core/src/index.ts";
import { openTask } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { schedule, seedBot, seedCommand, seedTask } from "./seed.ts";

const url = ownEngine();

test.use({ timezoneId: "America/New_York", locale: "en-US" });

test("a brief asked for in a chat is repeated there: one brief routine that names the chat", async ({
  page,
}) => {
  const botId = await seedBot(url(), "Lapwing");
  const chat = await seedTask(url(), botId, "Morning catch-up");
  await openTask(page, url(), "Lapwing", "Morning catch-up");
  const field = page.getByTestId("composer-input");
  await field.fill("Write me a brief");
  await field.press("Enter");
  const transcript = page.getByTestId("transcript");
  await expect(transcript.getByRole("article", { name: ASKED_BRIEF_TITLE })).toBeVisible();
  const repeat = transcript.getByTestId("repeat");
  await repeat.getByRole("button", { name: "Repeat this brief" }).click();
  const card = repeat.getByTestId("repeat-card");
  await expect(card.getByText("This chat", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Turn on" }).click();
  await expect(repeat.getByTestId("repeat-on")).toContainText("Lapwing sends this brief weekdays");
  await expect(card).toHaveCount(0);
  // As the engine keeps it: one brief routine, its runs in this chat, the phone told.
  const kept = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
  expect(kept.routines).toHaveLength(1);
  expect(kept.routines[0]).toMatchObject({
    name: "Lapwing's brief",
    text: "Write my brief.",
    purpose: "brief",
    sharedSessionKey: chat,
    deliver: { chat: true, phone: true },
    enabled: true,
  });
  // Nothing more is offered under it: the chat has its brief routine.
  await expect(repeat.getByTestId("repeat-on").getByRole("button")).toHaveCount(0);
  await expect(repeat.getByRole("button", { name: "Repeat this brief" })).toHaveCount(0);
});

test("#3606: Undo of Turn on leaves a later edit in place on the engine", async () => {
  const botId = await seedBot(url(), "Warbler");
  const made = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "createBriefRoutine",
    stamp,
    commandId: "repeat-warble",
    input: {
      botId,
      name: "Morning",
      text: "Write my brief.",
      target: "other",
      schedule: schedule({ kind: "cron", expr: "30 7 * * 1-5", tz: "America/New_York" }),
      reads: [{ kind: "tasks" }],
      deliver: { chat: true, phone: true },
    },
  }));
  if (made.status !== "saved") throw new Error("Expected a saved routine");
  const { id } = made.routine;
  expect(made.change).toBe(id);
  const edit = await seedCommand<RoutineWrite>(url(), (stamp) => ({
    type: "updateBriefRoutine",
    id,
    stamp,
    edit: { name: "Weekdays" },
  }));
  if (edit.status !== "saved") throw new Error("Expected the later edit to be saved");
  expect(edit.change).toBeTruthy();
  expect(edit.change).not.toBe(made.change);
  expect(
    await seedCommand(url(), (stamp) => ({
      type: "readRoutineCreate",
      stamp,
      commandId: "repeat-warble",
    })),
  ).toBe(id);
  const undo = await seedCommand(url(), (stamp, state) => ({
    type: "removeRoutine",
    stamp,
    id,
    listedOn: state.connection.hello,
    ifChange: made.change,
  }));
  expect(undo).toEqual({ status: "refused", error: "the routine has changed since." });
  const kept = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
  expect(kept.routines).toMatchObject([{ id, name: "Weekdays", change: edit.change }]);
});

// The first create reaches the engine after the card's receipt read, just before the
// retry arrives. Both answers come from the host, but the card sees only the second.
for (const edit of [false, true])
  test(`#3606: retrying Turn on ${edit ? "returns the first routine before a guarded edit" : "gets the same create receipt and writes nothing more"}`, async ({
    page,
  }) => {
    const name = edit ? "Robin" : "Heron";
    const botId = await seedBot(url(), name);
    await seedTask(url(), botId, "Daily notes");
    const ids: (string | undefined)[] = [];
    const answers: RoutineWrite[] = [];
    const guards: (string | undefined)[] = [];
    await page.clock.setFixedTime(new Date());
    await page.routeWebSocket(/\/bridge(\?|$)/, (ws) => {
      const server = ws.connectToServer();
      let first: BridgeClientMessage | undefined;
      let retry: BridgeClientMessage | undefined;
      ws.onMessage((message) => {
        const request = JSON.parse(String(message)) as BridgeClientMessage;
        const { command } = request;
        if (command.type === "updateBriefRoutine") guards.push(command.ifChange);
        if (command.type !== "createBriefRoutine") return server.send(message);
        ids.push(command.commandId);
        if (!first) {
          first = request;
          return ws.send(
            JSON.stringify({
              type: "result",
              id: request.id,
              ok: true,
              value: { status: "unknown", error: "The engine didn't answer." },
            }),
          );
        }
        retry = request;
        server.send(JSON.stringify(first));
      });
      server.onMessage((message) => {
        const answer = JSON.parse(String(message)) as BridgeServerMessage;
        if (
          answer.type === "result" &&
          answer.ok &&
          retry &&
          (answer.id === first?.id || answer.id === retry.id)
        ) {
          answers.push(answer.value as RoutineWrite);
          if (answer.id === first?.id) return server.send(JSON.stringify(retry));
        }
        ws.send(message);
      });
    });
    await openTask(page, url(), name, "Daily notes");
    const field = page.getByTestId("composer-input");
    await field.fill("Write me a brief");
    await field.press("Enter");
    const repeat = page.getByTestId("repeat");
    await repeat.getByRole("button", { name: "Repeat this brief" }).click();
    const button = repeat.getByRole("button", { name: "Turn on" });
    await button.click();
    await expect(repeat.getByTestId("repeat-first")).toContainText("Not confirmed.");
    expect(ids).toEqual([expect.any(String)]);
    if (edit) await repeat.getByRole("button", { name: "Phone notification" }).click();
    await button.click();
    await expect.poll(() => answers.length).toBe(2);
    expect(ids).toEqual([ids[0], ids[0]]);
    const [first, again] = answers;
    if (first?.status !== "saved") throw new Error("Expected the first create to be saved");
    expect(again).toEqual(first);
    const { id } = first.routine;
    expect(
      await seedCommand(url(), (stamp) => ({
        type: "readRoutineCreate",
        stamp,
        commandId: ids[0],
      })),
    ).toBe(id);
    await expect(repeat.getByTestId("repeat-on")).toBeVisible();
    await expect(repeat.getByRole("button", { name: "Undo" })).toBeVisible();
    expect(guards).toEqual(edit ? [id] : []);
    const kept = await seedCommand<BotRoutines>(url(), () => ({ type: "readBotRoutines", botId }));
    expect(kept.routines).toMatchObject([{ id, deliver: { phone: !edit } }]);
    if (!edit) expect(kept.routines).toEqual([first.routine]);
  });
