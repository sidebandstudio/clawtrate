// The files one bot's message to another carries (#4325), on the engine in the real app: the card
// that asks lists each by name and size, a yes sends those, both bots' cards list and open them, and
// a file changed after the card came up isn't sent. Once the other bot replied, its reply opens from
// the folded line and only what still waits needs the person (#6763). The engine and its scripted agents are
// stop-handoffs-engine.ts's.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  ANSWER,
  firstTurn,
  openMain,
  personTask,
  send,
  startedTask,
  startStopEngine,
  type StopEngine,
} from "./stop-handoffs-engine.ts";

let e: StopEngine;

test.beforeEach(async () => {
  e = await startStopEngine();
});

test.afterEach(async () => e?.remove());

const REQUEST = "the harbour survey";
const NOTES = "Low water at 6:12, high water at 12:31.";
const PATHS = ["survey/harbour-survey.txt", "tide-table.csv", "photo-log.txt"];
const NAMES = ["harbour-survey.txt", "tide-table.csv", "photo-log.txt"];

const cards = (page: Page) => page.getByTestId("transcript").getByTestId("messaged-card");

/** Pip, who asks first and has the three files, and June; Pip asks to message June with them. */
async function ask(page: Page, request = REQUEST) {
  const pip = await e.bot("Pip", true);
  const june = await e.bot("June");
  mkdirSync(join(e.folder(pip), "survey"), { recursive: true });
  writeFileSync(join(e.folder(pip), PATHS[0]!), NOTES);
  writeFileSync(join(e.folder(pip), PATHS[1]!), "6:12,low\n".repeat(400));
  writeFileSync(join(e.folder(pip), PATHS[2]!), "One photo.\n");
  await openMain(page, e, "Pip");
  await send(
    page,
    `Steps: message June with ${PATHS.join(", ")} about ${request}; reply Asked June.`,
  );
  const card = page.getByTestId("transcript").getByTestId("approval-card");
  await expect(card).toContainText(`Message June with 3 files: ${request}`);
  return { pip, june, card };
}

test("#4325: the card that asks lists every file by name and size; once allowed, June has copies, and both bots' cards and their full exchange list the files and open them, live and after a reload", async ({
  page,
}) => {
  const { pip, june, card } = await ask(page);
  await expect(card.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveText([
    /^harbour-survey\.txt\s*39 B$/,
    /^tide-table\.csv\s*3\.5 KB$/,
    /^photo-log\.txt\s*11 B$/,
  ]);
  await card.getByRole("button", { name: "Allow" }).click();
  await startedTask(e, e.mainTask(pip), june);

  const sent = cards(page);
  for (const reloaded of [false, true]) {
    if (reloaded) await openMain(page, e, "Pip");
    await expect(sent).toHaveCount(1);
    await expect(sent.locator(":scope > summary")).toHaveAccessibleName(
      `Messaged June: ${REQUEST}. Replied.`,
    );
    if ((await sent.getAttribute("open")) === null) await sent.locator(":scope > summary").click();
    await expect(sent.locator(".bot-file-name")).toHaveText(NAMES);
  }
  await sent.getByRole("button", { name: /^harbour-survey\.txt.*Open in the Work pane/ }).click();
  await expect(page.locator(".artifact-reader")).toContainText(NOTES);

  // With a second message there is more than the card shows: the exchange has the files too.
  await send(page, "Steps: message June about the north pier; reply Asked again.");
  await page.getByTestId("approval-card").last().getByRole("button", { name: "Allow" }).click();
  const more = sent.first().getByRole("button", { name: "Open full exchange" });
  await more.click();
  const exchange = page.getByTestId("exchange");
  await expect(exchange.locator(".bot-file-name")).toHaveText(NAMES);
  const survey = exchange.getByRole("button", { name: /^harbour-survey\.txt.*Open in the/ });
  await survey.click();
  await expect(exchange.locator(".artifact-reader")).toContainText(NOTES);
  await exchange.getByRole("button", { name: "Back to the exchange" }).click();
  await expect(survey).toBeFocused();

  await exchange.getByRole("button", { name: "Open in June" }).click();
  const received = page.getByTestId("received-card");
  await expect(received.locator(".bot-file-name")).toHaveText(NAMES);
  await received.getByRole("button", { name: /^photo-log\.txt.*Open in the Work pane/ }).click();
  await expect(page.locator(".artifact-reader")).toContainText("One photo.");

  // June's own copies, and Pip's files as they were.
  const copies = join(e.folder(june), "received");
  expect(readdirSync(copies).sort()).toEqual([...NAMES].sort());
  expect(readFileSync(join(copies, NAMES[0]!), "utf8")).toBe(NOTES);
  expect(readFileSync(join(e.folder(pip), PATHS[0]!), "utf8")).toBe(NOTES);
});

test("#4325: a file changed after the card came up isn't sent with the yes, nothing goes, and the card says which file", async ({
  page,
}) => {
  const { pip, june, card } = await ask(page);
  writeFileSync(join(e.folder(pip), PATHS[1]!), "6:40,low\n".repeat(400));
  await card.getByRole("button", { name: "Allow" }).click();

  const refused = cards(page);
  for (const reloaded of [false, true]) {
    if (reloaded) await openMain(page, e, "Pip");
    await expect(refused).toHaveCount(1);
    await expect(refused.locator(":scope > summary")).toHaveAccessibleName(
      `Couldn't message June: ${REQUEST}. Not sent.`,
    );
    if ((await refused.getAttribute("open")) === null)
      await refused.locator(":scope > summary").click();
    await expect(refused).toContainText(
      "tide-table.csv changed after you were asked, so nothing was sent.",
    );
    await expect(refused.getByRole("list", { name: "Files" }).getByRole("listitem")).toHaveText(
      NAMES,
    );
  }
  const tasks = e.wire.shell()!.tasks.filter((task) => task.botId === june && !task.isMain);
  expect(tasks).toEqual([]);
  expect(readdirSync(e.folder(june))).not.toContain("received");
});

/** What June is asked, so that June answers with `words`. */
const answering = (words: string) => `Steps: reply ${words}`;

/**
 * From the folded Replied `line` of Pip's chat to the run its message started in `recipient`, June's
 * task, and back, once by the mouse and once by the keyboard, with words not yet sent in Pip's field.
 * June has a later run there, so the end of the task is not the reply. `answered` checks the reply.
 */
async function followed(
  page: Page,
  line: Locator,
  recipient: string,
  answered: (reply: Locator) => Promise<void>,
) {
  const DRAFT = "Ask June about the south pier too.";
  const run = await firstTurn(e, recipient, "finished");
  const later = await e.wire.command("message.send", { taskId: recipient, text: "the tide board" });
  expect(later.ok).toBe(true);
  await expect
    .poll(async () => (await e.wire.read(recipient)).turns.map((turn) => turn.status))
    .toEqual(["finished", "finished"]);

  const summary = line.locator(":scope > summary");
  const transcript = page.getByTestId("transcript");
  const open = transcript.getByRole("button", { name: "Open this message in June's task" });
  const field = page.getByTestId("composer-input");
  await field.fill(DRAFT);
  for (const by of ["mouse", "keyboard"] as const) {
    await expect(summary).toHaveAccessibleName(/ Replied\.$/);
    await expect(line).not.toHaveAttribute("open", "");
    await expect(open).toHaveCount(1);
    if (by === "mouse") await open.click();
    else {
      await summary.focus();
      await page.keyboard.press("Tab");
      await expect(open).toBeFocused();
      await page.keyboard.press("Enter");
    }
    // June's task, at the very run the message started: the reply is that run's, not the last one's.
    const received = transcript.getByTestId("received-card");
    await expect(received).toHaveAttribute("data-run-id", run);
    await expect(received).toHaveAttribute("open", "");
    await expect(received.locator(":scope > summary")).toBeFocused();
    await expect(received).toBeInViewport();
    const replies = transcript.locator('.msg[data-role="assistant"]');
    await expect(replies).toHaveCount(2);
    await answered(replies.first());
    await expect(replies.last()).toContainText(ANSWER);
    await expect(field).toHaveValue("");

    if (by === "mouse")
      await received.getByRole("button", { name: "Open this message in Pip's task" }).click();
    else await page.keyboard.press("ControlOrMeta+BracketLeft");
    await expect(field).toHaveValue(DRAFT);
    // The card is open, and the one way to June's task is in it, with the keyboard on it.
    await expect(line).toHaveAttribute("open", "");
    await expect(open).toHaveCount(1);
    await expect(
      line.getByRole("button", { name: "Open this message in June's task" }),
    ).toBeFocused();
    await summary.press("Space");
  }
}

test("#6763: an allowed message with files leaves Needs you with only the request still waiting, its record stays in the chat, and June's reply opens from the folded line", async ({
  page,
}) => {
  const REPLY = "Low water is at 6:12.";
  const { pip, june, card } = await ask(page, answering(REPLY));
  const otto = await e.bot("Otto", true);
  await personTask(e, otto, "Steps: message June about the north pier; reply Asked.");
  const waits = page.getByTestId("rail-need");
  const from = (bot: string) => page.getByRole("button", { name: new RegExp(` From ${bot} · `) });
  await expect(waits).toHaveCount(2);
  await expect(waits.and(from("Pip"))).toHaveCount(1);
  const onlyOttos = async () => {
    await expect(waits).toHaveCount(1);
    await expect(waits.and(from("Otto"))).toHaveAccessibleName(/^Approval: .*the north pier/);
    await expect(page.getByTestId("rail-needs-you").getByLabel("1 waiting")).toBeVisible();
  };

  await card.getByRole("button", { name: "Allow" }).click();
  await onlyOttos();
  const recipient = await startedTask(e, e.mainTask(pip), june);
  const line = cards(page);
  await expect(line.locator(":scope > summary")).toHaveAccessibleName(/ Replied\.$/);
  await onlyOttos();
  await followed(page, line, recipient, (reply) => expect(reply).toContainText(REPLY));

  for (const reloaded of [false, true]) {
    if (reloaded) await openMain(page, e, "Pip");
    await onlyOttos();
    await expect(card.locator(".tag")).toHaveText("Allowed once");
    if ((await line.getAttribute("open")) === null) await line.locator(":scope > summary").click();
    await expect(line.locator(".bot-file-name")).toHaveText(NAMES);
  }
});

test("#6763: a long request and a long reply open from the folded line too, at the reply's own run", async ({
  page,
}) => {
  const berths = Array.from({ length: 60 }, (_, at) => `| ${at + 1} | free |`).join("\n");
  const pip = await e.bot("Pip");
  const june = await e.bot("June");
  await openMain(page, e, "Pip");
  const request = answering(`the berths:\n\n| Berth | Tonight |\n| --- | --- |\n${berths}`);
  await send(page, `Steps: message June about ${request}; reply Asked June.`);
  const recipient = await startedTask(e, e.mainTask(pip), june);
  await expect(cards(page).locator(":scope > summary")).toHaveAccessibleName(/ Replied\.$/);
  await followed(page, cards(page), recipient, (reply) =>
    expect(reply.locator("tbody tr")).toHaveCount(60),
  );
});
