// A chosen notification while Work shows a file: the waiting card it names comes into view with
// focus, also when the file had the whole window or Settings was over it. The file stays open beside
// the chat, and closes where Work is a drawer over it, under a dialog too. The fixture's host stands
// in for the system (docs/design/notifications.md); its press is the one Shell listens to. Opening
// alone sends nothing: the person's own key does.
import { test, type Locator, type Page } from "@playwright/test";
import type { BridgeCommand } from "../packages/core/src/bridge.ts";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import type { NoticeTarget } from "../packages/core/src/notifications.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const FOLDED = SIZES.find((size) => size.name === "1100")!;
const NARROW = SIZES.find((size) => size.name === "800")!;
const PHONE = SIZES.find((size) => size.phone)!;
const DISK = "agent:otto:disk-space";
const LOGS = "agent:otto:rotate-logs";
const FILE = "disk-report.md";
const KINDS = ["approval", "question"] as const;
type Kind = (typeof KINDS)[number];

type Fixture = {
  clawtrateFixture: {
    getState(): ClawtrateState;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
    sent: BridgeCommand[];
  };
  clawtrateNotifications: { choose(target: NoticeTarget): void };
};

const reader = (page: Page) => page.getByTestId("artifact-reader");
const whole = (page: Page) => page.locator("[data-covers-window]");
const settings = (page: Page) => page.locator(".main-pane[data-settings]");
const cardOf = (page: Page, kind: Kind) => page.locator(`#card-${kind}-${kind}-1`);
/** Where focus lands: Allow, or the question's first answer. */
const firstOf = (page: Page, kind: Kind) =>
  cardOf(page, kind)
    .locator(kind === "approval" ? '[data-decision="allow-once"]' : ".option")
    .first();

/** The answers the page sent the host. */
const answers = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.sent.filter(
      (each) => each.type === "resolveApproval" || each.type === "answerQuestion",
    ),
  );

/** The conversation with its file, and `kind`'s card, from the scene that asks it, waiting in `key`. */
async function waiting(page: Page, kind: Kind, work: "docked" | "whole", key = DISK, fold = false) {
  const scene = kind === "approval" ? "run-waiting" : "run-question";
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed&notify=on`);
  const { approvals, questions } = await page.evaluate((from) => {
    const { approvals, questions } = (window as unknown as Fixture).clawtrateFixture.getState()
      .transcripts[from]!;
    return { approvals, questions };
  }, DISK);
  expect([approvals.length, questions.length]).toEqual(kind === "approval" ? [1, 0] : [0, 1]);

  await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&notify=on`);
  if (fold) await page.keyboard.press("ControlOrMeta+b");
  const row = page
    .getByTestId("bot-file")
    .filter({ has: page.getByText(FILE, { exact: true }) })
    .locator(".bot-file-open");
  await row.scrollIntoViewIfNeeded();
  await row.click();
  await expect(reader(page)).toHaveAttribute("data-state", "content");
  if (work === "whole") {
    await page.getByTestId("artifact-wide").click();
    await expect(page.getByTestId("reading-bar")).toBeVisible();
    await expect(whole(page)).toHaveCount(1);
  }
  await page.evaluate(
    ({ key, approvals, questions }) =>
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...state.transcripts[key]!,
            approvals: approvals.map((card) => ({ ...card, id: "approval-1", sessionKey: key })),
            questions: questions.map((card) => ({ ...card, id: "question-1", sessionKey: key })),
          },
        },
      })),
    { key, approvals, questions },
  );
  await settle(page);
}

/** The person chooses the notification of `kind`'s card in `key`. */
async function choose(page: Page, kind: Kind, key = DISK, wrong: Partial<NoticeTarget> = {}) {
  await page.evaluate(
    ({ kind, key, wrong }) => {
      const { clawtrateFixture, clawtrateNotifications } = window as unknown as Fixture;
      const { connection, tasksByBot } = clawtrateFixture.getState();
      const target: NoticeTarget = {
        gatewayId: connection.gatewayId!,
        botId: "otto",
        taskKey: key,
        sessionId: tasksByBot["otto"]!.find((task) => task.key === key)!.sessionId!,
        card: kind,
        requestId: `${kind}-1`,
        ...wrong,
      };
      if (target.card === null) delete target.requestId;
      clawtrateNotifications.choose(target);
    },
    { kind, key, wrong },
  );
  await settle(page);
}

/** Settings, opened over the conversation and its file. */
async function openSettings(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settings(page)).toHaveCount(1);
  await expect(reader(page)).toBeHidden();
  await settle(page);
}

async function closeSettings(page: Page) {
  await page.keyboard.press("Escape");
  await expect(settings(page)).toHaveCount(0);
  await settle(page);
}

/** A target with no card: the bot finished its reply. */
const FINISHED: Partial<NoticeTarget> = { card: null };
/** Targets that open nothing: another connection's, an earlier session's, and a task no longer listed. */
const REFUSED: Partial<NoticeTarget>[] = [
  { gatewayId: "f".repeat(64) },
  { sessionId: "an-earlier-one" },
  { taskKey: "agent:otto:gone" },
];

/** The chat can be used, no card took focus, and nothing was answered. */
async function chatWithoutAnswer(page: Page) {
  const chat = page.locator(".main-pane > .conversation");
  await expect(chat).toBeVisible();
  expect(await chat.evaluate((at) => at.closest("[inert]") !== null)).toBe(false);
  await expect(cardOf(page, "approval").locator(":focus")).toHaveCount(0);
  expect(await answers(page)).toEqual([]);
}

/** Work opens on its file, then Settings over it, and the approval's notification is chosen at once. */
async function pressAtOnce(page: Page, over: boolean) {
  await page.evaluate(
    async ({ key, over }) => {
      const { clawtrateFixture, clawtrateNotifications } = window as unknown as Fixture;
      const { connection, tasksByBot } = clawtrateFixture.getState();
      const sessionId = tasksByBot["otto"]!.find((task) => task.key === key)!.sessionId!;
      for (const press of over ? ["\\", ","] : ["\\"]) {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: press, ctrlKey: true }));
        // The next task, as the host's press comes: drawn, but perhaps not yet measured.
        await new Promise((next) => setTimeout(next));
      }
      clawtrateNotifications.choose({
        gatewayId: connection.gatewayId!,
        botId: "otto",
        taskKey: key,
        sessionId,
        card: "approval",
        requestId: "approval-1",
      });
    },
    { key: DISK, over },
  );
  await settle(page);
}

/** The card can be used: seen, not inert, under the pointer where it is drawn, and holding focus. */
async function usable(page: Page, kind: Kind) {
  await expect(settings(page)).toHaveCount(0);
  await expect(whole(page)).toHaveCount(0);
  const first = firstOf(page, kind);
  await expect(first).toBeFocused();
  await expect(first).toBeInViewport({ ratio: 1 });
  expect(
    await first.evaluate((control) => {
      const box = control.getBoundingClientRect();
      const at = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { hit: control.contains(at), inert: control.closest("[inert]") !== null };
    }),
  ).toEqual({ hit: true, inert: false });
}

/** Opening sent nothing; the keyboard then answers once, in `key`. */
async function answersOnce(page: Page, kind: Kind, key = DISK) {
  expect(await answers(page)).toEqual([]);
  await expect(firstOf(page, kind)).toBeEnabled();
  if (kind === "approval") await page.keyboard.press("Enter");
  else {
    await page.keyboard.press("Space");
    await page.keyboard.press("ControlOrMeta+Enter");
  }
  await expect.poll(() => answers(page)).not.toEqual([]);
  await settle(page);
  expect(await answers(page)).toMatchObject([
    kind === "approval"
      ? { type: "resolveApproval", key, approvalId: "approval-1", decision: "allow-once" }
      : { type: "answerQuestion", key, questionId: "question-1" },
  ]);
}

test.describe("1440", () => {
  test.use(contextFor(WIDE));

  for (const kind of KINDS) {
    for (const work of ["whole", "docked"] as const)
      test(`#1414: ${work === "whole" ? "a file in the whole window goes beside the chat" : "a file beside the chat stays there"} and the notification's ${kind} takes focus`, async ({
        page,
      }) => {
        await waiting(page, kind, work);
        await choose(page, kind);
        await usable(page, kind);
        await expect(reader(page)).toBeVisible();
        await expect(reader(page)).toContainText(FILE);
        await answersOnce(page, kind);
        await expect(reader(page)).toBeVisible();
      });

    test(`#1414: with a file in the whole window, a notification for another task opens its ${kind}`, async ({
      page,
    }) => {
      await waiting(page, kind, "whole", LOGS);
      await choose(page, kind, LOGS);
      await usable(page, kind);
      await answersOnce(page, kind, LOGS);
    });
  }

  test("#1414: a notification from another connection or an earlier conversation leaves the file in the whole window", async ({
    page,
  }) => {
    await waiting(page, "approval", "whole");
    for (const wrong of [{ gatewayId: "f".repeat(64) }, { sessionId: "an-earlier-one" }]) {
      await choose(page, "approval", DISK, wrong);
      await expect(whole(page)).toHaveCount(1);
      await expect(reader(page)).toBeVisible();
      expect(
        await reader(page).evaluate((at) => at.contains(document.activeElement)),
        "focus stays in the file",
      ).toBe(true);
    }
    expect(await answers(page)).toEqual([]);
  });
});

test.describe("1100, the sidebar folded", () => {
  test.use(contextFor(FOLDED));

  for (const kind of KINDS)
    test(`#1414: at 1100 with the sidebar folded, the notification's ${kind} takes focus beside the file`, async ({
      page,
    }) => {
      await waiting(page, kind, "whole", DISK, true);
      await choose(page, kind);
      await usable(page, kind);
      await expect(reader(page)).toBeVisible();
      await answersOnce(page, kind);
    });
});

test.describe("1100, the sidebar unfolded in the whole window", () => {
  test.use(contextFor(FOLDED));

  // The whole window has room for Work beside the chat; with the sidebar back, it hasn't.
  for (const over of [false, true])
    test(`#1414: at 1100 with the sidebar unfolded since, a file in the whole window${over ? " under Settings" : ""} closes and the notification's approval takes focus`, async ({
      page,
    }) => {
      await waiting(page, "approval", "whole", DISK, true);
      await page.keyboard.press("ControlOrMeta+b");
      await settle(page);
      await expect(whole(page)).toHaveCount(1);
      if (over) await openSettings(page);
      await choose(page, "approval");
      await usable(page, "approval");
      await expect(reader(page)).toBeHidden();
      await answersOnce(page, "approval");
    });
});

// Settings gives a folded sidebar its full width, so at 1100 the main pane under it is a drawer's.
for (const [size, fold] of [
  [WIDE, false],
  [FOLDED, true],
] as const)
  test.describe(`${size.name}${fold ? ", the sidebar folded" : ""}, under Settings`, () => {
    test.use(contextFor(size));

    for (const kind of KINDS)
      for (const work of ["whole", "docked"] as const)
        test(`#1414: with Settings over a file ${work === "whole" ? "in the whole window" : "beside the chat"}, the file is beside the chat and the notification's ${kind} takes focus`, async ({
          page,
        }) => {
          await waiting(page, kind, work, DISK, fold);
          await openSettings(page);
          await choose(page, kind);
          await usable(page, kind);
          await expect(reader(page)).toBeVisible();
          await expect(reader(page)).toContainText(FILE);
          await answersOnce(page, kind);
        });

    test("#1414: with Settings over a file beside the chat, a finished reply's notification shows both and focuses no card", async ({
      page,
    }) => {
      await waiting(page, "approval", "docked", DISK, fold);
      await openSettings(page);
      await choose(page, "approval", DISK, FINISHED);
      await expect(settings(page)).toHaveCount(0);
      await expect(reader(page)).toBeVisible();
      await chatWithoutAnswer(page);
    });
  });

test.describe("1100, the sidebar folded, with the chat's width measured a frame late", () => {
  test.use(contextFor(FOLDED));

  // The page measures the pane at the end of a frame, after that frame has moved focus. Here the
  // measurement always comes too late for it, as it now and then does by itself.
  test.beforeEach(({ page }) =>
    page.addInitScript(() => {
      const Observer = window.ResizeObserver;
      window.ResizeObserver = class extends Observer {
        constructor(measured: ResizeObserverCallback) {
          super((entries, observer) => {
            if (!entries.some(({ target }) => target.matches(".main-pane")))
              return measured(entries, observer);
            requestAnimationFrame(() => measured(entries, observer));
          });
        }
      };
    }),
  );

  for (const kind of KINDS)
    test(`#6087: a notification chosen under Settings gives its ${kind} focus`, async ({
      page,
    }) => {
      await waiting(page, kind, "docked", DISK, true);
      await openSettings(page);
      await choose(page, kind);
      await usable(page, kind);
      await expect(reader(page)).toBeVisible();
      await answersOnce(page, kind);
    });

  test("#6087: closing Settings gives focus back to the message box beside a file", async ({
    page,
  }) => {
    await waiting(page, "question", "docked", DISK, true);
    const box = page.locator(".composer-input");
    await box.focus();
    await openSettings(page);
    await closeSettings(page);
    await expect(box).toBeFocused();
    await expect(reader(page)).toBeVisible();
  });
});

for (const size of [NARROW, PHONE])
  test.describe(`${size.name}, under Settings`, () => {
    test.use(contextFor(size));

    for (const kind of KINDS)
      for (const work of ["whole", "docked"] as const)
        test(`#1414: with Settings over a file ${work === "whole" ? "in the whole window" : "in the drawer"}, the file closes and the notification's ${kind} takes focus`, async ({
          page,
        }) => {
          await waiting(page, kind, work);
          await openSettings(page);
          await choose(page, kind);
          await usable(page, kind);
          await expect(reader(page)).toBeHidden();
          await answersOnce(page, kind);
        });

    test("#1414: with Settings over a file in the drawer, a finished reply's notification shows the chat and focuses no card", async ({
      page,
    }) => {
      await waiting(page, "approval", "docked");
      await openSettings(page);
      await choose(page, "approval", DISK, FINISHED);
      await expect(settings(page)).toHaveCount(0);
      await expect(reader(page)).toBeHidden();
      await chatWithoutAnswer(page);
    });

    test("#1414: with Settings over a file in the drawer, a stale or refused notification leaves both as they were", async ({
      page,
    }) => {
      await waiting(page, "approval", "docked");
      await openSettings(page);
      for (const wrong of REFUSED) {
        await choose(page, "approval", DISK, wrong);
        await expect(settings(page)).toHaveCount(1);
      }
      await closeSettings(page);
      await expect(reader(page)).toBeVisible();
      await expect(reader(page)).toContainText(FILE);
      expect(await answers(page)).toEqual([]);
    });
  });

for (const [size, stays] of [
  [WIDE, true],
  [NARROW, false],
  [PHONE, false],
] as const)
  test.describe(`${size.name}, just opened`, () => {
    test.use(contextFor(size));

    for (const over of [false, true])
      test(`#1414: a file opened a moment before${over ? ", then Settings," : ""} ${stays ? "stays beside the chat" : "closes"} and the notification's approval takes focus`, async ({
        page,
      }) => {
        await waiting(page, "approval", "docked");
        await page.keyboard.press("ControlOrMeta+Backslash");
        await expect(reader(page)).toBeHidden();
        await pressAtOnce(page, over);
        await usable(page, "approval");
        await expect(reader(page)).toBeVisible({ visible: stays });
        await answersOnce(page, "approval");
      });
  });

test.describe("phone", () => {
  test.use(contextFor(PHONE));

  for (const kind of KINDS)
    for (const work of ["whole", "docked"] as const)
      test(`#1414: on a phone, a file ${work === "whole" ? "in the whole window" : "in the drawer"} closes and the notification's ${kind} takes focus`, async ({
        page,
      }) => {
        await waiting(page, kind, work);
        await choose(page, kind);
        await usable(page, kind);
        await expect(reader(page)).toBeHidden();
        await answersOnce(page, kind);
      });
});

// A finished reply names no card: as Work closes, the keyboard goes where leaving Settings puts it.
for (const [size, work, unfold] of [
  [FOLDED, "whole", true],
  [NARROW, "docked", false],
  [PHONE, "docked", false],
] as const)
  test.describe(`${size.name}, a finished reply`, () => {
    test.use(contextFor(size));

    test(`#1414: a finished reply's notification that closes a file ${work === "whole" ? "in the whole window" : "in the drawer"} gives the keyboard to the chat's message field`, async ({
      page,
    }) => {
      await waiting(page, "approval", work, DISK, unfold);
      if (unfold) {
        await page.keyboard.press("ControlOrMeta+b");
        await settle(page);
        await expect(whole(page)).toHaveCount(1);
      }
      expect(await reader(page).evaluate((at) => at.contains(document.activeElement))).toBe(true);
      await choose(page, "approval", DISK, FINISHED);
      await expect(reader(page)).toBeHidden();
      await chatWithoutAnswer(page);
      await expect(page.locator(".composer-input")).toBeFocused();
    });
  });

// Work goes from under a dialog, and with it the control that opened the dialog.
const button = (name: string) => (page: Page) => page.getByRole("button", { name }).click();
/** Work with the bot's settings, the keyboard on a control of its as a dialog opens. */
async function overWork(page: Page) {
  const scene = "scene=artifact-pane&access=admin&panel=open&tab=settings&notify=on";
  await openFixture(page, `${scene}&${OTTO_DISK}`);
  await page.getByRole("button", { name: "Delete bot…" }).focus();
}
const OVER_WORK: [
  name: string,
  open: (page: Page) => Promise<void>,
  dialog: (page: Page) => Locator,
][] = [
  ["Delete bot", button("Delete bot…"), (page) => page.getByTestId("delete-bot")],
  ["Duplicate", button("Duplicate…"), (page) => page.getByTestId("duplicate-bot")],
  [
    "the shortcuts",
    (page) => page.keyboard.press("ControlOrMeta+/"),
    (page) => page.getByRole("dialog", { name: "Keyboard shortcuts" }),
  ],
];
for (const size of [NARROW, PHONE])
  test.describe(`${size.name}, a dialog over Work`, () => {
    test.use(contextFor(size));

    for (const [name, open, dialog] of OVER_WORK)
      test(`#4996: after a finished reply's notification closed Work under ${name}, closing that gives the keyboard to the chat's message field`, async ({
        page,
      }) => {
        await overWork(page);
        const work = page.getByTestId("work-panel");
        await open(page);
        await expect(dialog(page)).toBeVisible();
        await choose(page, "approval", DISK, FINISHED);
        await expect(work).toHaveCount(0);
        await expect(dialog(page)).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(dialog(page)).toHaveCount(0);
        await expect(page.locator(".composer-input")).toBeFocused();
      });

    test("#5276: a finished reply's notification closes Work and Search over it, and gives the keyboard to the chat's message field", async ({
      page,
    }) => {
      await overWork(page);
      const search = page.getByTestId("search-palette");
      await page.keyboard.press("ControlOrMeta+k");
      await expect(search).toBeVisible();
      await choose(page, "approval", DISK, FINISHED);
      await expect(page.getByTestId("work-panel")).toHaveCount(0);
      await expect(search).toHaveCount(0);
      await expect(page.locator(".composer-input")).toBeFocused();
    });
  });
