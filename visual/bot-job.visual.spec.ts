// A bot made with a job (#1444, F-627) in the fixture mode: New bot's field for what the bot is
// for, refused while empty and filled; the new bot's first conversation, which Create opens with
// nothing sent (#3734); the line when the first request Create and ask sends wasn't sent, in an empty
// chat and in one with messages (#4436); and the job's row in Settings. The fixture is made the engine's (visual/bots-helpers.ts).
import { test, type Page } from "@playwright/test";
import type {
  BridgeCommand,
  ClawtrateBridge,
  ClawtrateState,
  TranscriptItem,
} from "../packages/core/src/index.ts";
import { JOB_EXAMPLE } from "../packages/ui/src/bots/setup-ask.ts";
import { FIRST_REQUEST_EXAMPLE } from "../packages/ui/src/bots/first-request.ts";
import { onEngine } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  paintedFinal,
  settle,
  SIZES,
} from "./fixture.ts";

const ADMIN = `scene=main&${OTTO_DISK}&access=admin`;
const JOB = "Keeps my reading list and tells me what to read next.";
const WORKS =
  "It can change or delete files and run commands on this Mac without checking with you.";
const PERSONALITY =
  [
    "# Trail planner",
    "Plan **day hikes** for our walking group. Find a route that everyone can finish before sunset.",
    "## Before we leave",
    "- Check the latest trail notices.\n- Flag closed footbridges and any change in the weather.\n- Include distance and ascent.",
    "## How to describe the route",
    "Start with the best option and say why. Compare alternatives in a table when there are several good choices. Include a map if a junction might be confusing.",
    "If the park has not published a current report, say when the last update was.",
  ].join("\n\n") + "\n";

/** A first request too long for the two lines a chat with messages has for it. */
const LONG_REQUEST =
  "Go through everything I saved this month and sort it by how long it takes to read. Put the three that are worth my weekend at the top, with one sentence each on why. Then list what I can skip, and say so plainly. If two pieces cover the same thing, keep the better one and tell me which you dropped. Leave anything about work for Monday.";

type Fixture = {
  clawtrateFixture: ClawtrateBridge & {
    sent: BridgeCommand[];
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
  };
};

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;

const dialog = (page: Page) => page.getByTestId("new-bot");

/** New bot, named and given its job, on its Runs on step with an account chosen. */
async function toAccount(page: Page) {
  await page.keyboard.press("ControlOrMeta+n");
  await dialog(page).getByRole("textbox", { name: "Name" }).fill("Wren");
  await dialog(page).getByRole("textbox", { name: "What is it for?" }).fill(JOB);
  await dialog(page).getByRole("button", { name: "Next" }).click();
  await expect(dialog(page).getByRole("heading", { name: "Runs on", level: 2 })).toBeVisible();
  await dialog(page)
    .getByRole("radio", { name: /^Codex/ })
    .click();
}

for (const size of [WIDE, PHONE]) {
  test.describe(`a bot made with a job, ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-627 #1903: New bot says a job is required when the field is empty", async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "dark");
      await onEngine(page);
      await page.keyboard.press("ControlOrMeta+n");
      const job = dialog(page).getByRole("textbox", { name: "What is it for?" });
      await expect(job).toHaveAttribute(
        "placeholder",
        "For example: keeps my reading list and tells me what to read next",
      );
      await dialog(page).getByRole("textbox", { name: "Name" }).fill("Wren");
      await dialog(page).getByRole("button", { name: "Next" }).click();
      await expect(dialog(page).getByRole("alert")).toHaveText("A job is required.");
      await expect(job).toBeFocused();
      await expect(job).toHaveAccessibleDescription(`A job is required. ${WORKS}`);
      await expect(dialog(page).getByRole("heading", { name: "New bot", level: 2 })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-needed-dark-${size.name}.png`);
      await job.fill(JOB);
      await expect(dialog(page).getByRole("alert")).toHaveCount(0);
      await expect(job).toHaveAccessibleDescription(WORKS);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-filled-dark-${size.name}.png`);
    });

    test("F-627 #3734: Create opens the first conversation with nothing sent", async ({ page }) => {
      await openFixture(page, ADMIN, "dark");
      await onEngine(page);
      await toAccount(page);
      await dialog(page).getByRole("button", { name: "Create", exact: true }).click();
      await expect(dialog(page)).toHaveCount(0);
      // The job is the bot's own instructions: nothing is sent for it.
      await expect(page.getByRole("heading", { name: "Nothing here yet" })).toBeVisible();
      await expect(page.locator('.msg[data-role="user"]')).toHaveCount(0);
      const sent = await page.evaluate(
        () =>
          (
            window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
          ).clawtrateFixture.sent.filter((command) => command.type === "sendSetupMessage").length,
      );
      expect(sent).toBe(0);
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`bot-job-first-conversation-dark-${size.name}.png`);
    });

    test("F-627 #3734: a first request that couldn't be sent says so, shows it, and offers to send it", async ({
      page,
    }) => {
      await openFixture(page, `${ADMIN}&firstmsg=refused`, "dark");
      await onEngine(page);
      await toAccount(page);
      await dialog(page).getByRole("button", { name: "Fill in an example" }).click();
      await dialog(page).getByRole("button", { name: "Create and ask" }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Your first request to Wren wasn't sent." }),
      ).toBeVisible();
      await expect(page.getByText(FIRST_REQUEST_EXAMPLE, { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Ask Wren" })).toBeVisible();
      await expect(page.locator('.msg[data-role="user"]')).toHaveCount(0);
      // The rail keeps Otto's old task list mounted until its closing animation finishes.
      await expect(page.getByRole("list", { name: "Otto's tasks" })).toHaveCount(0);
      await expect(page).toHaveScreenshot(`bot-job-not-asked-dark-${size.name}.png`);
      // Taken away, it is offered no more, and nothing was sent.
      await page.getByRole("button", { name: "Not now" }).click();
      await expect(page.getByRole("heading", { name: "Nothing here yet" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Ask Wren" })).toHaveCount(0);
      await expect(page.locator('.msg[data-role="user"]')).toHaveCount(0);
    });

    test("#4436: a first request that wasn't sent stays above the message field once its chat has messages, cut after two lines and whole in its title, and says why only once it is refused there", async ({
      page,
    }) => {
      await openFixture(page, ADMIN, "dark");
      await onEngine(page);
      await page.evaluate(() => {
        const { clawtrateFixture: bridge } = window as unknown as Fixture;
        const invoke = bridge.invoke.bind(bridge);
        const reasons = [
          "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
          "That task does not exist.",
        ];
        bridge.invoke = ((command: BridgeCommand) =>
          command.type === "sendSetupMessage"
            ? Promise.reject(new Error(reasons.shift()))
            : invoke(command)) as ClawtrateBridge["invoke"];
      });
      await toAccount(page);
      await dialog(page).getByRole("textbox", { name: "First request" }).fill(LONG_REQUEST);
      await dialog(page).getByRole("button", { name: "Create and ask" }).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(
        page.getByRole("heading", { name: "Your first request to Wren wasn't sent." }),
      ).toBeVisible();
      await expect(
        page.getByText(
          "Clawtrate isn't connected to your bots' computer right now. Try again once it is.",
        ),
      ).toBeVisible();
      const line = page.getByTestId("request-line");
      await expect(line).toHaveCount(0);

      // The person writes something else, and Wren answers.
      await page.evaluate(() => {
        const said = (id: string, role: "user" | "assistant", text: string): TranscriptItem => ({
          id,
          role,
          timestamp: Date.now(),
          blocks: [{ kind: "text", text }],
          model: null,
        });
        (window as unknown as Fixture).clawtrateFixture.setState((state) => {
          const wren = state.bots.find((bot) => bot.name === "Wren")!;
          const { key } = state.tasksByBot[wren.id]!.find((task) => task.isMain === true)!;
          const items = [
            said("m1", "user", "Morning. Are you there?"),
            said("m2", "assistant", "Morning. I'm here and ready to start on your reading list."),
          ];
          const transcript = { ...state.transcripts[key]!, items };
          return { ...state, transcripts: { ...state.transcripts, [key]: transcript } };
        });
      });
      // The reason of the send before them isn't said here: it would read as one that holds now.
      const status = line.getByRole("status");
      await expect(status).toHaveText("Your first request to Wren wasn't sent.");
      await expect(line.getByRole("button", { name: "Ask Wren" })).toBeEnabled();
      await expect(line.getByRole("button", { name: "Not now" })).toBeVisible();
      // Cut on the screen, and whole in its title.
      const words = line.getByText(LONG_REQUEST, { exact: true });
      expect(await words.evaluate((each) => each.scrollHeight > each.clientHeight)).toBe(true);
      await expect(words).toHaveAttribute("title", LONG_REQUEST);
      await expect(page.getByRole("list", { name: "Otto's tasks" })).toHaveCount(0);
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`kept-first-request-dark-${size.name}.png`);

      // Asked from here and refused, it says why.
      await line.getByRole("button", { name: "Ask Wren" }).click();
      await expect(status).toHaveText(
        "Your first request to Wren wasn't sent. That task does not exist.",
      );
    });

    test("F-627 F-040: a long personality opens in Instructions and keeps the full draft", async ({
      page,
    }) => {
      await openFixture(page, `${ADMIN}&job=${encodeURIComponent(PERSONALITY.trimEnd())}`, "dark");
      await onEngine(page);
      await page.evaluate(async (content) => {
        const { clawtrateFixture: bridge } = window as unknown as Fixture;
        const { gatewayId, target } = bridge.getState().connection;
        const stamp = { gatewayId, target };
        const instructions = await bridge.invoke({
          type: "readBotInstructions",
          botId: "otto",
          stamp,
        });
        await bridge.invoke({
          type: "writeBotInstruction",
          botId: "otto",
          name: "SOUL.md",
          content,
          expectedHash: instructions.find((read) => read.name === "SOUL.md")!.hash,
          stamp,
        });
      }, PERSONALITY);
      if (!(await page.getByTestId("work-panel").isVisible()))
        await page.keyboard.press("ControlOrMeta+\\");
      await page.getByRole("button", { name: "Bot settings" }).click();
      const row = page.getByTestId("bot-job");
      await expect(row).toContainText("for our walking group.");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`personality-row-dark-${size.name}.png`);
      await expect(row).not.toContainText("**");
      await expect(row).not.toContainText("footbridges");
      await row.getByRole("button", { name: "View personality" }).click();
      // Settings' Personality page, read first.
      const pane = page.getByTestId("work-panel");
      await expect(pane.getByRole("heading", { name: "Personality", exact: true })).toBeFocused();
      const file = page.getByTestId("instructions-SOUL.md");
      const preview = file.getByLabel("SOUL.md, preview");
      await expect(preview.getByRole("heading", { name: "Trail planner" })).toBeVisible();
      await expect(preview.getByRole("listitem")).toHaveCount(3);
      await expect(preview).toContainText("last update was.");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`personality-preview-dark-${size.name}.png`);
      await file.getByRole("button", { name: "Edit", exact: true }).click();
      const source = file.getByRole("textbox", { name: "Edit SOUL.md" });
      await expect(source).toHaveValue(PERSONALITY);
      const next = PERSONALITY.replace("day hikes", "weekend walks");
      await source.fill(next);
      await file.getByRole("button", { name: "Preview formatting" }).click();
      await expect(preview.locator("strong")).toHaveText("weekend walks");
      const save = file.getByRole("button", { name: "Save", exact: true });
      await save.click();
      await expect(save).toBeDisabled();
      const sent = await page.evaluate(() =>
        (window as unknown as Fixture).clawtrateFixture.sent.filter(
          (c) => c.type === "writeBotInstruction" || c.type === "setBotJob",
        ),
      );
      expect(sent).toHaveLength(2);
      expect(sent.at(-1)).toMatchObject({
        type: "writeBotInstruction",
        name: "SOUL.md",
        content: next,
      });
      // Back is to Settings, on Personality's row.
      await pane.getByRole("button", { name: "Back to settings" }).click();
      await expect(pane.getByRole("button", { name: /^Personality/ })).toBeFocused();
      await expect(row).toBeVisible();
    });

    test("F-627: the job shows in the bot's Settings, and changes in place", async ({ page }) => {
      await openFixture(page, `${ADMIN}&job=${encodeURIComponent(JOB)}`, "dark");
      await onEngine(page);
      if (!(await page.getByTestId("work-panel").isVisible()))
        await page.keyboard.press("ControlOrMeta+\\");
      await page.getByRole("button", { name: "Bot settings" }).click();
      const row = page.getByTestId("bot-job");
      await expect(row).toContainText("What it's for");
      await expect(row).toContainText(JOB);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-settings-dark-${size.name}.png`);
      await row.getByRole("button", { name: `What it's for: ${JOB} Change` }).click();
      const field = page.getByRole("textbox", { name: /^What .* is for$/ });
      await field.fill("Plans my week.");
      await field.press("Enter");
      await expect(row).toContainText("Plans my week.");
    });

    test("F-627: the job's field in Settings is New bot's: its example, its whole ring and a Save", async ({
      page,
    }) => {
      await openFixture(
        page,
        "scene=main&access=admin&nojob=1&bot=marlow&task=agent:marlow:main&panel=open&tab=settings",
        "dark",
      );
      await onEngine(page);
      const row = page.getByTestId("bot-job");
      await row.getByRole("button", { name: "What it's for: Not set yet. Change" }).click();
      const field = page.getByRole("textbox", { name: "What Marlow is for" });
      await expect(field).toBeFocused();
      await expect(field).toHaveAttribute("placeholder", JOB_EXAMPLE);
      // Its ring isn't cut by the row.
      await expect(row.locator("dd").first()).toHaveCSS("overflow", "visible");
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-field-dark-${size.name}.png`);
      await field.fill("Plans my week.");
      await row.getByRole("button", { name: "Save" }).click();
      await expect(row).toContainText("Plans my week.");
      await expect(row.getByRole("button", { name: "Save" })).toHaveCount(0);
    });

    test("F-627: a bot with no job: its conversation says so, its Settings row sets one, and its conversation asks it", async ({
      page,
    }) => {
      await openFixture(
        page,
        "scene=main&access=admin&nojob=1&bot=marlow&task=agent:marlow:main&panel=closed",
        "dark",
      );
      await onEngine(page);
      const line = page.getByTestId("job-line");
      await expect(line).toContainText("Marlow has no job yet.");
      // Quiet: the composer is there to send from.
      await expect(page.getByTestId("composer-input")).toBeEditable();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-no-job-line-dark-${size.name}.png`);

      // One press and the person can type: the job's field open, with the cursor in it (#1647).
      await line.getByRole("button", { name: "Set what it's for" }).click();
      const row = page.getByTestId("bot-job");
      const field = page.getByRole("textbox", { name: "What Marlow is for" });
      await expect(field).toBeFocused();
      await expect(field).toBeInViewport();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-not-set-dark-${size.name}.png`);

      await field.fill(JOB);
      await field.press("Enter");
      await expect(row).toContainText(JOB);
      // Saving sent nothing, and the no-job line is gone. The offer to ask is the conversation's
      // alone, never the row's (#2913).
      await expect(row.getByRole("button", { name: "Ask Marlow to set up" })).toHaveCount(0);
      await expect(line).toHaveCount(0);
      const asks = () =>
        page.evaluate(
          () =>
            (
              window as unknown as { clawtrateFixture: { sent: { type: string }[] } }
            ).clawtrateFixture.sent.filter((command) => command.type === "sendSetupMessage").length,
        );
      expect(await asks()).toBe(0);
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-ask-dark-${size.name}.png`);

      await page.keyboard.press("ControlOrMeta+\\");
      await expect(page.getByTestId("work-panel")).toBeHidden();
      const ask = page
        .getByTestId("setup-line")
        .getByRole("button", { name: "Ask Marlow to set up" });
      await ask.click();
      await expect(page.locator('.msg[data-role="user"]').last()).toContainText(
        `What you're for: ${JOB}`,
      );
      await expect.poll(asks).toBe(1);
      await expect(ask).toHaveCount(0);
    });

    // A first read that fails is asked again (#1996): the line and the row are drawn as they are
    // when it doesn't, so each is held to that picture.
    test("F-627: a job read that fails once still says the bot has no job", async ({ page }) => {
      await openFixture(
        page,
        "scene=main&access=admin&nojob=1&jobfail=1&bot=marlow&task=agent:marlow:main&panel=closed",
        "dark",
      );
      await onEngine(page);
      await expect(page.getByTestId("job-line")).toContainText("Marlow has no job yet.");
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-no-job-line-dark-${size.name}.png`);
    });

    test("F-627: a Settings job read that fails once still shows the job, to change", async ({
      page,
    }) => {
      await openFixture(page, `${ADMIN}&job=${encodeURIComponent(JOB)}&jobfail=1`, "dark");
      await onEngine(page);
      if (!(await page.getByTestId("work-panel").isVisible()))
        await page.keyboard.press("ControlOrMeta+\\");
      await page.getByRole("button", { name: "Bot settings" }).click();
      const row = page.getByTestId("bot-job");
      await expect(row.getByRole("button", { name: `What it's for: ${JOB} Change` })).toBeVisible();
      await settle(page);
      await expect(page).toHaveScreenshot(`bot-job-settings-dark-${size.name}.png`);
    });
  });
}

test("#8966: Escape before the job is read again after a reconnect leaves the keyboard on its row", async ({
  page,
}) => {
  await openFixture(page, `${ADMIN}&job=${encodeURIComponent(JOB)}&panel=open`, "dark");
  await onEngine(page);
  await page.getByRole("button", { name: "Bot settings" }).click();
  const row = page.getByTestId("bot-job");
  const change = row.getByRole("button", { name: `What it's for: ${JOB} Change` });
  await change.press("Enter");
  await expect(row.getByRole("textbox")).toBeFocused();
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).clawtrateFixture;
    const { invoke } = fixture;
    const read = new Promise<void>((resolve) => Object.assign(window, { readJob: resolve }));
    fixture.invoke = (async (command: BridgeCommand) => {
      if (command.type === "readBotJob") await read;
      return invoke(command);
    }) as typeof invoke;
    fixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, connectedAt: (state.connection.connectedAt ?? 0) + 1 },
    }));
  });
  await page.keyboard.press("Escape");
  await expect(row.getByRole("textbox")).toHaveCount(0);
  await expect(change).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { readJob(): void }).readJob());
  await expect(change).toBeFocused();
});

test.describe("a job too long, in a short window", () => {
  test.use(contextFor({ name: "short", width: 900, height: 560 }, "dark"));

  test("#8490: Create brings the reason into view, clear of the field's focus ring", async ({
    page,
  }) => {
    await openFixture(page, "scene=first-bot&access=admin", "dark");
    await page.getByRole("button", { name: "Get started" }).click();
    const dialog = page.getByTestId("new-bot");
    const job = dialog.getByRole("textbox", { name: "What is it for?" });
    await dialog.getByRole("radio", { name: /^OpenAI · Work/ }).click();
    await job.fill("Sorts my mail into folders by who it is from. ".repeat(14));
    await dialog.getByTestId("create").click();
    await expect(job).toBeFocused();
    await expect(dialog.getByText("Keep the job to 400 characters.")).toBeInViewport({ ratio: 1 });
  });
});
