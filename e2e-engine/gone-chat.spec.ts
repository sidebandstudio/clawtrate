// The chat a person types in while another device changes what they have open: settled or deleted, its
// bot deleted (#7283). The other device is a viewer of the same host.
// The keyboard never goes into another chat's message box, and no words are lost or sent. Each check
// makes a bot of its own.
import { expect, test, type Page } from "@playwright/test";
import { seedArchive, seedBot, seedCommand, seedDelete, seedTask } from "./seed.ts";

const SHARED = process.env.CLAWTRATE_E2E_URL!;
const field = (page: Page) => page.getByTestId("composer-input");
const transcript = (page: Page) => page.getByTestId("transcript");
const botRow = (page: Page, bot: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${bot}(,|$)`) });
const taskRow = (page: Page, bot: string, title: string) =>
  page
    .getByRole("list", { name: `${bot}'s tasks` })
    .getByTestId("task")
    .filter({ hasText: title });
const deleted = (page: Page) => page.getByTestId("deleted-chat");
// Copy writes to the browser's clipboard.
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

/** Half a sentence typed in the bot's chat "Beds", with another chat of its own beside it. */
async function typingIn(page: Page, bot: string) {
  const botId = await seedBot(SHARED, bot);
  await seedTask(SHARED, botId, "Stays listed");
  const key = await seedTask(SHARED, botId, "Beds");
  await page.goto(SHARED);
  await botRow(page, bot).click();
  await taskRow(page, bot, "Beds").click();
  await field(page).click();
  await page.keyboard.type("Water the beans");
  return { botId, key };
}

test("#7345: after a deletion while closed, Show announces Copy in the dialog and only Discard clears the words", async ({
  page,
}) => {
  const { key } = await typingIn(page, "Sweet cicely");
  await taskRow(page, "Sweet cicely", "Stays listed").click();
  await expect(field(page)).toHaveValue("");
  await page.goto("about:blank");
  await seedDelete(SHARED, key);
  await page.goto(SHARED);
  const notice = page
    .getByTestId("rail-notice")
    .filter({ hasText: "unsent message in a deleted chat" });
  await notice.getByRole("button", { name: "Show" }).click();
  const dialog = page.getByRole("dialog", { name: "Your unsent message" });
  await expect(dialog.getByTestId("unsent-words")).toHaveText("Water the beans");
  await dialog.getByRole("button", { name: "Copy" }).click();
  await expect(dialog.locator("[data-copied]")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Water the beans");
  const result = dialog.getByRole("status");
  await expect(result.filter({ hasText: "Copied your message." })).toHaveCount(1);
  // Both ways of copying fail. The rest of the window is inert until the dialog closes.
  await page.evaluate(() => {
    Clipboard.prototype.writeText = () => Promise.reject(new Error("Denied"));
    document.execCommand = () => false;
  });
  await dialog.getByRole("button", { name: "Copy" }).press("Enter");
  await expect(result.filter({ hasText: "Couldn't copy your message." })).toHaveCount(1);
  await expect(dialog.getByTestId("unsent-words")).toHaveText("Water the beans");
  await page.keyboard.press("Escape");
  await expect(notice).toHaveCount(0);
  await expect(field(page)).toHaveValue("");
  await page.reload();
  await notice.getByRole("button", { name: "Show" }).click();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(field(page)).toHaveValue("");
  await expect(notice).toHaveCount(0);
});

test("#7283: the open chat settled elsewhere stays with what is being typed, Send waits, and Reopen lets it go", async ({
  page,
}) => {
  const { key } = await typingIn(page, "Sea Kale");
  await seedArchive(SHARED, key);
  const line = page.getByTestId("settled-elsewhere");
  await expect(line).toContainText("This chat was settled on another device.");
  await expect(taskRow(page, "Sea Kale", "Beds")).toHaveCount(0);
  // Typed on, it is the same sentence in the same box, and Enter sends nothing.
  await expect(field(page)).toBeFocused();
  await page.keyboard.type(", then the peas");
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("Water the beans, then the peas");
  await line.getByRole("button", { name: "Reopen" }).click();
  await expect(line).toHaveCount(0);
  await expect(taskRow(page, "Sea Kale", "Beds")).toHaveCount(1);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("Water the beans, then the peas");
  await page.keyboard.press("Enter");
  await expect(
    transcript(page).getByText("Water the beans, then the peas", { exact: true }),
  ).toBeVisible();
});

test("#7283: with the open chat deleted elsewhere its unsent words stand in its place, typing on goes nowhere, and Copy leaves them there", async ({
  page,
}) => {
  const { key } = await typingIn(page, "Red Campion");
  await seedDelete(SHARED, key);
  await expect(deleted(page)).toContainText("This chat was deleted on another device.");
  await expect(deleted(page).getByTestId("unsent-words")).toHaveText("Water the beans");
  await expect(field(page)).toHaveCount(0);
  await expect(deleted(page).getByRole("heading", { level: 1 })).toBeFocused();
  await page.keyboard.type(", then the peas");
  await page.keyboard.press("Enter");
  await expect(deleted(page).getByTestId("unsent-words")).toHaveText("Water the beans");
  await deleted(page).getByRole("button", { name: "Copy" }).click();
  await expect(deleted(page).locator("[data-copied]")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("Water the beans");
  await expect(deleted(page).getByTestId("unsent-words")).toHaveText("Water the beans");
  await deleted(page).getByRole("button", { name: "Discard" }).click();
  await expect(deleted(page).getByTestId("unsent-words")).toHaveCount(0);
  await expect(deleted(page)).toContainText("This chat was deleted on another device.");
  // Another chat has none of it.
  await taskRow(page, "Red Campion", "Stays listed").click();
  await expect(field(page)).toHaveValue("");
});

test("#7283: a draft that was only opened here is still there to copy once another window deletes its chat", async ({
  page,
  context,
}) => {
  await typingIn(page, "Wood Sorrel");
  // Opened again, its words are read from what the browser keeps.
  await page.reload();
  await expect(field(page)).toHaveValue("Water the beans");
  const other = await context.newPage();
  await other.goto(SHARED);
  await taskRow(other, "Wood Sorrel", "Beds").focus();
  await other.keyboard.press("Shift+F10");
  await other.getByRole("menuitem", { name: "Delete…" }).click();
  await other.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect(taskRow(other, "Wood Sorrel", "Beds")).toHaveCount(0);
  await expect(deleted(page).getByTestId("unsent-words")).toHaveText("Water the beans");
  await other.close();
});

test("#7283: a chat settled elsewhere and then deleted there says each as it is, and is itself again once it is reopened there", async ({
  page,
}) => {
  const { key } = await typingIn(page, "Water Mint");
  const settled = page.getByTestId("settled-elsewhere");
  await seedArchive(SHARED, key);
  await expect(settled).toBeVisible();
  await seedCommand(SHARED, () => ({ type: "restoreTask", key }));
  await expect(settled).toHaveCount(0);
  // Typing went on in the same box all the while.
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("Water the beans");
  await seedArchive(SHARED, key);
  await expect(settled).toBeVisible();
  await seedDelete(SHARED, key);
  await expect(deleted(page)).toContainText("This chat was deleted on another device.");
  await expect(deleted(page).getByTestId("unsent-words")).toHaveText("Water the beans");
});

test("#7283: with the bot of the open chat deleted elsewhere no other bot takes its place, nor its Work pane", async ({
  page,
}) => {
  await seedBot(SHARED, "Sea Holly");
  const { botId } = await typingIn(page, "Wild Teasel");
  await page.getByRole("button", { name: "Show work panel" }).click();
  await field(page).click();
  const read = await seedCommand<{ confirm: { text: string } } & Record<string, unknown>>(
    SHARED,
    () => ({ type: "readBotDelete", botId }),
  );
  await seedCommand(SHARED, (stamp) => ({
    ...{ type: "deleteBot", botId, stamp, deleteFiles: false },
    ...{ reviewed: read, typed: read.confirm.text },
  }));
  await expect(deleted(page)).toContainText("Wild Teasel was deleted on another device");
  await expect(deleted(page).getByTestId("unsent-words")).toHaveText("Water the beans");
  await expect(field(page)).toHaveCount(0);
  await expect(page.locator(".work-panel")).toHaveCount(0);
  await botRow(page, "Sea Holly").click();
  await expect(field(page)).toHaveValue("");
});

test("#7283: a chat settled here opens the next one, as ever", async ({ page }) => {
  await typingIn(page, "Wood Sage");
  await taskRow(page, "Wood Sage", "Beds").focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Settle" }).click();
  await expect(taskRow(page, "Wood Sage", "Beds")).toHaveCount(0);
  await expect(taskRow(page, "Wood Sage", "Stays listed")).toHaveAttribute("aria-current", "true");
  await expect(page.getByTestId("settled-elsewhere")).toHaveCount(0);
});
