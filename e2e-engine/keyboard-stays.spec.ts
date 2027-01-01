// What a person does with no mouse, on the engine: after each thing they press, the keyboard is on
// that control or on what took its place, never at the top of the page.

import { expect, test, type Page } from "@playwright/test";
import { openBotSettings } from "./bot-settings-page.ts";
import { schedule, seedBot, seedCommand, seedRoutine, seedTask, seedWriteMemory } from "./seed.ts";

const URL = process.env.CLAWTRATE_E2E_URL!;

const bot = (page: Page, name: string) =>
  page.getByTestId("bot-list").getByRole("button", { name: new RegExp(`^${name}(,|$)`) });

async function openChat(page: Page, name: string): Promise<void> {
  await page.goto(URL);
  await bot(page, name).press("Enter");
  await expect(page.getByTestId("transcript")).toBeVisible();
}

async function openSettings(page: Page, name: string) {
  await openChat(page, name);
  const pane = page.getByTestId("work-panel");
  if (!(await pane.isVisible())) await page.keyboard.press("ControlOrMeta+\\");
  await openBotSettings(page);
  return pane;
}

test("#8963: a switch that saves keeps the keyboard, so Space turns it back", async ({ page }) => {
  await seedBot(URL, "Goosander");
  const pane = await openSettings(page, "Goosander");
  // On once its save is over and the bot's record has it.
  const ask = (checked: boolean) =>
    pane.getByRole("switch", { name: "Ask before changes", checked, disabled: false });
  await ask(true).press("Space");
  await expect(ask(false)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(ask(true)).toBeFocused();

  // A person who has moved on meanwhile stays where they went.
  await page.keyboard.press("Space");
  await page.keyboard.press("Shift+Tab");
  await expect(ask(false)).toBeVisible();
  await expect(ask(false)).not.toBeFocused();
});

test("#8963: a button on again as another action doesn't get the keyboard back", async ({
  page,
}) => {
  await page.goto(URL);
  await expect(page.locator(".rail")).toBeVisible();
  await page.evaluate(() => {
    const button = document.body.appendChild(document.createElement("button"));
    const names = ["Check now", "Restart"];
    button.textContent = "Check now";
    button.onclick = () => {
      button.disabled = true;
      setTimeout(() => {
        button.textContent = names.shift()!;
        button.disabled = false;
      }, 200);
    };
    button.focus();
  });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Check now", disabled: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check now", disabled: false })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Restart", disabled: false })).toBeVisible();
  await expect(page.locator("body")).toBeFocused();
});

test("#8963: a save that ends while the mouse button is held doesn't take the keyboard", async ({
  page,
}) => {
  await page.goto(URL);
  await expect(page.locator(".rail")).toBeVisible();
  await page.evaluate(() => {
    const button = document.body.appendChild(document.createElement("button"));
    button.textContent = "Check now";
    button.onclick = () => (button.disabled = true);
    button.focus();
  });
  await page.keyboard.press("Enter");
  const check = page.getByRole("button", { name: "Check now", disabled: true });
  await expect(check).toBeVisible();
  await page.mouse.move(640, 400);
  await page.mouse.down();
  await check.evaluate((button: HTMLButtonElement) => (button.disabled = false));
  await expect(page.getByRole("button", { name: "Check now", disabled: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Check now" })).not.toBeFocused();
  await page.mouse.up();
});

test("#8964: folding the sidebar keeps the keyboard on its button, or on the bot it was in", async ({
  page,
}) => {
  const id = await seedBot(URL, "Shelduck");
  await seedTask(URL, id, "Reed survey");
  await openChat(page, "Shelduck");
  await page.getByRole("button", { name: "Collapse sidebar" }).press("Enter");
  const widen = page.getByRole("button", { name: "Expand sidebar" });
  await expect(widen).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Collapse sidebar" })).toBeFocused();

  // The task's row goes with the sidebar's width.
  await page
    .getByTestId("bot-list")
    .getByRole("button", { name: /^Reed survey/ })
    .focus();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(widen).toBeVisible();
  await expect(bot(page, "Shelduck")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(widen).toBeHidden();
  await expect(bot(page, "Shelduck")).toBeFocused();
});

test("#8965: a routine paused, then turned on, keeps the keyboard on its switch", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Pintail");
  const daily = (hour: number) =>
    schedule({ kind: "cron", expr: `0 ${hour} * * *`, tz: "America/New_York" });
  await seedRoutine(URL, { botId, name: "Tide table", schedule: daily(8) });
  await seedRoutine(URL, { botId, name: "Mud count", schedule: daily(20) });
  await openChat(page, "Pintail");
  await page.getByRole("button", { name: "Routines", exact: true }).press("Enter");
  const paused = page.getByRole("region", { name: "Paused" });
  const tide = page.getByTestId("routines-view").getByRole("switch", { name: /Tide table/ });
  await tide.press("Space");
  await expect(paused.getByRole("switch", { name: /Tide table/ })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(paused).toHaveCount(0);
  await expect(tide).toBeFocused();
});

test("#8966: what a bot is for and its name, once saved or left, keep the keyboard", async ({
  page,
}) => {
  await seedBot(URL, "Scoter");
  const pane = await openSettings(page, "Scoter");
  const job = pane.getByTestId("bot-job").getByRole("button", { name: /^What it's for/ });
  await job.press("Enter");
  await page.keyboard.press("Escape");
  await expect(job).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Counts waders.");
  await page.keyboard.press("Enter");
  await expect(job).toHaveText("Counts waders.");
  await expect(job).toBeFocused();

  await pane.getByRole("button", { name: "Scoter. Rename" }).press("Enter");
  await page.keyboard.type("Scoters");
  await page.keyboard.press("Enter");
  await expect(pane.getByRole("button", { name: "Scoters. Rename" })).toBeFocused();
});

test("#8966: a memory edited, added or forgotten leaves the keyboard on what is in its place", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Capercaillie");
  await seedWriteMemory(URL, botId, "MEMORY.md", "- Nests by the weir\n- Feeds at dusk\n");
  const pane = await openSettings(page, "Capercaillie");
  await pane.getByRole("button", { name: "Memory", exact: true }).press("Enter");
  const item = (words: string) => pane.getByRole("listitem").filter({ hasText: words });
  const edit = (words: string) => item(words).getByRole("button", { name: "Edit" });
  const text = pane.getByRole("textbox", { name: "Memory text" });

  await edit("Feeds at dusk").press("Enter");
  await expect(text).toBeFocused();
  await pane.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(edit("Feeds at dusk")).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(text).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type(" and dawn");
  await pane.getByRole("button", { name: "Save memory" }).press("Enter");
  await expect(edit("Feeds at dusk and dawn")).toBeFocused();

  const add = pane.locator('[data-group="bot"]').getByRole("button", { name: /^Add something/ });
  await add.press("Enter");
  await expect(text).toBeFocused();
  await pane.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(add).toBeFocused();

  await item("Nests by the weir").getByRole("button", { name: "Forget" }).press("Enter");
  await expect(item("Nests by the weir")).toHaveCount(0);
  await expect(edit("Feeds at dusk and dawn")).toBeFocused();
});

test("#8966: a memory left after another device forgot one before it keeps the keyboard", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Ringplover");
  // Two files: a change in the item's own one moves its form to the head of the list.
  await seedWriteMemory(URL, botId, "USER.md", "- Roosts late\n");
  await seedWriteMemory(URL, botId, "MEMORY.md", "- Feeds at dusk\n- Rings at dawn\n");
  const pane = await openSettings(page, "Ringplover");
  await pane.getByRole("button", { name: "Memory", exact: true }).press("Enter");
  const item = (words: string) => pane.getByRole("listitem").filter({ hasText: words });
  const edit = item("Feeds at dusk").getByRole("button", { name: "Edit" });
  await edit.press("Enter");
  await pane.getByRole("button", { name: "Cancel" }).focus();
  await seedWriteMemory(URL, botId, "USER.md", "");
  await expect(item("Roosts late")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(edit).toBeFocused();
});

test("#8966: a conversation's note edited or forgotten keeps the keyboard, on the page's title once none is left", async ({
  page,
}) => {
  const botId = await seedBot(URL, "Brambling Lane");
  const key = await seedTask(URL, botId, "Pond");
  await seedWriteMemory(URL, botId, `memory/tasks/${key}.md`, "- Pond is shallow\n");
  const pane = await openSettings(page, "Brambling Lane");
  await pane.getByRole("button", { name: "Memory", exact: true }).press("Enter");
  const note = pane.locator('[data-group="task"]').getByRole("listitem");
  const edit = note.getByRole("button", { name: "Edit" });
  await edit.press("Enter");
  await expect(pane.getByRole("textbox", { name: "Memory text" })).toBeFocused();
  await pane.getByRole("button", { name: "Cancel" }).press("Enter");
  await expect(edit).toBeFocused();
  await note.getByRole("button", { name: "Forget" }).press("Enter");
  await expect(note).toHaveCount(0);
  await expect(pane.getByRole("heading", { name: "Brambling Lane's memory" })).toBeFocused();
});

test("#8966: the last fact forgotten in About you leaves the keyboard on Add fact", async ({
  page,
}) => {
  await page.goto(URL);
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByTestId("about-you-row").press("Enter");
  const you = page.getByTestId("about-you-page");
  const add = page.getByRole("button", { name: "Add fact", exact: true });
  await add.press("Enter");
  await expect(you.getByLabel("Memory text")).toBeFocused();
  await page.keyboard.type("Keeps bees");
  await you.getByRole("button", { name: "Save memory" }).press("Enter");
  const facts = you.getByRole("listitem");
  await expect(facts.filter({ hasText: "Keeps bees" })).toBeVisible();
  await expect(add).toBeFocused();
  // Another spec's facts can be there: each goes, down to the last.
  for (let left = await facts.count(); left > 0; left--) {
    await facts.first().getByRole("button", { name: "Forget" }).press("Enter");
    await expect(facts).toHaveCount(left - 1);
  }
  await expect(add).toBeFocused();
});

test("#8966: a bot's skill, once saved, gives the keyboard back to its text", async ({ page }) => {
  const botId = await seedBot(URL, "Bustard");
  await seedCommand(URL, (stamp) => ({
    type: "addBotSkill",
    botId,
    name: "glide",
    description: "How to glide",
    text: "Hold still.",
    stamp,
  }));
  const pane = await openSettings(page, "Bustard");
  await pane.getByRole("button", { name: /^glide/i }).press("Enter");
  const text = pane.getByRole("textbox", { name: "Instructions" });
  await text.focus();
  await page.keyboard.type("Lean. ");
  const save = pane.getByRole("button", { name: "Save", exact: true });
  await save.press("Enter");
  await expect(save).toBeDisabled();
  await expect(text).toBeFocused();

  // By mouse nobody asked for that: the next key would edit the text.
  await page.keyboard.type("Bank. ");
  await save.click();
  await expect(save).toBeDisabled();
  await expect(pane.getByRole("button", { name: "Remove", exact: true })).toBeEnabled();
  await expect(text).not.toBeFocused();
  await page.keyboard.type("x");
  await expect(text).not.toHaveValue(/x/);
});

test("#8967: a computer's page in Settings opens with the keyboard on its title", async ({
  page,
}) => {
  await page.goto(URL);
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Computers", exact: true }).press("Enter");
  const title = page.locator("#b-section-title");
  await page.locator(".mh-open").first().press("Enter");
  await expect(page.getByRole("button", { name: "Back to Computers" })).toBeVisible();
  await expect(title).toBeFocused();
  await page.getByRole("button", { name: "Details" }).press("Enter");
  await expect(title).toHaveText("Details");
  await expect(title).toBeFocused();
});

test("#8967: the theme panel, closed, gives the keyboard back to Add theme", async ({ page }) => {
  await page.goto(URL);
  await page.keyboard.press("ControlOrMeta+,");
  await page.getByRole("button", { name: "Appearance", exact: true }).press("Enter");
  const add = page.getByRole("button", { name: "Add theme" });
  for (const close of ["Cancel", "Close"]) {
    await add.press("Enter");
    const panel = page.locator(".theme-panel");
    await expect(panel.getByRole("textbox").first()).toBeFocused();
    await panel.getByRole("button", { name: close, exact: true }).press("Enter");
    await expect(panel).toHaveCount(0);
    await expect(add).toBeFocused();
  }
});

test("#8966: a rule added or removed leaves the keyboard on the choice of the next one", async ({
  page,
}) => {
  await seedBot(URL, "Chough");
  const pane = await openSettings(page, "Chough");
  await pane.getByRole("button", { name: /^Rules/ }).press("Enter");
  const pick = pane.getByTestId("bot-rule-pick");
  await pick.press("Enter");
  await page.getByRole("menuitemradio", { name: "Browse the web" }).press("Enter");
  await pane.getByRole("button", { name: "Add", exact: true }).press("Enter");
  const remove = pane.getByRole("button", { name: "Remove Can't browse the web" });
  await expect(remove).toBeVisible();
  await expect(pick).toBeFocused();
  await remove.press("Enter");
  await expect(remove).toHaveCount(0);
  await expect(pick).toBeFocused();
});
