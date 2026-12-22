// First-bot setup's starter bots (F-676) on the engine, dark, at 1440 and phone width: ticked
// starters count in Create and are made after the first bot, each with its job and no first
// message; each shows its progress, and one that fails offers Try again without stopping the next;
// a connection that can't manage bots is offered none. The first bot takes a job as New bot does,
// or none (F-627, #2913), and is sent nothing but the first request Create and ask sends (#3734).
// The fixture is made the engine's as its
// client folds it (visual/bots-helpers.ts); the fixture answers each Create, and the starters it
// holds or fails are named in the address (`starter=`).
import { test, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";

const FIRST = "scene=first-bot&access=admin&accounts=none";
const JOB = "Keeps my reading list and tells me what to read next.";

/** What the page sent to make bots and to ask one, in order. */
const madeAndAsked = (page: Page) =>
  page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { sent: BridgeCommand[] };
    };
    return clawtrateFixture.sent.flatMap((command): Record<string, string | null>[] =>
      command.type === "createBot"
        ? [{ made: command.name, job: command.job ?? null }]
        : command.type === "sendSetupMessage"
          ? [{ asked: command.text }]
          : [],
    );
  });

/** First-bot setup on the engine, with Codex's plan chosen as the first bot's account. */
async function setup(page: Page, query = "") {
  await openFixture(page, `${FIRST}${query}`);
  await onEngine(page);
  await page.getByRole("button", { name: "Get started" }).click();
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
  await dialog.getByRole("radio", { name: /^Your ChatGPT plan/ }).click();
  return dialog;
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`first bot at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-676: two starter bots ticked count in Create, and are made after the first bot, with their jobs and no first message", async ({
      page,
    }) => {
      const dialog = await setup(page);
      const starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await expect(starters.getByRole("checkbox")).toHaveCount(4);
      for (const box of await starters.getByRole("checkbox").all())
        await expect(box).not.toBeChecked();
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await expect(dialog.getByRole("button", { name: "Create 2 bots" })).toBeEnabled();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await starters.getByRole("checkbox", { name: /^Scout/ }).check();
      await starters.getByRole("checkbox", { name: /^Scout/ }).uncheck();
      await expect(dialog.getByRole("button", { name: "Create 3 bots" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      await expect(page.getByTestId("composer-input")).toBeFocused();
      await expect(dialog).toHaveCount(0);
      const sent = await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { sent: BridgeCommand[] };
        };
        return clawtrateFixture.sent.flatMap((command) =>
          command.type === "createBot"
            ? [{ name: command.name, job: command.job ?? null }]
            : command.type === "sendSetupMessage"
              ? [{ name: "setup message", job: null }]
              : [],
        );
      });
      expect(sent.map((each) => each.name)).toEqual(["Juniper", "Sol", "Keeper"]);
      expect(sent[1]!.job).toMatch(/^Run my routines\./);
      expect(sent[2]!.job).toMatch(/^Look after the health of the machine you run on/);
    });

    test("F-676: each starter shows its progress, and one that fails offers Try again without stopping the next", async ({
      page,
    }) => {
      let dialog = await setup(page, "&starter=hold:Keeper");
      let starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      starters = dialog.getByRole("group", { name: "Starter bots" });
      await expect(dialog.getByText("Juniper is ready.")).toBeVisible();
      await expect(starters.locator('[data-starter="sol"]')).toContainText("Added");
      await expect(starters.locator('[data-starter="keeper"]')).toContainText("Adding…");
      await expect(dialog.getByRole("button", { name: "Adding starter bots…" })).toBeDisabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-adding-dark-${size.name}.png`);

      dialog = await setup(page, "&starter=fail:Sol");
      starters = dialog.getByRole("group", { name: "Add starter bots too" });
      await starters.getByRole("checkbox", { name: /^Sol/ }).check();
      await starters.getByRole("checkbox", { name: /^Keeper/ }).check();
      await dialog.getByRole("button", { name: "Create 3 bots" }).click();
      starters = dialog.getByRole("group", { name: "Starter bots" });
      await expect(starters.locator('[data-starter="keeper"]')).toContainText("Added");
      await expect(starters.getByRole("alert")).toHaveText(
        "Couldn’t add Sol. The engine didn't confirm it.Try again",
      );
      await expect(dialog.getByRole("button", { name: "Try again to add Sol" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Open Juniper" })).toBeEnabled();
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-starters-failed-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Open Juniper" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId("composer-input")).toBeFocused();
    });

    test("F-627 #3734: a first bot given a job is made with it, and opens with nothing sent", async ({
      page,
    }) => {
      const dialog = await setup(page);
      const job = dialog.getByRole("textbox", { name: "What is it for?" });
      await expect(job).toHaveAttribute(
        "placeholder",
        "For example: keeps my reading list and tells me what to read next",
      );
      await job.fill(JOB);
      // A job asks for nothing: Create bot stays Create bot, and no ask to set up is offered.
      const create = dialog.getByRole("button", { name: "Create bot" });
      await expect(create).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Create and set up" })).toHaveCount(0);
      // At desktop width Create is whole in a 1440×900 window as the dialog opens. With the first
      // request under the subscription (#3734) the rest scrolls: the last starter is whole once
      // scrolled to, and Create stays where it was.
      if (size.name === "1440") await expect(create).toBeInViewport({ ratio: 1 });
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-job-dark-${size.name}.png`);
      if (size.name === "1440") {
        const keeper = dialog.locator('[data-starter="keeper"]');
        await keeper.scrollIntoViewIfNeeded();
        await expect(keeper).toBeInViewport({ ratio: 1 });
        await expect(create).toBeInViewport({ ratio: 1 });
      }
      await create.click();
      await expect(dialog).toHaveCount(0);
      await expect(page.locator('.msg[data-role="user"]')).toHaveCount(0);
      expect(await madeAndAsked(page)).toEqual([{ made: "Juniper", job: JOB }]);
      await expect(page.getByTestId("setup-line")).toHaveCount(0);
      await expect(page.getByTestId("job-line")).toHaveCount(0);
    });

    test("#3734: first setup's Create and ask sends the first request as shown, once, and nothing else", async ({
      page,
    }) => {
      const dialog = await setup(page);
      await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
      const request = dialog.getByRole("textbox", { name: "First request" });
      await request.fill("Tell me which three things to read first.");
      await expect(dialog.getByTestId("first-request-line")).toHaveText(
        "Create and ask sends this to Juniper once. Create bot doesn't.",
      );
      await expect(dialog.getByTestId("first-request-line")).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole("button", { name: "Create bot" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Create and ask" }).click();
      await expect(dialog).toHaveCount(0);
      await expect
        .poll(() => madeAndAsked(page))
        .toEqual([
          { made: "Juniper", job: JOB },
          { asked: "Tell me which three things to read first." },
        ]);
      await expect(page.getByTestId("setup-line")).toHaveCount(0);
    });

    test("F-627: a first bot made without a job asks nothing, and a job set in Settings is offered once, above the composer", async ({
      page,
    }) => {
      const dialog = await setup(page);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText("Send a message to start")).toBeVisible();
      expect(await madeAndAsked(page)).toEqual([{ made: "Juniper", job: null }]);
      await expect(page.getByTestId("job-line")).toHaveCount(0);
      await expect(page.getByTestId("setup-line")).toHaveCount(0);

      // The job set in Settings, in the first conversation still.
      await page.keyboard.press("ControlOrMeta+\\");
      await page.getByRole("button", { name: "Bot settings" }).click();
      const row = page.getByTestId("bot-job");
      await row.getByRole("button", { name: "What it's for: Not set yet. Change" }).click();
      const field = page.getByRole("textbox", { name: "What Juniper is for" });
      await field.fill(JOB);
      await field.press("Enter");
      await expect(row).toContainText(JOB);
      await expect(row.getByRole("button", { name: "Ask Juniper to set up" })).toHaveCount(0);
      await expect(row.getByRole("button", { name: "Not now" })).toHaveCount(0);
      await page.keyboard.press("ControlOrMeta+\\");
      await expect(page.getByTestId("work-panel")).toBeHidden();
      const line = page.getByTestId("setup-line");
      await expect(line).toContainText("Juniper hasn't been asked to set itself up yet.");
      await expect(page.getByRole("button", { name: "Ask Juniper to set up" })).toHaveCount(1);
      await expect(line.getByRole("button", { name: "Not now" })).toBeVisible();
      expect(await madeAndAsked(page)).toEqual([{ made: "Juniper", job: null }]);
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-offer-dark-${size.name}.png`);
    });

    test("F-676: a connection without admin access is offered no starter bots", async ({
      page,
    }) => {
      const dialog = await setup(page);
      await expect(dialog.getByRole("group", { name: "Add starter bots too" })).toBeVisible();
      await page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, canManage: false },
        }));
      });
      await expect(dialog.getByRole("group", { name: "Add starter bots too" })).toHaveCount(0);
    });
  });
}

for (const size of SIZES.filter((size) => size.name === "1440" || size.name === "phone")) {
  test.describe(`first job, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));
    test("#3631: switching jobs in setup preserves the name and sends only the chosen job", async ({
      page,
    }) => {
      const dialog = await setup(page);
      const jobs = dialog.getByRole("combobox", { name: "Choose a job" });
      const field = dialog.getByRole("textbox", { name: "What is it for?" });
      await jobs.selectOption("Research");
      await expect(field).toHaveValue(/original sources/);
      await jobs.selectOption("Daily brief");
      const job = await field.inputValue();
      expect(job).toContain("Ask before setting up a recurring brief");
      expect(await madeAndAsked(page)).toEqual([]);
      await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Juniper");
      await settle(page);
      await expect(page).toHaveScreenshot(`first-job-daily-brief-dark-${size.name}.png`);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => madeAndAsked(page)).toEqual([{ made: "Juniper", job }]);
    });
  });
}
