// A bot asks to open a web page (#4904): the card names the site and shows the address on its face,
// a long one cut in its middle and whole in Details, and Needs you leads with it, at 1440 and at
// phone width, dark then light. The cards are the engine client's own fold of made-up requests
// (packages/engine-client/src/fold/cards.ts).
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, Task, Transcript } from "../packages/core/src/index.ts";
import type { AgentRequest, RequestAction } from "../packages/engine/src/wire/frames.ts";
import { approvalCard } from "../packages/engine-client/src/fold/cards.ts";
import { contextFor, expect, NOW, openFixture, picture, showList, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const SHORT = "https://example.com/garden/beans";
const QUERY = "bed=north&soil=clay&light=morning&water=twice+a+week&";
const LONG = `https://plants.example.com/guides/when-to-plant?${QUERY.repeat(8)}page=2`;
const OPENS = { kind: "tool", tool: "WebFetch", exact: true } as const;

const request = (prompt: string, action: RequestAction, answered = false): AgentRequest => ({
  id: "approval",
  taskId: TASK,
  turnId: "turn-1",
  kind: "approval",
  prompt,
  action,
  options: [
    { id: "allow_once", label: "Allow" },
    { id: "decline", label: "Decline" },
  ],
  status: answered ? "answered" : "open",
  answer: answered ? { optionId: "allow_once" } : null,
  createdAt: NOW.getTime() - 50_000,
});

/** Otto's task with one card for the address, open or allowed once. */
async function asked(page: Page, address: string, theme: "dark" | "light", answered = false) {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  const card = approvalCard(request(`WebFetch: ${address}`, OPENS, answered), "otto");
  await page.evaluate(
    ({ task, card }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [task]: { ...state.transcripts[task]!, approvals: [card] } as Transcript,
        },
      }));
    },
    { task: TASK, card },
  );
  return page.getByTestId("transcript").getByTestId("approval-card");
}

/** Whether all of an element's text shows: none of it is cut by its box. */
const showsWhole = (part: Locator) =>
  part.evaluate(
    (node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight,
  );

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A request to open a web page, at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const theme of ["dark", "light"] as const) {
      test(`#4904: the card names the site and shows the whole address, in ${theme}`, async ({
        page,
      }) => {
        const card = await asked(page, SHORT, theme);
        await expect(card.getByRole("heading")).toHaveText("Otto wants to open example.com");
        await expect(card.locator(".request-asked")).toHaveText(SHORT);
        await expect(card.locator(".request-asked")).toBeVisible();
        await expect(card.locator(".request-asked a")).toHaveCount(0);
        // It allows every site, not the one in the title.
        await expect(card.locator('[data-decision="allow-always"]')).toHaveText(
          "Always allow any site",
        );
        await picture(card, `approval-address-short-${theme}-${size.name}.png`);
      });

      test(`#4904: a long address keeps its site and its end, and is whole in Details, in ${theme}`, async ({
        page,
      }) => {
        const card = await asked(page, LONG, theme);
        const face = card.locator(".request-asked");
        await expect(face).toHaveText(/^https:\/\/plants\.example\.com\/guides[^…]*…[^…]*page=2$/u);
        expect(await showsWhole(face)).toBe(true);
        await picture(card, `approval-address-long-${theme}-${size.name}.png`);
        await expect(card.getByText(LONG, { exact: true })).toBeHidden();
        await card.getByText("Details", { exact: true }).click();
        await expect(card.getByText(LONG, { exact: true })).toBeVisible();
      });

      test(`#4904: Needs you leads with the address, and with the file a change names, in ${theme}`, async ({
        page,
      }) => {
        await openFixture(page, "scene=main&access=admin", theme);
        await onEngine(page);
        const change = { kind: "file_change", paths: ["/garden/plans/shopping.txt"] } as const;
        const asks = [
          { prompt: `WebFetch: ${SHORT}`, action: OPENS },
          { prompt: `WebFetch: ${LONG}`, action: OPENS },
          { prompt: `Write: ${change.paths[0]}`, action: change },
        ].map((each, at) => ({
          ...each,
          requestId: `turn-1:${at}`,
          kind: "approval" as const,
          createdAt: at,
        }));
        await page.evaluate((asks) => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state: ClawtrateState) => {
            const tasks = state.tasksByBot.otto!.map((task, at): Task => {
              const asking = asks[at];
              return asking
                ? ({ ...task, status: "waiting", waitingFor: "approval", asking } as Task)
                : task;
            });
            return { ...state, tasksByBot: { ...state.tasksByBot, otto: tasks } };
          });
        }, asks);
        await showList(page);
        const list = page.getByTestId("rail-needs-you");
        const decisions = list.locator(".rail-need-decision");
        await expect(decisions).toHaveText([
          SHORT,
          /^https:\/\/plants\.example\.com\/[^…]*…[^…]*page=2$/u,
          "Change shopping.txt",
        ]);
        for (const at of [0, 1]) expect(await showsWhole(decisions.nth(at))).toBe(true);
        await picture(list, `needs-you-address-${theme}-${size.name}.png`);
      });
    }

    test("#4904: allowed once, the card's line shows the address to its end", async ({ page }) => {
      const card = await asked(page, LONG, "dark", true);
      const line = card.locator(".request-line");
      await expect(line).toHaveText(/^https:\/\/plants\.example\.com\/[^…]*…[^…]*page=2$/u);
      expect(await showsWhole(line)).toBe(true);
    });
  });
}
