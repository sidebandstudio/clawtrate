// A bot's weekly limit reached while the person is in one of its tasks (#6473): the note over that
// task's message box, from the limit in the bot list and the week the engine counts. The box, its
// words and the keyboard stay where they are. Otto used 1,640,000 tokens this week
// (apps/desktop/src/fixture/usage.ts).
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, WeekLimit } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  SIZES,
  type Theme,
} from "./fixture.ts";
import type { Fixture } from "./link-chips-helpers.ts";

const WIDE = SIZES.find(({ name }) => name === "1440")!;
const PHONE = SIZES.find(({ name }) => name === "phone")!;
const TASK = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const LONG = "Quartermaster of the Family Calendar and Errands";
const DRAFT = "Clear the camera imports folder too, and tell me what it freed.";
const USED = "Otto has used its 1,500,000 tokens this week across all its subscriptions.";
const PAUSED = `${USED} New work is paused until Mon, Nov 23, 12:00 AM.`;
const WARNED = `${USED} It can go on: this is only a warning.`;

const limit = (more: Partial<WeekLimit> = {}): WeekLimit => ({
  tokens: 1_500_000,
  pause: true,
  held: true,
  ...more,
});

/** Otto held to `weekLimit` on the engine, as its list says it once a run of it has ended. */
const hold = (
  page: Page,
  weekLimit: WeekLimit | null,
  { manages = true, name = "Otto" }: { manages?: boolean; name?: string } = {},
) =>
  page.evaluate(
    ({ weekLimit, manages, name }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          canManage: manages,
        },
        bots: state.bots.map((bot) =>
          bot.id === "otto"
            ? { ...bot, name, weekLimit, usedAt: (bot.usedAt ?? 0) + 1 }
            : { ...bot, weekLimit: null },
        ),
      }));
    },
    { weekLimit, manages, name },
  );

const note = (page: Page) => page.getByTestId("week-limit-note");
const box = (page: Page) => page.getByTestId("composer-input");
const composer = (page: Page) => page.getByTestId("composer");
const change = (page: Page) => note(page).getByRole("button", { name: "Change limit" });
const dismiss = (page: Page) => note(page).getByRole("button", { name: "Dismiss" });
const sent = (page: Page, type: BridgeCommand["type"]) =>
  page.evaluate(
    (type) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (command) => command.type === type,
      ).length,
    type,
  );

/** Otto's task, below its limit, with words typed and the caret among them. */
async function writing(page: Page, theme: Theme = "dark") {
  await openFixture(page, TASK, theme);
  await hold(page, limit({ tokens: 4_000_000 }));
  await box(page).fill(DRAFT);
  await box(page).evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(10, 10));
  await settle(page);
  await expect(note(page)).toHaveCount(0);
}

/** Where the box is, and where its caret stands. */
const held = async (page: Page) => ({
  box: await box(page).boundingBox(),
  caret: await box(page).evaluate((field: HTMLTextAreaElement) => [
    document.activeElement === field,
    field.selectionStart,
    field.selectionEnd,
  ]),
});

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`A weekly limit reached in a task at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#6473: Warn me says so over the box, which keeps its words, its caret and its place, and the next message goes", async ({
        page,
      }) => {
        await writing(page, theme);
        const before = await held(page);
        await hold(page, limit({ pause: false }));
        await expect(note(page)).toContainText(WARNED);
        await settle(page);
        expect(await held(page)).toEqual(before);
        await page.keyboard.type("old ");
        await expect(box(page)).toHaveValue(DRAFT.replace("the camera", "the old camera"));
        await picture(page, `week-note-warned-${theme}-${size.name}.png`);
        await box(page).press("ControlOrMeta+Enter");
        await expect.poll(() => sent(page, "sendMessage")).toBe(1);
        await expect(box(page)).toHaveValue("");
      });

      test("#6473: Pause new work says until when, and its line stays inside the box's width", async ({
        page,
      }) => {
        await writing(page, theme);
        await hold(page, limit());
        await expect(note(page)).toContainText(PAUSED);
        await expect(change(page)).toBeEnabled();
        const [line, close, around] = await Promise.all([
          note(page).boundingBox(),
          dismiss(page).boundingBox(),
          composer(page).boundingBox(),
        ]);
        expect(line!.x).toBeGreaterThanOrEqual(around!.x);
        expect(line!.x + line!.width).toBeLessThanOrEqual(around!.x + around!.width + 1);
        // Its × is at the top right, however the words and the button wrap.
        expect(close!.y - line!.y).toBeLessThanOrEqual(8);
        const right = line!.x + line!.width - (close!.x + close!.width);
        expect(right).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(8);
        await picture(page, `week-note-paused-${theme}-${size.name}.png`);
      });
    });
  }

  test.describe(`The note at a weekly limit at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#6473: Dismiss by keyboard gives the box the keyboard, and it stays away in the bot's other tasks", async ({
      page,
    }) => {
      await writing(page);
      await hold(page, limit());
      await dismiss(page).focus();
      await page.keyboard.press("Enter");
      await expect(note(page)).toHaveCount(0);
      await expect(box(page)).toBeFocused();
      await expect(box(page)).toHaveValue(DRAFT);
      await hold(page, limit());
      await settle(page);
      await expect(note(page)).toHaveCount(0);
    });

    test("#6473: Change limit raises it from the note, with Undo, and the words stay", async ({
      page,
    }) => {
      await writing(page);
      await hold(page, limit());
      await change(page).focus();
      await page.keyboard.press("Enter");
      const field = page.getByTestId("week-limit").getByLabel("Tokens a week");
      await expect(field).toBeFocused();
      await field.fill("4000000");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("week-limit")).toHaveCount(0);
      await expect(note(page)).toHaveCount(0);
      await expect(box(page)).toBeFocused();
      await expect(box(page)).toHaveValue(DRAFT);
      await picture(composer(page), `week-note-raised-dark-${size.name}.png`);
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(note(page)).toContainText(PAUSED);
    });

    test("#6473: a message refused at the limit takes the note's place, and it isn't said twice", async ({
      page,
    }) => {
      await writing(page);
      await hold(page, limit());
      await expect(note(page)).toBeVisible();
      await box(page).press("ControlOrMeta+Enter");
      const refusal = page.getByTestId("week-refusal");
      await expect(refusal).toBeVisible();
      await expect(note(page)).toHaveCount(0);
      await expect(box(page)).toHaveValue(DRAFT);
      await refusal.getByRole("button", { name: "Dismiss" }).click();
      await settle(page);
      await expect(note(page)).toHaveCount(0);
    });

    test("#6473: someone who can't change it, and a long name, read all of it", async ({
      page,
    }) => {
      await writing(page);
      await hold(page, limit({ tokens: 1_000_000 }), { manages: false, name: LONG });
      await expect(note(page)).toContainText(
        `${LONG} has used its 1,000,000 tokens this week across all its subscriptions.`,
      );
      await expect(note(page)).toContainText(
        "Only an Owner or a Manager can change a bot's limit.",
      );
      await expect(note(page).getByRole("button")).toHaveCount(1);
      const words = note(page).locator("p");
      expect(await words.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      await picture(composer(page), `week-note-reads-dark-${size.name}.png`);
    });
  });
}

test.describe("The note at a weekly limit in a short window", () => {
  test.use(contextFor({ name: "short", width: 700, height: 480 }));

  test("#6473: the box stays whole and in place under it, and the chat keeps half of its room", async ({
    page,
  }) => {
    await writing(page);
    const before = await held(page);
    await hold(page, limit());
    await expect(note(page)).toContainText(PAUSED);
    await settle(page);
    expect(await held(page)).toEqual(before);
    // One notice stays whole here, as only several fold (F-745), and leaves as much to read.
    const [chat, words] = await Promise.all([
      page.locator(".conversation").boundingBox(),
      page.getByTestId("transcript").boundingBox(),
    ]);
    expect(words!.height).toBeGreaterThanOrEqual(chat!.height / 2);
    await picture(page, "week-note-short-dark.png");
  });
});

test("#6473: someone reading further up in the task keeps their place as it comes and goes", async ({
  page,
}) => {
  await writing(page);
  const words = page.getByTestId("transcript").getByText("Should I clear the transcode cache?");
  const atEnd = (await words.boundingBox())!.y;
  await words.hover();
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await words.boundingBox())!.y).toBeGreaterThan(atEnd + 250);
  await settle(page);
  const top = async () => (await words.boundingBox())!.y;
  const before = await top();
  await hold(page, limit());
  await expect(note(page)).toBeVisible();
  await settle(page);
  expect(Math.abs((await top()) - before)).toBeLessThan(1);
  await dismiss(page).click();
  await expect(note(page)).toHaveCount(0);
  await settle(page);
  expect(Math.abs((await top()) - before)).toBeLessThan(1);
});

test("#6473: the bot's main chat, which has the engine's own line, has no note", async ({
  page,
}) => {
  await openFixture(page, TASK);
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((task) =>
          task.key === "agent:otto:disk-space" ? { ...task, isMain: true } : task,
        ),
      },
    }));
  });
  await hold(page, limit());
  await settle(page);
  await expect(note(page)).toHaveCount(0);
});
