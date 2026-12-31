// First-bot setup's starter bots (F-676) on the engine, dark, at 1440 and phone width: ticked
// starters count in Create and are made after the first bot, each with its job and no first
// message; each shows its progress, and one that fails offers Try again without stopping the next;
// a connection that can't manage bots is offered none. The first bot takes a job as New bot does,
// or none (F-627, #2913), and is sent nothing but the first request Create and ask sends (#3734).
// The fixture is made the engine's as its
// client folds it (visual/bots-helpers.ts); the fixture answers each Create, and the starters it
// holds or fails are named in the address (`starter=`).
import { test, type Locator, type Page } from "@playwright/test";
import type { BridgeCommand, ClawtrateState } from "../packages/core/src/index.ts";
import { FIRST_REQUEST_EXAMPLE } from "../packages/ui/src/bots/first-request.ts";
import { onEngine } from "./bots-helpers.ts";
import { contextFor, expect, openFixture, repeatsAlone, settle, SIZES } from "./fixture.ts";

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

/** How many messages the page sent. */
const sentMessages = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } }
      ).clawtrateFixture.sent.filter((command) => command.type === "sendMessage").length,
  );

/** First-bot setup on the engine, with Codex's plan chosen as the first bot's account. */
async function setup(page: Page, query = "") {
  await openFixture(page, `${FIRST}${query}`);
  await onEngine(page);
  await page.getByRole("button", { name: "Get started" }).click();
  const dialog = page.getByTestId("new-bot");
  await expect(dialog.getByRole("heading", { name: "Make your first bot" })).toBeVisible();
  await dialog.getByRole("radio", { name: /^Codex/ }).click();
  return dialog;
}

test.describe("first bot, with a key held", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("#5578: a held Enter in the job field makes no bot, held Space ticks no starter bot, and new presses do", async ({
    page,
  }) => {
    const dialog = await setup(page);
    const sol = dialog.getByRole("checkbox", { name: /^Sol/ });
    await sol.focus();
    await repeatsAlone(page, " ");
    await settle(page);
    await expect(sol).not.toBeChecked();
    await page.keyboard.press("Space");
    await expect(sol).toBeChecked();
    const job = dialog.getByRole("textbox", { name: "What is it for?" });
    await job.fill(JOB);
    await repeatsAlone(page, "Enter");
    await settle(page);
    // Creating turns the field off, so one still on has started nothing that ends later.
    await expect(job).toBeEnabled();
    expect(await madeAndAsked(page)).toEqual([]);
    await job.press("Enter");
    await expect
      .poll(async () => (await madeAndAsked(page))[0])
      .toMatchObject({ made: "Juniper", job: JOB });
  });
});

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
        "Couldn’t add Sol. Your bots' computer didn't confirm this. Check whether it changed before you try again.Try again",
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

    // The smallest window the Mac app allows, and what is left of it with text at 150%.
    for (const [name, width, height] of size.phone
      ? ([["phone", size.width, size.height]] as const)
      : ([
          ["900", 900, 560],
          ["900-large-text", 600, 373],
        ] as const))
      test(`#5158: the first bot's fields show whole and stand apart, with a long job and request, ${name}`, async ({
        page,
      }) => {
        await page.setViewportSize({ width, height });
        const dialog = await setup(page);
        const job = dialog.getByRole("textbox", { name: "What is it for?" });
        const request = dialog.getByRole("textbox", { name: "First request" });
        /** How much of a field's words its box leaves out. */
        const hidden = (field: Locator) =>
          field.evaluate((box) => Math.max(0, box.scrollHeight - box.clientHeight));
        const tall = async (field: Locator) => (await field.boundingBox())!.height;
        // Empty, the request is one whole line.
        expect(await tall(request)).toBeGreaterThanOrEqual(44);
        expect(await hidden(request)).toBe(0);
        expect(await hidden(job)).toBe(0);
        await job.fill(JOB);
        expect(await hidden(job)).toBe(0);
        const apart = async () => {
          const field = (await job.boundingBox())!;
          const plans = (await dialog
            .getByRole("radiogroup", { name: "Subscription" })
            .boundingBox())!;
          return plans.y - (field.y + field.height);
        };
        // Clear of the ring around the field that is typed in.
        expect(await apart()).toBeGreaterThanOrEqual(8);
        await settle(page);
        await expect(page).toHaveScreenshot(`first-bot-fields-dark-${name}.png`);
        // The longest job is whole, or scrolls in a third of the window's height.
        await job.fill(
          "Reads the garden notes and says what to plant next. ".repeat(9).slice(0, 400),
        );
        if ((await tall(job)) < height * 0.35 - 1) expect(await hidden(job)).toBe(0);
        expect(await apart()).toBeGreaterThanOrEqual(8);
        await job.fill("");
        // A request of a few lines is whole as it is typed, and when the dialog opens with it.
        await request.fill(
          "Tell me which three things to read first, and why each one. ".repeat(2),
        );
        expect(await hidden(request)).toBe(0);
        const typed = await tall(request);
        expect(typed).toBeGreaterThan(60);
        await dialog.getByRole("button", { name: "Close" }).click();
        await expect(dialog).toHaveCount(0);
        await page.getByRole("button", { name: "Get started" }).click();
        await expect(request).toHaveValue(/^Tell me which three things/);
        expect(await tall(request)).toBe(typed);
        if (!size.phone) return;
        // In a wide touch window the empty job field is one line, no shorter than Name.
        await page.setViewportSize({ width: 820, height: 1180 });
        const named = dialog.getByRole("textbox", { name: "Name", exact: true });
        await expect.poll(() => tall(job)).toBe(await tall(named));
        await job.fill(JOB.repeat(4));
        expect(await hidden(job)).toBe(0);
      });

    test("#3734: first setup's Create and ask sends the first request as shown, once, and nothing else", async ({
      page,
    }) => {
      const dialog = await setup(page);
      await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
      const request = dialog.getByRole("textbox", { name: "First request" });
      await request.fill("Tell me which three things to read first.");
      await expect(dialog.getByTestId("first-request-line")).toHaveText(
        "Create and ask sends this to Juniper once. Create only doesn't.",
      );
      await expect(dialog.getByTestId("first-request-line")).toBeInViewport({ ratio: 1 });
      await expect(dialog.getByRole("button", { name: "Create only" })).toBeEnabled();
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

    test("#5716: a new bot's empty chat fills an example into the message field, unsent, and offers it again once the field is empty", async ({
      page,
    }) => {
      // The fixture reads every bot's job from the address.
      const dialog = await setup(page, `&job=${encodeURIComponent(JOB)}`);
      await dialog.getByRole("textbox", { name: "What is it for?" }).fill(JOB);
      await dialog.getByRole("button", { name: "Create bot" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByText("Send a message to start")).toBeVisible();
      const example = page
        .getByTestId("transcript")
        .getByRole("button", { name: "Fill in an example" });
      await expect(example).toBeInViewport({ ratio: 1 });
      await settle(page);
      await expect(page).toHaveScreenshot(`first-bot-example-dark-${size.name}.png`);

      await example.click();
      const field = page.getByTestId("composer-input");
      await expect(field).toHaveValue(FIRST_REQUEST_EXAMPLE);
      await expect(field).toBeFocused();
      await expect(example).toHaveCount(0);
      await expect(page.getByText("Send a message to start")).toBeVisible();
      expect(await madeAndAsked(page)).toEqual([{ made: "Juniper", job: JOB }]);
      expect(await sentMessages(page)).toBe(0);

      await field.fill("");
      await expect(example).toBeVisible();
      const title = page.getByText("Send a message to start");
      const before = await title.boundingBox();
      await field.pressSequentially("H");
      await expect(example).toHaveCount(0);
      expect(await title.boundingBox()).toEqual(before);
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
      const jobs = dialog.getByRole("button", { name: /^Choose a job: / });
      const pick = async (job: string) => {
        await jobs.click();
        await page.getByRole("menuitemradio", { name: job, exact: true }).click();
      };
      const field = dialog.getByRole("textbox", { name: "What is it for?" });
      await pick("Research");
      await expect(field).toHaveValue(/original sources/);
      await pick("Daily brief");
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
