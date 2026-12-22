// A run's line sits under that run's last message, above the time divider that
// introduces a later message (#466). The fixture's run is followed, three hours
// later, by a new message of the person's, as the gateway's history would hold it.
// A run line shows only with Show commands on (#3888), so every check here has it on.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

/** Change Otto's open task, as the host's next snapshot would. */
async function changeTask(page: Page, change: string) {
  await page.evaluate((source) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    const apply = new Function("t", source) as (t: unknown) => unknown;
    fixture.setState((state) => {
      const t = state.transcripts["agent:otto:disk-space"]!;
      return {
        ...state,
        transcripts: { ...state.transcripts, ["agent:otto:disk-space"]: apply(t) as typeof t },
      };
    });
  }, change);
}

/** A new message of the person's, three hours after the last item. */
const later = `
  const last = t.items.at(-1);
  const items = [...t.items, { id: "later", role: "user", timestamp: last.timestamp + 3 * 3600 * 1000,
    blocks: [{ kind: "text", text: "Anything new since then?" }], model: null }];`;

/** Where the line sits against the divider and the message after it, in the transcript's order. */
const order = (page: Page) =>
  page.getByTestId("transcript").evaluate((transcript) => {
    const line = [...transcript.querySelectorAll('[data-testid="run-line"]')].at(-1)!;
    const stamp = [...transcript.querySelectorAll(".stamp")].at(-1)!;
    const message = [...transcript.querySelectorAll("p")].find(
      (p) => p.textContent === "Anything new since then?",
    )!;
    const before = (a: Node, b: Node) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    return {
      line: line.textContent,
      lineAboveDivider: before(line, stamp),
      dividerAboveMessage: before(stamp, message),
    };
  });

test.describe("a run's line and the next message's time (#466)", () => {
  test.use(contextFor(SIZES[0]!));

  for (const [name, runs] of [
    ["a finished run", "t.runs"],
    ["a stopped run", `t.runs.map((r) => ({ ...r, state: "stopped" }))`],
  ] as const)
    test(`F-090 F-530: the line of ${name} stays above the divider of a message hours later`, async ({
      page,
    }) => {
      await openFixture(page, `scene=actions-short&${OTTO_DISK}&panel=closed&commands=show`);
      await expect(page.getByTestId("run-line").last()).toBeVisible();
      await changeTask(page, `${later} return { ...t, items, runs: ${runs} };`);
      await expect(page.getByText("Anything new since then?")).toBeVisible();
      expect(await order(page)).toMatchObject({
        lineAboveDivider: true,
        dividerAboveMessage: true,
      });
    });
});

// A history page that starts inside yesterday's run, then today's turn: yesterday's line sits under
// yesterday's reply, above today's divider, and the foot has today's line alone (#1373).
test.describe("yesterday's run on a page that starts inside it (#1373)", () => {
  for (const size of [SIZES[0]!, SIZES.find((each) => each.phone)!]) {
    test.describe(size.name, () => {
      test.use(contextFor(size));
      test(`each run's line under its own reply, one at the foot (${size.name})`, async ({
        page,
      }) => {
        await openFixture(
          page,
          `scene=actions-earlier-page&${OTTO_DISK}&panel=closed&commands=show`,
        );
        await expect(page.getByTestId("run-line")).toHaveCount(2);
        const places = await page.getByTestId("transcript").evaluate((transcript) => {
          const before = (a: Node, b: Node) =>
            !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
          const lines = [...transcript.querySelectorAll('[data-testid="run-line"]')];
          const message = [...transcript.querySelectorAll("p")].find(
            (p) => p.textContent === "Is last night's backup log there, and did it finish?",
          )!;
          const stamp = [...transcript.querySelectorAll(".stamp")].at(-1)!;
          const reply = [...transcript.querySelectorAll("p")].find((p) =>
            p.textContent?.startsWith("Three drives passed."),
          )!;
          return {
            yesterday: lines[0]!.textContent,
            afterItsReply: before(reply, lines[0]!),
            aboveDivider: before(lines[0]!, stamp),
            dividerAboveMessage: before(stamp, message),
            today: lines[1]!.textContent,
            todayAfterMessage: before(message, lines[1]!),
          };
        });
        expect(places).toMatchObject({
          afterItsReply: true,
          aboveDivider: true,
          dividerAboveMessage: true,
          todayAfterMessage: true,
        });
        // Yesterday's failed action is never counted on its line (#3888).
        expect(places.yesterday).not.toMatch(/\b\d+ failed\b/);
        await settle(page);
        await expect(page).toHaveScreenshot(`run-line-earlier-page-dark-${size.name}.png`);
      });
    });
  }
});
