// A thread link's chip on the engine against approved baselines, dark, at 1440 and at phone width:
// a sent message whose linked threads were archived and deleted since, each saying so on its chip
// in the engine's words, and the composer after a send the engine refused for one chip, marked.
// The fixture's connection is made the engine's as its client folds it
// (packages/engine-client/src/fold/connection.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, TranscriptItem } from "../packages/core/src/index.ts";
import { LINK_ARCHIVED, LINK_GONE, LINK_OWN_TASK } from "../packages/engine/src/wire/frames.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

const TASK = "agent:otto:disk-space";
const OPEN = `scene=main&${OTTO_DISK}&access=admin`;

type Fixture = { setState(change: (state: ClawtrateState) => ClawtrateState): void };

async function onEngine(page: Page) {
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
    clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, engine: true, computer: "this Mac" },
    }));
  });
}

/** A message of the person's at the end of the task, linking a thread archived and one deleted since. */
async function sentWithLinks(page: Page) {
  await page.evaluate(
    ({ task, archived, gone }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const engine = state.connection.gatewayId!;
        const threads = [
          { key: "6f1d2c3b-4a5e-4f60-8172-93a4b5c6d7e8", title: "Log cleanup", ...archived },
          { key: "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d", title: "Old backups", ...gone },
        ];
        const links = threads
          .map(({ key, title }) => `[${title}](clawtrate://thread/${engine}/${key})`)
          .join(" ");
        const at = (transcript.items.at(-1)?.timestamp ?? 0) + 60_000;
        const item: TranscriptItem = {
          id: "sent-with-links",
          role: "user",
          timestamp: at,
          blocks: [{ kind: "text", text: `Check these against the disk report\n\n${links}` }],
          model: null,
          messageId: "sent-with-links",
          links: threads,
        };
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [task]: { ...transcript, items: [...transcript.items, item] },
          },
        };
      });
    },
    {
      task: TASK,
      archived: { state: "archived" as const, line: LINK_ARCHIVED },
      gone: { state: "gone" as const, line: LINK_GONE },
    },
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A thread link's chip on the engine at ${size.name}`, () => {
    test.use(contextFor(size));

    test("a sent message says what became of the threads it linked", async ({ page }) => {
      await openFixture(page, OPEN);
      await onEngine(page);
      await sentWithLinks(page);
      const sent = page.getByTestId("transcript").locator(".thread-link");
      await expect(sent.filter({ hasText: "Log cleanup" })).toContainText(LINK_ARCHIVED);
      await expect(sent.filter({ hasText: "Old backups" })).toContainText(LINK_GONE);
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`engine-sent-links-dark-${size.name}.png`);
    });

    test("a chip the engine refused is marked with its words, after the send", async ({ page }) => {
      // The task's own thread, kept as a chip in its draft: the engine refuses it, naming it.
      await openFixture(page, OPEN);
      await page.evaluate((task) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { getState(): ClawtrateState };
        };
        const draft = `${clawtrateFixture.getState().connection.gatewayUrl ?? ""}|${task}`;
        localStorage.setItem(`clawtrate.draft-tasks.${draft}`, JSON.stringify([task]));
      }, TASK);
      await openFixture(page, OPEN);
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
  });
}
