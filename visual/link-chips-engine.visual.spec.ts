// A thread link's chip on the engine against approved baselines, dark, at 1440 and at phone width:
// a sent message whose linked threads were archived and deleted since, each saying so on its chip in
// a few words, and one the person unlinked, which says so on no fill inside an edge; the same
// message in light, in the accent bubble; and the composer after a send the engine refused for one
// chip, marked with its sentence; and after one refused because its linked task was removed as the
// message was sent, with the line that says how to go on.
import { test } from "@playwright/test";
import { LINK_GONE, LINK_OWN_TASK } from "../packages/engine/src/wire/frames.ts";
import { THREAD_STATE_WORDS } from "../packages/ui/src/thread-links.ts";
import { contextFor, expect, openFixture, settle, SIZES } from "./fixture.ts";
import {
  BACKUP,
  type Fixture,
  TASK,
  LONG_TITLE,
  OPEN,
  onEngine,
  sentWithLinks,
  withKeptChip,
} from "./link-chips-helpers.ts";

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A thread link's chip on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#8805: a Voice link from another app leaves the explanation and no key action", async ({
      page,
    }) => {
      await openFixture(page, OPEN);
      await onEngine(page);
      await sentWithLinks(page);
      await page.evaluate((task) => {
        const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
        clawtrateFixture.setState((state) => {
          const transcript = state.transcripts[task]!;
          const last = transcript.items.findLast((item) => item.role === "assistant");
          const text =
            "Clawtrate on Studio needs a key for dictation. " +
            `[Open speech key](clawtrate-setting:place/speech-key/${state.connection.gatewayId}/another/openai)`;
          return {
            ...state,
            transcripts: {
              ...state.transcripts,
              [task]: {
                ...transcript,
                items: transcript.items.map((item) =>
                  item === last ? { ...item, blocks: [{ kind: "text" as const, text }] } : item,
                ),
              },
            },
          };
        });
      }, TASK);
      const transcript = page.getByTestId("transcript");
      await expect(
        transcript.getByText(
          "Clawtrate on Studio needs a key for dictation. This link is unavailable in this app.",
        ),
      ).toBeVisible();
      await expect(transcript.getByRole("button", { name: "Open speech key" })).toHaveCount(0);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-voice-elsewhere-dark-${size.name}.png`);
    });

    test("a sent message says what became of the threads it linked", async ({ page }) => {
      await openFixture(page, OPEN);
      await onEngine(page);
      await sentWithLinks(page);
      const sent = page.getByTestId("transcript").locator(".thread-link");
      await expect(sent.filter({ hasText: LONG_TITLE })).toContainText(THREAD_STATE_WORDS.archived);
      await expect(sent.filter({ hasText: "Old backups" })).toContainText(THREAD_STATE_WORDS.gone);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-sent-links-dark-${size.name}.png`);
    });

    test("a chip the person unlinked says so in its words, at full strength", async ({ page }) => {
      await openFixture(page, OPEN);
      await onEngine(page);
      await sentWithLinks(page, true);
      const sent = page.getByTestId("transcript").locator(".thread-link");
      await expect(sent.filter({ hasText: "Seed order" })).toContainText(
        THREAD_STATE_WORDS.unlinked,
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-sent-unlinked-dark-${size.name}.png`);
    });

    test("a chip the engine refused is marked with its words, after the send", async ({ page }) => {
      // The task's own thread, kept as a chip in its draft: the engine refuses it, naming it.
      await withKeptChip(page, "own");
      await onEngine(page);
      const field = page.getByTestId("composer-input");
      await field.fill("Compare it with this one");
      await field.press("Enter");
      const chip = page.locator(".composer").getByTestId("thread-chip");
      await expect(chip).toHaveAttribute("data-tone", "danger");
      await expect(chip).toContainText(LINK_OWN_TASK);
      await expect(field).toHaveValue("Compare it with this one");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-refused-link-dark-${size.name}.png`);
    });

    test("#6482: a task removed as its message is sent leaves the draft with how to go on", async ({
      page,
    }) => {
      const key = await withKeptChip(page, BACKUP);
      await onEngine(page);
      // The engine's refusal is here before the list without that task.
      await page.evaluate(
        ({ key, gone }) => {
          const { clawtrateFixture } = window as unknown as {
            clawtrateFixture: { invoke(command: { type: string }): Promise<unknown> };
          };
          const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
          clawtrateFixture.invoke = async (command) => {
            if (command.type !== "sendMessage") return invoke(command);
            throw Object.assign(new Error(gone), { taskId: key, linkState: "gone" });
          };
        },
        { key, gone: LINK_GONE },
      );
      const field = page.getByTestId("composer-input");
      await field.fill("Compare it with this one");
      await field.press("Enter");
      const composer = page.locator(".composer");
      const chip = composer.getByTestId("thread-chip");
      await expect(chip).toHaveAttribute("data-tone", "danger");
      await expect(chip).toContainText(THREAD_STATE_WORDS.gone);
      await expect(composer.getByText(/^Remove the unavailable link/)).toHaveText(
        "Remove the unavailable link “Weekly backup check” to send. To link another chat, type @.",
      );
      await expect(field).toHaveValue("Compare it with this one");
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-gone-link-dark-${size.name}.png`);
    });
  });
}

// The accent bubble in light, where a chip's words have the least contrast on its fill.
for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A thread link's chip on the engine at ${size.name}, light`, () => {
    test.use(contextFor(size, "light"));

    test("a sent message's chips read in the accent bubble", async ({ page }) => {
      await openFixture(page, OPEN, "light");
      await onEngine(page);
      await sentWithLinks(page, true);
      const sent = page.getByTestId("transcript").locator(".thread-link");
      await expect(sent.filter({ hasText: LONG_TITLE })).toContainText(THREAD_STATE_WORDS.archived);
      await expect(sent.filter({ hasText: "Seed order" })).toContainText(
        THREAD_STATE_WORDS.unlinked,
      );
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-sent-links-light-${size.name}.png`);
    });
  });
}
