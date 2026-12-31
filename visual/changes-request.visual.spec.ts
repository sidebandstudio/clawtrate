// A file's Changes on the engine (#6746), on a wide window and a phone: two changes of one file,
// each named by its request, and the way back to that message. The words are checked here, so the
// pictures need no text record. The messages are the fixture's own.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, pictureOnly, settle, SIZES } from "./fixture.ts";
import { FILES, listed, openRow } from "./files-helpers.ts";
import { onEngine, type Fixture } from "./link-chips-helpers.ts";

const NOTE = "disk-2026-11-16.md";
const FIRST = "The media box says the disk is 94% full. What is eating the space?";
const SECOND = "Yes, clear the transcode cache.";

/** The note written in two runs, one for each of the last two requests, with only the times kept. */
const inTwoRuns = (page: Page) =>
  page.evaluate((note) => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => {
      const key = "agent:otto:disk-space";
      const task = state.transcripts[key]!;
      const asked = task.items.filter((item) => item.role === "user").slice(-2);
      const run = task.runs.find((each) => each.id === "fixture-files-2")!;
      const wrote = run.steps.filter((step) => step.files?.paths[0] === `notes/${note}`);
      const runs = asked.map((item, index) => {
        const id = `request-${index + 1}`;
        const raw = { source: "history" as const, runId: id, call: null, result: {} };
        return {
          ...run,
          id,
          startedAt: wrote[index]!.startedAt,
          anchorItemId: item.id,
          anchorKeyed: true as const,
          steps: [{ ...wrote[index]!, raw }],
        };
      });
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...task, runs: [...task.runs.filter((each) => each !== run), ...runs] },
        },
      };
    });
  }, NOTE);

for (const size of SIZES.filter((each) => each.name === "1440" || each.phone))
  test.describe(size.name, () => {
    test.use(contextFor(size, "dark"));

    test("#6746: each change of a file names its request, and Show request goes to that message", async ({
      page,
    }) => {
      await openFixture(page, `${FILES}&files=loaded`, "dark");
      await onEngine(page);
      await inTwoRuns(page);
      await listed(page);
      await openRow(page, NOTE);
      await page.getByRole("tab", { name: "Changes" }).click();
      const changes = page.getByTestId("changes");
      await expect(changes.locator(".change-summary")).toHaveText("2 changes in this task");
      await expect(changes.locator(".change-note")).toHaveText([
        "Only the times of these changes were recorded.",
        `Run for “${SECOND}”`,
        `Run for “${FIRST}”`,
        "Created in this task",
      ]);
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`changes-request-dark-${size.name}.png`);

      await changes.getByRole("button", { name: "Show request" }).last().click();
      const request = page.getByTestId("transcript").locator(".msg", { hasText: FIRST });
      await expect(request).toBeFocused();
      await expect(request).toBeInViewport();
      await settle(page);
      await pictureOnly(page).toHaveScreenshot(`changes-request-shown-dark-${size.name}.png`);
    });
  });
