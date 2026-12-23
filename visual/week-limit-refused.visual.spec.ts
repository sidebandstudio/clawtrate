// New work refused because its bot has used its tokens for the week (#4659): the message box keeps
// the words and files and offers Change limit and Send once anyway to who may, and so does each
// other place new work is started from: a new chat's first message, a reply in a thread, a page's
// edits, Try again, a call and a routine. The fixture refuses as the engine does
// (apps/desktop/src/fixture/usage.ts): Otto used 1,640,000 tokens this week.
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  NOW,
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
const MAIN = `scene=main&${OTTO_DISK}&access=admin&panel=closed`;
const REACHED = "Otto has used its 1,500,000 tokens this week. New work can start on Monday.";
const WORDS = "Clear the camera imports folder too, and tell me what it freed.";
const LONG = "Quartermaster of the Family Calendar and Errands";

/** The fixture's connection made the engine's, with Otto held to `tokens` a week. */
const atLimit = (page: Page, { tokens = 1_500_000, manages = true, name = "Otto" } = {}) =>
  page.evaluate(
    ({ tokens, manages, name }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          engine: true,
          computer: "this Mac",
          canManage: manages,
        },
        bots: state.bots.map((bot) =>
          bot.id === "otto"
            ? { ...bot, name, weekLimit: { tokens, pause: true, held: true } }
            : { ...bot, weekLimit: null },
        ),
      }));
    },
    { tokens, manages, name },
  );

const refusal = (page: Page) => page.getByTestId("week-refusal");
const change = (page: Page) => refusal(page).getByRole("button", { name: "Change limit" });
const once = (page: Page) => refusal(page).getByRole("button", { name: "Send once anyway" });
/** The refusal's × stands at the top right of its line, however the line wraps. */
async function dismissTopRight(page: Page) {
  const [line, dismiss] = await Promise.all([
    refusal(page).boundingBox(),
    refusal(page).getByRole("button", { name: "Dismiss" }).boundingBox(),
  ]);
  expect(dismiss!.y - line!.y).toBeLessThanOrEqual(8);
  const right = line!.x + line!.width - (dismiss!.x + dismiss!.width);
  expect(right).toBeGreaterThanOrEqual(0);
  expect(right).toBeLessThanOrEqual(8);
}
/** A page a bot made, one edit marked on it, not applied yet. */
async function markedEdit(page: Page) {
  await openFixture(page, `scene=page-budget&${OTTO_DISK}&access=admin&panel=closed`);
  const sheet = page.getByTestId("interactive-page");
  const surface = sheet.frameLocator("iframe");
  await surface.locator("#title").waitFor();
  await sheet.getByRole("button", { name: "Mark an edit" }).click();
  await surface.locator("#title").click();
  await sheet.getByRole("textbox", { name: /^Describe the edit: / }).fill("Shorter, please.");
  await sheet.getByRole("button", { name: "Add edit" }).click();
  return { sheet, apply: sheet.getByRole("button", { name: "Apply 1 edit" }) };
}
const box = (page: Page) => page.getByTestId("composer-input");
const dialog = (page: Page) => page.getByTestId("week-limit");
const composer = (page: Page) => page.getByTestId("composer");

/** The commands of `type` the app sent, in order. */
const sent = (page: Page, type: BridgeCommand["type"]) =>
  page.evaluate(
    (type) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.filter(
        (command) => command.type === type,
      ),
    type,
  ) as Promise<(BridgeCommand & { pastWeekLimit?: true; attachmentIds?: string[] })[]>;
/** Whether each `type` sent went past the limit. */
const past = async (page: Page, type: BridgeCommand["type"]) =>
  (await sent(page, type)).map((command) => command.pastWeekLimit === true);

/** Raises the limit from the refusal, with the keyboard alone. */
async function raise(page: Page, tokens: string) {
  await change(page).focus();
  await page.keyboard.press("Enter");
  const field = dialog(page).getByLabel("Tokens a week");
  await expect(field).toBeFocused();
  await field.fill(tokens);
  await page.keyboard.press("Enter");
  await expect(dialog(page)).toHaveCount(0);
}

async function openChat(page: Page, theme: Theme = "dark", query = MAIN) {
  await openFixture(page, query, theme);
  await atLimit(page);
}

/** Words and a file in the box, sent and refused. */
async function refused(page: Page) {
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "folders.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Camera imports\n"),
    });
  await expect(composer(page).getByText("folders.txt")).toBeVisible();
  await box(page).fill(WORDS);
  await box(page).press("Enter");
  await expect(refusal(page)).toBeVisible();
}

test("#103: a key already down as the window comes forward doesn't press Send once anyway", async ({
  page,
}) => {
  await openChat(page);
  await refused(page);
  await once(page).focus();
  // The page sees only the repeats: the press itself went to another app.
  const cdp = await page.context().newCDPSession(page);
  for (let count = 0; count < 3; count++)
    await cdp.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
      text: "\r",
      autoRepeat: true,
    });
  await page.keyboard.up("Enter");
  await expect(refusal(page)).toBeVisible();
  await expect(box(page)).toHaveValue(WORDS);
  expect(await past(page, "sendMessage")).toEqual([false]);
  await page.keyboard.press("Enter");
  await expect.poll(() => past(page, "sendMessage")).toEqual([false, true]);
});

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`A message refused at a bot's weekly limit at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#4659: the box keeps the words and the file and says why; Change limit raises it, and Send works with nothing typed again", async ({
        page,
      }) => {
        await openChat(page, theme);
        await refused(page);
        await expect(refusal(page)).toContainText("Couldn't send this message.");
        await expect(refusal(page)).toContainText(REACHED);
        await expect(box(page)).toHaveValue(WORDS);
        await expect(composer(page).getByText("folders.txt")).toBeVisible();
        await expect(refusal(page).getByRole("button")).toHaveText([
          "Change limit",
          "Send once anyway",
          "",
        ]);
        await dismissTopRight(page);
        await picture(page, `week-refused-box-${theme}-${size.name}.png`);

        await raise(page, "4000000");
        // The line is gone, the change can be undone, and the keyboard is back in the box.
        await expect(refusal(page)).toHaveCount(0);
        await expect(page.locator(".rail-notice")).toContainText("Otto");
        await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
        await expect(box(page)).toBeFocused();
        await expect(box(page)).toHaveValue(WORDS);
        await picture(page, `week-refused-raised-${theme}-${size.name}.png`);
        await box(page).press("Enter");
        await expect.poll(() => past(page, "sendMessage")).toEqual([false, false]);
        expect((await sent(page, "sendMessage"))[1]!.attachmentIds).toHaveLength(1);
        await expect(box(page)).toHaveValue("");
      });
    });
  }

  test.describe(`Sending once anyway, and who may, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4659: pressed twice, it sends once, with the file, and the next message is refused again", async ({
      page,
    }) => {
      await openChat(page);
      await refused(page);
      await once(page).dblclick();
      await expect.poll(() => past(page, "sendMessage")).toEqual([false, true]);
      const [, second] = await sent(page, "sendMessage");
      expect(second).toMatchObject({ text: WORDS });
      expect(second!.attachmentIds).toHaveLength(1);
      await expect(refusal(page)).toHaveCount(0);
      await expect(box(page)).toHaveValue("");
    });

    test("#4659: by keyboard, what is in the box now is what goes", async ({ page }) => {
      await openChat(page);
      await refused(page);
      await box(page).fill("Only the camera folder.");
      await once(page).focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => past(page, "sendMessage")).toEqual([false, true]);
      expect((await sent(page, "sendMessage"))[1]).toMatchObject({
        text: "Only the camera folder.",
      });
      await expect(box(page)).toBeFocused();
    });

    test("#4659: someone who may not change it sees who can, and no buttons", async ({ page }) => {
      await openFixture(page, MAIN);
      await atLimit(page, { manages: false });
      await refused(page);
      await expect(refusal(page)).toContainText(
        `${REACHED} Only an Owner or a Manager can change its limit.`,
      );
      await expect(change(page)).toHaveCount(0);
      await expect(once(page)).toHaveCount(0);
      await expect(box(page)).toHaveValue(WORDS);
      await dismissTopRight(page);
      await picture(composer(page), `week-refused-member-dark-${size.name}.png`);
      await refusal(page).getByRole("button", { name: "Dismiss" }).click();
      await expect(refusal(page)).toHaveCount(0);
      await expect(box(page)).toHaveValue(WORDS);
    });

    test("#4659: a long name and a large number stay inside the box", async ({ page }) => {
      await openFixture(page, MAIN);
      await atLimit(page, { name: LONG });
      // As the engine words it for the largest number a limit takes.
      await page.evaluate((name) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: Fixture & { invoke(command: { type: string }): Promise<unknown> };
        };
        const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
        clawtrateFixture.invoke = (command) =>
          command.type === "sendMessage"
            ? Promise.reject(
                Object.assign(
                  new Error(
                    `${name} has used its 1,000,000,000,000 tokens this week. New work can start on Monday.`,
                  ),
                  {
                    weekLimit: {
                      botId: "otto",
                      botName: name,
                      tokens: 1e12,
                      resetsAt: Date.now() + 86_400_000,
                      mayChange: true,
                    },
                  },
                ),
              )
            : invoke(command);
      }, LONG);
      await box(page).fill(WORDS);
      await box(page).press("Enter");
      await expect(refusal(page)).toContainText("1,000,000,000,000");
      const [line, around] = await Promise.all([
        refusal(page).boundingBox(),
        composer(page).boundingBox(),
      ]);
      expect(line!.x).toBeGreaterThanOrEqual(around!.x);
      expect(line!.x + line!.width).toBeLessThanOrEqual(around!.x + around!.width + 1);
      await picture(composer(page), `week-refused-long-dark-${size.name}.png`);
    });

    test("#4659: Escape in Change limit changes nothing, and the keyboard is back on it", async ({
      page,
    }) => {
      await openChat(page);
      await refused(page);
      await change(page).focus();
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toHaveCount(0);
      await expect(change(page)).toBeFocused();
      await expect(refusal(page)).toContainText(REACHED);
      expect(await sent(page, "setBotWeekLimit")).toEqual([]);
    });

    test("#4659: a reply in a thread is refused in the thread, with its words", async ({
      page,
    }) => {
      await openChat(page, "dark", MAIN.replace("scene=main", "scene=message-actions"));
      const answer = page
        .getByTestId("transcript-turn")
        .and(page.locator('[data-role="assistant"]'))
        .filter({ hasText: "Nothing alarming that I can see" });
      await answer.locator(".msg > .bubble").last().hover();
      await answer.getByRole("button", { name: "Reply in a thread" }).click();
      const thread = page.locator(".thread-field").locator("textarea");
      await thread.fill("And the old logs?");
      await thread.press("Enter");
      await expect(refusal(page)).toContainText("Couldn't send this reply.");
      await expect(refusal(page)).toContainText(REACHED);
      await expect(thread).toHaveValue("And the old logs?");
      // Its buttons stand clear of the field under them.
      const [line, box] = await Promise.all([
        refusal(page).boundingBox(),
        page.locator(".thread-field").boundingBox(),
      ]);
      expect(box!.y - (line!.y + line!.height)).toBeGreaterThanOrEqual(6);
      await picture(page, `week-refused-thread-dark-${size.name}.png`);
      await once(page).click();
      await expect.poll(() => past(page, "sendMessage")).toEqual([false, true]);
      expect((await sent(page, "sendMessage"))[1]).toMatchObject({ text: "And the old logs?" });
      await expect(thread).toHaveValue("");
      await expect(thread).toBeFocused();
    });

    test("#4659: words said on a call end it and come into the box", async ({ page }) => {
      await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
      await page.clock.pauseAt(NOW);
      await page.goto(`/?${MAIN}&calls=history&callspeech=on&theme=dark`);
      await page.locator(".app").waitFor();
      await page.evaluate(() => document.fonts.ready);
      await atLimit(page);
      await page.getByTestId("composer").getByRole("button", { name: "Call", exact: true }).click();
      await page.clock.runFor(1_000);
      await page.evaluate(() =>
        (
          window as unknown as { clawtrateCallSpeech: { say(text: string): boolean } }
        ).clawtrateCallSpeech.say("Clear the old logs"),
      );
      await page.clock.runFor(4 * 240 + 700);
      await expect(refusal(page)).toContainText(REACHED);
      await expect(box(page)).toHaveValue("Clear the old logs");
      await expect(page.getByTestId("call-line")).toHaveText("Call ended. The microphone is off.");
      await page.clock.runFor(1_000);
      await picture(composer(page), `week-refused-call-dark-${size.name}.png`);
      await once(page).click();
      await expect.poll(() => past(page, "sendMessage")).toEqual([true]);
      expect(await past(page, "sendSpoken")).toEqual([false]);
    });

    /** A run that failed, sent again by keyboard and refused in its own card. */
    async function refusedAgain(page: Page) {
      await openFixture(page, `scene=run-failed&${OTTO_DISK}&access=admin&panel=closed`);
      await atLimit(page);
      const card = page.getByTestId("turn-error");
      const again = card.getByRole("button", { name: "Try again" });
      await again.focus();
      await page.keyboard.press("Enter");
      await expect(refusal(page)).toContainText("Couldn't send it again.");
      return { card, again };
    }

    test("#4659: a run that failed and is refused has one row of buttons in its card, with no Try again", async ({
      page,
    }) => {
      const { card, again } = await refusedAgain(page);
      await expect(refusal(page)).toContainText(REACHED);
      await expect(again).toHaveCount(0);
      await expect(card.locator(".turn-error-actions").getByRole("button")).toHaveText([
        "Change limit",
        "Send once anyway",
        "Get help",
        "Details",
      ]);
      // The keyboard, on Try again before, is on what stands in its place.
      await expect(change(page)).toBeFocused();
      const [title, words, first, second, help, details] = (await Promise.all(
        [
          card.locator(".turn-error-title"),
          refusal(page).locator(".shelf-text"),
          change(page),
          once(page),
          card.getByRole("button", { name: "Get help" }),
          card.getByRole("button", { name: "Details" }),
        ].map((each) => each.boundingBox()),
      )) as { x: number; y: number; width: number; height: number }[];
      // Under the card's own words, which keep their width, and over the buttons.
      expect(words!.y).toBeGreaterThanOrEqual(title!.y + title!.height);
      expect(Math.abs(words!.x - title!.x)).toBeLessThan(1);
      expect(title!.width).toBeGreaterThan(200);
      expect(first!.y).toBeGreaterThanOrEqual(words!.y + words!.height);
      const middle = (each: { y: number; height: number }) => each.y + each.height / 2;
      expect(Math.abs(middle(first!) - middle(second!))).toBeLessThan(1);
      expect(Math.abs(middle(help!) - middle(details!))).toBeLessThan(1);
      // A phone has no room for all four beside each other: the pairs stay whole.
      if (!size.phone) expect(Math.abs(middle(first!) - middle(help!))).toBeLessThan(1);
      await picture(page, `week-refused-again-dark-${size.name}.png`);
      const type = (await sent(page, "sendAgain")).length > 0 ? "sendAgain" : "retryNotRun";
      await once(page).click();
      await expect.poll(() => past(page, type)).toEqual([false, true]);
      await expect(refusal(page)).toHaveCount(0);
    });

    test("#4659: with the limit raised from a failed run's card, Try again is back and the refusal goes", async ({
      page,
    }) => {
      const { card, again } = await refusedAgain(page);
      await raise(page, "4000000");
      await expect(refusal(page)).toHaveCount(0);
      await expect(card.getByRole("button", { name: "Undo" })).toBeVisible();
      await expect(again).toBeFocused();
      await expect(card.getByRole("button", { name: "Send once anyway" })).toHaveCount(0);
      const type = (await sent(page, "sendAgain")).length > 0 ? "sendAgain" : "retryNotRun";
      await page.keyboard.press("Enter");
      await expect.poll(() => past(page, type)).toEqual([false, false]);
    });

    test("#4659: a page's edits come back to the page, and go once anyway or after the limit is raised", async ({
      page,
    }) => {
      const { sheet } = await markedEdit(page);
      await atLimit(page);
      await sheet.getByRole("button", { name: "Apply 1 edit" }).click();
      await expect(refusal(page)).toContainText("Couldn't send these edits.");
      await expect(sheet.getByRole("button", { name: "Apply 1 edit" })).toBeEnabled();
      await once(page).click();
      await expect.poll(() => past(page, "sendMessage")).toEqual([false, true]);
      const [first, second] = (await sent(page, "sendMessage")) as { sendId?: string }[];
      expect(second!.sendId).not.toBe(first!.sendId);
      await expect(refusal(page)).toHaveCount(0);
    });

    test("#4832: a page's edits refused twice at the limit say so once, above the box", async ({
      page,
    }) => {
      const { sheet, apply } = await markedEdit(page);
      await atLimit(page);
      await apply.click();
      await expect(refusal(page)).toHaveCount(1);
      await expect(apply).toBeEnabled();
      await apply.click();
      await expect.poll(() => past(page, "sendMessage")).toEqual([false, false]);
      await expect(apply).toBeEnabled();
      await expect(refusal(page)).toHaveCount(1);
      await expect(refusal(page)).toContainText("Couldn't send these edits.");
      // The one that stays is the last one's, and sends them.
      await once(page).click();
      await expect.poll(() => past(page, "sendMessage")).toEqual([false, false, true]);
      await expect(refusal(page)).toHaveCount(0);
      await expect(sheet).toBeVisible();
    });
  });
}

test.describe("A new chat's first message at a bot's weekly limit", () => {
  test.use(contextFor(WIDE));

  test("#4659: Start as new task is refused with the words kept, and one press starts it", async ({
    page,
  }) => {
    await openChat(page);
    await box(page).fill(WORDS);
    await box(page).press("ControlOrMeta+Shift+Enter");
    await expect(refusal(page)).toContainText("Couldn't start a new task.");
    await expect(refusal(page)).toContainText(REACHED);
    await expect(box(page)).toHaveValue(WORDS);
    await once(page).click();
    await expect.poll(() => past(page, "createTask")).toEqual([false, true]);
  });
});

test.describe("Send once anyway is for what was refused, and for no other", () => {
  test.use(contextFor(WIDE));

  test("#4659: a reply refused in one thread offers nothing in another, and still does in its own", async ({
    page,
  }) => {
    await openChat(page, "dark", MAIN.replace("scene=main", "scene=message-actions"));
    const thread = page.locator(".thread-field").locator("textarea");
    const open = async (words: string) => {
      const message = page.locator(".msg-unit").filter({ hasText: words });
      await message.locator(".msg > .bubble").last().hover();
      await message.getByRole("button", { name: "Reply in a thread" }).click();
      await expect(page.getByTestId("thread-message").first()).toContainText(words);
    };
    await open("Nothing alarming that I can see");
    await thread.fill("And the old logs?");
    await thread.press("Enter");
    await expect(refusal(page)).toContainText(REACHED);

    await open("I added a note so I check the disk each morning");
    await expect(refusal(page)).toHaveCount(0);
    await thread.fill("Make it every evening.");
    await open("Nothing alarming that I can see");
    await expect(thread).toHaveValue("And the old logs?");
    await once(page).click();
    await expect.poll(() => past(page, "sendMessage")).toEqual([false, true]);
    expect((await sent(page, "sendMessage"))[1]).toMatchObject({ text: "And the old logs?" });
    await open("I added a note so I check the disk each morning");
    await expect(thread).toHaveValue("Make it every evening.");
  });

  test("#4659: refused for Marlow and sent to Otto instead, it is a plain send, refused in Otto's own words", async ({
    page,
  }) => {
    await openChat(page);
    // Marlow is past a limit of its own, and "@" lists it.
    await page.evaluate(() => {
      type Command = { type: string; trigger?: string };
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: Fixture & { invoke(command: Command): Promise<unknown> };
      };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      const marlow = { kind: "bot", name: "Marlow", description: null, insert: "@Marlow" };
      clawtrateFixture.invoke = (command) =>
        command.type === "readComposerMenu" && command.trigger === "@"
          ? Promise.resolve([{ ...marlow, botId: "marlow" }])
          : invoke(command);
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, handTo: true },
        bots: state.bots.map((bot) =>
          bot.id === "marlow"
            ? { ...bot, weekLimit: { tokens: 500_000, pause: true, held: true } }
            : bot,
        ),
      }));
    });
    await box(page).fill("@Mar");
    await page.getByTestId("composer-menu-row").filter({ hasText: "Marlow" }).click();
    await box(page).pressSequentially("Tidy the notes");
    await box(page).press("Enter");
    await expect(refusal(page)).toContainText("Marlow has used its 500,000 tokens this week.");

    await page.getByTestId("hand-to").getByRole("button", { name: "Send to Otto instead" }).click();
    await once(page).click();
    await expect(refusal(page)).toContainText(REACHED);
    expect(await past(page, "sendMessage")).toEqual([false, false]);
    await once(page).click();
    await expect.poll(() => past(page, "sendMessage")).toEqual([false, false, true]);
    expect((await sent(page, "sendMessage"))[2]).not.toHaveProperty("handTo");
  });
});

/** Two routines of Otto's: one time, not run at his limit; and a repeating one, skipped there. */
async function openRoutines(page: Page, phone: boolean, theme: Theme) {
  await openFixture(page, "scene=main&routines=on&access=admin", theme);
  await atLimit(page);
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState(({ checkIns: _, ...state }: ClawtrateState) => ({
      ...state,
      routines: {
        ...state.routines,
        routines: state.routines.routines
          .filter((each) => each.name === "Morning digest" || each.name === "Plan the week")
          .map((each) => {
            const { sharedSessionKey: _key, ...rest } = each;
            const once = each.name === "Plan the week";
            const at = {
              kind: "at" as const,
              at: new Date(Date.now() - 3_600_000).toISOString(),
              expr: null,
              tz: null,
              everyMs: null,
              name: null,
            };
            return {
              ...rest,
              botId: "otto",
              target: "isolated" as const,
              delivery: "none" as const,
              deliveryChannel: null,
              canRecreate: true,
              gated: false,
              runningAt: null,
              enabled: !once,
              lastStatus: "skipped" as const,
              lastSkip: "week-limit" as const,
              lastError: "Its bot had used its tokens for the week.",
              ...(once && { schedule: at, nextRunAt: null, notRun: "week-limit" as const }),
            };
          }),
      },
    }));
  });
  if (phone) await page.getByRole("button", { name: "Back to bots" }).click();
  await page.getByRole("button", { name: "Routines", exact: true }).click();
  await expect(page.getByTestId("routine-row")).toHaveCount(2);
}

for (const size of [WIDE, PHONE]) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`Routines at a bot's weekly limit at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));

      test("#4659: a one-time routine that didn't run offers Run now, which can go once anyway; a repeating one says it was skipped", async ({
        page,
      }) => {
        await openRoutines(page, size.phone === true, theme);
        const row = page.getByTestId("routine-row").filter({ hasText: "Plan the week" });
        const daily = page.getByTestId("routine-row").filter({ hasText: "Morning digest" });
        await expect(row.getByTestId("routine-not-run")).toContainText(
          "Didn't run: its bot had reached its weekly limit.",
        );
        await expect(daily).toContainText("Skipped at its weekly limit");
        await expect(daily.getByRole("button", { name: /^Run / })).toHaveCount(0);
        await picture(page, `week-refused-routines-${theme}-${size.name}.png`);

        await row.getByRole("button", { name: "Run Plan the week now" }).click();
        await expect(refusal(page)).toContainText("Couldn't start a run.");
        await expect(refusal(page)).toContainText(REACHED);
        await expect(refusal(page).getByRole("button")).toHaveText([
          "Change limit",
          "Run once anyway",
        ]);
        await settle(page);
        await picture(page, `week-refused-routine-run-${theme}-${size.name}.png`);
        await refusal(page).getByRole("button", { name: "Run once anyway" }).click();
        await expect.poll(() => past(page, "runRoutineNow")).toEqual([false, true]);
        await expect(refusal(page)).toHaveCount(0);
      });
    });
  }
}
