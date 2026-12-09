// A bot's own lines in its task on the engine, against approved baselines, dark, at 1440 and at
// phone width: "Otto made Pip." with its job, Open and Undo, and Otto's own rename with Undo; then
// both undone, as the record says it. The items are the engine client's (packages/engine-client/
// src/fold/transcript.ts); Undo's answer is the fixture's.
import { test, type Page } from "@playwright/test";
import { setupMessage, type ClawtrateState, type EngineLine } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const JOB =
  "Finds flights for the trips I plan: checks every airline and the dates on either side, " +
  "watches the prices for a week, and says which to book and when, with the fare and the " +
  "baggage rules of each, and what changes if I move the dates by a day or two at either end";

const lines = (undone: boolean): EngineLine[] => [
  { kind: "bot-made", botId: "pip", name: "Pip", makeId: "m1", job: JOB, jobCut: true, undone },
  { kind: "bot-renamed", botId: "otto", renameId: "r1", from: "Disk Bot", to: "Otto", undone },
];

/** The lines after the task's last message, Otto's last rename the line's. */
async function withLines(page: Page, undone: boolean) {
  await openFixture(page, OPEN);
  await onEngine(page);
  await page.evaluate(
    ({ task, lines }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const transcript = state.transcripts[task]!;
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const items = lines.map((engineLine, n) => ({
          id: `line-${n}`,
          role: "system" as const,
          timestamp: at,
          blocks: [],
          model: null,
          messageId: `line-${n}`,
          engineLine,
        }));
        return {
          ...state,
          bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, renameId: "r1" } : bot)),
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, ...items] },
          },
        };
      });
    },
    { task: TASK, lines: lines(undone) },
  );
  const shown = page.getByTestId("engine-line");
  await expect(shown).toHaveCount(2);
  return shown;
}

/** Undo's answer from the fixture: `answer` once the test says, or never. */
async function undoAnswers(page: Page, refusal: string | null) {
  await page.evaluate((refusal) => {
    const fixture = (
      window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
    ).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = async (command: unknown) => {
      if ((command as { type: string }).type !== "undoNewBot") return invoke(command);
      if (refusal === null) return new Promise(() => {});
      throw new Error(refusal);
    };
  }, refusal);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A bot's own lines on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("the made line with Open and Undo, and the rename with Undo", async ({ page }) => {
      const shown = await withLines(page, false);
      await expect(shown.first()).toContainText("Otto made Pip.");
      await expect(shown.first().getByRole("button")).toHaveText(["Open", "Undo"]);
      await expect(shown.last().getByRole("button")).toHaveText(["Undo: back to Disk Bot"]);
      await expect(page.getByTestId("transcript").getByLabel("Close")).toHaveCount(0);
      await shown.last().scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-bot-lines-dark-${size.name}.png`);
    });

    test("both undone, as the record says", async ({ page }) => {
      const shown = await withLines(page, true);
      await expect(shown).toHaveText(["Pip was removed.", "Back to Disk Bot."]);
      await expect(shown.getByRole("button")).toHaveCount(0);
      await shown.last().scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-bot-lines-undone-dark-${size.name}.png`);
    });
  });
}

test.describe("Open on the made line", () => {
  test.use(contextFor(SIZES[0]!));

  test("shows the whole ask, a long job uncut, before it is pressed", async ({ page }) => {
    // The bot's own job, read on Open: longer than the line keeps (300), within what an ask holds.
    const job = `${JOB}. It also keeps a list of the airports I like and the ones I avoid.`;
    expect(job.length).toBeGreaterThan(300);
    const shown = (await withLines(page, false)).first();
    await page.evaluate((job) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            invoke: (c: unknown) => Promise<unknown>;
            getState(): ClawtrateState;
          };
        }
      ).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command: unknown) => {
        if ((command as { type: string }).type !== "readBotJob") return invoke(command);
        const { gatewayId, target } = fixture.getState().connection;
        return { job, stamp: { gatewayId, target } };
      };
    }, job);
    await shown.getByRole("button", { name: "Open" }).click();
    const ask = page.getByRole("button", { name: "Ask Pip to set up" });
    await expect(ask).toBeVisible();
    const text = page.getByTestId("setup-ask-text");
    await expect(text).toHaveText(setupMessage(job), { useInnerText: true });
    await expect(text).toContainText(job);
    const sent = await page.evaluate(
      () => (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent,
    );
    expect(sent.filter((command) => command.type === "sendSetupMessage")).toEqual([]);
  });
});

test.describe("Undo on the made line", () => {
  test.use(contextFor(SIZES[0]!));

  test("says it is removing the bot while it runs", async ({ page }) => {
    const shown = (await withLines(page, false)).first();
    await undoAnswers(page, null);
    await shown.getByRole("button", { name: "Undo" }).click();
    await expect(shown).toHaveText("Removing Pip…");
    await expect(shown.getByRole("button")).toHaveCount(0);
  });

  test("says the engine's refusal after the line, and Undo goes", async ({ page }) => {
    const refusal =
      "Pip has been used since it was made, so this can't be undone. Remove it instead.";
    const shown = (await withLines(page, false)).first();
    await undoAnswers(page, refusal);
    await shown.getByRole("button", { name: "Undo" }).click();
    await expect(shown.getByRole("status")).toHaveText(`Otto made Pip. ${refusal}`);
    await expect(shown.getByRole("button")).toHaveText(["Open"]);
  });
});
