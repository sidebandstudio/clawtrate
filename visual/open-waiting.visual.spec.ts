// "Open Clawtrate" in Slack or Discord (#4187), as the window takes it: the one request that waits
// opens at its card, of several the sidebar's Needs you shows, and where nothing waits or the person
// would lose something the app stays as it was. At 1440 and at phone width. The requests are the
// fixture's (apps/desktop/src/fixture/service-waits.ts), and nothing here is a picture.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { holdFrames, releaseFrames } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  settingsPage,
  settle,
  showList,
  SIZES,
} from "./fixture.ts";

type Host = {
  clawtrateFixture: {
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    openLink(raw: string): void;
    sent: BridgeCommand[];
  };
  listRead?: ClawtrateState["discovery"]["tasksRead"];
};

const ENGINE = `scene=main&${OTTO_DISK}&access=admin&panel=closed&engine=on`;

const openLink = (page: Page) =>
  page.evaluate(() => (window as unknown as Host).clawtrateFixture.openLink("clawtrate://open"));

/** Puts a question in as many tasks as `count`, the first the longest waiting. */
const ask = (page: Page, count: number) =>
  page.evaluate((count) => {
    let asked = 0;
    (window as unknown as Host).clawtrateFixture.setState((state) => ({
      ...state,
      tasksByBot: Object.fromEntries(
        Object.entries(state.tasksByBot).map(([botId, tasks]) => [
          botId,
          tasks.map((task) => {
            if (asked === count) return task;
            asked += 1;
            return {
              ...task,
              status: "waiting" as const,
              asking: {
                requestId: `question-${asked}`,
                kind: "question" as const,
                prompt: `Is step ${asked} done?`,
                createdAt: asked,
              },
            };
          }),
        ]),
      ),
    }));
    return asked;
  }, count);

/** As many devices as `count` wait to be let in: the question about the first opens by itself. */
const join = async (page: Page, count = 1) => {
  await page.evaluate(
    ({ count, now }) =>
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        joining: {
          letIn: true,
          requests: Array.from({ length: count }, (_, at) => ({
            id: `join-${at}`,
            codeId: `code-${at}`,
            name: `MacBook ${at + 1}`,
            askedAt: now,
            expiresAt: now + 8 * 60_000,
          })),
        },
      })),
    { count, now: NOW.getTime() },
  );
  await expect(joinQuestion(page)).toBeVisible();
};
const joinQuestion = (page: Page) => page.getByTestId("join-question");
const joinRows = (page: Page) => page.getByTestId("rail-needs-you").getByTestId("rail-join");
const closeJoin = async (page: Page) => {
  await joinQuestion(page).getByRole("button", { name: "Close" }).click();
  await expect(joinQuestion(page)).toHaveCount(0);
};
/** The answers sent to a device that waits to be let in. */
const joinAnswers = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Host).clawtrateFixture.sent.filter(({ type }) => type === "answerJoin"),
  );

/** The task list isn't read yet, or it is again. */
const listRead = (page: Page, read: boolean) =>
  page.evaluate((read) => {
    const host = window as unknown as Host;
    host.clawtrateFixture.setState((state) => {
      host.listRead ??= state.discovery.tasksRead;
      return {
        ...state,
        discovery: { ...state.discovery, tasksRead: read ? host.listRead! : null },
      };
    });
  }, read);

const card = (page: Page) => page.getByTestId("transcript").getByTestId("service-card");
const needs = (page: Page) => page.getByTestId("rail-needs-you").getByTestId("rail-need");
const chatOf = (page: Page) => page.locator(".title-pill-name").filter({ visible: true });
const composer = (page: Page) => page.locator(".composer-input");

async function settingsOpen(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settingsPage(page).first()).toBeVisible();
}

/** The card has the keyboard and is on screen. */
async function atCard(page: Page) {
  await expect(card(page)).toBeInViewport();
  await expect(card(page).locator(":focus")).toHaveCount(1);
}

/** Every request is listed, the first with the keyboard, and it is on screen. */
async function atList(page: Page, count: number) {
  await expect(needs(page)).toHaveCount(count);
  await expect(needs(page).first()).toBeFocused();
  await expect(needs(page).first()).toBeInViewport();
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`Open Clawtrate at ${size.name}`, () => {
    test.use({ ...contextFor(size), reducedMotion: "reduce" });

    /** Pip's chat, from the list. */
    const openPip = async (page: Page) => {
      await showList(page);
      const pip = page.locator('.bot[data-bot="pip"]');
      await pip.click();
      // At phone width the first press shows the bot's tasks.
      if (size.phone) await pip.click();
      await expect(chatOf(page)).toHaveText("Pip");
    };

    test("#4187: one request opens in its task at its card, over Settings, and another chat's draft is kept", async ({
      page,
    }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await openPip(page);
      await composer(page).fill("Water the ferns");
      await settingsOpen(page);
      await openLink(page);
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(chatOf(page)).toHaveText("Otto");
      await atCard(page);
      await openPip(page);
      await expect(composer(page)).toHaveValue("Water the ferns");
    });

    test("#4187: one request in the chat under Settings closes Settings and is at its card", async ({
      page,
    }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await settingsOpen(page);
      await openLink(page);
      await expect(settingsPage(page)).toHaveCount(0);
      await atCard(page);
      // Again from the chat itself, with the keyboard elsewhere in it.
      await composer(page).focus();
      await openLink(page);
      await atCard(page);
    });

    test("#4187: of several, the whole list shows in place of Settings, with the keyboard on its first row", async ({
      page,
    }) => {
      await openFixture(page, ENGINE);
      expect(await ask(page, 5)).toBe(5);
      await settingsOpen(page);
      await openLink(page);
      await expect(settingsPage(page)).toHaveCount(0);
      await atList(page, 5);
      await expect(needs(page).first()).toContainText("Is step 1 done?");
    });

    test("#4187: of several, the list shows in place of Routines and of a search for a bot", async ({
      page,
    }) => {
      await openFixture(page, ENGINE);
      await ask(page, 5);
      await showList(page);
      await page.locator("#bots-rail").getByRole("button", { name: "Routines" }).click();
      await expect(chatOf(page)).toHaveCount(0);
      await openLink(page);
      await atList(page, 5);
      if (!size.phone) await expect(chatOf(page)).toHaveText("Otto");
      await page.keyboard.press("ControlOrMeta+Shift+f");
      await page.getByRole("textbox", { name: "Search bots" }).fill("pip");
      await expect(needs(page)).toHaveCount(0);
      await openLink(page);
      await atList(page, 5);
    });

    test("#4187: with nothing waiting, Settings stays as it was", async ({ page }) => {
      await openFixture(page, ENGINE);
      await settingsOpen(page);
      await openLink(page);
      await settle(page);
      await expect(settingsPage(page).first()).toBeVisible();
    });

    test("#4187: words typed in Settings and not saved stay, and once they are let go the link opens what waits", async ({
      page,
    }) => {
      await openFixture(page, `gateway=on&scene=main&${OTTO_DISK}&panel=closed&access=admin`);
      await ask(page, 2);
      await settingsOpen(page);
      const settings = settingsPage(page);
      await settings.getByRole("button", { name: "Accounts", exact: true }).click();
      await settings.getByRole("button", { name: /^OpenAI · Work, / }).click();
      await settings.getByRole("button", { name: "Edit label" }).click();
      const label = settings.getByRole("textbox", { name: "Label" });
      await label.fill("Studio");
      // The window left for Slack and come back to: the field has the keyboard a second time.
      await label.blur();
      await label.focus();
      await openLink(page);
      await settle(page);
      await expect(label).toHaveValue("Studio");
      await expect(label).toBeFocused();
      await settings.getByRole("button", { name: "Cancel" }).click();
      await openLink(page);
      await expect(settings).toHaveCount(0);
      await atList(page, 2);
    });

    test("#4187: an open dialog stays", async ({ page }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await openPip(page);
      await page.keyboard.press("ControlOrMeta+k");
      await expect(page.locator("dialog[open]")).toHaveCount(1);
      await openLink(page);
      await settle(page);
      await expect(page.locator("dialog[open]")).toHaveCount(1);
      await expect(chatOf(page)).toHaveText("Pip");
    });

    test("#4187: beside a device that waits to be let in, one request shows the list with the keyboard on it, and nothing is answered", async ({
      page,
    }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await openPip(page);
      await join(page);
      // The question is open: it stays, and nothing under it changes.
      await openLink(page);
      await settle(page);
      await expect(joinQuestion(page)).toBeVisible();
      await expect(chatOf(page)).toHaveText("Pip");
      // The closed question's frame waits until the link has put the keyboard on the request, and
      // then leaves it there (#531).
      await holdFrames(page);
      await closeJoin(page);
      await openLink(page);
      await expect(needs(page).first()).toBeFocused();
      await releaseFrames(page);
      await atList(page, 1);
      await expect(joinRows(page)).toBeInViewport();
      await expect(joinQuestion(page)).toHaveCount(0);
      await page.keyboard.press("Enter");
      await expect(chatOf(page)).toHaveText("Otto");
      await expect(card(page)).toBeInViewport();
      expect(await joinAnswers(page)).toEqual([]);
    });

    test("#4187: with only a device that waits to be let in, its row has the keyboard, and no key answers it", async ({
      page,
    }) => {
      await openFixture(page, ENGINE);
      await join(page);
      await closeJoin(page);
      await settingsOpen(page);
      await openLink(page);
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(joinRows(page)).toBeFocused();
      await expect(joinRows(page)).toBeInViewport();
      await expect(joinQuestion(page)).toHaveCount(0);
      await page.keyboard.press("Enter");
      await expect(joinQuestion(page)).toBeVisible();
      await page.keyboard.press("Enter");
      await openLink(page);
      await settle(page);
      await expect(joinQuestion(page)).toBeVisible();
      expect(await joinAnswers(page)).toEqual([]);
    });

    test("#4187: a link that comes before the list was read waits for it", async ({ page }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await openPip(page);
      await listRead(page, false);
      await openLink(page);
      await settle(page);
      await expect(chatOf(page)).toHaveText("Pip");
      await listRead(page, true);
      await expect(chatOf(page)).toHaveText("Otto");
      await atCard(page);
    });

    test("#4187: a chat opened while the list was still being read stays open", async ({
      page,
    }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await listRead(page, false);
      await openLink(page);
      await openPip(page);
      await listRead(page, true);
      await settle(page);
      await expect(chatOf(page)).toHaveText("Pip");
      // The next one is taken as ever.
      await openLink(page);
      await atCard(page);
    });
  });
}

test.describe("Open Clawtrate with the sidebar out of the way", () => {
  test.use({ ...contextFor(SIZES[0]!), reducedMotion: "reduce" });

  test("#4187: of several, a folded sidebar unfolds to show the list, also from under Settings", async ({
    page,
  }) => {
    await openFixture(page, ENGINE);
    await ask(page, 5);
    const rail = page.locator("#bots-rail");
    for (const over of [false, true]) {
      await page.keyboard.press("ControlOrMeta+b");
      await expect(rail).toHaveAttribute("data-width", "pictures");
      if (over) await settingsOpen(page);
      await openLink(page);
      await expect(rail).not.toHaveAttribute("data-width", "pictures");
      await atList(page, 5);
    }
  });

  test("#4187: devices that wait to be let in stay in sight above the request with the keyboard", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 520 });
    await openFixture(page, ENGINE);
    await ask(page, 5);
    await join(page, 3);
    await closeJoin(page);
    await page.locator("#bots-rail .bot").last().scrollIntoViewIfNeeded();
    await expect(joinRows(page).first()).not.toBeInViewport();
    await openLink(page);
    await atList(page, 5);
    await expect(joinRows(page)).toHaveCount(3);
    await expect(joinRows(page).first()).toBeInViewport();
  });

  test("#4187: of several, the Work drawer over the sidebar closes", async ({ page }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await openFixture(page, ENGINE.replace("panel=closed", "panel=open"));
    await ask(page, 5);
    await expect(page.locator("#bots-rail")).toHaveAttribute("inert", "");
    await openLink(page);
    await expect(page.locator("#bots-rail")).not.toHaveAttribute("inert", "");
    await atList(page, 5);
  });
});
