// "Open Clawtrate" in Slack or Discord (#4187), as the window takes it: the one request that waits
// opens at its card, of several the sidebar's Needs you shows, and where nothing waits or the person
// would lose something the app stays as it was. At 1440 and at phone width. The requests are the
// fixture's (apps/desktop/src/fixture/service-waits.ts), and nothing here is a picture.
import { test, type Locator, type Page } from "@playwright/test";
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
    getState(): ClawtrateState;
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

/** A link received in Settings is spent. It cannot open anything after Back either. */
async function linkInSettings(page: Page) {
  await settingsOpen(page);
  await openLink(page);
  await settle(page);
  const back = page.getByRole("button", { name: "Back to chats" });
  await expect(back).toBeVisible();
  await back.click();
  await expect(settingsPage(page)).toHaveCount(0);
}

/** The card has the keyboard and is on screen. */
async function atCard(page: Page) {
  await expect(card(page)).toBeInViewport();
  await expect(card(page).locator(":focus")).toHaveCount(1);
}

/** Nothing covers the card: `control`, in it, is what a click there reaches. */
async function inSight(control: Locator) {
  expect(
    await control.evaluate((control) => {
      const box = control.getBoundingClientRect();
      const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return control.contains(at) && !control.closest("[inert]");
    }),
  ).toBe(true);
}

const DISK = "agent:otto:disk-space";
const reader = (page: Page) => page.getByTestId("artifact-reader");
const whole = (page: Page) => page.locator("[data-covers-window]");
const question = (page: Page) => page.locator("#card-question-question-1");

/**
 * Otto's report in the whole window, and the one request that waits: a question in the chat beside
 * it, from the scene that asks one. With `fold`, the sidebar is folded while the file goes wide.
 */
async function wholeFileAsked(page: Page, fold: boolean) {
  await openFixture(page, `scene=run-question&${OTTO_DISK}&panel=closed`);
  const asked = await page.evaluate(
    (key) => (window as unknown as Host).clawtrateFixture.getState().transcripts[key]!.questions,
    DISK,
  );
  expect(asked).toHaveLength(1);
  await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&access=admin&panel=closed&engine=on`);
  if (fold) await page.keyboard.press("ControlOrMeta+b");
  const row = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText("disk-report.md", { exact: true }) })
    .locator(".bot-file-open");
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  await page.getByTestId("artifact-wide").click();
  await expect(whole(page)).toHaveCount(1);
  await page.evaluate(
    ({ key, asked }) =>
      (window as unknown as Host).clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...state.transcripts[key]!,
            questions: asked.map((card) => ({ ...card, id: "question-1", sessionKey: key })),
          },
        },
        tasksByBot: {
          ...state.tasksByBot,
          otto: state.tasksByBot.otto!.map((task) =>
            task.key === key
              ? {
                  ...task,
                  status: "waiting" as const,
                  asking: {
                    requestId: "question-1",
                    kind: "question" as const,
                    prompt: "Which disks?",
                    createdAt: 1,
                  },
                }
              : task,
          ),
        },
      })),
    { key: DISK, asked },
  );
  await settle(page);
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

    test("#6432: Open Clawtrate leaves the open draft and its keyboard in place", async ({
      page,
    }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await openPip(page);
      await composer(page).fill("Water the ferns");
      await openLink(page);
      await settle(page);
      await expect(chatOf(page)).toHaveText("Pip");
      await expect(composer(page)).toBeFocused();
      await expect(composer(page)).toHaveValue("Water the ferns");
    });

    test("#6432: a request to start never focuses the later approval to post the reply", async ({
      page,
    }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await expect(card(page)).toBeVisible();
      // The list hasn't caught up with the transcript. Both stages have the same sequence number.
      await page.evaluate((key) => {
        (window as unknown as Host).clawtrateFixture.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((task) =>
              task.key === key && task.serviceWaits
                ? {
                    ...task,
                    serviceWaits: task.serviceWaits.map((wait) => ({
                      ...wait,
                      stands: "start" as const,
                    })),
                  }
                : task,
            ),
          },
        }));
      }, DISK);
      await expect(needs(page)).toContainText("hasn't started");
      await composer(page).focus();
      await openLink(page);
      await settle(page);
      await expect(card(page).locator(":focus")).toHaveCount(0);
    });

    test("#4187: a link in Settings leaves the chat and its draft in place", async ({ page }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await openPip(page);
      await composer(page).fill("Water the ferns");
      await linkInSettings(page);
      await expect(chatOf(page)).toHaveText("Pip");
      await expect(composer(page)).toHaveValue("Water the ferns");
    });

    test("#4187: one request opens at its card only after leaving Settings and following a new link", async ({
      page,
    }) => {
      await openFixture(page, `${ENGINE}&waits=reply`);
      await linkInSettings(page);
      await openLink(page);
      await atCard(page);
      // Again from the chat itself, with the keyboard elsewhere in it.
      await composer(page).focus();
      await openLink(page);
      await atCard(page);
    });

    test("#4187: of several, the whole list shows after leaving Settings, with the keyboard on its first row", async ({
      page,
    }) => {
      await openFixture(page, ENGINE);
      expect(await ask(page, 5)).toBe(5);
      await linkInSettings(page);
      await openLink(page);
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

    test("#4187: words typed in Settings and not saved stay, even after the link is received", async ({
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
      await settle(page);
      await expect(settings.first()).toBeVisible();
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
      await linkInSettings(page);
      await openLink(page);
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

  test("#4187: of several, a folded sidebar unfolds to show the list, after leaving Settings", async ({
    page,
  }) => {
    await openFixture(page, ENGINE);
    await ask(page, 5);
    const rail = page.locator("#bots-rail");
    for (const over of [false, true]) {
      await page.keyboard.press("ControlOrMeta+b");
      await expect(rail).toHaveAttribute("data-width", "pictures");
      if (over) await linkInSettings(page);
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

  test("#4187: after leaving Settings a new link closes the Work drawer and focuses the card", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await openFixture(page, `${ENGINE.replace("panel=closed", "panel=open")}&waits=reply`);
    await linkInSettings(page);
    await openLink(page);
    await expect(page.locator("#bots-rail")).not.toHaveAttribute("inert", "");
    await atCard(page);
    await inSight(card(page).locator(":focus"));
  });

  for (const [width, fold, over] of [
    [1100, true, false],
    [1440, false, true],
  ] as const)
    test(`#4187: one request at ${width} with a file in the whole window${fold ? ", and the sidebar unfolded since," : " after leaving Settings"} is at its card, the file ${fold ? "closed" : "beside it"}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await wholeFileAsked(page, fold);
      if (fold) await page.keyboard.press("ControlOrMeta+b");
      if (over) await linkInSettings(page);
      await settle(page);
      await openLink(page);
      await expect(settingsPage(page)).toHaveCount(0);
      await expect(whole(page)).toHaveCount(0);
      await expect(reader(page)).toBeVisible({ visible: !fold });
      const first = question(page).locator(".option").first();
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
      await inSight(first);
    });

  test("#4187: of several at 1100, a folded sidebar beside Work unfolds to the list, Work out of its way", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1100, height: 800 });
    await openFixture(page, ENGINE.replace("panel=closed", "panel=open"));
    const rail = page.locator("#bots-rail");
    await page.keyboard.press("ControlOrMeta+b");
    await expect(rail).toHaveAttribute("data-width", "pictures");
    await ask(page, 5);
    // Work is docked beside the chat while the sidebar is folded.
    await expect(rail).not.toHaveAttribute("inert", "");
    await openLink(page);
    await expect(rail).not.toHaveAttribute("data-width", "pictures");
    await expect(rail).not.toHaveAttribute("inert", "");
    await atList(page, 5);
    await inSight(needs(page).first());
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
