// The conversation with "Show commands" and "Show thinking" off, the default
// (docs/design/conversation.md, 7.11): what the bot says and one status line while it
// works, with no run line after it (#3888). The switches in Settings → Advanced bring
// back the cards, the commands and the run line, and the bot's thinking.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  openRunActions,
  OTTO_DISK,
  paintedFinal,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const open = (page: Page, scene: string, extra = "") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed${extra}`);

const transcript = (page: Page) => page.getByTestId("transcript");
/** Action cards drawn at level 0: not inside a run line's fold. */
const looseCards = (page: Page) =>
  transcript(page).locator("details.card.action:not(.run-line details)");
const runLine = (page: Page) => transcript(page).getByTestId("run-line").last();
const runLines = (page: Page) => transcript(page).getByTestId("run-line");
/** The cards in a run's block: under its line, or under its working line (#4730). */
const blockCards = (page: Page) => transcript(page).locator(".run-actions details.card.action");
/** "1 failed", or any other count of failed actions. */
const FAILED_COUNT = /\b\d+ failed\b/;

/** Change the live run of Otto's task, as the host's next snapshot would. */
async function changeRun(page: Page, change: string, runId = "run-live") {
  await page.evaluate(
    ([source, id]) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      const apply = new Function("run", source) as (run: unknown) => unknown;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const t = state.transcripts[key]!;
        const runs = t.runs.map((run) => (run.id === id ? (apply(run) as typeof run) : run));
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };
      });
    },
    [change, runId] as const,
  );
}

test.describe("the default conversation (7.11)", () => {
  test.use(contextFor(SIZES[0]!));

  test("F-528 F-551 #3888: a run's actions leave the conversation, failures included, with no run line, except what waits for the person, which stays in view", async ({
    page,
  }) => {
    await open(page, "actions-mixed");
    await expect(runLines(page)).toHaveCount(0);
    // The commands with a wait stay, as one fold, its failed command with them.
    const kept = looseCards(page);
    await expect(kept).toHaveCount(1);
    await expect(kept).toBeVisible();
    await expect(kept).toContainText("1 failed: couldn't run a command");
    await expect(kept).toContainText("Waiting for you");
    // The rest are not drawn, the unavailable memory search included.
    await expect(transcript(page).locator("details.card.action")).toHaveCount(1);
    await expect(transcript(page)).not.toContainText("loft insulation");
    await expect(transcript(page)).not.toContainText("Image generation");
    await expect(transcript(page).getByText("Starting the sketches.")).toBeVisible();
    await expect(transcript(page).getByText("Now the backup folder.")).toBeVisible();
    await expect(transcript(page).getByTestId("actions-not-kept")).toHaveCount(0);
  });

  test("F-528: approval cards, question cards and the Messaged cards stay in view", async ({
    page,
  }) => {
    await openFixture(page, "scene=approval-pending");
    await expect(page.getByTestId("approval-card").first()).toBeVisible();
    // The call the approval is for waits for the person, so its card stays in view too.
    await expect(looseCards(page)).toHaveCount(1);
    await expect(looseCards(page)).toContainText("Wants to run a command");
    await openFixture(page, "scene=question-single");
    await expect(page.getByTestId("question-card").first()).toBeVisible();
    await openFixture(page, "scene=messaged-started");
    await expect(page.getByTestId("messaged-card").first()).toBeVisible();
  });

  test("F-531: without commands shown, request and Messaged cards offer no Raw; an approval still shows the exact command", async ({
    page,
  }) => {
    for (const shown of [false, true]) {
      const extra = shown ? "&commands=show" : "";
      await openFixture(page, `scene=approval-pending${extra}`);
      const approval = page.getByTestId("approval-card").first();
      await expect(approval).toContainText("mv /srv/media/transcode-cache");
      await expect(approval.getByRole("button", { name: "Raw" })).toHaveCount(shown ? 1 : 0);
      await openFixture(page, `scene=messaged-started${extra}`);
      const messaged = page.getByTestId("messaged-card").first();
      await messaged.locator(":scope > summary").click();
      await expect(messaged.getByRole("button", { name: "Raw" })).toHaveCount(shown ? 1 : 0);
    }
  });

  test("F-528: with Show thinking on, reasoning that led to actions keeps its place as a folded Thought line", async ({
    page,
  }) => {
    await open(page, "actions-repeat", "&thinking=show");
    const thought = transcript(page).locator("details.thought").first();
    await expect(thought).toBeVisible();
    await expect(thought).not.toHaveAttribute("open");
    await thought.locator(":scope > summary").click();
    await expect(thought).toContainText("confirm it on the thread");
    // No Raw while commands are not shown.
    await expect(thought.getByRole("button", { name: "Raw" })).toHaveCount(0);
  });

  test("F-529: the status line names the kind of work, and with Show thinking on, what the bot is thinking shows under it as it thinks", async ({
    page,
  }) => {
    await open(page, "run-working");
    await expect(page.getByTestId("status-phrase")).toHaveText("Reading files");
    await expect(page.getByTestId("status-line")).toHaveAccessibleName(
      "Otto, working: Reading files.",
    );
    // No card to bring into view: a plain line, not a button or a tab stop.
    await expect(transcript(page).getByRole("button", { name: /^Otto, working/ })).toHaveCount(0);
    expect(await page.getByTestId("status-line").evaluate((el) => el.tagName)).toBe("DIV");
    await expect(page.getByTestId("status-thought")).toHaveCount(0);
    await open(page, "run-reasoning", "&thinking=show");
    await expect(page.getByTestId("status-phrase")).toHaveText("Thinking");
    await expect(page.getByTestId("status-thought")).toContainText(
      "I'll check its size before suggesting anything.",
    );
    // No card for the running work; only history's failures stay in view.
    await expect(
      transcript(page).locator('details.card.action[data-status="running"]:not(.run-line details)'),
    ).toHaveCount(0);
  });

  test("F-530 #3888: a run of every kind of action ends with no run line and none of its actions, no command line and no program", async ({
    page,
  }) => {
    await open(page, "actions-kinds");
    await expect(runLines(page)).toHaveCount(0);
    await expect(transcript(page).locator("details.card.action")).toHaveCount(0);
    await expect(transcript(page).locator(".run-record")).toHaveCount(0);
    await expect(transcript(page).locator(".mono")).toHaveCount(0);
    await expect(transcript(page)).not.toContainText("cold climate heat pump");
  });

  test("F-551: a focused action waiting for the person that is then refused leaves focus on the transcript while the run works", async ({
    page,
  }) => {
    await open(page, "actions-running");
    await changeRun(
      page,
      `return { ...run, steps: run.steps.map((s) => s.toolCallId === "call_l3"
         ? { ...s, status: "waiting" } : s) };`,
    );
    const card = transcript(page).locator('details.card.action[data-call="call_l3"]');
    await expect(card).toBeVisible();
    await card.locator(":scope > summary").focus();
    await changeRun(
      page,
      `return { ...run, steps: run.steps.map((s) => s.toolCallId === "call_l3"
         ? { ...s, status: "failed", endedAt: Date.now(), error: "Exec denied (user-denied): du" } : s) };`,
    );
    await expect(card).toHaveCount(0);
    await expect(transcript(page)).toBeFocused();
  });

  test("#4730: with commands shown, a focused action waiting for the person that is then refused gives focus to the closed working line that now holds it", async ({
    page,
  }) => {
    await open(page, "actions-running", "&commands=show");
    const status = (value: string) =>
      changeRun(
        page,
        `return { ...run, steps: run.steps.map((s) => s.toolCallId === "call_l3"
           ? { ...s, status: "${value}" } : s) };`,
      );
    await status("waiting");
    const card = transcript(page).locator('details.card.action[data-call="call_l3"]');
    await expect(card).toBeVisible();
    await card.locator(":scope > summary").focus();
    await status("failed");
    await expect(card).toBeHidden();
    await expect(page.getByTestId("status-line")).toBeFocused();
  });

  test("F-532: a message that repeats the reply beside it leaves its text out, with commands shown or not", async ({
    page,
  }) => {
    const reply = "Booked: the survey is on Tuesday, December 2, between 9 and 11 AM.";
    for (const extra of ["", "&commands=show"]) {
      await open(page, "actions-repeat", extra);
      await expect(transcript(page).getByText(reply)).toHaveCount(1);
      const card = transcript(page).locator("details.card.action", {
        hasText: "Message on a conversation",
      });
      // Without commands shown the card isn't drawn at all (#3888).
      if (!extra) {
        await expect(card).toHaveCount(0);
        continue;
      }
      await openRunActions(page);
      await expect(card.locator(":scope > summary")).toHaveAccessibleName(
        "Message on a conversation, sent",
      );
      await expect(card.locator(":scope > summary")).not.toContainText("Booked");
    }
  });

  test("F-531 #3888: Settings → Advanced's Show commands switch, off by default, brings the cards and commands back at once and is kept", async ({
    page,
  }) => {
    await open(page, "actions-short");
    await expect(looseCards(page)).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    const toggle = settings.getByRole("switch", { name: "Show commands" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.commands"))).toBe("show");
    await page.keyboard.press("Escape");
    // Each action is a card in its run's block (#4730), none among the bot's words.
    await expect(blockCards(page)).toHaveCount(2);
    await expect(looseCards(page)).toHaveCount(0);
    // The command is back, its program named once: "Ran tail -n 2 logs/…".
    await expect(blockCards(page).nth(1).locator(":scope > summary")).toHaveAttribute(
      "aria-label",
      /^Ran tail -n 2 logs\/backup-2026-11-15\.log\b/,
    );
    // Kept: a reload opens with the cards.
    await page.reload();
    await expect(blockCards(page)).toHaveCount(2);
    await page.keyboard.press("ControlOrMeta+,");
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    await settings.getByRole("switch", { name: "Show commands" }).click();
    await page.keyboard.press("Escape");
    await expect(transcript(page).locator("details.card.action")).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.commands"))).toBeNull();
  });

  test("F-551: by default no reasoning is drawn: no Thought line, and the status line names the work with no thinking under it", async ({
    page,
  }) => {
    await open(page, "actions-repeat");
    await expect(transcript(page).getByText("Booked: the survey is on Tuesday")).toBeVisible();
    await expect(transcript(page).locator("[data-thought]")).toHaveCount(0);
    await open(page, "run-reasoning");
    await expect(page.getByTestId("status-phrase")).toHaveText("Thinking");
    await expect(page.getByTestId("status-thought")).toHaveCount(0);
    await expect(page.getByText("I'll check its size before suggesting anything.")).toHaveCount(0);
  });

  test("F-551 #3888: a failed action is never in the conversation with commands hidden, and nothing counts it; with commands shown it is in the run's block and the run line counts no failed action", async ({
    page,
  }) => {
    await open(page, "actions-failed");
    await expect(transcript(page).getByText("Last week's log is missing.")).toBeVisible();
    await expect(looseCards(page)).toHaveCount(0);
    await expect(runLines(page)).toHaveCount(0);
    await expect(transcript(page)).not.toContainText(FAILED_COUNT);
    await open(page, "actions-failed", "&commands=show");
    await expect(runLine(page).locator(":scope > summary")).toHaveAccessibleName(
      /^Worked( for [^·]+)? · \d+ actions?( · \d+ (unavailable|stopped))*$/,
    );
    await expect(runLine(page)).not.toContainText(FAILED_COUNT);
    await expect(blockCards(page).and(page.locator('[data-status="failed"]'))).toHaveCount(2);
  });

  test("F-551: while the run works and after it ends, a failed action stays out of the conversation; with commands shown it is in the run's block", async ({
    page,
  }) => {
    for (const shown of [false, true]) {
      await open(page, "actions-running", shown ? "&commands=show" : "");
      await changeRun(
        page,
        `return { ...run, steps: run.steps.map((s) => s.toolCallId === "call_l3"
           ? { ...s, status: "failed", endedAt: Date.now(), error: "Permission denied" }
           : s) };`,
      );
      const card = transcript(page).locator('details.card.action[data-call="call_l3"]');
      const inBlock = blockCards(page).and(page.locator('[data-call="call_l3"]'));
      await expect(card).toHaveCount(shown ? 1 : 0);
      await expect(inBlock).toHaveCount(shown ? 1 : 0);
      if (shown) await expect(card).toHaveAttribute("data-status", "failed");
      // The run's next message streams its reply: a new item of the `assistant` stream.
      await changeRun(
        page,
        `return { ...run, text: "One step failed. I'll try another way.", textItemId: "stream-live:4" };`,
      );
      // Its words wait behind the dots until the reply is whole.
      await expect(transcript(page).getByTestId("reply-writing")).toBeVisible();
      await expect(inBlock).toHaveCount(shown ? 1 : 0);
      await changeRun(
        page,
        `return { ...run, state: "completed", endedAt: Date.now(), textComplete: true };`,
      );
      await expect(transcript(page).getByText("One step failed.")).toBeVisible();
      // A run line only with commands shown, and never a failed count (#3888).
      await expect(runLines(page)).toHaveCount(shown ? 1 : 0);
      await expect(transcript(page)).not.toContainText(FAILED_COUNT);
      await expect(inBlock).toHaveCount(shown ? 1 : 0);
      await expect(card).toHaveCount(shown ? 1 : 0);
    }
  });

  test("F-551 F-531 #3888: Settings → Advanced holds Show commands and Show thinking, both off; Show thinking brings the thinking back at once, is kept, and leaves the commands hidden", async ({
    page,
  }) => {
    // The fixture keeps the gateway's own bot shown; here every switch is at its default.
    await open(page, "actions-repeat", "&gateway=on&gatewaybot=off");
    await expect(transcript(page).locator("details.thought")).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Advanced", exact: true }).click();
    const commands = settings.getByRole("switch", { name: "Show commands" });
    const thinking = settings.getByRole("switch", { name: "Show thinking" });
    await expect(commands).toHaveAttribute("aria-checked", "false");
    await expect(thinking).toHaveAttribute("aria-checked", "false");
    await expect(thinking).toHaveAccessibleDescription(/Thought lines/);
    // Advanced's switches, in this order: the two that show more of a run.
    expect(
      await settings
        .getByRole("switch")
        .evaluateAll((all) => all.map((s) => s.getAttribute("aria-labelledby"))),
    ).toEqual(["show-thinking-label", "show-commands-label"]);
    await thinking.click();
    await expect(thinking).toHaveAttribute("aria-checked", "true");
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.thinking"))).toBe("show");
    expect(await page.evaluate(() => localStorage.getItem("clawtrate.commands"))).toBeNull();
    await page.keyboard.press("Escape");
    await expect(transcript(page).locator("details.thought").first()).toBeVisible();
    await expect(looseCards(page)).toHaveCount(0);
    // Kept: the live thinking shows under the status line after a reload.
    await open(page, "run-reasoning");
    await expect(page.getByTestId("status-thought")).toContainText(
      "I'll check its size before suggesting anything.",
    );
  });
});

test.describe("the thinking on a phone (7.11)", () => {
  test.use(contextFor(SIZES.find((size) => size.phone)!));

  test("F-529: the thinking under the status line keeps its newest words: its last three lines show", async ({
    page,
  }) => {
    await open(page, "run-reasoning", "&thinking=show");
    const thought = page.getByTestId("status-thought");
    await expect(thought).toBeVisible();
    // The text is longer than three lines here: its end is inside the box, its start is cut.
    const { end, start, box } = await thought.evaluate((element) => {
      const text = element.querySelector("span")!.firstChild as Text;
      const at = (from: number, to: number) => {
        const range = document.createRange();
        range.setStart(text, from);
        range.setEnd(text, to);
        return range.getBoundingClientRect();
      };
      const r = element.getBoundingClientRect();
      const length = text.data.length;
      return {
        end: at(length - 1, length).bottom,
        start: at(0, 1).top,
        box: { top: r.top, bottom: r.bottom },
      };
    });
    expect(end).toBeLessThanOrEqual(box.bottom + 1);
    expect(end).toBeGreaterThan(box.top);
    expect(start).toBeLessThan(box.top);
  });
});

// Each matches its approved baseline at every size, in the default theme.
for (const size of SIZES) {
  test.describe(`the default conversation at ${size.name}`, () => {
    test.use(contextFor(size));

    test(`F-551 #3888: the default view, the bot's words with no run line and no thinking, at ${size.name}`, async ({
      page,
    }) => {
      await open(page, "actions-failed");
      await expect(transcript(page).getByText("Last week's log is missing.")).toBeVisible();
      await expect(runLines(page)).toHaveCount(0);
      await paintedFinal(page);
      await expect(page).toHaveScreenshot(`quiet-default-${size.name}.png`);
    });
  });
}
