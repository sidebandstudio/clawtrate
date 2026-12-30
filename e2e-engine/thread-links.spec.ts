// A thread linked in a message on the engine: "@" lists the bot's other tasks, one chosen is a
// chip, and the message sent with it shows the thread it links, as the engine says it is now. A
// link the engine refuses says why on its own chip.

import { expect, test, type Page } from "@playwright/test";
import { LINK_OWN_TASK } from "../packages/engine/src/wire/frames.ts";
import { THREAD_STATE_WORDS, tooManyLinks } from "../packages/ui/src/thread-links.ts";
import { seedArchive, seedBot, seedConnection, seedDelete, seedTask } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;
const tasksOf = (page: Page, bot: string) => page.getByRole("list", { name: `${bot}'s tasks` });
const field = (page: Page) => page.getByTestId("composer-input");
const chips = (page: Page) => page.locator(".composer").getByTestId("thread-chip");
const sentChips = (page: Page) => page.getByTestId("transcript").locator(".thread-link");

async function openBot(page: Page, bot: string): Promise<void> {
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: new RegExp(`^${bot}(,|$)`) })
    .click();
}

/** The page, open on the task of `bot` titled `title`. */
async function openTask(page: Page, bot: string, title: string): Promise<void> {
  await page.goto(URL);
  await openBot(page, bot);
  await tasksOf(page, bot).getByTestId("task").filter({ hasText: title }).click();
  await expect(field(page)).toBeVisible();
}

/** A chip for the task titled `title`, from "@" and its first word, once the composer shows it. */
async function chip(page: Page, title: string): Promise<void> {
  await field(page).fill(`@${title.split(" ")[0]}`);
  await page.getByRole("option", { name: new RegExp(title) }).click();
  await expect(chips(page).filter({ hasText: title })).toBeVisible();
}

async function send(page: Page, words: string): Promise<void> {
  await field(page).fill(words);
  await field(page).press("Enter");
}

/**
 * Chips kept in the draft of the task `key`, as the composer keeps them, before the page opens: on
 * the engine, per engine by its id.
 */
async function keptChips(page: Page, botId: string, key: string, keys: string[]): Promise<void> {
  const { gatewayId } = await seedConnection(URL, botId);
  await page.addInitScript(
    ([draft, kept]) => localStorage.setItem(`clawtrate.draft-tasks.${draft}`, kept!),
    [`engine:${gatewayId}|${key}`, JSON.stringify(keys)],
  );
}

test('"@" on the engine lists a task, and the message sent with it links that thread', async ({
  page,
}) => {
  const botId = await seedBot(URL, "Fern");
  await seedTask(URL, botId, "Bed notes");
  await page.goto(URL);
  await openBot(page, "Fern");
  await expect(field(page)).toBeVisible();
  // "@" and the start of the title, as a person narrows the list to one task.
  await field(page).fill("@Bed");
  const row = page.getByRole("option", { name: /Bed notes/ });
  await expect(row).toBeVisible();
  await row.click();
  await expect(chips(page)).toContainText("Bed notes");
  await send(page, "Look at the beds");
  await expect(sentChips(page)).toContainText("Bed notes");
  await expect(chips(page)).toHaveCount(0);
});

test("a sent message's chips say what became of their threads once its task opens again", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Caraway");
  const archived = await seedTask(URL, botId, "Pond notes");
  const deleted = await seedTask(URL, botId, "Shed list");
  await seedTask(URL, botId, "Plan");
  await openTask(page, "Caraway", "Plan");
  await chip(page, "Pond notes");
  await send(page, "First");
  // The composer clears once the message is sent: the next chip is chosen after that.
  await expect(sentChips(page)).toHaveCount(1);
  await expect(field(page)).toHaveValue("");
  await chip(page, "Shed list");
  await send(page, "Second");
  await expect(sentChips(page)).toHaveCount(2);
  await seedArchive(URL, archived);
  await seedDelete(URL, deleted);
  // Away and back: the messages as the engine serves them now.
  await tasksOf(page, "Caraway").getByTestId("main-task").click();
  await tasksOf(page, "Caraway").getByTestId("task").filter({ hasText: "Plan" }).click();
  const pond = sentChips(page).filter({ hasText: "Pond notes" });
  await expect(pond).toHaveAttribute("data-state", "archived");
  await expect(pond.locator(".thread-link-state")).toHaveText(THREAD_STATE_WORDS.archived);
  const shed = sentChips(page).filter({ hasText: "Shed list" });
  await expect(shed).toHaveAttribute("data-state", "gone");
  await expect(shed.locator(".thread-link-state")).toHaveText(THREAD_STATE_WORDS.gone);
});

test("a link the engine refuses marks its own chip, and the words and chips stay", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Reed");
  const plan = await seedTask(URL, botId, "Plan");
  const bed = await seedTask(URL, botId, "Reed notes");
  // The task's own thread, kept in its draft: the client lists it, and the engine refuses it.
  await keptChips(page, botId, plan, [plan, bed]);
  await openTask(page, "Reed", "Plan");
  await expect(chips(page)).toHaveCount(2);
  await send(page, "Look at these");
  const own = chips(page).filter({ hasText: LINK_OWN_TASK });
  await expect(own).toHaveAttribute("data-tone", "danger");
  await expect(chips(page).filter({ hasText: "Reed notes" })).not.toHaveAttribute("data-tone");
  await expect(field(page)).toHaveValue("Look at these");
  await expect(chips(page)).toHaveCount(2);
  await expect(page.getByTestId("transcript-turn")).toHaveCount(0);
});

test("more chats than one message links are said in the message box, and mark no chip", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Rowan");
  const beds: string[] = [];
  for (let n = 1; n <= 9; n += 1) beds.push(await seedTask(URL, botId, `Bed ${n}`));
  // Last, so the list shows it first.
  const plan = await seedTask(URL, botId, "Plan");
  await keptChips(page, botId, plan, beds);
  await openTask(page, "Rowan", "Plan");
  await expect(chips(page)).toHaveCount(9);
  await send(page, "All of them");
  await expect(page.locator(".attachments-note")).toHaveText(tooManyLinks(9)!);
  await expect(chips(page)).toHaveCount(9);
  await expect(chips(page).and(page.locator('[data-tone="danger"]'))).toHaveCount(0);
  await expect(field(page)).toHaveValue("All of them");
  await expect(page.getByTestId("transcript-turn")).toHaveCount(0);
});

test('"Start as new task" with an archived chip makes no task, and the chip says why', async ({
  page,
}) => {
  const botId = await seedBot(URL, "Saffron");
  await seedTask(URL, botId, "Plan");
  const bed = await seedTask(URL, botId, "Herb notes");
  await openTask(page, "Saffron", "Plan");
  await chip(page, "Herb notes");
  await seedArchive(URL, bed);
  const rows = tasksOf(page, "Saffron").getByTestId("task");
  await expect(rows).toHaveCount(1);
  await field(page).fill("Start fresh");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  const marked = chips(page).filter({ hasText: "Herb notes" });
  await expect(marked.locator(".thread-link-state")).toHaveText(THREAD_STATE_WORDS.archived);
  await expect(marked).toHaveAttribute("data-tone", "danger");
  await expect(field(page)).toHaveValue("Start fresh");
  await expect(rows).toHaveCount(1);
});

test("a task's own row dragged onto its composer isn't taken; another task's is", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Ivy");
  await seedTask(URL, botId, "Plan");
  await seedTask(URL, botId, "Vine notes");
  await openTask(page, "Ivy", "Plan");
  const box = page.locator(".composer-box");
  await tasksOf(page, "Ivy").getByTestId("task").filter({ hasText: "Plan" }).hover();
  await page.mouse.down();
  await box.hover({ position: { x: 40, y: 12 } });
  await box.hover({ position: { x: 60, y: 14 } });
  await expect(box).not.toHaveAttribute("data-drop");
  await page.mouse.up();
  await expect(chips(page)).toHaveCount(0);
  await tasksOf(page, "Ivy").getByTestId("task").filter({ hasText: "Vine notes" }).dragTo(box);
  await expect(chips(page)).toContainText("Vine notes");
});

test("#6479: of two tasks of one name, the one looked at from the draft is the one the message links", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Pignut");
  await seedTask(URL, botId, "Orders");
  await seedTask(URL, botId, "Orders");
  await seedTask(URL, botId, "Plan");
  const rows = tasksOf(page, "Pignut").getByTestId("task");
  await openTask(page, "Pignut", "Plan");
  await rows.filter({ hasText: "Orders" }).first().click();
  await send(page, "The shop count");
  const words = page.getByTestId("transcript").getByText("The shop count", { exact: true });
  await expect(words).toBeVisible();
  await rows.filter({ hasText: "Plan" }).click();
  await expect(page.locator("h1.task-line")).toContainText("Plan");
  await field(page).fill("Use the count ");
  const options = page.getByRole("option", {
    name: /^Orders Pignut · (?:Updated .+|Chat [12] of 2) Chat$/,
  });
  const back = page.getByTestId("way-back");
  // The older one, then the one with the message: each chip opens its own chat.
  for (const said of [0, 1]) {
    await field(page).press("End");
    await page.keyboard.type("@Orders");
    await expect(options).toHaveCount(2);
    if (said === 0) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await chips(page).locator(".thread-link-open").click();
    await expect(page.locator("h1.task-line")).toContainText("Orders");
    await expect(field(page)).toHaveValue("");
    await expect(words).toHaveCount(said);
    await back.click();
    await expect(field(page)).toHaveValue("Use the count ");
    await expect(field(page)).toBeFocused();
    if (said === 0)
      await chips(page)
        .getByRole("button", { name: /^Remove Orders/ })
        .click();
  }
  await page.keyboard.press("Enter");
  await expect(sentChips(page)).toContainText("Orders");
  await sentChips(page).locator(".thread-link-open").click();
  await expect(words).toBeVisible();
});

test("#6479: a link to another bot's task says who will read it, until this chat links it", async ({
  page,
}) => {
  await seedBot(URL, "Milkweed");
  const owner = await seedBot(URL, "Moschatel");
  await seedTask(URL, owner, "Letters");
  const reader = await seedBot(URL, "Bogbean");
  await seedTask(URL, reader, "Plan");
  await openTask(page, "Bogbean", "Plan");
  await chip(page, "Letters");
  const reach = page.locator(".attachments-reach");
  await expect(reach).toHaveText(
    "Sending this link may let Bogbean read Moschatel's chat, including later messages. You can unlink it.",
  );
  // Sent to the task's own bot instead, it lets nobody new read it.
  await field(page).fill("@Moschatel");
  await page.getByRole("option", { name: /^@Moschatel/ }).click();
  await expect(page.getByTestId("hand-to-chip")).toBeVisible();
  await expect(reach).toHaveCount(0);
  await page.getByTestId("hand-to-chip").getByRole("button").click();
  await expect(reach).toContainText("Bogbean read Moschatel's chat");
  await send(page, "Read these");
  await expect(sentChips(page)).toContainText("Letters");
  await expect(reach).toHaveCount(0);
  // Linked again, it lets Bogbean read nothing new, until the first link is unlinked.
  await chip(page, "Letters");
  await expect(reach).toHaveCount(0);
  await sentChips(page).getByRole("button", { name: "Unlink Letters" }).click();
  await expect(reach).toContainText("Bogbean read Moschatel's chat");
  // To a third bot, Unlink in this chat would end nothing.
  await field(page).fill("@Milkweed");
  await page.getByRole("option", { name: /^@Milkweed/ }).click();
  await expect(reach).toHaveText(
    "Sending this link may let Milkweed read Moschatel's chat, including later messages.",
  );
});

test("#6482: a draft with a deleted task's link says to remove it, and then goes once without it", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Dill");
  const order = await seedTask(URL, botId, "Order");
  // Another task of the same name, which the message must never link instead.
  await seedTask(URL, botId, "Order");
  const count = await seedTask(URL, botId, "Inventory");
  const plan = await seedTask(URL, botId, "Dispatch");
  await keptChips(page, botId, plan, [order, count]);
  await openTask(page, "Dill", "Dispatch");
  const stale = chips(page).filter({ hasText: "Order" });
  await expect(stale).toHaveCount(1);
  await field(page).fill("Check this count");
  await seedDelete(URL, order);
  const note = page.getByText(
    "Remove the unavailable link “Order” to send. To link another chat, type @.",
  );
  await expect(note).toBeVisible();
  await expect(stale).toHaveAttribute("data-tone", "danger");
  await field(page).press("Enter");
  await expect(stale).toContainText(THREAD_STATE_WORDS.gone);
  await expect(note).toHaveCount(1);
  await expect(page.getByTestId("transcript-turn")).toHaveCount(0);
  await expect(field(page)).toHaveValue("Check this count");
  await expect(chips(page)).toHaveCount(2);
  await stale.getByRole("button", { name: "Remove Order" }).click();
  await expect(note).toHaveCount(0);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("Check this count");
  await expect(page.getByTestId("transcript-turn")).toHaveCount(0);
  await field(page).press("Enter");
  await expect(sentChips(page)).toHaveCount(1);
  await expect(sentChips(page)).toContainText("Inventory");
  await expect(field(page)).toHaveValue("");
  await expect(page.getByTestId("transcript").getByText("Check this count")).toHaveCount(1);
});
