// How the account screens behave (docs/design/bots.md, sections 2 to 11 and
// 19): the "+" menu and ⌘N, focus in and out of the dialogs, the radio groups'
// one tab stop and arrows, the selects, Escape that belongs to the innermost
// thing, and what a read-only connection shows. New bot's Create and a
// typed model id run on the fixture made the engine's (visual/bots-helpers.ts); the gateway's
// Connect, sign-ins, lock, Clear order and View more are no longer in New bot or a bot's settings.
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { expect, test, type Page } from "@playwright/test";
import { holdFrames, onEngine, releaseFrames, tabRightAfter } from "./bots-helpers.ts";
import { contextFor, openFixture, OTTO_DISK, settingsPage, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.phone)!;
const ADMIN = `gateway=on&scene=main&${OTTO_DISK}&access=admin`;

test.use(contextFor(WIDE, "light"));

const newBot = (page: Page) => page.getByTestId("new-bot");

const sent = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
    ).clawtrateFixture.sent.map((each) => ({ ...each })),
  );

test("F-034: the bots' + adds a bot, as ⌘N does, and New task is the open bot's tasks' own; New bot opens on its name, and Escape gives focus back to +", async ({
  page,
}) => {
  await openFixture(page, ADMIN, "light");
  const plus = page.getByTestId("plus");
  await expect(plus).toHaveCount(1);
  await expect(plus).toHaveAccessibleName("Add a bot");
  await expect(page.getByRole("button", { name: "New task with Otto" })).toHaveAttribute(
    "title",
    "New task with Otto",
  );
  await plus.click();
  await expect(newBot(page)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Name" })).toBeFocused();
  // The live picture follows the creature and colour chosen.
  await page.getByRole("radio", { name: "Shellfolk" }).click();
  await page.getByRole("radio", { name: "Sky" }).click();
  await expect(page.locator(".b-preview svg")).toHaveAttribute("data-family", "shellfolk");
  await expect(page.locator('.b-preview svg [data-part="shell"]')).toHaveAttribute(
    "fill",
    "#45bdf5",
  );
  await page.keyboard.press("Escape");
  await expect(newBot(page)).toHaveCount(0);
  await expect(plus).toBeFocused();
  // What was entered is kept: the dialog opens again with it, from ⌘N.
  await page.keyboard.press("ControlOrMeta+n");
  await expect(page.getByRole("radio", { name: "Shellfolk" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("#7402: Control+N and Control+F stay in the Mac message box, Command opens New bot and Find", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
  });
  await openFixture(page, ADMIN);
  const box = page.getByTestId("composer-input");
  await box.fill("First line\nSecond line");
  for (const key of ["n", "f"]) {
    const leftToMac = await box.evaluate(
      (field, key) =>
        field.dispatchEvent(
          new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true }),
        ),
      key,
    );
    expect(leftToMac).toBe(true);
    await expect(box).toBeFocused();
  }
  await box.press("Meta+f");
  await expect(page.getByRole("textbox", { name: "Find in conversation" })).toBeFocused();
  await page.keyboard.press("Escape");
  await box.press("Meta+n");
  await expect(newBot(page)).toBeVisible();
});

test("#7075: ⌘Return on New bot's Close sends nothing of the draft behind it, and sends it once New bot has closed", async ({
  page,
}) => {
  await openFixture(page, ADMIN);
  const box = page.getByTestId("composer-input");
  const draft = "Clear the old logs too.";
  const messages = async () => (await sent(page)).filter(({ type }) => type === "sendMessage");
  await box.fill(draft);
  await page.keyboard.press("ControlOrMeta+n");
  await newBot(page).getByRole("button", { name: "Close", exact: true }).focus();
  await page.keyboard.press("ControlOrMeta+Enter");
  await settle(page);
  expect(await messages()).toEqual([]);
  await expect(box).toHaveValue(draft);
  // A browser may take the key as a press of Close.
  if ((await newBot(page).count()) > 0) await page.keyboard.press("Escape");
  await expect(newBot(page)).toHaveCount(0);
  await page.getByTestId("plus").focus();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(async () => (await messages()).length).toBe(1);
  await expect(box).toHaveValue("");
});

test("F-034 F-035: the picker's groups are radio groups of one tab stop; arrows move and choose; Enter in the name is Next", async ({
  page,
}) => {
  await openFixture(page, ADMIN, "light");
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  // The job picker and its editable text come between the name and the picture.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Choose a job: Write my own" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: "What is it for?" })).toBeFocused();
  await page.keyboard.type("Keeps my notes in order.");
  await page.keyboard.press("Tab");
  // A fresh dialog starts on a Clawling.
  await expect(page.getByRole("radio", { name: "Clawlings" })).toBeFocused();
  await expect(page.getByRole("radio", { name: "Clawlings" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Shellfolk" })).toBeFocused();
  await expect(page.getByRole("radio", { name: "Shellfolk" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await expect(page.getByRole("radiogroup", { name: "Shell" })).toBeVisible();
  // Frames asked for from Home on run only after Tab: a focus move the key left for a later
  // frame lands after Tab and takes focus back from the colours.
  await holdFrames(page);
  await page.keyboard.press("Home");
  await expect(page.getByRole("radio", { name: "Clawlings" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  // Read while the frames are held: Home itself moved focus to the family it chose.
  const homeFocusedFirst = await page
    .getByRole("radio", { name: "Clawlings" })
    .evaluate((radio) => radio === document.activeElement);
  // One tab stop: Tab leaves the group for the next, the Clawling's body.
  await page.keyboard.press("Tab");
  await releaseFrames(page);
  await expect(page.getByRole("radio", { name: "Dome" })).toBeFocused();
  expect(homeFocusedFirst).toBe(true);
  await page.getByRole("textbox", { name: "Name" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Runs on", level: 2 })).toBeVisible();
  await expect(page.getByText("Choose the subscription Viral runs on.")).toBeVisible();
  // Back keeps everything.
  await page.getByRole("button", { name: "Back to the picture" }).click();
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("Viral");
  await expect(page.getByRole("radio", { name: "Clawlings" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("F-472: focus a person moves into the Runs on step at once stays there when the step's own focus move comes late", async ({
  page,
}) => {
  await openFixture(page, ADMIN, "light");
  await page.keyboard.press("ControlOrMeta+n");
  await holdFrames(page);
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  const radios = page.getByRole("radiogroup", { name: "Subscriptions" }).getByRole("radio");
  await radios.first().focus();
  await releaseFrames(page);
  await expect(radios.first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(radios.nth(1)).toBeFocused();
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
});

test("F-472: with focus left alone, the Runs on step's heading takes it as the step changes", async ({
  page,
}) => {
  await openFixture(page, ADMIN, "light");
  await page.keyboard.press("ControlOrMeta+n");
  await holdFrames(page);
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  await releaseFrames(page);
  await expect(page.getByRole("heading", { name: "Runs on", level: 2 })).toBeFocused();
});

test("#531: Tab pressed right after New bot changes step stays where it went, on and back", async ({
  page,
}) => {
  await openFixture(page, ADMIN, "light");
  await page.getByTestId("plus").click();
  const name = page.getByRole("textbox", { name: "Name" });
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await name.fill("Viral");
  const heading = page.getByRole("heading", { name: "Runs on", level: 2 });
  await tabRightAfter(page, () => page.keyboard.press("Enter"), heading);
  await page.getByRole("button", { name: "Back to the picture" }).focus();
  await tabRightAfter(page, () => page.keyboard.press("Enter"), name);
  await expect(page.getByRole("button", { name: "Choose a job: Write my own" })).toBeFocused();
});

test("F-472: Create writes the bot on the account chosen, with its model and effort, then opens it", async ({
  page,
}) => {
  await openFixture(page, ADMIN, "light");
  await onEngine(page, { listed: true });
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("radio", { name: /^Codex/ }).click();
  await expect(page.getByTestId("model-select")).toHaveAccessibleName("Model: Codex picks");
  // A model with no levels offers no effort: Model takes the row.
  await page.getByTestId("model-select").click();
  await page.getByRole("menuitemradio", { name: "GPT B" }).click();
  await expect(page.getByTestId("effort-select")).toHaveCount(0);
  await page.getByTestId("create").click();
  await expect(newBot(page)).toHaveCount(0);
  const create = (await sent(page)).find((each) => each.type === "createBot");
  expect(create).toMatchObject({
    name: "Viral",
    account: "codex:codex",
    provider: "codex",
    model: "gpt-b",
    effort: null,
  });
  // The picture was left as it was: none is sent, and the bot's id chooses its Clawling.
  expect(create!.avatar).toBeNull();
  await expect(
    page.getByTestId("bot-list").getByRole("button", { name: /^Viral(,|$)/ }),
  ).toBeVisible();
});

test("F-476: below admin there are no labels: accounts are told apart by their ids; nothing that would do nothing is offered", async ({
  page,
}) => {
  await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&access=read`, "light");
  // On the read tier there is no "+".
  await expect(page.getByTestId("plus")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+n");
  await expect(newBot(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await expect(settings.getByRole("button", { name: /^OpenAI · work, / })).toBeVisible();
  await expect(settings.getByRole("button", { name: /^OpenAI · home, / })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Connect an account" })).toHaveCount(0);
  await settings.getByRole("button", { name: /^OpenAI · work, / }).click();
  await expect(settings.getByRole("button", { name: "Disconnect…" })).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Edit label" })).toHaveCount(0);
  // Escape goes back to the accounts, a second closes Settings, and ⌘, opens it again on its
  // first section.
  await page.keyboard.press("Escape");
  await expect(settings.getByRole("heading", { name: "Accounts", level: 3 })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settings.getByRole("heading", { name: "General", level: 3 })).toBeVisible();
});

test("#450: a Disconnect confirmation is refused when another gateway names itself on the same target", async ({
  page,
}) => {
  await openFixture(page, ADMIN, "light");
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await settings.getByRole("button", { name: /^OpenAI · Work, / }).click();
  await settings.getByRole("button", { name: "Disconnect…" }).click();
  // A reconnect answered by another gateway at the same address: same target, another identity.
  await page.evaluate(() =>
    (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: "another-gateway" },
    })),
  );
  await page
    .getByRole("alertdialog", { name: "Disconnect OpenAI · Work?" })
    .getByRole("button", { name: "Disconnect" })
    .click();
  await expect(settings.getByTestId("b-announcer")).toHaveText(
    "This change was made for another gateway, so nothing was sent.",
  );
  const accounts = await page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { getState: () => ClawtrateState } }).clawtrateFixture
      .getState()
      .accounts.accounts.map((each) => each.id),
  );
  expect(accounts).toContain("openai:work");
});

test("F-476: Disconnect asks first, with focus on Cancel; Escape closes the confirmation alone", async ({
  page,
}) => {
  await openFixture(page, ADMIN, "light");
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  await settings.getByRole("button", { name: /^OpenAI · Work, / }).click();
  await expect(settings.getByTestId("account-facts")).toContainText("Used byMarlow, Otto (locked)");
  await settings.getByRole("button", { name: "Disconnect…" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Disconnect OpenAI · Work?" });
  await expect(confirm).toHaveAccessibleDescription(
    "Marlow and Otto use it. They show No account until you choose another, and Clawtrate doesn't start them until then. Your gateway removes the sign-in.",
  );
  await expect(confirm.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(settings.first()).toBeVisible();
  // A label already used by the provider is refused, and the field says why.
  await settings.getByRole("button", { name: "Edit label" }).click();
  await settings.getByRole("textbox", { name: "Label" }).fill("home");
  await settings.getByRole("button", { name: "Save" }).click();
  await expect(settings.getByRole("textbox", { name: "Label" })).toHaveAttribute(
    "aria-invalid",
    "true",
  );
  await expect(settings.locator("#b-relabel-error")).toHaveText(
    "Another OpenAI account is called Home. Choose a different label.",
  );
});

test.describe("phone", () => {
  test.use(contextFor(PHONE, "light"));
  test("F-034: on a phone New bot is a sheet over the screen, and Settings opens on its list", async ({
    page,
  }) => {
    await openFixture(page, ADMIN, "light");
    await page.keyboard.press("ControlOrMeta+n");
    const sheet = newBot(page);
    await expect(sheet).toBeVisible();
    const box = (await sheet.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(388);
    expect(box.height).toBeGreaterThan(780);
    await page.keyboard.press("Escape");
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible();
    await settings.getByRole("button", { name: "Accounts", exact: true }).click();
    await expect(page.getByRole("navigation", { name: "Settings" })).toBeHidden();
    await settings.getByRole("button", { name: "Back to settings" }).click();
    await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible();
    await settle(page);
  });
});

/** Change the fixture's state, as the engine would. */
const change = (page: Page, run: string) =>
  page.evaluate((body) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (change: (state: unknown) => unknown) => void };
      }
    ).clawtrateFixture;
    fixture.setState(new Function("state", body) as (state: unknown) => unknown);
  }, run);

/** New bot's Runs on step with OpenAI · Work chosen. */
async function newBotOnWork(page: Page, query: string) {
  await openFixture(page, query, "light");
  await onEngine(page, { listed: true });
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("radio", { name: /^Codex/ }).click();
}

test("F-478: a menu that lost focus to the page never takes it back from the control Tab moved to", async ({
  page,
}) => {
  await openFixture(page, `${ADMIN}&panel=open&tab=settings`, "light");
  await page.getByTestId("model-select").click();
  const menu = page.getByRole("menu", { name: "Model" });
  await page.keyboard.press("End");
  await expect(menu.locator(".menu-item").last()).toBeFocused();
  // Focus goes from the row to the page with no blur reaching the menu, as when its focused row
  // is removed.
  await page.evaluate(() => {
    window.addEventListener("focusout", (event) => event.stopImmediatePropagation(), {
      capture: true,
      once: true,
    });
    (document.activeElement as HTMLElement).blur();
  });
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  // Tab moves focus to another control; then the menu's rows change.
  await page.keyboard.press("Tab");
  const moved = await page.evaluate(() => {
    const active = document.activeElement as HTMLElement;
    active.dataset.movedHere = "1";
    return active !== document.body && !active.closest('[role="menu"]');
  });
  expect(moved).toBe(true);
  await change(
    page,
    `return { ...state, accounts: { ...state.accounts, models: state.accounts.models.filter((m) => m.id !== "gpt-5.5-mini") } };`,
  );
  await expect(menu.getByRole("menuitemradio", { name: "gpt-5.5-mini" })).toHaveCount(0);
  await expect(page.locator('[data-moved-here="1"]')).toBeFocused();
});

/** Type a model id through "Use another model…". */
async function typeModel(page: Page, id: string) {
  await page.getByTestId("model-select").click();
  await page.getByRole("menuitem", { name: "Use another model…" }).click();
  await page.getByRole("textbox", { name: "Model id" }).fill(id);
  await page.getByRole("button", { name: "Use", exact: true }).click();
}

test("F-533: New bot takes a model id typed in, says only that it was typed in, and creates the bot on it", async ({
  page,
}) => {
  await newBotOnWork(page, ADMIN);
  const select = page.getByTestId("model-select");
  await select.click();
  const menu = page.getByRole("menu", { name: "Model" });
  const other = menu.getByRole("menuitem", { name: "Use another model…" });
  await expect(other).toHaveAccessibleDescription("Type its id");
  await other.click();
  await expect(menu).toHaveCount(0);
  const field = page.getByRole("textbox", { name: "Model id" });
  await expect(field).toBeFocused();
  // Nothing typed, and an account named with @, are refused where they are typed.
  await page.getByRole("button", { name: "Use", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Type a model id.");
  await field.fill("gpt-9@codex:codex");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("A model id has no spaces and no @.");
  // Escape leaves the field alone, not the dialog.
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(newBot(page)).toBeVisible();
  await expect(select).toBeFocused();
  await expect(select).toHaveAccessibleName("Model: Codex picks");
  // The provider's own prefix is dropped.
  await typeModel(page, "codex/gpt-9-preview");
  await expect(select).toHaveAccessibleName("Model: gpt-9-preview");
  await expect(select).toBeFocused();
  await expect(page.getByTestId("model-typed-line")).toHaveText("gpt-9-preview was typed in.");
  await expect(page.getByTestId("effort-select")).toHaveCount(0);
  // It has a checked row of its own.
  await select.click();
  await expect(menu.getByRole("menuitemradio", { name: "gpt-9-preview" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  expect(await page.getByTestId("new-bot").innerText()).not.toMatch(
    /isn't in|doesn't offer|not in the gateway|isn't available/i,
  );
  await page.getByTestId("create").click();
  expect((await sent(page)).find((each) => each.type === "createBot")).toMatchObject({
    account: "codex:codex",
    provider: "codex",
    model: "gpt-9-preview",
    effort: null,
  });
});

test("F-533: what was typed for one provider goes when another provider's account is chosen", async ({
  page,
}) => {
  await newBotOnWork(page, ADMIN);
  await page.getByTestId("model-select").click();
  await page.getByRole("menuitem", { name: "Use another model…" }).click();
  const field = page.getByRole("textbox", { name: "Model id" });
  await field.fill("gpt 9");
  await page.getByRole("button", { name: "Use", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("A model id has no spaces and no @.");
  await field.fill("gpt-9-preview");
  // Another agent's account, with the field still open: the field, its text and its error go,
  // and its one model is said in words.
  await page.getByRole("radio", { name: /^Claude Code/ }).click();
  await expect(field).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByTestId("model-plain")).toHaveText("Claude Code picks");
  await page.getByRole("radio", { name: /^Codex/ }).click();
  await page.getByTestId("model-select").click();
  await page.getByRole("menuitem", { name: "Use another model…" }).click();
  await expect(field).toHaveValue("");
  await page.getByRole("button", { name: "Cancel" }).click();
  // A note for an id typed under one agent goes too.
  await typeModel(page, "gpt-9-preview");
  await expect(page.getByTestId("model-typed-line")).toBeVisible();
  await page.getByRole("radio", { name: /^Claude Code/ }).click();
  await expect(page.getByTestId("model-typed-line")).toHaveCount(0);
  await page.getByTestId("create").click();
  expect((await sent(page)).find((each) => each.type === "createBot")).toMatchObject({
    provider: "claude",
    model: "default",
  });
});

test("F-533: an id the bridge would refuse is refused where it is typed, and nothing is sent", async ({
  page,
}) => {
  await openFixture(page, `${ADMIN}&panel=open&tab=settings`, "light");
  await page.getByTestId("model-select").click();
  await page.getByRole("menuitem", { name: "Use another model…" }).click();
  const field = page.getByRole("textbox", { name: "Model id" });
  await field.fill("gpt\u007f9");
  await page.getByRole("button", { name: "Use", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("A model id can't hold control characters.");
  await expect(field).toBeVisible();
  expect((await sent(page)).filter((each) => each.type === "setBotModel")).toEqual([]);
});

test("F-476: on admin two unlabelled accounts of one provider read differently, by their ids, in New bot and Settings", async ({
  page,
}) => {
  await openFixture(page, `${ADMIN}&labels=none`, "light");
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  const group = page.getByRole("radiogroup", { name: "Subscriptions" });
  const work = group.getByRole("radio", { name: /^OpenAI openai:work, / });
  const home = group.getByRole("radio", { name: /^OpenAI openai:home, / });
  await expect(work).toContainText("openai:work");
  await expect(home).toContainText("openai:home");
  await expect(page.getByTestId("unlabelled-hint")).toContainText("named by its id");
  const titles = await group.locator(".b-choice-title").allInnerTexts();
  expect(new Set(titles).size).toBe(titles.length);
  await page.keyboard.press("Escape");
  // Settings › Accounts: the rows read differently too, by the plain end of the id, and an
  // account's page offers a label.
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Accounts", exact: true }).click();
  const rows = await settings.locator(".settings-account-rows .b-choice-text").allInnerTexts();
  expect(new Set(rows).size).toBe(rows.length);
  expect(rows.join(" ")).not.toContain("openai:");
  await settings.locator('[data-account="openai:home"]').click();
  await settings.getByRole("button", { name: "Add a label" }).click();
  const field = settings.getByRole("textbox", { name: "Label" });
  await expect(field).toBeFocused();
  await field.fill("Home");
  await field.press("Enter");
  await expect(settings.getByRole("heading", { name: "OpenAI · Home", level: 3 })).toBeVisible();
});

test("F-476: two accounts that share a label, whatever its case, are told apart by their ids", async ({
  page,
}) => {
  await openFixture(page, `${ADMIN}&labels=same`, "light");
  await page.keyboard.press("ControlOrMeta+n");
  await page.getByRole("textbox", { name: "Name" }).fill("Viral");
  await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
  await page.getByRole("button", { name: "Next" }).click();
  const group = page.getByRole("radiogroup", { name: "Subscriptions" });
  await expect(group.getByRole("radio", { name: /^OpenAI · Work openai:work, / })).toBeVisible();
  await expect(group.getByRole("radio", { name: /^OpenAI · work openai:home, / })).toBeVisible();
  // xAI's label is its own: no id.
  await expect(group.getByRole("radio", { name: /^xAI · Personal, / })).toBeVisible();
});

/** Gives OpenAI's two accounts these labels. */
const labelsOf = (page: Page, home: string, work: string) =>
  change(
    page,
    `return { ...state, accounts: { ...state.accounts, accounts: state.accounts.accounts.map((a) => a.id === "openai:home" ? { ...a, label: ${JSON.stringify(home)} } : a.id === "openai:work" ? { ...a, label: ${JSON.stringify(work)} } : a) } };`,
  );

/** Each OpenAI id in the Runs on step: its own line, wholly inside its title. */
const idsShown = (page: Page) =>
  newBot(page)
    .locator('[data-value^="openai:"] .b-choice-id')
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const id = node.getBoundingClientRect();
        const title = node.closest(".b-choice-title")!.getBoundingClientRect();
        return {
          text: node.textContent,
          inside: id.left >= title.left - 0.5 && id.right <= title.right + 0.5,
        };
      }),
    );

for (const size of [WIDE, PHONE]) {
  test.describe(`names at ${size.name}`, () => {
    test.use(contextFor(size, "light"));

    test("F-476: labels that read the same, in spaces or case, show each account's id", async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "light");
      await labelsOf(page, "My  plan", "my plan");
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      expect(await idsShown(page)).toEqual([
        { text: "openai:work", inside: true },
        { text: "openai:home", inside: true },
      ]);
      // Settings → Accounts tells them apart by the plain end of each id, never the id.
      await page.keyboard.press("Escape");
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      if (await settings.getByRole("button", { name: "Accounts", exact: true }).isVisible())
        await settings.getByRole("button", { name: "Accounts", exact: true }).click();
      await expect(
        settings.getByRole("button", { name: /^OpenAI · My plan · home, / }),
      ).toBeVisible();
      await expect(
        settings.getByRole("button", { name: /^OpenAI · my plan · work, / }),
      ).toBeVisible();
    });

    test("F-476: a long shared label gives way; each id stays whole on its own line", async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "light");
      await labelsOf(page, "W".repeat(32), "W".repeat(32));
      await page.keyboard.press("ControlOrMeta+n");
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      expect(await idsShown(page)).toEqual([
        { text: "openai:work", inside: true },
        { text: "openai:home", inside: true },
      ]);
    });
  });
}

test("a read-only connection shows a bot's settings with every value, and changes nothing", async ({
  page,
}) => {
  await openFixture(
    page,
    `gateway=on&scene=main&${OTTO_DISK}&panel=open&tab=settings&access=read`,
    "light",
  );
  await onEngine(page, { listed: true });
  const settings = page.getByTestId("bot-settings");
  await expect(settings.getByRole("button", { name: /^Runs on, Codex\b/ })).toBeVisible();
  await expect(page.getByTestId("model-select")).toBeDisabled();
  await expect(page.getByTestId("model-select")).toHaveAccessibleName("Model: Codex picks");
  await expect(page.getByTestId("effort-select")).toBeDisabled();
  await expect(page.getByTestId("bot-ask-first-switch")).toBeDisabled();
  await expect(settings.getByRole("button", { name: "Change account" })).toHaveCount(0);
});

test("F-480: Change model settled as the person moves to another bot leaves focus with them, not on that bot's model", async ({
  page,
}) => {
  await openFixture(page, `gateway=on&scene=not-run-api-key&${OTTO_DISK}&access=admin`, "light");
  await holdFrames(page);
  await page.getByTestId("turn-error").getByRole("button", { name: "Change model" }).click();
  const model = page.getByTestId("model-select");
  await expect(model).toBeEnabled();
  const pip = page.getByTestId("bot-list").getByRole("button", { name: /^Pip(,|$)/ });
  await pip.click();
  await expect(page.getByTestId("bot-settings")).toContainText("Pip");
  await releaseFrames(page);
  await expect(pip).toBeFocused();
  await expect(model).not.toBeFocused();
});
