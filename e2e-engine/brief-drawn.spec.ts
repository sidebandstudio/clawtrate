// A brief a brief routine's run published, drawn as the brief in its bot's chat on the engine: the
// run's reply finds its item and draws the brief, not its stored words. The page is a viewer of a
// web host on an engine of this file's own (own-engine.ts), so what the brief read is only this
// file's. The web host's scripted agent publishes the brief when the routine asks for this
// morning's brief; asked to write it from its sources, it cites the first reply its run is handed,
// which opens in place, and the row's words are quoted as the engine checks a quote (#3523). Asked
// to write it from the questions waiting, it cites the first, which is answered from the brief's
// card (#3534).

import { expect, test, type Page } from "@playwright/test";
import {
  BRIEF_QUESTION_ROW,
  BRIEF_ROW,
  BRIEF_TITLE,
} from "../apps/desktop/src/engine/scripted-agents.ts";
import type { Routine } from "../packages/core/src/index.ts";
import { openTask, withCommands } from "./handed.ts";
import { ownEngine } from "./own-engine.ts";
import { schedule, seedBot, seedCommand, seedTask } from "./seed.ts";
import { openViewer, sendFrom, stampOf } from "./viewer.ts";

const url = ownEngine();
const NY = "America/New_York";

test.use({ timezoneId: NY, locale: "en-US" });

/** `name`'s brief routine reading `reads`, asking for this morning's brief in `text`, run now. */
async function briefRun(
  name: string,
  text: string,
  reads: { kind: "questions" | "overnight" }[] = [{ kind: "questions" }],
): Promise<string> {
  const botId = await seedBot(url(), name);
  const made = await seedCommand<{ status: string; routine?: Routine }>(url(), (stamp) => ({
    type: "createBriefRoutine",
    stamp,
    input: {
      botId,
      name: `${name} brief`,
      text,
      schedule: schedule({ kind: "cron", expr: "30 7 * * 1-5", tz: NY }),
      target: "other",
      reads,
      deliver: { chat: true, phone: false },
    },
  }));
  expect(made.status).toBe("saved");
  const id = made.routine!.id;
  const ran = await seedCommand<{ status: string }>(url(), (stamp, state) => ({
    type: "runRoutineNow",
    id,
    listedOn: state.connection.hello,
    stamp,
  }));
  expect(ran.status).toBe("started");
  return id;
}

const lastTurn = (id: string) =>
  expect.poll(async () => {
    const routine = await seedCommand<Routine | null>(url(), () => ({ type: "readRoutine", id }));
    return routine?.lastTurn ?? null;
  });

/** The brief as drawn: its head, what it read, and nothing needing the person. */
async function drawn(brief: ReturnType<Page["getByRole"]>, bot: string) {
  await expect(brief).toBeVisible();
  await expect(brief.locator("header")).toContainText(`${bot} · `);
  await expect(brief.getByTestId("brief-read")).toHaveText("Read nothing.");
  await expect(brief.getByRole("region", { name: "Needs you" })).toContainText(
    "Nothing needs you.",
  );
}

test("#3510: a finished run's brief is drawn from history as the brief, not its stored words", async ({
  page,
}) => {
  const id = await briefRun("Nightjar", "Write this morning's brief.");
  // Its run goes to its bot's chat, the routine's one task, made by that run.
  await lastTurn(id).toBe("done");
  await openTask(page, url(), "Nightjar", "Nightjar brief");
  const transcript = page.getByTestId("transcript");
  await drawn(transcript.getByRole("article", { name: BRIEF_TITLE }), "Nightjar");
  await expect(transcript.getByTestId("message").getByTestId("brief")).toHaveCount(1);
  // Its stored words are not drawn beside it: one heading of its title, the brief's own.
  await expect(transcript.getByRole("heading", { name: BRIEF_TITLE })).toHaveCount(1);
  await expect(transcript.getByText("Read nothing.")).toHaveCount(1);
  // The run's rows show only with Show commands on (#3888): the brief stands without them.
  await expect(transcript.getByTestId("tool-call")).toHaveCount(0);
  await openTask(page, withCommands(url()), "Nightjar", "Nightjar brief");
  await drawn(transcript.getByRole("article", { name: BRIEF_TITLE }), "Nightjar");
  // #3571: the run called only publish_brief, so it shows only that row's words.
  const call = transcript.getByTestId("tool-call");
  await expect(call).toHaveCount(1);
  await expect(call.locator(":scope > summary")).toHaveAttribute(
    "aria-label",
    "Wrote your brief · Clawtrate",
  );
  await expect(transcript.locator(".run-single")).toHaveText("Wrote your brief");
  await expect(transcript.getByText(/Gather|Used a tool/)).toHaveCount(0);
});

test("#3510: a running run's brief is drawn as the brief where its reply shows while the run goes on", async ({
  page,
}) => {
  const id = await briefRun("Bluethroat", "Write this morning's brief and wait.");
  await lastTurn(id).toBe("running");
  await openTask(page, url(), "Bluethroat", "Bluethroat brief");
  const transcript = page.getByTestId("transcript");
  // The run's reply finds its item and draws the brief.
  await drawn(
    transcript.getByTestId("live-turn").getByRole("article", { name: BRIEF_TITLE }),
    "Bluethroat",
  );
  await expect(transcript.getByRole("heading", { name: BRIEF_TITLE })).toHaveCount(1);
  await page.getByRole("button", { name: "Stop" }).click();
  await lastTurn(id).toBe("stopped");
});

test("#3523: a brief a run published opens its source in place, and a row's words are quoted as the engine checks", async ({
  page,
}) => {
  // Overnight work the brief may cite: Ortolan's reply in its task.
  const wryneck = await seedBot(url(), "Ortolan");
  await seedTask(url(), wryneck, "Water the beds");
  await openTask(page, url(), "Ortolan", "Water the beds");
  await page.getByTestId("composer-input").fill("Hello");
  await page.getByTestId("composer-input").press("Enter");
  await expect(
    page.getByTestId("transcript").getByText("Hello from the scripted bot."),
  ).toBeVisible();
  const id = await briefRun("Hoopoe", "Write this morning's brief from its sources.", [
    { kind: "overnight" },
  ]);
  await lastTurn(id).toBe("done");
  await openTask(page, url(), "Hoopoe", "Hoopoe brief");
  const transcript = page.getByTestId("transcript");
  const brief = transcript.getByRole("article", { name: BRIEF_TITLE });
  const row = brief.getByRole("region", { name: "Overnight" }).getByTestId("brief-row");
  await expect(row).toHaveText(BRIEF_ROW);
  // Its source, Ortolan's reply, opens in place from Ortolan's task held to look at.
  await row.click();
  await brief.getByRole("button", { name: /^Ortolan/ }).click();
  await expect(brief.getByTestId("brief-quote")).toContainText("Hello from the scripted bot.");
  // The row's words, quoted: the engine takes the quote at its place in the stored words.
  await row.locator(".rbrief-row-text").evaluate((element) => {
    const node = element.firstChild as Text;
    const at = node.data.indexOf("the shed door");
    getSelection()!.setBaseAndExtent(node, at, node, at + "the shed door".length);
  });
  await page.getByRole("button", { name: "Quote", exact: true }).click();
  await page.locator(".quote-action").getByRole("button", { name: "Send" }).click();
  const sent = transcript.locator(".quoted-passage");
  await expect(sent).toHaveCount(1);
  await expect(sent).toContainText("the shed door");
  await expect(page.getByText("That passage doesn't match the reply.")).toHaveCount(0);
  // Found again in the drawn brief, by its place in the stored words.
  await sent.getByRole("button").click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        [
          ...((CSS as unknown as { highlights: Map<string, Set<Range>> }).highlights.get(
            "quoted",
          ) ?? []),
        ].map((range) => range.toString()),
      ),
    )
    .toEqual(["the shed door"]);
});

test("#6368: a brief answers once (#3534) and shows that reply after a later run without marking the task read", async ({
  page,
}) => {
  // Corncrake's question, waiting in its own task.
  const asking = await seedBot(url(), "Corncrake");
  const key = await seedTask(url(), asking, "Water a bed");
  await openTask(page, url(), "Corncrake", "Water a bed");
  await page.getByTestId("composer-input").fill("Ask me a question");
  await page.getByTestId("composer-input").press("Enter");
  const own = page.getByTestId("transcript").getByTestId("question-card");
  await expect(own).toContainText("Which bed should I water?");
  // Shorelark's brief, written from the questions waiting, cites it.
  const id = await briefRun("Shorelark", "Write this morning's brief from the questions waiting.");
  await lastTurn(id).toBe("done");
  await openTask(page, url(), "Shorelark", "Shorelark brief");
  const brief = page.getByTestId("transcript").getByRole("article", { name: BRIEF_TITLE });
  const needs = brief.getByRole("region", { name: "Needs you" });
  await expect(needs.locator(".rbrief-section-name")).toHaveText("Needs you1");
  const card = needs.getByTestId("brief-card");
  await expect(card.locator(".rbrief-card-text")).toHaveText(BRIEF_QUESTION_ROW);
  await card.getByRole("button", { name: "Answer", exact: true }).click();
  // Its own card, read from Corncrake's task held to look at, with no ×.
  const question = card.getByTestId("question-card");
  await expect(question).toContainText("Which bed should I water?");
  await expect(card.getByRole("button", { name: /^Dismiss/ })).toHaveCount(0);
  await question.getByRole("button", { name: "North bed" }).click();
  // Answered in the engine's record: the card says so, Answer goes, and so does the count.
  await expect(question).toHaveAttribute("data-state", "answered");
  await expect(question).toContainText("North bed");
  await expect(card.getByRole("button", { name: "Answer", exact: true })).toHaveCount(0);
  await expect(needs.locator(".rbrief-section-name")).toHaveText("Needs you");
  await card.getByRole("button", { name: "Show reply" }).click();
  await expect(card.getByTestId("brief-reply")).toContainText("Watered the bed you chose.");
  // In its own task the answer took: its card is gone and the bot carried on.
  await openTask(page, url(), "Corncrake", "Water a bed");
  await expect(
    page.getByTestId("transcript").getByText("Watered the bed you chose."),
  ).toBeVisible();
  await expect(page.getByTestId("transcript").getByTestId("question-card")).toHaveCount(0);
  await openTask(page, url(), "Shorelark", "Shorelark brief");
  const viewer = await openViewer(url());
  const unread = () => viewer.state().tasksByBot[asking]?.find((task) => task.key === key)?.unread;
  try {
    // With 99 newer messages, the first page has the reply and choice but not the answer message.
    await viewer.call({ type: "openSession", key });
    for (let n = 1; n <= 49; n++) await sendFrom(viewer, key, `Entry ${n}`);
    await expect
      .poll(
        () =>
          viewer.state().transcripts[key]?.items.filter((item) => item.role === "assistant").length,
        { timeout: 30_000 },
      )
      .toBe(50);
    await sendFrom(viewer, key, "Ask me a question");
    await expect
      .poll(() => viewer.state().transcripts[key]?.questions.some((q) => q.status === "pending"))
      .toBe(true);
    await viewer.call({ type: "closeSession", key });
    await viewer.call({
      type: "markTask",
      key,
      unread: true,
      opened: false,
      stamp: stampOf(viewer),
    });
    await expect.poll(unread).toBe(true);
    const commands: { type: string; key?: string; preview?: boolean }[] = [];
    page.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        const frame = JSON.parse(String(payload));
        if (frame.type === "command" && frame.command.key === key) commands.push(frame.command);
      });
    });
    await page.reload();
    const again = page
      .getByTestId("transcript")
      .getByRole("article", { name: BRIEF_TITLE })
      .getByRole("region", { name: "Needs you" });
    await expect(again.getByTestId("brief-card")).toHaveCount(1);
    await expect(again.locator(".rbrief-section-name")).toHaveText("Needs you");
    await expect(again.getByRole("button", { name: "Answer", exact: true })).toHaveCount(0);
    await expect(again.getByText("This question is no longer open.")).toBeVisible();
    expect(commands).toEqual([]);
    await expect(again.getByRole("button", { name: "Show reply" })).toHaveCount(0);
    await again.getByRole("button", { name: "Details" }).click();
    await again.getByRole("button", { name: "Check earlier messages" }).press("Enter");
    await expect(again.getByTestId("brief-reply")).toContainText("Watered the bed you chose.");
    await expect(again.getByRole("button", { name: "Hide reply" })).toBeFocused();
    await expect(again.getByTestId("brief-reply")).toContainText("North bed");
    await expect(again).not.toContainText("Hello from the scripted bot.");
    await expect(again.locator(".rbrief-section-name")).toHaveText("Needs you");
    await again.getByRole("button", { name: "Hide reply" }).click();
    await expect(again.getByTestId("brief-reply")).toHaveCount(0);
    await expect
      .poll(() => commands.map((command) => command.type))
      .toEqual(["openSession", "loadEarlier", "closeSession"]);
    expect(commands[0]?.preview).toBe(true);
    expect(unread()).toBe(true);
  } finally {
    viewer.close();
  }
  await needs.getByRole("button", { name: "Open task", exact: true }).click();
  await expect(page.locator("h1.task-line")).toContainText("Water a bed");
});
