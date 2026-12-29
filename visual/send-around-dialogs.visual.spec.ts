// Where a send still goes out (#7075): the keys of the message box act on nothing behind a dialog, and
// act as they did once it has closed, beside what is no dialog over the chat, in a team's chat, with
// a card waiting, and in a second window. The dialog itself is in accounts-behaviour.visual.spec.ts.
import { test, type Page } from "@playwright/test";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  pressRowSettled,
  settle,
  SIZES,
} from "./fixture.ts";
import { edit, rail, sent, view } from "./apps-helpers.ts";
import { openTeamChat } from "./open-chat-helpers.ts";
import { SCENES } from "./open-chat-scenes.ts";

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

const CHAT = `${OTTO_DISK}&access=admin&panel=closed`;
const DRAFT = "Clear the old logs too.";

const box = (page: Page) => page.getByTestId("composer-input");
const newBot = (page: Page) => page.getByTestId("new-bot");
const palette = (page: Page) => page.getByTestId("search-palette");
const work = (page: Page) => page.getByTestId("work-panel");
const dictation = (page: Page) => page.getByRole("group", { name: "Dictation" });

async function openNewBot(page: Page) {
  await page.keyboard.press("ControlOrMeta+n");
  await expect(newBot(page).getByRole("textbox", { name: "Name" })).toBeFocused();
}

/** ⌘Return where the keyboard is, or Return in the message box. */
const KEYS = [
  ["⌘Return", (page: Page) => page.keyboard.press("ControlOrMeta+Enter")],
  ["Return in the message box", (page: Page) => box(page).press("Enter")],
] as const;

/** The draft went out, once. */
async function wentOnce(page: Page) {
  await expect.poll(async () => (await sent(page, "sendMessage")).length).toBe(1);
  await expect(box(page)).toHaveValue("");
  await settle(page);
  expect(await sent(page, "sendMessage")).toMatchObject([{ text: DRAFT }]);
}

test("#7463: Command-Return in the sidebar task menu leaves the draft unsent", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
  });
  await openFixture(page, `gateway=on&scene=main&${CHAT}`);
  await box(page).fill(DRAFT);
  const title = "Disk almost full on the media box";
  await page.getByTestId("task").filter({ hasText: title }).first().hover();
  await page.getByRole("button", { name: `More for ${title}` }).click();
  const menu = page.getByRole("menu", { name: title });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Meta+Enter");
  await settle(page);
  expect(await sent(page, "sendMessage")).toEqual([]);
  await expect(box(page)).toHaveValue(DRAFT);
});

test("#7463: the menu keeps the window's shortcuts until Escape returns them to the chat", async ({
  page,
}) => {
  await openFixture(page, `gateway=on&scene=main&${CHAT}&sort=manual`);
  await box(page).fill(DRAFT);
  await page.getByRole("button", { name: /^Sort bots/ }).click();
  const menu = page.getByRole("menu", { name: "Sort bots" });
  const focused = menu.locator(":focus");
  await expect(focused).toHaveCount(1);
  for (const key of ["i", "f", "n", "k", "\\", "[", "/", "2"]) {
    await page.keyboard.press(`ControlOrMeta+${key}`);
    await settle(page);
    await expect(focused, key).toHaveCount(1);
    await expect(work(page)).toHaveCount(0);
  }
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(page.locator(".title-pill-name")).toHaveText("Otto");
  await page.keyboard.press("ControlOrMeta+Enter");
  await wentOnce(page);
});

test("#7463: Control-Tab closes the menu without switching bots on the same press", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${CHAT}`);
  await page.getByRole("button", { name: /^Sort bots/ }).click();
  const menu = page.getByRole("menu", { name: "Sort bots" });
  await expect(menu.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Control+Tab");
  await expect(menu).toHaveCount(0);
  await expect(page.locator(".title-pill-name")).toHaveText("Otto");
  await page.keyboard.press("Control+Tab");
  await expect(page.locator(".title-pill-name")).toHaveText("Juniper");
});

for (const text of ["Ask @", "/"])
  test(`#7463: Command-Return still sends with the ${text.at(-1)} list beside the field`, async ({
    page,
  }) => {
    await openFixture(page, `gateway=on&scene=composer&${CHAT}`);
    await box(page).pressSequentially(text);
    await expect(page.getByRole("listbox")).toBeVisible();
    await expect(box(page)).toBeFocused();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(box(page)).toHaveValue("");
    expect(await sent(page, "sendMessage")).toMatchObject([{ text }]);
  });

/** Opened over the chat, then closed. */
const CLOSED = [
  {
    what: "New bot closed with Escape",
    query: `gateway=on&scene=main&${CHAT}`,
    async openAndClose(page: Page) {
      await openNewBot(page);
      await page.keyboard.press("Escape");
      await expect(newBot(page)).toHaveCount(0);
    },
  },
  {
    what: "New bot closed with its Close",
    query: `gateway=on&scene=main&${CHAT}`,
    async openAndClose(page: Page) {
      await openNewBot(page);
      await newBot(page).getByRole("button", { name: "Close", exact: true }).click();
      await expect(newBot(page)).toHaveCount(0);
    },
  },
  {
    what: "a menu closed with Escape",
    query: `scene=main&${CHAT}&sort=manual`,
    async openAndClose(page: Page) {
      await page.getByRole("button", { name: /^Sort bots/ }).click();
      await expect(page.getByRole("menu", { name: "Sort bots" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    },
  },
  {
    what: "Search closed with Escape",
    query: `scene=composer&${CHAT}&search=on`,
    async openAndClose(page: Page) {
      await page.keyboard.press("ControlOrMeta+k");
      await expect(palette(page).getByRole("combobox", { name: "Search" })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(palette(page)).toHaveCount(0);
    },
  },
];
for (const { what, query, openAndClose } of CLOSED)
  for (const [key, press] of KEYS)
    test(`#7075: right after ${what}, ${key} sends the draft once`, async ({ page }) => {
      await openFixture(page, query);
      await box(page).fill(DRAFT);
      await openAndClose(page);
      await press(page);
      await wentOnce(page);
    });

/** Open beside the chat, with the keyboard in it, and no dialog over the chat. */
const BESIDE = [
  {
    what: "the side panel",
    query: `scene=main&${OTTO_DISK}&access=admin&panel=open`,
    async open(page: Page) {
      await work(page).getByRole("tab", { name: "Details" }).click();
      await expect(work(page)).not.toHaveAttribute("role", "dialog");
    },
  },
  {
    what: "a file's preview",
    query: `scene=artifact-pane&${CHAT}`,
    async open(page: Page) {
      await pressRowSettled(
        page
          .getByTestId("bot-file")
          .filter({ has: page.getByText("disk_sizes.py", { exact: true }) })
          .locator(".bot-file-open"),
      );
      await expect(page.getByTestId("artifact-reader")).toHaveAttribute("data-state", "content");
      await page.getByTestId("artifact-wide").focus();
    },
  },
  {
    what: "an app",
    query: `scene=main&${OTTO_DISK}&apps=some`,
    async open(page: Page) {
      await rail(page).getByRole("button", { name: "Workouts", exact: true }).click();
      await edit(page).click();
      await expect(view(page)).toBeVisible();
      await expect(box(page)).toBeFocused();
    },
    focus: (page: Page) => page.getByRole("separator", { name: "Chat width" }).focus(),
  },
  {
    what: "the update's popover",
    query: `scene=main&${CHAT}&updates=offered`,
    async open(page: Page) {
      await page.locator(".update-button:visible").click();
      const panel = page.locator('[data-testid="update-panel"]:popover-open');
      await expect(panel.getByRole("button", { name: "Download" })).toBeFocused();
    },
  },
];
for (const { what, query, open, focus } of BESIDE)
  for (const [key, press] of KEYS)
    test(`#7075: with ${what} open beside the chat, ${key} sends the draft once`, async ({
      page,
    }) => {
      await openFixture(page, query);
      // An app brings its own chat: the draft is written there.
      if (!focus) await box(page).fill(DRAFT);
      await open(page);
      if (focus) {
        await box(page).fill(DRAFT);
        await focus(page);
      }
      await press(page);
      await wentOnce(page);
    });

for (const [key, press] of KEYS)
  test(`#7075: in a bot team's chat, after New bot closed, ${key} sends the draft once`, async ({
    page,
  }) => {
    await openTeamChat(page, SCENES.closing().scene());
    await box(page).fill(DRAFT);
    await openNewBot(page);
    await page.keyboard.press("Escape");
    await expect(newBot(page)).toHaveCount(0);
    await press(page);
    await wentOnce(page);
  });

test("#7075: with an approval waiting in the chat, ⌘Return outside its card sends the draft once and decides nothing", async ({
  page,
}) => {
  await openFixture(page, "scene=approval-pending&panel=closed");
  const card = page.getByTestId("approval-card");
  await expect(card).toHaveAttribute("data-state", "pending");
  await box(page).fill(DRAFT);
  await page.getByTestId("transcript").focus();
  await page.keyboard.press("ControlOrMeta+Enter");
  await wentOnce(page);
  expect(await sent(page, "resolveApproval")).toEqual([]);
  await expect(card).toHaveAttribute("data-state", "pending");
});

test("#7075: with a question waiting in the chat, ⌘Return outside its card sends the words typed since once, as its answer", async ({
  page,
}) => {
  await openFixture(page, "scene=question-single&panel=closed");
  await expect(page.getByTestId("question-card")).toHaveAttribute("data-state", "pending");
  await expect(box(page)).toHaveAttribute("placeholder", "Type your answer, or pick one above");
  await box(page).fill(DRAFT);
  await page.getByTestId("transcript").focus();
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect.poll(async () => (await sent(page, "answerQuestion")).length).toBe(1);
  await expect(box(page)).toHaveValue("");
  await settle(page);
  expect(await sent(page, "answerQuestion")).toHaveLength(1);
  expect(await sent(page, "sendMessage")).toEqual([]);
});

test("#7075: while Dictate listens, Escape closes New bot alone, and the next one stops the recording", async ({
  page,
}) => {
  await openFixture(page, `gateway=on&scene=main&${CHAT}&speech=words`);
  await box(page).fill(DRAFT);
  await page.getByTestId("dictate").click();
  await expect(dictation(page)).toBeVisible();
  await openNewBot(page);
  await page.keyboard.press("Escape");
  await expect(newBot(page)).toHaveCount(0);
  await expect(dictation(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dictation(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue(DRAFT);
  expect(await sent(page, "sendMessage")).toEqual([]);
});

test("#7075: with the side panel open, Escape stops a Dictate recording", async ({ page }) => {
  await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=open&speech=words`);
  await box(page).fill(DRAFT);
  await page.getByTestId("dictate").click();
  await expect(dictation(page)).toBeVisible();
  await work(page).getByRole("tab", { name: "Details" }).focus();
  await page.keyboard.press("Escape");
  await expect(dictation(page)).toHaveCount(0);
  await expect(box(page)).toHaveValue(DRAFT);
});

test("#7075: New bot open in one window keeps nothing from a second window's chat", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  for (const each of [page, other]) await openFixture(each, `gateway=on&scene=main&${CHAT}`);
  await openNewBot(page);
  await box(other).fill(DRAFT);
  await other.getByTestId("transcript").focus();
  await other.keyboard.press("ControlOrMeta+Enter");
  await wentOnce(other);
  await expect(newBot(page)).toBeVisible();
  expect(await sent(page, "sendMessage")).toEqual([]);
  await other.close();
});
