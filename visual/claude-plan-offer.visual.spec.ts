// The person's Claude plan offered where someone with no account that can answer is stuck (#1657):
// first-bot setup's providers, New bot's Account step with no accounts and its own Connect an
// account, and the Connect page that "Connect an account" under a message that couldn't run opens
// for its bot. Found, the plan is the first row; not found, it is Claude's tile among the plans of
// the picker, which opens its card. In the fixture,
// `claude=` gives what the host's check finds and how the move and Undo go
// (apps/desktop/src/fixture/claude-code.ts); without it the check answers that it can't look, and
// nothing is offered. In first-bot setup and New bot, Use this sign-in chooses the plan as the
// account and the sheet's own Create makes the bot on it; on the Connect page it moves that bot.
// The card says what the host did; nothing is asked of the bot. Every name is made up. The words
// are read exactly from `claude-plan-words.ts`.
import { test, type Page } from "@playwright/test";
import { CLAUDE_PLAN_WORDS as W } from "../packages/ui/src/bots/claude-plan-words.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  OTTO_DISK,
  picture,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const offer = (page: Page) => page.getByTestId("claude-plan-offer");
/** The installing card's tick, as `SET_UP_POLL_MS` in claude-plan-parts.tsx has it. */
const SET_UP_POLL_MS = 5_000;
/** Claude's tile among the plans, where the offer wraps a picker. */
const tile = (page: Page) => page.locator('[data-tile="claude-plan"]');
const done = (page: Page) => page.getByTestId("claude-plan-done");
const sheet = (page: Page) => page.getByTestId("new-bot");
const NOT_RESTORED = { kept: [], restored: false, throughProgram: false };
const RESTORED = { kept: [], restored: true, throughProgram: false };

/**
 * The whole sheet in the picture, from its top, nothing cut at a scroll edge, taken through
 * `picture()`, which rests the pointer first. A phone's sheet has a fixed height: the view grows by
 * what its body holds past it. A wider screen's sheet is as tall as its content up to a cap: the cap
 * is lifted for the picture, and the view grows to hold the sheet with its margins.
 */
async function shot(page: Page, name: string) {
  const { extra, height, capped } = await sheet(page).evaluate((dialog) => {
    const body = dialog.querySelector<HTMLElement>(".b-body");
    if (body) body.scrollTop = 0;
    const capped = getComputedStyle(dialog).maxHeight !== "none";
    if (capped) (dialog as HTMLElement).style.maxHeight = "none";
    return {
      extra: body ? body.scrollHeight - body.clientHeight : 0,
      height: dialog.getBoundingClientRect().height,
      capped,
    };
  });
  const view = page.viewportSize()!;
  const needed = capped ? Math.ceil(height) + 48 : view.height + extra;
  if (needed > view.height) await page.setViewportSize({ width: view.width, height: needed });
  await settle(page);
  await picture(page, name);
}
const withClaude = (claude: string | null) => (claude ? `&claude=${claude}` : "");

type Place = {
  name: string;
  bot: string;
  open: (page: Page, claude: string | null) => Promise<void>;
};

const PLACES: Place[] = [
  {
    name: "first-bot setup",
    bot: "Juniper",
    open: async (page, claude) => {
      await openFixture(
        page,
        `scene=first-bot&access=admin&accounts=none&gatewayName=New%20gateway${withClaude(claude)}`,
        "dark",
      );
      await expect(
        page.getByTestId("new-bot").getByRole("heading", { name: "Connect an account" }),
      ).toBeVisible();
    },
  },
  {
    name: "New bot",
    bot: "Viral",
    open: async (page, claude) => {
      await openFixture(
        page,
        `scene=main&${OTTO_DISK}&access=admin&accounts=none${withClaude(claude)}`,
        "dark",
      );
      await page.keyboard.press("ControlOrMeta+n");
      await expect(page.getByTestId("new-bot")).toBeVisible();
      await page.getByRole("textbox", { name: "Name" }).fill("Viral");
      await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
      await page.getByRole("button", { name: "Next" }).click();
      await expect(page.getByRole("heading", { name: "Account", level: 2 })).toBeVisible();
    },
  },
  {
    name: "a bot's Connect page",
    bot: "Otto",
    open: async (page, claude) => {
      await openFixture(
        page,
        `scene=not-run-no-account&access=admin&${OTTO_DISK}${withClaude(claude)}`,
        "dark",
      );
      await page
        .getByTestId("turn-error")
        .getByRole("button", { name: "Connect an account" })
        .click();
      await expect(page.getByTestId("bot-settings").locator("[data-bs-connect]")).toBeVisible();
    },
  },
];

/** What the page sent the host, as the fixture records it. */
const sentOf = (page: Page, type: string) =>
  page.evaluate(
    (type) =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<Record<string, unknown>> } }
      ).clawtrateFixture.sent.filter((each) => each.type === type),
    type,
  );

/** The place's picker: New bot's is one press away, behind Connect an account. */
async function toPicker(page: Page, place: Place) {
  if (place.name === "New bot")
    await sheet(page).getByRole("button", { name: "Connect an account", exact: true }).click();
  await expect(page.getByRole("list", { name: "Providers" })).toBeVisible();
}

/** The offer's card, behind Claude's tile in the place's picker. */
async function openCard(page: Page, place: Place) {
  await toPicker(page, place);
  await tile(page).click();
  await expect(offer(page)).toBeVisible();
}

type Fixture = {
  clawtrateFixture: {
    endClaudeSignIn(ended: string): void;
    claudeSignIns(): { started: number; waiting: boolean };
  };
};
/** The host's sign-in waiting ends so. */
const endSignIn = (page: Page, ended: string) =>
  page.evaluate(
    (ended) => (window as unknown as Fixture).clawtrateFixture.endClaudeSignIn(ended),
    ended,
  );
/** How many sign-ins the host started, and whether one waits. */
const signIns = (page: Page) =>
  page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.claudeSignIns());

/** Chooses the plan as the account, then presses the sheet's own Create. */
async function chooseAndCreate(page: Page) {
  await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
  const chosen = sheet(page).getByTestId("claude-plan-chosen");
  await expect(chosen).toContainText(W.planChosen("max"));
  await expect(chosen).toContainText(W.planChosenLine);
  await sheet(page).getByTestId("create").click();
  await expect(done(page)).toBeVisible();
}

for (const size of [WIDE, PHONE])
  test.describe(`the Claude plan where a person is stuck, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const place of PLACES.slice(0, 2)) {
      const where = place.name === "New bot" ? "new-bot" : "first-bot";
      for (const [claude, line] of [
        ["plan", W.planChosen("max")],
        ["not-found", W.offerNotFound],
        ["signed-out", W.offerSignedOut],
      ] as const)
        test(`F-644: ${place.name} offers the plan when Claude Code is ${claude}`, async ({
          page,
        }) => {
          await place.open(page, claude);
          if (claude === "plan") {
            // Found first: one row, above the providers or in place of "No accounts yet".
            await expect(offer(page)).toContainText(line);
            await expect(offer(page)).toHaveAttribute("data-placed", "first");
            await expect(offer(page)).toContainText(W.foundLine);
            await expect(tile(page)).toHaveCount(0);
            await shot(page, `plan-offer-${where}-${claude}-dark-${size.name}.png`);
            return;
          }
          // Not found: nothing of it on the page but Claude's tile among the plans of its picker.
          await expect(offer(page)).toHaveCount(0);
          await expect(page.getByText(W.entryLine, { exact: true })).toHaveCount(0);
          if (where === "new-bot") {
            await shot(page, `plan-offer-${where}-${claude}-dark-${size.name}.png`);
            await toPicker(page, place);
            await expect(tile(page)).toBeVisible();
            await shot(page, `plan-picker-${where}-${claude}-dark-${size.name}.png`);
          } else {
            await expect(tile(page)).toBeVisible();
            await shot(page, `plan-offer-${where}-${claude}-dark-${size.name}.png`);
          }
          await tile(page).click();
          await expect(offer(page)).toContainText(line);
          // Not found, Set up is the card's way on (rule 10), and no filled button.
          if (claude === "not-found") {
            await expect(offer(page)).toContainText(W.setUpHint);
            await expect(offer(page).getByRole("button", { name: W.setUp })).toHaveAttribute(
              "data-variant",
              "primary",
            );
          }
          await shot(page, `plan-card-${where}-${claude}-dark-${size.name}.png`);
        });

      test(`F-644: ${place.name}: Sign in, waiting, and not finished`, async ({ page }) => {
        await place.open(page, "signed-out");
        await openCard(page, place);
        const status = offer(page).getByTestId("claude-plan-status");
        await expect(status).toContainText(W.signInHint);
        await shot(page, `plan-signin-${where}-dark-${size.name}.png`);
        await status.getByRole("button", { name: W.signIn, exact: true }).click();
        await expect(status.getByRole("status")).toContainText(W.signInWaiting);
        await shot(page, `plan-signin-${where}-waiting-dark-${size.name}.png`);
        await endSignIn(page, "unfinished");
        await expect(status.getByRole("status")).toContainText(W.signInUnfinished);
        await shot(page, `plan-signin-${where}-unfinished-dark-${size.name}.png`);
      });

      test(`F-644: ${place.name} with the plan chosen as the account, before Create`, async ({
        page,
      }) => {
        await place.open(page, "plan");
        await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
        await expect(sheet(page).getByTestId("claude-plan-chosen")).toBeVisible();
        await shot(page, `plan-chosen-${where}-dark-${size.name}.png`);
      });

      test(`F-644: ${place.name}: the bot Create made on the plan`, async ({ page }) => {
        await place.open(page, "plan");
        await chooseAndCreate(page);
        await shot(page, `plan-made-${where}-dark-${size.name}.png`);
      });
    }
  });

test.describe("the Claude plan where a person is stuck, each place", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const place of PLACES) {
    test(`F-644: ${place.name} offers nothing where the host can't look`, async ({ page }) => {
      await place.open(page, null);
      // The host has answered, and the page shows nothing of it.
      await expect
        .poll(async () => (await sentOf(page, "checkClaudeCode")).length)
        .toBeGreaterThan(0);
      await expect(offer(page)).toHaveCount(0);
      await expect(tile(page)).toHaveCount(0);
    });

    for (const [claude, line, hint, href] of [
      // Not found where Set up can't be offered (no lock): today's words, the link and Check again.
      ["nolock", W.offerNotFound, W.offerNotFoundHint, "https://code.claude.com/docs/en/setup"],
      ["other", W.otherSignIn, W.offerOtherHint, "https://code.claude.com/docs/en/authentication"],
    ] as const)
      test(`F-644: ${place.name}, Claude Code ${claude}: one sentence of what to do, Claude Code's own page in the browser, and Check again`, async ({
        page,
      }) => {
        await place.open(page, claude);
        await openCard(page, place);
        // Signed in another way: words only, no Sign in, which would replace that sign-in.
        await expect(offer(page).getByRole("button", { name: W.signIn, exact: true })).toHaveCount(
          0,
        );
        const status = offer(page).getByTestId("claude-plan-status");
        await expect(status).toContainText(line);
        await expect(status).toContainText(hint);
        // A state, not a warning: the plain card, with no icon.
        await expect(status).not.toHaveAttribute("data-tone");
        await expect(status.locator("> .icon")).toHaveCount(0);
        const link = offer(page).getByRole("link");
        await expect(link).toHaveAttribute("href", href);
        await expect(link).toHaveAttribute("target", "_blank");
        await expect(offer(page)).toContainText(`(${W.offerWhere})`);
        // Nothing to use, and no field: nothing of a sign-in is ever asked for here.
        await expect(
          offer(page).getByRole("button", { name: W.useFound, exact: true }),
        ).toHaveCount(0);
        await expect(offer(page).getByRole("textbox")).toHaveCount(0);
        const asked = (await sentOf(page, "checkClaudeCode")).length;
        await offer(page).getByRole("button", { name: W.checkAgain }).click();
        await expect
          .poll(async () => (await sentOf(page, "checkClaudeCode")).length)
          .toBe(asked + 1);
      });

    test(`F-644: ${place.name}, Claude Code signed out: Sign in starts its own sign-in with the stamp alone, waits with Cancel, the ordinary button, and turns to found only by the check after it`, async ({
      page,
    }) => {
      await place.open(page, "signed-out");
      await openCard(page, place);
      const status = offer(page).getByTestId("claude-plan-status");
      await expect(status).toContainText(W.offerSignedOut);
      await expect(status).toContainText(W.signInHint);
      // A state, not a warning; and Sign in is the one thing to act on there: filled.
      await expect(status).not.toHaveAttribute("data-tone");
      const signIn = status.getByRole("button", { name: W.signIn, exact: true });
      await expect(signIn).toHaveAttribute("data-variant", "primary");
      // Nothing of a sign-in is ever asked for here.
      await expect(offer(page).getByRole("textbox")).toHaveCount(0);
      await signIn.click();
      await expect(status.getByRole("status")).toContainText(W.signInWaiting);
      await expect(status.getByRole("button", { name: W.cancel })).not.toHaveAttribute(
        "data-variant",
      );
      await expect(status.getByRole("button", { name: W.signIn, exact: true })).toHaveCount(0);
      const sent = await sentOf(page, "signInClaudeCode");
      expect(sent).toHaveLength(1);
      expect(Object.keys(sent[0]!).sort()).toEqual(["stamp", "type"]);
      const asked = (await sentOf(page, "checkClaudeCode")).length;
      await endSignIn(page, "found");
      await expect(offer(page)).toHaveAttribute("data-placed", "first");
      await expect(offer(page)).toContainText(W.foundLine);
      expect((await sentOf(page, "checkClaudeCode")).length).toBe(asked + 1);
      expect(await signIns(page)).toEqual({ started: 1, waiting: false });
    });

    test(`F-644: ${place.name}: Cancel, or a sign-in that ended with no plan, is not finished, with Sign in, Check again and Claude Code's own page`, async ({
      page,
    }) => {
      await place.open(page, "signed-out");
      await openCard(page, place);
      const status = offer(page).getByTestId("claude-plan-status");
      for (const end of ["cancel", "unfinished"] as const) {
        await status.getByRole("button", { name: W.signIn, exact: true }).click();
        await expect(status.getByRole("status")).toContainText(W.signInWaiting);
        if (end === "cancel") await status.getByRole("button", { name: W.cancel }).click();
        else await endSignIn(page, "unfinished");
        await expect(status.getByRole("status")).toContainText(W.signInUnfinished);
        await expect(status).toContainText(W.signInUnfinishedHint);
        await expect(status.getByRole("button", { name: W.signIn, exact: true })).toBeVisible();
        await expect(status.getByRole("button", { name: W.checkAgain })).toBeVisible();
        await expect(status.getByRole("link")).toHaveAttribute(
          "href",
          "https://code.claude.com/docs/en/authentication",
        );
        expect(await signIns(page)).toMatchObject({ waiting: false });
      }
      expect(await sentOf(page, "cancelClaudeCodeSignIn")).toHaveLength(1);
      expect(await signIns(page)).toEqual({ started: 2, waiting: false });
    });
  }

  for (const place of [PLACES[0]!, PLACES[2]!])
    test(`F-644: ${place.name}: Claude is a tile among the plans, second after OpenAI, that opens the card; nothing sits at the foot; Back gives the tile its focus`, async ({
      page,
    }) => {
      await place.open(page, "not-found");
      const grid = page.getByRole("list", { name: "Providers" });
      await expect(grid.getByRole("button").nth(0)).toHaveText(/^OpenAI/);
      await expect(grid.getByRole("button").nth(1)).toHaveText(W.tileName);
      await expect(page.getByText(W.entryLine, { exact: true })).toHaveCount(0);
      await expect(offer(page)).toHaveCount(0);
      await tile(page).click();
      await expect(page.getByRole("heading", { name: W.tileName })).toBeVisible();
      await expect(offer(page)).toContainText(W.offerNotFound);
      await page.getByRole("button", { name: W.backToProviders }).click();
      await expect(tile(page)).toBeFocused();
    });

  test("F-644: a bot's Connect page: Back from Claude's card while its sign-in waits cancels it; the card says it didn't finish", async ({
    page,
  }) => {
    await PLACES[2]!.open(page, "signed-out");
    await openCard(page, PLACES[2]!);
    await offer(page).getByRole("button", { name: W.signIn, exact: true }).click();
    await expect(offer(page).getByRole("status")).toContainText(W.signInWaiting);
    await page.getByRole("button", { name: W.backToProviders }).click();
    await expect.poll(() => sentOf(page, "cancelClaudeCodeSignIn")).toHaveLength(1);
    expect(await signIns(page)).toEqual({ started: 1, waiting: false });
    await tile(page).click();
    await expect(offer(page).getByRole("status")).toContainText(W.signInUnfinished);
  });

  for (const place of PLACES.slice(0, 2))
    test(`F-644: ${place.name}: Use this sign-in chooses the account and makes nothing; Create makes the bot on the plan`, async ({
      page,
    }) => {
      await place.open(page, "plan");
      // What changes for the bot, behind the found row's "i".
      await offer(page)
        .getByRole("button", { name: `About ${W.changesTitle}` })
        .click();
      await expect(offer(page).getByTestId("claude-plan-changes").getByRole("listitem")).toHaveText(
        [...W.changes],
      );
      await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
      await expect(sheet(page).getByTestId("claude-plan-chosen")).toContainText(
        W.planChosen("max"),
      );
      // Chosen, not made: nothing went to the host but its check.
      expect(await sentOf(page, "createClaudeCodeBot")).toEqual([]);
      expect(await sentOf(page, "useClaudeCode")).toEqual([]);
      // The name is the person's, as for any provider, before the one Create.
      if (place.name === "first-bot setup")
        await sheet(page).getByRole("textbox", { name: "Name" }).fill("Pine");
      await sheet(page).getByTestId("create").click();
      const name = place.name === "first-bot setup" ? "Pine" : place.bot;
      await expect(done(page).getByRole("status")).toHaveText(W.setToRun(name, "max"));
      await expect(done(page)).toContainText(W.tryIt);
      await expect(done(page).getByRole("button", { name: W.undo })).toBeVisible();
      const made = await sentOf(page, "createClaudeCodeBot");
      expect(made).toHaveLength(1);
      // Its name, and New bot's job, and nothing of an account or model; with the mode and the
      // connection its card was shown on, here on this Mac.
      expect(Object.keys(made[0]!).sort()).toEqual(
        place.name === "New bot"
          ? ["avatar", "job", "name", "shown", "stamp", "type"]
          : ["avatar", "name", "shown", "stamp", "type"],
      );
      expect(made[0]!.name).toBe(name);
      expect(made[0]!.shown).toEqual({ mode: "local", hello: expect.any(Number) });
      // Nothing is asked of the bot: what it answers is for its own conversation.
      for (const type of ["sendMessage", "createTask", "sendSetupMessage"])
        expect(await sentOf(page, type)).toEqual([]);
      await done(page)
        .getByRole("button", { name: W.message(name) })
        .click();
      await expect(sheet(page)).toHaveCount(0);
    });

  test("F-644: a bot made on the plan but not whole lands on the same Finish as any creation", async ({
    page,
  }) => {
    await openFixture(
      page,
      "scene=first-bot&access=admin&accounts=none&gatewayName=New%20gateway&claude=plan&create=partial",
      "dark",
    );
    await chooseAndCreate(page).catch(() => {});
    await expect(sheet(page).getByRole("button", { name: /^Finish / })).toBeVisible();
    await expect(done(page)).toHaveCount(0);
  });

  test("F-644: Finish of a bot made on the plan moves that bot onto it, once, and lands on its card", async ({
    page,
  }) => {
    await openFixture(
      page,
      "scene=first-bot&access=admin&accounts=none&gatewayName=New%20gateway&claude=plan&create=partial",
      "dark",
    );
    await chooseAndCreate(page).catch(() => {});
    await sheet(page)
      .getByRole("button", { name: /^Finish / })
      .click();
    await expect(done(page).getByRole("status")).toHaveText(W.setToRun("Juniper", "max"));
    await expect(done(page).getByRole("button", { name: W.undo })).toBeVisible();
    const made = (await sentOf(page, "createBot"))[0] as { name?: string } | undefined;
    const moved = await sentOf(page, "useClaudeCode");
    expect(moved).toHaveLength(1);
    expect(moved[0]!.botId).toBe((await sentOf(page, "finishBot"))[0]!.botId);
    expect(made?.name).toBe("Juniper");
  });

  test("F-644: Finish of a bot made on the plan, the plan gone before the move: it says the bot isn't on the plan, with the app's next steps", async ({
    page,
  }) => {
    await openFixture(
      page,
      "scene=first-bot&access=admin&accounts=none&gatewayName=New%20gateway&claude=moverefused&create=partial",
      "dark",
    );
    await chooseAndCreate(page).catch(() => {});
    await sheet(page)
      .getByRole("button", { name: /^Finish / })
      .click();
    await expect(done(page).getByRole("status")).toHaveText(W.madeNotMoved("Juniper"));
    await expect(done(page).getByRole("button", { name: W.connectAccount })).toBeVisible();
    await expect(done(page).getByRole("button", { name: W.deleteBot })).toBeVisible();
    await expect(done(page).getByRole("button", { name: W.undo })).toHaveCount(0);
    expect(await sentOf(page, "useClaudeCode")).toHaveLength(1);
  });

  test("F-644: Finish of an ordinary bot left unfinished moves nothing onto the plan", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&access=admin&claude=plan&create=partial`,
      "dark",
    );
    await page.keyboard.press("ControlOrMeta+n");
    await page.getByRole("textbox", { name: "Name" }).fill("Viral");
    await page.getByRole("textbox", { name: "What is it for?" }).fill("Keeps my notes in order.");
    await page.getByRole("button", { name: "Next" }).click();
    await page.getByRole("radio", { name: /^OpenAI · Home/ }).click();
    await page.getByTestId("create").click();
    await page.getByTestId("create-partial").getByRole("button", { name: "Finish Viral" }).click();
    await expect(sheet(page)).toHaveCount(0);
    expect(await sentOf(page, "finishBot")).toHaveLength(1);
    expect(await sentOf(page, "useClaudeCode")).toEqual([]);
  });

  test("F-644: a bot's Connect page moves that bot: its first line, then a filled Message and Undo, and no grey sentence (the plan was checked)", async ({
    page,
  }) => {
    await PLACES[2]!.open(page, "plan");
    await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
    await expect(done(page).getByRole("status")).toHaveText(W.setToRun("Otto", "max"));
    // The pane's card matches the one where nothing was checked: Message says how to try it.
    await expect(done(page)).not.toContainText(W.tryIt);
    await expect(done(page).locator("p.b-hint")).toHaveCount(0);
    expect(await sentOf(page, "useClaudeCode")).toEqual([
      expect.objectContaining({ botId: "otto" }),
    ]);
    expect(await sentOf(page, "createClaudeCodeBot")).toEqual([]);
    await expect(done(page).locator(".b-actions").getByRole("button")).toHaveText([
      W.message("Otto"),
      W.undo,
    ]);
    await expect(done(page).locator('button[data-variant="primary"]')).toHaveText([
      W.message("Otto"),
    ]);
    await picture(page, "plan-moved-local-dark-1440.png");
  });

  test("F-644: leaving a bot's Connect page and coming back draws Undo from the host's list alone", async ({
    page,
  }) => {
    await PLACES[2]!.open(page, "plan");
    await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
    await expect(done(page).getByRole("button", { name: W.undo })).toBeVisible();
    const connect = page.getByTestId("bot-settings").locator("[data-bs-connect]");
    await page.getByTestId("bot-settings").getByRole("button", { name: /^Back/ }).first().click();
    await expect(connect).toHaveCount(0);
    const asked = (await sentOf(page, "claudeCodeMoves")).length;
    await page
      .getByTestId("turn-error")
      .getByRole("button", { name: "Connect an account" })
      .click();
    await expect(done(page).getByRole("button", { name: W.undo })).toBeVisible();
    expect((await sentOf(page, "claudeCodeMoves")).length).toBeGreaterThan(asked);
  });

  test("F-644: a refused Undo says why and keeps its Undo", async ({ page }) => {
    await PLACES[2]!.open(page, "undorefused");
    await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(done(page).getByRole("alert")).toHaveText("The gateway refused the change.");
    await expect(done(page).getByRole("button", { name: W.undo })).toBeEnabled();
  });

  test("F-644: an Undo the host still lists (not put back) keeps Undo, and says so", async ({
    page,
  }) => {
    await PLACES[2]!.open(page, "unconfirmed");
    await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(done(page)).toContainText(W.undone("Otto", NOT_RESTORED));
    await expect(done(page).getByRole("button", { name: W.undo })).toBeEnabled();
  });

  test("F-644: Undo of a bot made on the plan says it is off the plan with no account yet, removes nothing, and offers the app's next steps", async ({
    page,
  }) => {
    await PLACES[1]!.open(page, "plan");
    await chooseAndCreate(page);
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(done(page)).toContainText(W.undoneMade("Viral"));
    // Read out once: by one live region, the sheet's announcer, not again by the card.
    await expect(
      page.locator('[role="status"], [aria-live]').filter({ hasText: W.undoneMade("Viral") }),
    ).toHaveCount(1);
    // Never "as before": a bot made here never ran any other way.
    await expect(done(page)).not.toContainText(W.undone("Viral", RESTORED));
    // Undo itself removes nothing: nothing of a delete was sent.
    for (const type of ["readBotDelete", "deleteBot", "finishBotDelete"])
      expect(await sentOf(page, type)).toEqual([]);
    await expect(done(page).getByRole("button", { name: W.connectAccount })).toBeVisible();
    // Delete is the app's own, with its confirmation, and only once asked for.
    await done(page).getByRole("button", { name: W.deleteBot }).click();
    await expect(page.getByTestId("delete-bot")).toBeVisible();
    expect(await sentOf(page, "deleteBot")).toEqual([]);
  });

  test("F-644: an Undo of a bot made on the plan that the host still lists (not put back) keeps Undo", async ({
    page,
  }) => {
    await PLACES[1]!.open(page, "unconfirmed");
    await chooseAndCreate(page);
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(done(page)).toContainText(W.undone("Viral", NOT_RESTORED));
    await expect(done(page).getByRole("button", { name: W.undo })).toBeEnabled();
  });

  test("F-644: Undo of a bot made on the plan, where the gateway's own default still routes it, says so and asks for no account", async ({
    page,
  }) => {
    await PLACES[1]!.open(page, "viadefault");
    await chooseAndCreate(page);
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(done(page)).toContainText(W.undoneMadeDefault("Viral"));
    await expect(done(page).getByRole("button", { name: W.connectAccount })).toHaveCount(0);
  });

  test("F-644: after Undo, Connect an account opens the made bot's Connect page", async ({
    page,
  }) => {
    await PLACES[1]!.open(page, "plan");
    await chooseAndCreate(page);
    await done(page).getByRole("button", { name: W.undo }).click();
    await done(page).getByRole("button", { name: W.connectAccount }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByTestId("bot-settings").locator("[data-bs-connect]")).toBeVisible();
  });

  test("F-644: a bot made on the plan keeps its Undo on its own page once New bot is closed", async ({
    page,
  }) => {
    await PLACES[1]!.open(page, "plan");
    await chooseAndCreate(page);
    await sheet(page).getByRole("button", { name: "Close" }).click();
    await expect(sheet(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = page.getByRole("dialog", { name: "Settings" });
    await settings.getByRole("button", { name: "Accounts", exact: true }).click();
    await settings.getByTestId("existing-sign-in").click();
    const card = settings.getByTestId("claude-plan-done");
    await expect(card.getByRole("status")).toHaveText(W.setToRun("Viral", "max"));
    await expect(card.getByRole("button", { name: W.undo })).toBeVisible();
  });

  test("F-644: Undo on a bot's Connect page, of a bot that ran another way before, says it runs as before", async ({
    page,
  }) => {
    await PLACES[2]!.open(page, "plan");
    await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
    await done(page).getByRole("button", { name: W.undo }).click();
    await expect(done(page)).toHaveText(W.undone("Otto", RESTORED));
  });

  for (const place of [PLACES[0]!, PLACES[2]!])
    for (const claude of ["plan", "not-found", "signed-out", "unavailable"])
      test(`F-644: ${place.name}: a key being typed stays, with its focus, when the check answers ${claude} late`, async ({
        page,
      }) => {
        await place.open(page, `${claude}&claudelate=1`);
        await page.getByText("Use an API key instead").click();
        const key = page.getByTestId("api-key");
        await key.click();
        await key.pressSequentially("made-up-key");
        await page.evaluate(() =>
          (
            window as unknown as { clawtrateFixture: { answerClaudeCheck: () => void } }
          ).clawtrateFixture.answerClaudeCheck(),
        );
        await expect
          .poll(async () => (await sentOf(page, "checkClaudeCode")).length)
          .toBeGreaterThan(0);
        // Found, the row comes first; otherwise Claude's tile is among the plans.
        if (claude === "plan") await expect(offer(page)).toBeVisible();
        else if (claude !== "unavailable") await expect(tile(page)).toBeVisible();
        await expect(key).toHaveValue("made-up-key");
        await expect(key).toBeFocused();
      });

  test("F-644: a bot's Connect page: the same gateway reconnecting keeps the picker, its open list and its focus; another gateway starts the offer again", async ({
    page,
  }) => {
    await PLACES[2]!.open(page, "signed-out");
    await expect(tile(page)).toBeVisible();
    const connect = page.getByTestId("bot-settings");
    await connect.getByRole("button", { name: "Show more" }).click();
    const last = connect.locator(".b-tiles .b-tile").last();
    await last.focus();
    type Connection = { gatewayId: string | null; connectedAt: number | null };
    type Handle = {
      clawtrateFixture: {
        getState(): { connection: Connection };
        setState(change: (state: { connection: Connection }) => { connection: Connection }): void;
      };
    };
    const reconnect = (change: Partial<Connection>) =>
      page.evaluate((change) => {
        (window as unknown as Handle).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, ...change },
        }));
      }, change);
    const gatewayId = await page.evaluate(
      () => (window as unknown as Handle).clawtrateFixture.getState().connection.gatewayId,
    );
    // The tile drawn before, marked: the same element after, not one drawn anew.
    await last.evaluate((element) => void ((element as { drawnBefore?: true }).drawnBefore = true));
    const asked = (await sentOf(page, "checkClaudeCode")).length;
    // A connect clears the gateway's id until its identity read answers, then the same one.
    await reconnect({ gatewayId: null, connectedAt: 2_000_000_000_000 });
    await reconnect({ gatewayId, connectedAt: 2_000_000_000_000 });
    await expect(last).toBeFocused();
    expect(await last.evaluate((element) => (element as { drawnBefore?: true }).drawnBefore)).toBe(
      true,
    );
    await expect(connect.getByRole("button", { name: "Show more" })).toHaveCount(0);
    expect((await sentOf(page, "checkClaudeCode")).length).toBe(asked);
    // Another gateway: the offer starts again, and asks the host again.
    await reconnect({ gatewayId: null, connectedAt: 2_000_000_100_000 });
    await reconnect({ gatewayId: "gateway-after", connectedAt: 2_000_000_100_000 });
    await expect
      .poll(async () => (await sentOf(page, "checkClaudeCode")).length)
      .toBeGreaterThan(asked);
  });

  test("F-644: New bot: Connect an account keeps its place and its focus when the check finds the plan, and only turns quiet", async ({
    page,
  }) => {
    await PLACES[1]!.open(page, "plan&claudelate=1");
    const button = sheet(page).getByRole("button", { name: "Connect an account", exact: true });
    await expect(button).toHaveAttribute("data-variant", "primary");
    await button.focus();
    await button.evaluate(
      (element) => void ((element as { drawnBefore?: true }).drawnBefore = true),
    );
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { answerClaudeCheck: () => void } }
      ).clawtrateFixture.answerClaudeCheck(),
    );
    await expect(offer(page)).toHaveAttribute("data-placed", "first");
    await expect(sheet(page).getByText("No accounts yet")).toHaveCount(0);
    await expect(button).toHaveAttribute("data-variant", "quiet");
    await expect(button).toBeFocused();
    expect(
      await button.evaluate((element) => (element as { drawnBefore?: true }).drawnBefore),
    ).toBe(true);
  });

  test("F-644: New bot: no plan found, the Account step has nothing of the offer, and Claude's tile is one press away; Use from its card chooses the plan and makes nothing", async ({
    page,
  }) => {
    await PLACES[1]!.open(page, "signed-out");
    await expect(offer(page)).toHaveCount(0);
    await expect(sheet(page).getByText("No accounts yet")).toBeVisible();
    await openCard(page, PLACES[1]!);
    await offer(page).getByRole("button", { name: W.signIn, exact: true }).click();
    await endSignIn(page, "found");
    // Found by the check: the row is first in the picker, with Use.
    await offer(page).getByRole("button", { name: W.useFound, exact: true }).click();
    await expect(page.getByRole("heading", { name: "Account", level: 2 })).toBeVisible();
    await expect(sheet(page).getByTestId("claude-plan-chosen")).toContainText(W.planChosen("max"));
    expect(await sentOf(page, "createClaudeCodeBot")).toEqual([]);
    expect(await sentOf(page, "useClaudeCode")).toEqual([]);
  });

  test("F-644: a gateway that offers no sign-in and takes no key still shows Claude's tile, alone", async ({
    page,
  }) => {
    await openFixture(
      page,
      "scene=first-bot&access=admin&accounts=none&nosignins=1&gatewayName=New%20gateway&claude=signed-out",
      "dark",
    );
    const grid = page.getByRole("list", { name: "Providers" });
    await expect(grid.getByRole("button")).toHaveText([W.tileName]);
    await expect(page.getByText("This gateway offers no sign-in Clawtrate can start")).toHaveCount(
      0,
    );
    await tile(page).click();
    await expect(offer(page)).toContainText(W.offerSignedOut);
  });

  test("F-644: Sign in is the page's one filled button on its card; Check again and Cancel are ordinary buttons", async ({
    page,
  }) => {
    await PLACES[0]!.open(page, "signed-out");
    await openCard(page, PLACES[0]!);
    const status = offer(page).getByTestId("claude-plan-status");
    const primary = sheet(page).locator('.button[data-variant="primary"]');
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText(W.signIn);
    await status.getByRole("button", { name: W.signIn, exact: true }).click();
    await expect(status.getByRole("button", { name: W.cancel })).not.toHaveAttribute(
      "data-variant",
    );
    await status.getByRole("button", { name: W.cancel }).click();
    await expect(status.getByRole("button", { name: W.checkAgain })).not.toHaveAttribute(
      "data-variant",
    );
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText(W.signIn);
    // The not-found card's Check again too.
    await page.goto("about:blank");
    await PLACES[0]!.open(page, "nolock");
    await openCard(page, PLACES[0]!);
    await expect(offer(page).getByRole("button", { name: W.checkAgain })).not.toHaveAttribute(
      "data-variant",
    );
  });

  test("F-644: by keyboard, Set up gives focus to the installing line, and the end gives it to Try again, never leaving it on the card", async ({
    page,
  }) => {
    await PLACES[0]!.open(page, "not-found");
    await openCard(page, PLACES[0]!);
    const status = offer(page).getByTestId("claude-plan-status");
    await status.getByRole("button", { name: W.setUp }).focus();
    await page.keyboard.press("Enter");
    await expect(status.getByText(W.installing)).toBeFocused();
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { endClaudeSetUp(ended: string): void } }
      ).clawtrateFixture.endClaudeSetUp("failed"),
    );
    await expect(status.getByRole("button", { name: W.tryAgain })).toBeFocused({
      timeout: 15_000,
    });
  });

  test("F-644: while it installs, a check slower than the tick is waited for, never asked over, and the card moves on by its answer", async ({
    page,
  }) => {
    await page.clock.install({ time: NOW });
    await PLACES[0]!.open(page, "not-found");
    await openCard(page, PLACES[0]!);
    const status = offer(page).getByTestId("claude-plan-status");
    await status.getByRole("button", { name: W.setUp }).click();
    await expect(status.getByText(W.installing)).toBeVisible();
    type Hooks = {
      clawtrateFixture: {
        holdClaudeChecks(): void;
        claudeChecksHeld(): number;
        answerClaudeCheck(): void;
        endClaudeSetUp(ended: string): void;
      };
    };
    const held = () =>
      page.evaluate(() => (window as unknown as Hooks).clawtrateFixture.claudeChecksHeld());
    await page.evaluate(() => (window as unknown as Hooks).clawtrateFixture.holdClaudeChecks());
    // The tick asks once; the look is slow (held), and later ticks don't ask over it.
    await page.clock.runFor(SET_UP_POLL_MS);
    await expect.poll(held).toBe(1);
    await page.clock.runFor(SET_UP_POLL_MS * 3);
    expect(await held()).toBe(1);
    // Claude Code is there by the time the slow look answers: the card shows it.
    await page.evaluate(() => {
      const fixture = (window as unknown as Hooks).clawtrateFixture;
      fixture.endClaudeSetUp("found");
      fixture.answerClaudeCheck();
    });
    await expect(status).toContainText(W.offerSignedOut);
  });

  test("F-644: by keyboard, Sign in gives focus to Cancel, and the plan found gives it to Use", async ({
    page,
  }) => {
    await PLACES[0]!.open(page, "signed-out");
    await openCard(page, PLACES[0]!);
    const status = offer(page).getByTestId("claude-plan-status");
    await status.getByRole("button", { name: W.signIn, exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(status.getByRole("button", { name: W.cancel })).toBeFocused();
    await endSignIn(page, "found");
    await expect(offer(page).getByRole("button", { name: W.useFound, exact: true })).toBeFocused();
  });

  for (const [claude, title, also] of [
    ["not-found", W.offerNotFound, null],
    ["nolock", W.offerNotFound, null],
    ["signed-out", W.signIn, W.signInPrivate],
    ["setupfailed", W.setUpUnfinished, W.setUpRetryHint],
  ] as const)
    test(`F-644: Claude Code ${claude}: the card's one grey sentence ends with an "i" that says the plan's limits`, async ({
      page,
    }) => {
      await PLACES[0]!.open(page, claude);
      await openCard(page, PLACES[0]!);
      const status = offer(page).getByTestId("claude-plan-status");
      await expect(page.getByText(W.planLimits, { exact: false })).toBeHidden();
      await status.getByRole("button", { name: `About ${title}` }).click();
      const said = page.getByText(W.planLimits, { exact: false });
      await expect(said).toBeVisible();
      if (also) await expect(page.getByText(also, { exact: false }).last()).toBeVisible();
    });

  test("F-644: Check again on Claude's card keeps the card, says it is looking, and keeps focus in it", async ({
    page,
  }) => {
    await PLACES[0]!.open(page, "nolock");
    await openCard(page, PLACES[0]!);
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { holdClaudeChecks(): void } }
      ).clawtrateFixture.holdClaudeChecks(),
    );
    await offer(page).getByRole("button", { name: W.checkAgain }).focus();
    await page.keyboard.press("Enter");
    const looking = offer(page).getByText(W.checking);
    await expect(looking).toBeVisible();
    await expect(looking).toBeFocused();
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { answerClaudeCheck(): void } }
      ).clawtrateFixture.answerClaudeCheck(),
    );
    await expect(offer(page)).toContainText(W.offerNotFound);
    await expect(offer(page).getByRole("button", { name: W.checkAgain })).toBeFocused();
  });

  test("F-644: the card's words are one live region, there from the start, never left busy", async ({
    page,
  }) => {
    await PLACES[0]!.open(page, "signed-out");
    await openCard(page, PLACES[0]!);
    const region = offer(page).getByTestId("claude-plan-status").getByRole("status");
    await expect(region).toContainText(W.signInHint);
    const before = await region.elementHandle();
    await offer(page).getByRole("button", { name: W.signIn, exact: true }).click();
    await expect(region).toContainText(W.signInWaiting);
    await expect(region).not.toHaveAttribute("aria-busy", /.*/);
    // The same element: each change is said in the region that was already there.
    expect(await region.evaluate((element, earlier) => element === earlier, before)).toBe(true);
  });

  test("F-644: Cancel while the check after a found sign-in is out: the card stays not finished, and never turns found", async ({
    page,
  }) => {
    await PLACES[0]!.open(page, "signed-out");
    await openCard(page, PLACES[0]!);
    const status = offer(page).getByTestId("claude-plan-status");
    await status.getByRole("button", { name: W.signIn, exact: true }).click();
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { holdClaudeChecks(): void } }
      ).clawtrateFixture.holdClaudeChecks(),
    );
    await endSignIn(page, "found");
    // The host said found; the check after it is held, and the card still waits.
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { clawtrateFixture: { claudeChecksHeld(): number } }
          ).clawtrateFixture.claudeChecksHeld(),
        ),
      )
      .toBe(1);
    await status.getByRole("button", { name: W.cancel }).click();
    await expect(status.getByRole("status")).toContainText(W.signInUnfinished);
    await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { answerClaudeCheck(): void } }
      ).clawtrateFixture.answerClaudeCheck(),
    );
    await settle(page);
    await expect(status.getByRole("status")).toContainText(W.signInUnfinished);
    await expect(offer(page)).not.toHaveAttribute("data-placed", "first");
  });

  test("F-644: after Use on a bot's Connect page, focus is on the result's first action", async ({
    page,
  }) => {
    await PLACES[2]!.open(page, "plan");
    await offer(page).getByRole("button", { name: W.useFound, exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(done(page).getByRole("status")).toHaveText(W.setToRun("Otto", "max"));
    // The pane's card leads with Message, checked here or not.
    await expect(done(page).getByRole("button", { name: W.message("Otto") })).toBeFocused();
  });
});
