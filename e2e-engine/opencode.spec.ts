// OpenCode in the app, on an engine of its own (opencode-engine.ts). First run lists it only once it
// is on the computer; not there, Set up installs it, and it is Ready once its free models are
// chosen; signed out, its row has its own command under Other ways, and turns Ready on Check again
// once it is so, however soon after the last look.
// A bot made on it in New bot starts on OpenCode's own default model, answers, and shows OpenCode
// where Claude Code and Codex show: its Runs on row and sheet, Subscriptions, and Your plan, where one line
// says it reports no limits. With
// CLAWTRATE_OPENCODE_PICTURES set to a folder, each place is also saved there as pictures: dark at
// 1440 wide and at phone width, and light.

import { expect, test, type Locator, type Page } from "@playwright/test";
import type { AgentModel } from "../packages/agents/src/index.ts";
import { MODELS, REPLY, startAcpEngine, startOpenCodeEngine } from "./opencode-engine.ts";
import { settingsPage } from "./settings-page.ts";
import { openBotSettings } from "./bot-settings-page.ts";

const PICTURES = process.env.CLAWTRATE_OPENCODE_PICTURES;

/** Once every motion on the page that ends has ended: a picture shows the still pose. */
async function settled(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((each) => Number.isFinite(each.effect?.getComputedTiming().endTime))
        .map((each) => each.finished.catch(() => undefined)),
    ),
  );
}

/** The place as it is now, saved when pictures are asked for. */
async function picture(page: Page, name: string) {
  if (!PICTURES) return;
  const size = page.viewportSize()!;
  await settled(page);
  await page.screenshot({ path: `${PICTURES}/${name}-dark-1440.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);
  await page.screenshot({ path: `${PICTURES}/${name}-dark-phone.png` });
  await page.setViewportSize(size);
  // Light, as the theme setting sets it on the root.
  const theme = (to: string) =>
    page.evaluate((value) => (document.documentElement.dataset.theme = value), to);
  const was = await page.evaluate(() => document.documentElement.dataset.theme ?? "dark");
  await theme("light");
  await settled(page);
  await page.screenshot({ path: `${PICTURES}/${name}-light-1440.png` });
  await theme(was);
}

/**
 * A bot made from the first run, on the subscription `account`, asked one first request;
 * `chosen` sees it chosen.
 */
async function makeBot(
  page: Page,
  name: string,
  account: string,
  chosen: (choice: Locator) => Promise<void> = async () => {},
) {
  await page
    .getByTestId("first-run")
    .getByRole("button", { name: "Set up your first bot" })
    .click();
  const dialog = page.getByTestId("new-bot");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the notes in order.");
  const choice = dialog.locator(`[data-value="${account}"]`);
  await choice.click();
  await chosen(choice);
  // A first request with Create and ask, so the bot answers once as it opens (#3734).
  await dialog.getByRole("textbox", { name: "First request" }).fill("Say hello.");
  await dialog.getByRole("button", { name: "Create and ask" }).click();
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

test("F-753: first run lists OpenCode only once it is on the computer", async ({ page }) => {
  const engine = await startOpenCodeEngine("not-found");
  try {
    await engine.open(page);
    const first = page.getByTestId("first-run");
    await expect(first.locator('[data-agent="claude"]')).toHaveAttribute("data-state", "ready");
    await expect(first.locator('[data-agent="codex"]')).toHaveAttribute("data-state", "ready");
    // Not on the computer: folded under More agents, which starts closed.
    await expect(first.locator('[data-agent="opencode"]')).toHaveCount(0);
    await expect(first.getByRole("button", { name: "More agents" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    await picture(page, "first-run-not-installed");
  } finally {
    await engine.close();
  }
});

test("F-753: signed out, OpenCode's row has its own sign-in to run under Other ways, and Check again finds it signed in", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("signed-out");
  try {
    await engine.open(page);
    const row = page.getByTestId("first-run").locator('[data-agent="opencode"]');
    await expect(row).toHaveAttribute("data-state", "not-signed-in");
    await expect(row.getByText("Couldn't load the free models.", { exact: true })).toBeVisible();
    await expect(row.locator("code")).toBeHidden();
    await picture(page, "first-run-no-free-models");
    await row.getByText("Other ways").click();
    await expect(row.locator("code")).toHaveText("opencode auth login");
    await expect(row.getByRole("button", { name: "Copy" })).toBeVisible();
    await picture(page, "first-run-signed-out");
    // Signed in at once: Check again looks afresh, however recent the last look.
    engine.set("ready");
    await row.getByRole("button", { name: "Check again" }).click();
    await expect(row).toHaveAttribute("data-state", "ready");
    await expect(row.getByText("Your providers in OpenCode")).toBeVisible();
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "first-run-ready");
  } finally {
    await engine.close();
  }
});

test("F-753: not on the computer, Set up installs OpenCode, and it is Ready only once its free models are chosen", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("not-found");
  try {
    await engine.open(page);
    // Past the first run: a bot on Claude Code.
    await makeBot(page, "Wren", "claude:claude");
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    // Not installed, Your plan says nothing of OpenCode.
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    await expect(page.getByTestId("limits")).toBeVisible();
    await expect(page.getByTestId("limit-never")).toHaveCount(0);
    await expect(page.getByTestId("limits")).not.toContainText("OpenCode");
    await picture(page, "usage-not-installed");
    await settings.getByRole("button", { name: "Computers", exact: true }).click();
    // This Mac's own page, where what the bots run on opens again.
    await page.getByText("This device").click();
    await settings.locator('[data-page="agents"]').first().click();
    // Not on the computer, its row is under More agents.
    await page.getByTestId("first-run").getByRole("button", { name: "More agents" }).click();
    const row = page.getByTestId("first-run").locator('[data-agent="opencode"]');
    await expect(row).toHaveAttribute("data-state", "not-found");
    await expect(row.locator("code")).toHaveCount(0);
    await picture(page, "agents-not-installed");
    await row.getByRole("button", { name: "Set up" }).click();
    // Found, it moves up out of More agents, open at its next step.
    await expect(row).toHaveAttribute("data-state", "unknown");
    await expect(row).not.toHaveAttribute("data-fold");
    await expect(
      row.getByText(
        "The companies behind these models may use your chats to improve them. Don't send anything private.",
      ),
    ).toBeVisible();
    await expect(row.getByRole("status")).toHaveCount(0);
    await picture(page, "agents-free-models");
    await row.getByRole("button", { name: "Use free models" }).click();
    await expect(row.getByRole("status")).toHaveText("Ready");
    await expect(row.getByText("Uses OpenCode's free models")).toBeVisible();
    await picture(page, "agents-free-models-ready");
  } finally {
    await engine.close();
  }
});

/** Enabling free models on the computer and choosing one in New bot are separate decisions. */
async function freeModelsFromNewBot(page: Page) {
  const row = page.getByTestId("first-run").locator('[data-agent="opencode"]');
  await expect(row).toContainText("Don't send anything private.");
  await expect(row).toContainText("Free models will be available to all bots on this Mac.");
  await expect(row).toContainText("choose OpenCode when you return to Runs on.");
  const enable = row.getByRole("button", { name: "Enable free models", exact: true });
  await expect(enable).toBeVisible();
  await expect(enable).toBeEnabled();
  return enable;
}

test("#6461: first setup keeps Ask me first and the chosen free model after reopening, and sends the first request once", async ({
  page,
}) => {
  const id = "opencode/demo-free";
  const models = [
    { ...MODELS[0]!, id, name: "Demo Free", isDefault: true, free: true },
    { ...MODELS[1]!, isDefault: false },
  ];
  const engine = await startAcpEngine("opencode", "ready", models);
  try {
    await engine.open(page);
    const start = page
      .getByTestId("first-run")
      .getByRole("button", { name: "Set up your first bot" });
    await start.click();
    const dialog = page.getByTestId("new-bot");
    const choice = dialog.locator('[data-value="opencode:opencode"]');
    await choice.click();
    const ask = dialog.getByRole("radio", { name: "Ask me first" });
    await ask.click();
    const question = "List the next two steps.";
    await dialog.getByRole("textbox", { name: "First request" }).fill(question);
    const create = dialog.getByRole("button", { name: "Create and ask" });
    await expect(create).toBeDisabled();
    // OpenCode's own pick is free, so nothing is chosen until the person does.
    const model = dialog.getByTestId("model-select");
    await expect(model).toHaveAccessibleName("Model: Choose");
    await model.click();
    await page
      .getByRole("menu", { name: "Model" })
      .getByRole("menuitemradio", { name: "Demo Free" })
      .click();
    await expect(model).toHaveAccessibleName("Model: Demo Free");
    // The program changes its default while the owner enables free models.
    models[0]!.isDefault = false;
    models[1]!.isDefault = true;
    await dialog.getByRole("button", { name: "Enable free models" }).click();
    await expect(create).toBeEnabled();
    await page.reload();
    await start.click();
    await expect(ask).toBeChecked();
    await expect(choice).toBeChecked();
    await expect(model).toHaveAccessibleName("Model: Demo Free");
    expect(engine.opened).toEqual([]);
    await create.click();
    const chat = page.getByTestId("transcript");
    await expect(chat.getByText(REPLY, { exact: true })).toBeVisible();
    await expect(chat.getByText(question, { exact: true })).toHaveCount(1);
    expect(engine.opened).toEqual([{ agent: "opencode", model: id, permissionMode: "ask" }]);
  } finally {
    await engine.close();
  }
});

test("#6461: after the owner asks again, existing bots keep their chats and the next bot waits for consent on both screens", async ({
  page,
  context,
}) => {
  const engine = await startOpenCodeEngine("only-free");
  try {
    await engine.open(page);
    const row = page.getByTestId("first-run").locator('[data-agent="opencode"]');
    await row.getByRole("button", { name: "Set up" }).click();
    await expect(row).toContainText("Don't send anything private.");
    await row.getByRole("button", { name: "Use free models" }).click();
    await expect(row.getByRole("status")).toHaveText("Ready");
    await makeBot(page, "Wren", "opencode:opencode");
    const reply = page.getByTestId("transcript").getByText(REPLY, { exact: true });
    await expect(reply).toBeVisible();
    const other = await context.newPage();
    await engine.open(other);
    await expect(other.getByTestId("bot-list")).toContainText("Wren");

    const settingsOn = async (screen: Page) => {
      await screen.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(screen);
      await settings.getByRole("button", { name: "Providers", exact: true }).click();
      return settings.getByRole("button", { name: "Ask again for new bots" });
    };
    const owner = await settingsOn(page);
    const there = await settingsOn(other);
    await expect(there).toBeEnabled();
    await owner.click();
    await expect(owner).toHaveCount(0);
    await expect(there).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(reply).toBeVisible();
    await other.keyboard.press("Escape");
    await other.keyboard.press("ControlOrMeta+n");
    const dialog = other.getByTestId("new-bot");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Finch");
    await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Takes notes.");
    await dialog.getByRole("button", { name: "Next" }).click();
    await expect(dialog.locator('[data-value="opencode:opencode"]')).toBeDisabled();
    await dialog.getByRole("button", { name: "Set up OpenCode" }).click();
    await freeModelsFromNewBot(other);
    await expect(page.getByTestId("bot-list")).not.toContainText("Finch");
  } finally {
    await engine.close();
  }
});

test("#5467: with only its free models, New bot's OpenCode row leads to their choice, and only then a bot is made on it", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("only-free");
  try {
    await engine.open(page);
    await makeBot(page, "Wren", "claude:claude");
    await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+n");
    const dialog = page.getByTestId("new-bot");
    await dialog.getByRole("textbox", { name: "Name" }).fill("Otto");
    await dialog.getByRole("textbox", { name: "What is it for?" }).fill("Keeps the notes.");
    await dialog.getByRole("button", { name: "Next" }).click();
    const choice = dialog.locator('[data-value="opencode:opencode"]');
    await expect(choice).toBeDisabled();
    await dialog.getByRole("button", { name: "Set up OpenCode" }).click();
    const first = page.getByTestId("first-run");
    const enable = await freeModelsFromNewBot(page);
    await enable.click();
    await expect(first.locator('[data-agent="opencode"]').getByRole("status")).toHaveText("Ready");
    await first.getByRole("button", { name: "Done" }).click();
    // Back at New bot, with what was typed kept.
    await expect(dialog).toContainText("Otto");
    await expect(choice).toBeEnabled();
    await expect(choice).not.toBeChecked();
    await expect(page.getByTestId("bot-list")).not.toContainText("Otto");
    await choice.click();
    await expect(choice).toBeChecked();
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId("bot-list")).toContainText("Otto");
  } finally {
    await engine.close();
  }
});

test("F-754: a bot made on OpenCode starts on its own model, answers, and shows OpenCode in Runs on, Subscriptions and Your plan", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("ready");
  try {
    await engine.open(page);
    await makeBot(page, "Otto", "opencode:opencode", async (choice) => {
      await expect(choice).toContainText("OpenCode");
      await picture(page, "new-bot");
    });

    // Its first message runs on OpenCode's own default, asking nothing for a model first,
    // and works without asking as a new bot does (#6564).
    await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
    expect(engine.opened.filter((each) => each.agent === "opencode")).toContainEqual({
      agent: "opencode",
      model: "bravo/large",
      permissionMode: "full-access",
    });

    if (!(await page.getByTestId("work-panel").isVisible()))
      await page.keyboard.press("ControlOrMeta+\\");
    await openBotSettings(page);
    const runsOn = page.getByTestId("bot-settings").locator('[data-bs="subscription"]');
    await expect(runsOn).toHaveAccessibleName(/^Runs on, OpenCode\b/);
    await picture(page, "runs-on-row");
    await runsOn.click();
    const sheet = page.getByTestId("runs-on");
    await expect(sheet.locator('[data-account="opencode:opencode"]')).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await picture(page, "runs-on-sheet");
    await page.keyboard.press("Escape");

    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
    await expect(page.getByTestId("providers")).toContainText("OpenCode");
    await picture(page, "providers");
    await settings.getByRole("button", { name: "Usage", exact: true }).click();
    const never = page.getByTestId("limit-never");
    // One line, and no "No limits reported" above it.
    await expect(never).toHaveText("OpenCode doesn't report its limits.");
    await expect(never.locator("progress, [role=progressbar], .c-bar")).toHaveCount(0);
    await expect(page.getByTestId("limits-none")).toHaveCount(0);
    await picture(page, "usage");
  } finally {
    await engine.close();
  }
});

/** What OpenCode lists in the checks below: a free model, one with no price said, two paid for. */
const listed = (id: string, more: Partial<AgentModel> = {}): AgentModel => ({
  ...{ id, name: id, isDefault: false, efforts: [], fast: false },
  ...more,
});
const FREE = listed("opencode/demo-free", { free: true });
const UNSAID = listed("opencode/new-model");
const STUDIO = listed("studio/standard");
const HARBOR = listed("harbor/large");
const ORDER = "12 mugs, 4 saucers.\n";

/** First setup on OpenCode, signed in and listing `models`. */
async function firstBotOnOpenCode(
  page: Page,
  engine: Awaited<ReturnType<typeof startOpenCodeEngine>>,
  models: AgentModel[],
) {
  engine.opencode.models = models;
  engine.set("ready");
  await engine.open(page);
  const first = page.getByTestId("first-run");
  await expect(first.locator('[data-agent="opencode"]')).toHaveAttribute("data-state", "ready");
  await first.getByRole("button", { name: "Set up your first bot" }).click();
  const dialog = page.getByTestId("new-bot");
  // Claude Code can answer too, and is where first setup starts.
  await expect(dialog.locator('[data-value="claude:claude"]')).toBeEnabled();
  const choice = dialog.locator('[data-value="opencode:opencode"]');
  await choice.click();
  await expect(choice).toBeChecked();
  return dialog;
}

/** The first message and its file, sent from the new bot's chat. */
async function sendTheOrder(page: Page) {
  await page.locator('.composer input[type="file"]').setInputFiles({
    ...{ name: "order.txt", mimeType: "text/plain" },
    buffer: Buffer.from(ORDER),
  });
  await expect(page.locator(".composer .attachments .chip")).toContainText("order.txt");
  await page.getByTestId("composer-input").fill("Total this order.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByTestId("transcript").getByText(REPLY, { exact: true })).toBeVisible();
}

for (const [first, second] of [
  [STUDIO, HARBOR],
  [HARBOR, STUDIO],
] as const)
  test(`#6452: with a free default and two paid providers, ${first.id} first, a first bot waits for a choice, shows who gets the messages, and sends the first message and file only there`, async ({
    page,
  }) => {
    const engine = await startOpenCodeEngine("not-found");
    try {
      const models = [{ ...FREE, isDefault: true }, UNSAID, first, second];
      const dialog = await firstBotOnOpenCode(page, engine, models);
      const create = dialog.getByTestId("create");
      const model = dialog.getByTestId("model-select");
      await expect(model).toHaveAccessibleName("Model: Choose");
      await expect(dialog.getByText("Choose a model for this bot.")).toBeVisible();
      await expect(create).toBeDisabled();
      const menu = page.getByRole("menu", { name: "Model" });
      const choose = async (id: string) => {
        await model.click();
        await menu.getByRole("menuitemradio", { name: id }).click();
        await expect(model).toHaveAccessibleName(`Model: ${id}`);
      };
      // A price that OpenCode didn't say is said to be unknown, never taken for a paid one.
      await choose(UNSAID.id);
      await expect(dialog.getByTestId("model-note")).toHaveText(
        "OpenCode didn't say what it costs. Its maker may use your chats.",
      );
      await expect(dialog.getByTestId("model-goes-to")).toHaveCount(0);
      await choose(HARBOR.id);
      await expect(dialog.getByTestId("model-goes-to")).toHaveText(
        "Messages go to harbor. Its plan or usage rates apply.",
      );
      await expect(dialog.getByTestId("model-note")).toHaveCount(0);
      expect(engine.opened).toEqual([]);
      await create.click();
      await expect(dialog).toHaveCount(0);
      await sendTheOrder(page);
      expect(engine.turns).toEqual([
        { agent: "opencode", text: "Total this order.", files: [ORDER] },
      ]);
      expect(engine.opened).toEqual([
        { agent: "opencode", model: HARBOR.id, permissionMode: "full-access" },
      ]);
    } finally {
      await engine.close();
    }
  });

test("#6452: signed in with only free models listed, a first bot starts on none until the person picks one and reads its line", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("not-found");
  try {
    const dialog = await firstBotOnOpenCode(page, engine, [{ ...FREE, isDefault: true }, UNSAID]);
    const model = dialog.getByTestId("model-select");
    await expect(model).toHaveAccessibleName("Model: Choose");
    await expect(dialog.getByTestId("create")).toBeDisabled();
    await model.click();
    await page.getByRole("menu", { name: "Model" }).getByRole("menuitemradio").first().click();
    await expect(dialog.getByTestId("model-note")).toHaveText(
      "Free. Its maker may use your chats.",
    );
    expect(engine.opened).toEqual([]);
    await expect(dialog.getByTestId("create")).toBeDisabled();
    await dialog.getByRole("button", { name: "Enable free models" }).click();
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    await sendTheOrder(page);
    expect(engine.opened).toEqual([
      { agent: "opencode", model: FREE.id, permissionMode: "full-access" },
    ]);
  } finally {
    await engine.close();
  }
});

test("#7782: on a free model of OpenCode's, the bot's answer to a question sent in a thread shows there and in the chat, and counts", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("not-found");
  try {
    const dialog = await firstBotOnOpenCode(page, engine, [{ ...FREE, isDefault: true }]);
    await dialog.getByTestId("model-select").click();
    await page.getByRole("menu", { name: "Model" }).getByRole("menuitemradio").first().click();
    await dialog.getByRole("button", { name: "Enable free models" }).click();
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    await sendTheOrder(page);
    const transcript = page.getByTestId("transcript");
    const root = transcript.getByTestId("message").filter({ hasText: REPLY }).first();
    await root.locator(".msg > .bubble").hover();
    await root
      .getByTestId("message-actions")
      .getByRole("button", { name: "Reply in a thread" })
      .click();
    const thread = page.getByRole("dialog", { name: "Thread" });
    await thread.getByTestId("thread-input").fill("With the tax?");
    await page.keyboard.press("Enter");
    await expect(thread.getByTestId("thread-count")).toHaveText("2 replies");
    await expect(thread.getByTestId("thread-message")).toContainText([
      REPLY,
      "With the tax?",
      REPLY,
    ]);
    await expect(transcript.getByText(REPLY, { exact: true })).toHaveCount(2);
    expect(engine.opened[0]).toMatchObject({ agent: "opencode", model: FREE.id });
  } finally {
    await engine.close();
  }
});

test("#6452: OpenCode's own default from a paid provider is shown before Create, and is where the first message goes", async ({
  page,
}) => {
  const engine = await startOpenCodeEngine("not-found");
  try {
    const dialog = await firstBotOnOpenCode(page, engine, [
      FREE,
      HARBOR,
      { ...STUDIO, isDefault: true },
    ]);
    await expect(dialog.getByTestId("model-select")).toHaveAccessibleName(`Model: ${STUDIO.id}`);
    await expect(dialog.getByTestId("model-goes-to")).toHaveText(
      "Messages go to studio. Its plan or usage rates apply.",
    );
    // OpenCode names another default while this one is on screen: what was shown stays.
    engine.opencode.models = [
      ...[FREE, listed("harbor/small"), STUDIO],
      { ...HARBOR, isDefault: true },
    ];
    await dialog.getByTestId("model-select").click();
    const menu = page.getByRole("menu", { name: "Model" });
    const refresh = menu.getByRole("menuitem", { name: /^Refresh/ });
    // Each press's answer, in the menu alone: the announcer says the same words beside it.
    const answer = menu.getByText(/^(New: |Nothing new\.)/);
    // The engine answers a look of the last few seconds as it was, so it is pressed again until one
    // finds the model. Only the press that finds it says so: its answer is read before another.
    await expect(async () => {
      await refresh.click();
      await expect(refresh).toBeEnabled();
      await expect(answer).toBeVisible();
      expect(await answer.textContent()).toBe("New: harbor/small.");
    }).toPass({ timeout: 20_000 });
    await page.keyboard.press("Escape");
    await expect(dialog.getByTestId("model-select")).toHaveAccessibleName(`Model: ${STUDIO.id}`);
    await dialog.getByTestId("create").click();
    await expect(dialog).toHaveCount(0);
    await sendTheOrder(page);
    expect(engine.opened).toEqual([
      { agent: "opencode", model: STUDIO.id, permissionMode: "full-access" },
    ]);
  } finally {
    await engine.close();
  }
});
