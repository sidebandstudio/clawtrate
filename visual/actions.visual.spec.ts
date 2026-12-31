// The action cards (docs/design/conversation.md, sections 7 to 9): each
// scene matches its approved baseline at 1440, 1100, 800 and 390 px in both
// themes, and the cards behave as the design says. The scenes are written in
// the gateway's own shapes and go through the engine, but for actions-thought
// and actions-question, which are the engine's own record folded by its client
// (apps/desktop/src/fixture/actions.ts).
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import type { WorkItem } from "../packages/engine/src/wire/frames.ts";
import { EXTRA_COMMANDS } from "../packages/engine-client/src/commands/extras.ts";
import { holdFrames, releaseFrames } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  NOW,
  openFixture,
  openRunActions,
  OTTO_DISK,
  settle,
  SIZES,
  THEMES,
} from "./fixture.ts";
import { framesAtOnce, timesSaid, watchLiveRegions } from "./live-regions.ts";
import {
  markReadingLine,
  readingLineSamples,
  transcriptHeight,
  waitForFrameAt,
  waitForTranscriptResize,
  watchReadingLine,
} from "./reading-line.ts";

// These checks are the cards themselves and the reasoning that led to them: they open with
// "Show commands" and "Show thinking" on (conversation.md, 7.11).
const onScene = (page: Page, scene: string, theme: "light" | "dark" = "light", extra = "") =>
  openFixture(
    page,
    `scene=${scene}&${OTTO_DISK}&panel=closed&commands=show&thinking=show${extra}`,
    theme,
  );

/** A scene with each run's actions opened: they are one block under its line (#4730). */
async function open(
  page: Page,
  scene: string,
  theme: "light" | "dark" = "light",
  extra = "",
): Promise<void> {
  await onScene(page, scene, theme, extra);
  await openRunActions(page);
}

// Deliver the scene's second read after the test has observed the single card.
const releaseSecondRead = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: { release(): void } }).clawtrateFixture.release(),
  );

const transcript = (page: Page) => page.getByTestId("transcript");
/** The action cards and folds in the transcript, in order. */
const cards = (page: Page) => page.locator(".transcript details.card.action");
const line = (locator: Locator) => locator.locator(":scope > summary");
/**
 * The boxes of two elements, read in one step. What a check opens makes the transcript follow its
 * end a frame later, and two reads can fall on either side of that scroll: only the second moves.
 */
async function boxesAtOnce(first: Locator, second: Locator) {
  const boxes = await first.evaluate(
    (a, b) => {
      const box = (each: Element) => {
        const { y, height } = each.getBoundingClientRect();
        return { y, height };
      };
      return [box(a), box(b!)] as const;
    },
    await second.elementHandle(),
  );
  // A hidden element measures as an empty box at the top: it is above or under nothing.
  for (const box of boxes) expect(box.height).toBeGreaterThan(0);
  return boxes;
}
const names = (page: Page) =>
  cards(page).evaluateAll((nodes) =>
    nodes.map((node) => node.querySelector(":scope > summary")!.getAttribute("aria-label")!),
  );

/** Change the fixture's state, as the host's next snapshot would. */
async function setState(page: Page, change: string, arg?: unknown) {
  await page.evaluate(
    ([source, value]) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      const apply = new Function("state", "value", source) as (
        s: ClawtrateState,
        v: unknown,
      ) => ClawtrateState;
      fixture.setState((state) => apply(state, value));
    },
    [change, arg] as const,
  );
}

/**
 * The scene's thought with its Raw answered as the engine client reads it
 * (packages/engine-client/src/commands/extras.ts), from the record the fixture folded.
 */
async function thoughtRawAsTheEngineReads(page: Page) {
  const key = "agent:otto:disk-space";
  const step = await page.evaluate(
    (key) =>
      (window as unknown as { clawtrateFixture: { getState(): ClawtrateState } }).clawtrateFixture
        .getState()
        .transcripts[key]!.runs[0]!.steps.find((each) => each.kind === "reasoning")!,
    key,
  );
  const item: WorkItem = {
    id: step.id.replace(/^reasoning:/, ""),
    turnId: "run-1",
    taskId: key,
    kind: "thinking",
    status: "completed",
    title: step.title,
    detail: step.output?.text ?? null,
    ordinal: 1,
  };
  const client = {
    record: () => ({ items: [item] }),
    hideOwn: (text: string) => text,
    read: async () => ({ item, cut: false }),
  };
  const read = await EXTRA_COMMANDS.readStepRaw({ type: "readStepRaw", key, stepId: step.id }, {
    client,
    mine: (each: string) => each,
  } as never);
  await page.evaluate(
    ({ key, read }) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: {
          invoke: (command: { type: string }) => Promise<unknown>;
          setState(change: (state: ClawtrateState) => ClawtrateState): void;
        };
      };
      const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = async (command) =>
        command.type === "readStepRaw" ? read : invoke(command);
      // The conversation takes the bridge's invoke as it draws: draw it again to take this one.
      clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: { ...state.transcripts[key]! } },
      }));
    },
    { key, read },
  );
}

/** Scroll so an element's top is at the reading line, the same way every time. */
async function atReadingLine(target: Locator) {
  await settle(target.page());
  await expect
    .poll(
      () =>
        target.evaluate(async (element) => {
          const scroller = element.closest<HTMLElement>('[data-testid="transcript"]')!;
          const band =
            Number.parseFloat(getComputedStyle(scroller.firstElementChild!).paddingTop) || 0;
          const offset = () =>
            element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - band;
          const desired = () =>
            Math.min(
              scroller.scrollHeight - scroller.clientHeight,
              Math.max(0, scroller.scrollTop + Math.round(offset())),
            );
          scroller.scrollTop = desired();
          scroller.dispatchEvent(new Event("scroll"));
          // Opening a details row can still move the transcript on the next layout.
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          );
          // Near its end the transcript follows to the end (a scroll within a few pixels of it
          // does): then the end is where the line rests, the same every time.
          const end = scroller.scrollHeight - scroller.clientHeight;
          return scroller.scrollTop >= end - 1 ? 0 : Math.abs(scroller.scrollTop - desired());
        }),
      { message: "place the opened summary at the reading line for the screenshot" },
    )
    .toBeLessThanOrEqual(1);
}

// Baselines ---------------------------------------------------------------------------

const BASELINES: Array<{ scene: string; rows: string; prepare?: (page: Page) => Promise<void> }> = [
  { scene: "actions-short", rows: "F-488 F-090" },
  { scene: "actions-long", rows: "F-488 F-090 F-092" },
  { scene: "actions-thought", rows: "F-423" },
  { scene: "actions-running", rows: "F-082 F-432" },
  { scene: "actions-failed", rows: "F-092 F-294" },
  { scene: "actions-mixed", rows: "F-092" },
  { scene: "actions-question", rows: "F-488" },
  {
    scene: "actions-failed",
    rows: "F-293",
    prepare: async (page) => {
      // A fold opened, with its failed row open on Readable.
      const fold = cards(page).first();
      await line(fold).click();
      await fold.locator(".step").nth(1).locator(":scope > summary").click();
      await atReadingLine(line(fold));
    },
  },
  {
    scene: "actions-short",
    rows: "F-293",
    prepare: async (page) => {
      // The command open on Readable, its command said once, on the line.
      const command = cards(page).nth(1);
      await line(command).click();
      await expect(command.getByRole("tabpanel")).toContainText("Runs on");
      await atReadingLine(line(command));
    },
  },
  {
    scene: "actions-long",
    rows: "F-293",
    prepare: async (page) => {
      // A fold of commands opened, its first row open: its command shows on its line, once.
      const fold = cards(page).filter({ hasText: "Ran 5 commands" });
      await line(fold).click();
      const row = fold.locator(".fold-rows > li > .step").first();
      await row.locator(":scope > summary").click();
      await expect(row.getByRole("tabpanel")).toContainText("Runs on");
      await atReadingLine(line(fold));
    },
  },
  {
    scene: "actions-short",
    rows: "F-093",
    prepare: async (page) => {
      // Raw open on the command.
      const command = cards(page).nth(1);
      await line(command).click();
      await command.getByRole("tab", { name: "Raw" }).click();
      await expect(command.getByText("Arguments")).toBeVisible();
      await atReadingLine(line(command));
    },
  },
];

for (const size of SIZES) {
  if (size.name === "1440" || size.phone) {
    test.describe(`opened actions ${size.name} dark`, () => {
      test.use(contextFor(size));

      test("F-090: the run record offers Copy run id in quiet words, and the id isn't drawn", async ({
        page,
      }) => {
        await onScene(page, "actions-long", "dark");
        const run = page.getByTestId("run-line");
        await line(run).click();
        const record = run.locator(".run-record");
        const copy = record.getByRole("button", { name: "Copy run id" });
        // At rest, away from the pointer: the opened fold can move the line under it.
        await page.mouse.move(0, 0);
        await expect(copy).toHaveText("Copy run id");
        await expect(copy).toHaveAttribute("data-variant", "quiet");
        await expect(copy).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
        await expect(copy).toHaveCSS("height", size.phone ? "32px" : "24px");
        // The model, then the words; the id is on the line for what reads it, never in its text.
        await expect(record).toHaveText(/^scripted\/dev-1\s·Copy run id$/);
        await expect(record).toHaveAttribute("data-run-id", "run-1");
        await expect(record.locator(".mono")).toHaveCount(0);
        await settle(page);
        await expect(page).toHaveScreenshot(`actions-run-record-dark-${size.name}.png`);
      });

      test("F-293: an edit shows its path once beside Open file", async ({ page }) => {
        await open(page, "actions-long", "dark");
        const fold = cards(page).filter({ hasText: "Edited 2 files" });
        await line(fold).click();
        const edit = fold.locator(".step").first();
        await line(edit).click();
        const panel = edit.getByRole("tabpanel");
        await expect(panel.locator(".step-file-link code")).toHaveText("house/heat-pump.md");
        await expect(panel.getByText("house/heat-pump.md", { exact: true })).toHaveCount(1);
        // Near the end the transcript holds the last opened row in view. Align
        // that edit, since its parent fold can sit above the reading line.
        await atReadingLine(line(edit));
        await expect(page).toHaveScreenshot(`actions-edit-dark-${size.name}.png`);
      });
    });
  }
  for (const theme of THEMES) {
    test.describe(`actions ${size.name} ${theme}`, () => {
      test.use(contextFor(size, theme));
      for (const view of BASELINES) {
        const name = `${view.scene}${view.prepare ? `-${view.rows.split(" ")[0]}` : ""}`;
        test(`${view.rows}: ${name} matches its baseline`, async ({ page }) => {
          await open(page, view.scene, theme);
          await expect(
            page.locator(".transcript :is(details.card.action, .thought)").first(),
          ).toBeVisible();
          if (view.prepare) await view.prepare(page);
          await settle(page);
          await expect(page).toHaveScreenshot(`actions-${name}-${theme}-${size.name}.png`);
        });
      }
    });
  }
}

// Behaviour ---------------------------------------------------------------------------

test.describe("action cards", () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test("a question takes its own ask_user call's place, found by the gateway's question id; an ask_user that failed first stays a failed action", async ({
    page,
  }) => {
    await open(page, "actions-question", "light", "&gateway=on");
    const question = page.getByTestId("question-card");
    await expect(question).toHaveCount(1);
    // The failed call is an ordinary failed action, in its place among the reads.
    await expect(cards(page)).toHaveCount(3);
    expect(
      await cards(page).evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-call"))),
    ).toEqual(["call_1_01", "call_1_02", "call_1_03"]);
    await expect(line(cards(page).nth(1))).toHaveAccessibleName(
      /^Couldn't ask a question, .*, failed$/,
    );
    // The question follows the marker read, where its call was; the valid call is not drawn again.
    const order = await page
      .locator('.transcript :is(details.card.action, [data-testid="question-card"])')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-call") ?? n.getAttribute("data-testid")),
      );
    expect(order).toEqual(["call_1_01", "call_1_02", "call_1_03", "question-card"]);
    await expect(page.locator('[data-call="call_1_04"]')).toHaveCount(0);
  });

  test("F-488: one call of every listed kind shows its label, in order; nothing opened, no reasoning on screen", async ({
    page,
  }) => {
    await open(page, "actions-kinds");
    const all = await names(page);
    const labels = all.map((name) => name.split(",")[0]);
    expect(labels).toEqual([
      "Read notes.md",
      "Looked in logs",
      "Edited house-log.md",
      "Saved to memory",
      'Searched memory for "boiler service"',
      "Ran du -sh /srv/media/*",
      "Looked at shared terminals",
      'Searched the web for "cold climate heat pump"',
      'Searched posts on X for "heat pump rebate"',
      "Opened energy.example.org",
      "Opened shop.example",
      "Looked at the screen",
      "Looked at the phone",
      "Changed the Control UI",
      "Created routine Weekly cleanup",
      "Looked through tasks",
      "Started a helper: Price check",
      "Made a plan",
      "Made 2 images",
      "Read 3 PDFs",
      "Message on Telegram",
      "Used linear",
      // Its result has no field the design reads: the call is made, nothing more (7.3).
      "Call to skills search",
    ]);
    // No action is open, and no reasoning text, argument or raw payload is on screen.
    await expect(page.locator(".run-actions details[open]")).toHaveCount(0);
    await expect(page.locator(".step-thought:visible")).toHaveCount(0);
    await expect(page.locator(".raw-panel")).toHaveCount(0);
  });

  test("F-090: a run that kept 128 of 400 actions says so on its run line and in its block where the gap is; the bot's words stay in the chat", async ({
    page,
  }) => {
    await open(page, "actions-retained");
    const runLine = line(page.getByTestId("run-line"));
    await expect(runLine).toHaveAccessibleName(/^Worked for 6m 41s · 400 actions · 128 shown$/);
    const gap = page.getByTestId("actions-not-kept");
    await expect(gap).toHaveCount(1);
    await expect(gap).toHaveText(
      "272 actions not kept here; the gateway's transcript still has them",
    );
    // The note is in the block, before the first action kept.
    const order = await page
      .locator('.transcript :is([data-testid="actions-not-kept"], details.card.action)')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("data-testid") ?? "card"));
    expect(order[0]).toBe("actions-not-kept");
    // The text written before call 390 is in the chat, above the run's line.
    const text = page.locator(".bubble", { hasText: "The last eleven logs are this week's." });
    await expect(text).toHaveCount(1);
    await expect(page.locator(".run-line .bubble")).toHaveCount(0);
    expect((await text.boundingBox())!.y).toBeLessThan((await runLine.boundingBox())!.y);
    // The reads on both sides of it are one group: every one kept.
    await expect(cards(page)).toHaveCount(1);
    await expect(cards(page)).toHaveAttribute("data-fold", "128");
  });

  test("F-090 #3888: the run line counts the run's actions as its cards are drawn: a failure history alone holds is counted, with no failed count", async ({
    page,
  }) => {
    await open(page, "actions-retained-history");
    // The first read failed; only history's row holds it, since the engine kept the newest 128.
    await setState(
      page,
      `const key = "agent:otto:disk-space"; const t = state.transcripts[key];
       const items = t.items.map((item) => ({ ...item, blocks: item.blocks.map((b, i) =>
         b.kind === "tool-call" && b.callId === "call_1_01"
           ? { ...b, result: { isError: true, text: "ENOENT: no such file or directory" } } : b) }));
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, items } } };`,
    );
    const fold = cards(page).first();
    await expect(line(fold)).toHaveAccessibleName(/, 1 failed$/);
    await expect(line(page.getByTestId("run-line"))).toHaveAccessibleName("Worked · 150 actions");
  });

  test("F-093: Raw for a call history alone holds shows its arguments as received: none says they weren't kept, an explicit null stays null", async ({
    page,
  }) => {
    await open(page, "actions-history");
    await setState(
      page,
      `const key = "agent:otto:disk-space"; const t = state.transcripts[key];
       const user = { id: "u-old", role: "user", timestamp: Date.now() - 1, model: null, blocks: [{ kind: "text", text: "Old calls." }] };
       const done = { isError: false, text: "ok" };
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs: [], items: [user,
         { id: "a-absent", role: "assistant", timestamp: Date.now(), model: null, blocks: [
           { kind: "tool-call", callId: "old-absent", name: "custom_lookup", argumentsText: "", argumentsAbsent: true, result: done }] },
         { id: "a-between", role: "assistant", timestamp: Date.now(), model: null, blocks: [{ kind: "text", text: "Between." }] },
         { id: "a-null", role: "assistant", timestamp: Date.now(), model: null, blocks: [
           { kind: "tool-call", callId: "old-null", name: "custom_lookup", argumentsText: "null", result: done }] },
       ] } } };`,
    );
    const raw = async (id: string) => {
      const card = page.locator(`[data-call="${id}"]`);
      await line(card).click();
      await card.getByRole("tab", { name: "Raw" }).click();
      return card.getByRole("region", { name: "What this Mac sent" });
    };
    const absent = await raw("old-absent");
    await expect(absent.getByTestId("raw-missing")).toHaveText("ArgumentsArguments weren't kept.");
    await expect(absent).not.toContainText("{}");
    const explicit = await raw("old-null");
    await expect(
      explicit.getByText("Arguments, from the history the gateway returned"),
    ).toBeVisible();
    await expect(explicit.locator("pre").first()).toHaveText("null");
    await expect(explicit).not.toContainText("{}");
  });

  test("F-093: Raw shows only parts received, each under its heading, and says which were not: a start with no result, and a result with no start", async ({
    page,
  }) => {
    // One call of a reloaded run: the engine's step holds the call's start as history sent it,
    // and no result.
    await open(page, "actions-short", "light", "&gateway=on");
    await setState(
      page,
      `const key = "agent:otto:disk-space"; const t = state.transcripts[key]; const base = t.runs[0];
       const seed = base.steps.find((s) => s.kind === "tool");
       const user = { id: "u-raw", role: "user", timestamp: Date.now() - 1, model: null, blocks: [{ kind: "text", text: "Read it." }] };
       const startOnly = { ...seed, id: "tool:start-only", toolCallId: "start-only", toolName: "read", status: "running",
         rowTimes: true, args: { path: "empty.md" }, result: null, details: null, output: null, rawSize: null,
         raw: { source: "history", runId: base.id, call: { type: "toolCall", id: "start-only", name: "read", arguments: { path: "empty.md" } }, result: null } };
       const resultOnly = { ...seed, id: "tool:result-only", toolCallId: "result-only", toolName: "read", status: "done",
         args: null, argsText: null, result: { text: "Output as received", totalChars: 18 }, details: { kind: "file" }, output: null, rawSize: null,
         raw: { source: "live", runId: base.id, call: null, result: { phase: "result", name: "read", toolCallId: "result-only",
           result: { content: [{ type: "text", text: "Output as received" }], details: { kind: "file" } } } } };
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t,
         runs: [{ ...base, anchorItemId: user.id, steps: [startOnly, resultOnly], origin: "history", state: "completed" }],
         items: [user, { id: "a-raw", role: "assistant", timestamp: Date.now(), model: null, blocks: [
           { kind: "tool-call", callId: "start-only", name: "read", argumentsText: '{"path":"empty.md"}', result: null },
           { kind: "text", text: "Between." },
           { kind: "tool-call", callId: "result-only", name: "read", argumentsText: "{}", result: { text: "Output as received", isError: false } },
         ] }] } } };`,
    );
    const raw = async (id: string) => {
      const card = page.locator(`[data-call="${id}"]`);
      await line(card).click();
      await card.getByRole("tab", { name: "Raw" }).click();
      return card.getByRole("region", { name: "What the gateway sent" });
    };
    // A start with no result: its arguments, and the result said not to be there.
    const start = await raw("start-only");
    await expect(start.locator(".code-label", { hasText: /^Arguments$/ })).toHaveCount(1);
    await expect(start).toContainText("empty.md");
    await expect(start.getByTestId("raw-missing")).toHaveText(
      "ResultThe gateway's history holds no result for this call.",
    );
    await expect(start.locator(".code-label", { hasText: /^Result$/ })).toHaveCount(1);
    // A result with no start: no "Arguments null", the arguments said not to be there.
    const result = await raw("result-only");
    await expect(result).not.toContainText("null");
    await expect(result.getByTestId("raw-missing")).toHaveText(
      "ArgumentsThis app received no start for this call, so its arguments are not here.",
    );
    await expect(result).toContainText("Output as received");
  });

  test("F-090: history that draws every action the engine dropped says none is missing: the run line counts what is drawn, and no gap line is drawn", async ({
    page,
  }) => {
    await open(page, "actions-retained-history");
    // All 150 reads are drawn: history's rows hold the 22 the engine's retention dropped.
    const drawn = await page
      .locator(".transcript details.card.action[data-kind='read']")
      .evaluateAll((nodes) =>
        nodes.reduce((n, node) => n + Number((node as HTMLElement).dataset.fold ?? 1), 0),
      );
    expect(drawn).toBe(150);
    await expect(page.getByTestId("actions-not-kept")).toHaveCount(0);
    await expect(line(page.getByTestId("run-line"))).toHaveAccessibleName("Worked · 150 actions");
  });

  test("F-093: Raw never builds a result: a call history kept no result for is unavailable, and kept text names where it came from", async ({
    page,
  }) => {
    await open(page, "actions-history");
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const block = (callId, path, result) => ({
         kind: "tool-call", callId, name: "custom_lookup",
         argumentsText: JSON.stringify({ path }), result,
       });
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs: [], items: [
         { id: "h-user", role: "user", timestamp: Date.now(), model: null, blocks: [{ kind: "text", text: "Look them up." }] },
         { id: "h-a", role: "assistant", timestamp: Date.now(), model: null, blocks: [block("call_none", "a.md", null)] },
         { id: "h-t", role: "assistant", timestamp: Date.now(), model: null, blocks: [{ kind: "text", text: "Between." }] },
         { id: "h-b", role: "assistant", timestamp: Date.now(), model: null, blocks: [block("call_text", "b.md", { isError: false, text: "two entries" })] },
       ] } } };`,
    );
    const none = page.locator('[data-call="call_none"]');
    await line(none).click();
    await none.getByRole("tab", { name: "Raw" }).click();
    // Its arguments, as history holds them, and its result said to be missing.
    await expect(none.getByTestId("raw-missing")).toHaveText(
      "ResultThe gateway's history holds no result for this call.",
    );
    await expect(none.getByText('"content"')).toHaveCount(0);
    const kept = page.locator('[data-call="call_text"]');
    await line(kept).click();
    await kept.getByRole("tab", { name: "Raw" }).click();
    await expect(
      kept.getByText("Result text, from the history the gateway returned"),
    ).toBeVisible();
    await expect(kept.locator(".raw-panel pre").last()).not.toContainText('"content"');
    await expect(
      kept.locator(".raw-panel").getByText("two entries", { exact: true }),
    ).toBeVisible();
  });

  test("F-488: closed cards say no more than happened, also after a reload: Partial is not counted as done, a cut page is partial, a refused PDF read and a read without contents are not read", async ({
    page,
  }) => {
    await open(page, "actions-outcomes");
    expect(await names(page)).toEqual([
      'Searched memory 1 time, "loft insulation", "heating bills", 1 partial',
      "Opened energy.example.org, Heat pump guide, partial",
      "Didn't read 11 PDFs, Too many PDFs: 11 provided, maximum is 10. Please reduce the number., too many",
      "Couldn't read survey.pdf, Read did not return file contents because it detected a binary document [application/pdf], unavailable",
    ]);
    // The partial search is counted as partial, never in the done plural.
    const memory = cards(page).first();
    await expect(memory.locator(".action-verb")).toHaveText("Searched memory");
    await expect(memory.locator(".action-object")).toHaveText("1 time");
  });

  test("F-488 F-091: a run of six reads is one card with a count; reasoning between actions is not shown", async ({
    page,
  }) => {
    await open(page, "actions-history");
    await expect(cards(page)).toHaveCount(1);
    await expect(line(cards(page).first())).toHaveAccessibleName(
      /^Read 6 files, backup-2026-11-01\.log/,
    );
    await expect(cards(page).first()).toHaveAttribute("data-fold", "6");
    await open(page, "actions-long");
    await expect(page.getByText("The floor plan and the bills give the heat demand.")).toBeHidden();
    // Reasoning between actions is in the card it led to, drawn only when that card is opened.
    await expect(page.locator(".thought")).toHaveCount(0);
  });

  test("F-090 #3888: each run with actions ends with one run line: worked, never a failed count; a run with no action has none", async ({
    page,
  }) => {
    await onScene(page, "actions-short");
    const run = page.getByTestId("run-line");
    await expect(run).toHaveCount(1);
    // A run read from history reports no duration: its rows' times are not the run's own.
    await expect(line(run)).toHaveAccessibleName("Worked · 2 actions");
    await onScene(page, "actions-failed");
    await expect(line(page.getByTestId("run-line"))).toHaveAccessibleName(
      /^Worked · 6 actions · 1 unavailable$/,
    );
    await expect(line(page.getByTestId("run-line"))).not.toContainText("failed");
    await onScene(page, "actions-thought");
    await expect(page.getByTestId("run-line")).toHaveCount(0);
    // Opened, the run line is the run's record, only what the gateway reported, with its id to copy.
    await onScene(page, "actions-short");
    await line(page.getByTestId("run-line")).click();
    await expect(page.getByTestId("run-line")).toContainText("scripted/dev-1");
    await expect(page.getByTestId("run-line")).not.toContainText("not reported");
    await expect(page.getByRole("button", { name: "Copy run id" })).toBeVisible();
    // The task's effort set later doesn't relabel it: a run this app never saw under way has no
    // recorded effort, and the record leaves it out (F-044).
    await setState(
      page,
      `const tasks = Object.fromEntries(Object.entries(state.tasksByBot).map(([bot, list]) =>
         [bot, list.map((t) => t.key === "agent:otto:disk-space" ? { ...t, effort: "high" } : t)]));
       return { ...state, tasksByBot: tasks };`,
    );
    await expect(page.getByTestId("run-line")).not.toContainText("effort");
  });

  test("#4560: a second copy is said again, however late the page is drawn", async ({ page }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await onScene(page, "actions-short", "dark");
    const run = page.getByTestId("run-line");
    await line(run).click();
    await watchLiveRegions(page);
    for (const times of [1, 2]) {
      if (times === 2) await framesAtOnce(page);
      await run.getByRole("button", { name: "Copy run id" }).click();
      await expect.poll(() => timesSaid(page, "Copied run id")).toBe(times);
    }
  });

  test("#3582: Copy run id copies the whole id and shows a check, by pointer or key; refused, it says so", async ({
    page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    // The check's time runs on the page's clock, held from before the page loads. The clock
    // starts a minute early: it runs until held, and holding at a time it has passed throws.
    await page.clock.install({ time: new Date(NOW.getTime() - 60_000) });
    await page.clock.pauseAt(NOW);
    await onScene(page, "actions-short", "dark");
    const run = page.getByTestId("run-line");
    await line(run).click();
    const copy = run.getByRole("button", { name: "Copy run id" });
    await copy.click();
    // The announcer speaks on the next frame, which the held clock lets through.
    await page.clock.runFor(50);
    await expect(page.getByTestId("card-announcer")).toHaveText("Copied run id");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("run-1");
    await expect(copy).toHaveAttribute("data-copied", "true");
    await expect(copy.locator(".copy-face-check")).toBeVisible();
    // The check keeps the words' room, so the line doesn't move, and the name stays.
    await expect(copy).toHaveAccessibleName("Copy run id");
    await page.clock.runFor(1_350);
    await expect(copy.locator(".copy-face-check")).toBeVisible();
    await page.clock.runFor(200);
    await expect(copy.locator(".copy-face-check")).toHaveCount(0);
    await expect(copy).toHaveText("Copy run id");
    // By key, from the fold's line: Tab reaches it, Enter and Space copy.
    await page.evaluate(() => navigator.clipboard.writeText("before the key"));
    await copy.focus();
    await page.keyboard.press("Enter");
    await expect(copy.locator(".copy-face-check")).toBeVisible();
    // The focus ring leaves the dot after the model visible.
    const gap = await copy.evaluate((button) => {
      const style = getComputedStyle(button);
      const edge = button.getBoundingClientRect().left;
      const dot = button.previousElementSibling!.getBoundingClientRect().right;
      return edge - parseFloat(style.outlineWidth) - parseFloat(style.outlineOffset) - dot;
    });
    expect(gap).toBeGreaterThan(0);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("run-1");
    await page.clock.runFor(1_600);
    await page.evaluate(() => navigator.clipboard.writeText("before Space"));
    await page.keyboard.press("Space");
    await expect(copy.locator(".copy-face-check")).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("run-1");
    await page.clock.runFor(1_600);
    // The clipboard refuses: a visible warning in the same space, and what every Copy says.
    const size = await copy.boundingBox();
    await page.evaluate(() => {
      Clipboard.prototype.writeText = () =>
        Promise.reject(new DOMException("Denied", "NotAllowedError"));
      const exec = document.execCommand.bind(document);
      document.execCommand = (command, showUI, value) =>
        command !== "copy" && exec(command, showUI, value);
    });
    await copy.click();
    await page.clock.runFor(50);
    await expect(page.getByTestId("card-announcer")).toHaveText("Couldn't copy.");
    const warning = run.getByRole("button", { name: "Couldn't copy", exact: true });
    await expect(warning).toHaveAttribute("data-copied", "failed");
    await expect(warning).toHaveAttribute("title", "Couldn't copy");
    await expect(warning.locator(".copy-face-check")).toHaveCount(0);
    await expect(warning.locator("svg")).toBeVisible();
    expect(await warning.boundingBox()).toEqual(size);
    await page.clock.runFor(1_350);
    await expect(warning).toBeVisible();
    await page.clock.runFor(200);
    await expect(warning).toHaveCount(0);
    await expect(copy).toHaveAttribute("title", "Copy run id");
    await expect(copy.locator("svg")).toHaveCount(0);
    await expect(copy).toHaveText("Copy run id");
  });

  test("#3582: Copy run id has a 44 px touch target", async ({ page }) => {
    await onScene(page, "actions-short");
    await line(page.getByTestId("run-line")).click();
    await page.evaluate(() => (document.documentElement.dataset.input = "touch"));
    const copy = page.getByRole("button", { name: "Copy run id" });
    await copy.evaluate((button) => button.scrollIntoView({ block: "center" }));
    await settle(page);
    expect(
      await copy.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return [-21, 21].map((offset) =>
          button.contains(document.elementFromPoint(x + width / 2, y + height / 2 + offset)),
        );
      }),
    ).toEqual([true, true]);
  });

  test("#3582: the recorded effort appears with a model and leaves only Copy run id without one", async ({
    page,
  }) => {
    await onScene(page, "actions-short");
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const tasksByBot = Object.fromEntries(Object.entries(state.tasksByBot).map(([bot, list]) =>
         [bot, list.map((task) => task.key === key ? { ...task, effort: "high" } : task)]));
       const runs = t.runs.map(run => ({ ...run, state: "running" }));
       return { ...state, tasksByBot, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    await settle(page);
    const finish = (model: string | null) =>
      setState(
        page,
        `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const runs = t.runs.map(run => ({ ...run, state: "completed", model: value }));
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
        model,
      );
    await finish("scripted/dev-1");
    const run = page.getByTestId("run-line");
    await line(run).click();
    const record = run.locator(".run-record");
    await expect(record).toContainText("requested effort high");
    await finish(null);
    await expect(record).toHaveText("Copy run id");
  });

  test("#3582: a run with no model is only Copy run id, and two open folds each copy their own id", async ({
    page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await onScene(page, "actions-short", "dark");
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const runs = t.runs.map((run) => ({ ...run, model: null }));
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    const run = page.getByTestId("run-line");
    await line(run).click();
    const record = run.locator(".run-record");
    await expect(record).toHaveText("Copy run id");
    // Alone, the words start where the record's would.
    const [words, list] = await Promise.all([
      record.getByRole("button", { name: "Copy run id" }).evaluate((button) => {
        const range = document.createRange();
        range.selectNodeContents(button);
        return range.getBoundingClientRect().left;
      }),
      record.evaluate(
        (p) => p.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(p).paddingLeft),
      ),
    ]);
    expect(Math.abs(words - list)).toBeLessThanOrEqual(1);
    // Yesterday's run and today's, both open: each line copies its own run's id, whole.
    await openFixture(page, `scene=actions-earlier-page&${OTTO_DISK}&panel=closed&commands=show`);
    const runs = page.getByTestId("run-line");
    await expect(runs).toHaveCount(2);
    for (const each of await runs.all()) await line(each).click();
    const ids = await runs.evaluateAll((all) => all.map((each) => each.getAttribute("data-run")));
    expect(new Set(ids).size).toBe(2);
    for (const [index, id] of ids.entries()) {
      const copy = runs.nth(index).getByRole("button", { name: "Copy run id" });
      await expect(runs.nth(index).locator(".run-record")).toHaveAttribute("data-run-id", id!);
      await expect(runs.nth(index).locator(".run-record")).not.toContainText(id!);
      await copy.click();
      await expect(copy.locator(".copy-face-check")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);
    }
  });

  test("F-090: a stopped run's line reads Stopped after, under the stop note", async ({ page }) => {
    await open(page, "run-stopped");
    await expect(line(page.getByTestId("run-line"))).toHaveAccessibleName(
      /^Stopped after 40s · 1 action/,
    );
    const [note, runLine] = await boxesAtOnce(
      page.getByTestId("stop-note"),
      page.getByTestId("run-line"),
    );
    expect(runLine.y).toBeGreaterThan(note.y);
  });

  test("F-091: a call waiting for approval is its waiting card, then the approval card, counted once", async ({
    page,
  }) => {
    await open(page, "run-waiting");
    const waiting = cards(page).last();
    await expect(line(waiting)).toHaveAccessibleName(
      /^Wants to run rm -rf \/srv\/media\/cache\/thumbs, waiting for you$/,
    );
    // The approval card follows it directly, ending the column.
    await expect(waiting.locator("xpath=following-sibling::*[1]")).toHaveAttribute(
      "data-testid",
      "approval-card",
    );
    await expect(page.locator('[data-testid="approval-card"]')).toHaveCount(1);
  });

  test("F-092 F-294: a failure is on its own line; a fold names its first problem and counts problems in order", async ({
    page,
  }) => {
    await open(page, "actions-failed");
    const fold = cards(page).nth(0);
    // The plural counts the reads that were done; the failed one is named and counted beside it.
    await expect(line(fold)).toHaveAccessibleName(
      "Read 2 files, couldn't read backup-2026-11-08.log, 1 failed",
    );
    await expect(fold.locator(".action-detail")).toHaveAttribute("data-tone", "danger");
    // Two commands fold; the timed-out one is named on the fold's line.
    const commands = cards(page).nth(1);
    await expect(line(commands)).toHaveAccessibleName("Ran 1 command, timed out: rsync, 1 failed");
    await line(commands).click();
    const rows = commands.locator(".fold-rows .step > summary");
    // A non-zero exit is the command's answer, not a failure.
    await expect(rows.nth(0)).toHaveAccessibleName(
      "Ran grep -c transcode /etc/backup/exclude, exit 1, done",
    );
    await expect(rows.nth(1)).toHaveAccessibleName("Timed out: rsync, its 120s limit, timed out");
    await expect(line(cards(page).nth(2))).toHaveAccessibleName(
      'Couldn\'t search posts on X for "heat pump rebate 2026 experiences", x_search needs xAI credentials, unavailable',
    );
    // The error stays in Raw, as the gateway sent it.
    const timedOut = commands.locator(".fold-rows .step").nth(1);
    await timedOut.locator(":scope > summary").click();
    await timedOut.getByRole("tab", { name: "Raw" }).click();
    await expect(timedOut.getByRole("region", { name: "What this Mac sent" })).toContainText(
      "Command timed out after 120 seconds.",
    );
    // A mixed fold: the first problem in row order, and its count.
    await open(page, "actions-mixed");
    const block = page.locator(".run-actions details.card.action");
    await expect(line(block.nth(0))).toHaveAccessibleName(
      'Searched memory 1 time, couldn\'t search memory for "loft insulation", 1 unavailable, 1 partial',
    );
    await expect(line(block.nth(2))).toHaveAccessibleName(
      "Ran 1 command, couldn't run mv, 1 failed",
    );
    // The command that waits for the person is in the chat, out of the run's block (#4730).
    const waiting = page.locator(".transcript details.card.action:not(.run-actions details)");
    await expect(waiting).toHaveCount(1);
    await expect(line(waiting)).toHaveAccessibleName(/^Wants to run rm -rf .*, waiting for you$/);
  });

  test("F-294: a denial, a stop and an external effect left unknown each read as what the gateway established", async ({
    page,
  }) => {
    await open(page, "actions-short");
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const runs = t.runs.map((run) => ({ ...run, steps: run.steps.map((step, i) => i === 1
         ? { ...step, status: "failed", result: { text: "Exec denied (gateway id=apr_1, user-denied): tail", totalChars: 50 }, details: null }
         : step) }));
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    await expect(line(cards(page).nth(1))).toHaveAccessibleName(
      /^Didn't run tail -n 2 .*, denied$/,
    );
  });

  test("F-293: one card opens to its readable view, with Raw one step further; a fold lists its actions, each opening to its own", async ({
    page,
  }) => {
    await open(page, "actions-short");
    const command = cards(page).nth(1);
    const before = await cards(page).nth(0).boundingBox();
    await line(command).click();
    await expect(command).toHaveAttribute("open", "");
    await expect(page.locator(".transcript details.card.action[open]")).toHaveCount(1);
    // Readable first: where it runs, its output and its exit code. The command is the line's, and
    // isn't said again (rule 16).
    await expect(command.getByRole("tab", { name: "Readable" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(line(command).locator(".action-object")).toHaveText("tail");
    await expect(line(command).locator(".action-detail")).toHaveText(
      "-n 2 logs/backup-2026-11-15.log",
    );
    await expect(command.getByRole("tabpanel")).not.toContainText("-n 2 logs");
    await expect(command.getByRole("tabpanel")).toContainText("Runs on");
    await expect(command.getByRole("tabpanel")).toContainText("Exit code");
    // The line's command can be selected to copy it: the drag that selects it doesn't close the card.
    const ran = line(command).locator(".action-detail .mono");
    const at = (await ran.boundingBox())!;
    await page.mouse.move(at.x + 1, at.y + at.height / 2);
    await page.mouse.down();
    await page.mouse.move(at.x + at.width + 4, at.y + at.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(command).toHaveAttribute("open", "");
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
      "-n 2 logs/backup-2026-11-15.log",
    );
    // Nothing above it moved.
    expect((await cards(page).nth(0).boundingBox())!.y).toBe(before!.y);
    // A fold opens to one row per action, in the singular; a row opens to its own detail.
    await open(page, "actions-failed");
    const fold = cards(page).nth(0);
    await line(fold).click();
    const rows = fold.locator(".fold-rows > li > .step");
    await expect(rows).toHaveCount(3);
    await expect(rows.nth(1).locator(":scope > summary")).toHaveAccessibleName(
      /^Couldn't read backup-2026-11-08\.log, ENOENT/,
    );
    await rows.nth(1).locator(":scope > summary").click();
    await expect(rows.nth(1).getByRole("tabpanel")).toContainText(
      "ENOENT: no such file or directory",
    );
    await rows.nth(1).getByRole("tab", { name: "Raw" }).click();
    await expect(rows.nth(1).getByRole("region", { name: "What this Mac sent" })).toContainText(
      "read",
    );
  });

  test("F-615: a result the gateway marks as an MCP App says which server's app it is, keeps its result, and offers no Open app", async ({
    page,
  }) => {
    await open(page, "actions-app");
    const card = cards(page).first();
    await line(card).click();
    const view = card.getByRole("tabpanel");
    await expect(view).toContainText("An app from coder");
    await expect(view).toContainText('{"threads":2}');
    await expect(page.getByRole("button", { name: /open app/i })).toHaveCount(0);
  });

  test("#531: switching an action to Raw leaves focus where Shift+Tab moved it before the next frame", async ({
    page,
  }) => {
    await open(page, "actions-short");
    const command = cards(page).nth(1);
    await line(command).click();
    const readable = command.getByRole("tab", { name: "Readable" });
    const raw = command.getByRole("tab", { name: "Raw" });
    await readable.focus();
    await holdFrames(page);
    await page.keyboard.press("ArrowRight");
    await expect(raw).toHaveAttribute("aria-selected", "true");
    await expect(raw).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(line(command)).toBeFocused();
    await releaseFrames(page);
    await expect(line(command)).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(raw).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(readable).toBeFocused();
  });

  test("F-093: Raw shows the tool, arguments, result, timing and ids, each copyable; the tabs are one tab stop", async ({
    page,
  }) => {
    await open(page, "actions-short");
    const command = cards(page).nth(1);
    await line(command).click();
    const readable = command.getByRole("tab", { name: "Readable" });
    await readable.focus();
    await page.keyboard.press("ArrowRight");
    const raw = command.getByRole("tab", { name: "Raw" });
    await expect(raw).toBeFocused();
    await expect(raw).toHaveAttribute("aria-selected", "true");
    const panel = command.getByRole("region", { name: "What this Mac sent" });
    await expect(panel).toContainText("exec");
    await expect(panel).toContainText("tail -n 2 logs/backup-2026-11-15.log");
    await expect(panel).toContainText("03:25:03 backup: finished ok");
    for (const what of ["tool name", "arguments", "result", "tool call id", "run id", "session id"])
      await expect(panel.getByRole("button", { name: `Copy ${what}` })).toBeVisible();
    // History's rows give no time of the call's own: its timing is not reported, never a row's time.
    await expect(panel.getByRole("button", { name: "Copy started time" })).toHaveCount(0);
    await expect(panel.locator(".fields-row", { hasText: "Started" })).toContainText(
      "not reported",
    );
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await panel.getByRole("button", { name: "Copy tool call id" }).click();
    await expect(page.getByTestId("card-announcer")).toHaveText("Copied tool call id");
    await page.keyboard.press("Home");
  });

  test("F-423: reasoning before a reply is one folded line over it; opened it shows the text, with Raw; no card, no run line", async ({
    page,
  }) => {
    await open(page, "actions-thought");
    await thoughtRawAsTheEngineReads(page);
    const thought = page.locator(".thought");
    await expect(thought).toHaveCount(1);
    // The engine keeps no start for a thought first reported done: the line says "Thought", never a zero.
    await expect(thought.locator("summary")).toHaveText("Thought");
    await expect(thought).toHaveAttribute("data-place", "reply");
    await expect(page.getByText("The user asks whether a heat pump is worth it")).toBeHidden();
    await expect(cards(page)).toHaveCount(0);
    await expect(page.getByTestId("run-line")).toHaveCount(0);
    // The line sits directly over the reply's bubble.
    await expect(thought.locator("xpath=following-sibling::*[1]")).toHaveClass(/msg/);
    await thought.locator("summary").click();
    await expect(page.getByText("The user asks whether a heat pump is worth it")).toBeVisible();
    await thought.getByRole("button", { name: "Raw" }).click();
    await expect(thought.getByRole("region", { name: "What this Mac sent" })).toContainText(
      '"kind": "thinking"',
    );
  });

  test("F-430: a closed card shows verb, icon, object, detail and state; hover gives the whole line", async ({
    page,
  }) => {
    await open(page, "actions-short");
    const read = cards(page).nth(0);
    await expect(read.locator(".action-verb")).toHaveText("Read");
    await expect(read.locator(".action-what svg.icon")).toHaveCount(1);
    await expect(read.locator(".action-object")).toHaveText("backup-2026-11-15.log");
    await expect(read.locator(".action-detail")).toHaveText("6 lines");
    // Read from history: no duration the gateway did not report.
    await expect(read.locator(".action-state")).toHaveText("");
    await expect(line(read)).toHaveAttribute("title", "Read backup-2026-11-15.log · 6 lines");
    const box = await line(read).boundingBox();
    expect(Math.round(box!.height)).toBe(40);
    // Each part is visibly there: on screen, opaque, with a colour unlike the card's, and not cut.
    for (const part of [
      ".action-verb",
      ".action-object",
      ".action-detail",
      ".action-what svg.icon",
    ]) {
      const seen = await read.locator(part).evaluate((element) => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const card = getComputedStyle(element.closest(".card")!).backgroundColor;
        const colour = element instanceof SVGElement ? style.stroke || style.color : style.color;
        let opacity = 1;
        for (let e: Element | null = element; e; e = e.parentElement)
          opacity *= Number(getComputedStyle(e).opacity);
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          size: rect.width > 4 && rect.height > 4,
          shown: style.visibility === "visible" && style.display !== "none" && opacity > 0.9,
          contrast: colour !== card && colour !== "rgba(0, 0, 0, 0)",
          onTop:
            hit !== null && (hit === element || element.contains(hit) || hit.contains(element)),
          whole: element instanceof SVGElement || element.scrollWidth <= element.clientWidth + 1,
        };
      });
      expect(seen, part).toEqual({
        size: true,
        shown: true,
        contrast: true,
        onTop: true,
        whole: true,
      });
    }
    // A live card reports the duration the gateway's events gave.
    await open(page, "actions-running");
    const live = cards(page).filter({
      has: page.locator(':scope > summary[aria-label^="Read 2 files"]'),
    });
    await expect(live.locator(".action-state")).toHaveText("2.0s");
  });

  test("F-082 F-087: with commands shown a running shell command's status line says Running commands, its tooltip is the whole phrase, and it opens to the run's actions, that one among them", async ({
    page,
  }) => {
    await onScene(page, "actions-running");
    const status = page.getByTestId("status-line");
    const running = cards(page).last();
    await expect(status.getByTestId("status-phrase")).toHaveText("Running commands");
    await expect(status).toHaveAttribute("title", "Running commands");
    await expect(status).toHaveAccessibleName("Otto, working: Running commands.");
    await expect(status).toHaveAttribute("aria-expanded", "false");
    await expect(line(running)).toBeHidden();
    await status.click();
    await expect(status).toHaveAttribute("aria-expanded", "true");
    await expect(line(running)).toBeVisible();
    await expect(line(running)).toHaveAccessibleName(/^Running du -sh \/srv\/media\/\*, running$/);
    await expect(running).not.toHaveAttribute("open", "");
  });

  test("F-082 F-087: while a Messaged or T3 Code card's call runs, the status line says that card's words and brings the card into view", async ({
    page,
  }) => {
    for (const [scene, testId, words, name] of [
      ["messaged-started", "messaged-card", "Messaging Marlow", /^Messaging Marlow: /],
      ["t3-sending", "t3-card", "Messaging T3 Code", /^Messaged T3 Code: /],
    ] as const) {
      await openFixture(page, `scene=${scene}&commands=show`, "light");
      const status = page.getByTestId("status-line");
      await expect(status.getByTestId("status-phrase")).toHaveText(words);
      const card = page.getByTestId(testId);
      await expect(card.locator(":scope > summary")).toHaveAccessibleName(name);
      await transcript(page).evaluate((element) => (element.scrollTop = 0));
      await status.click();
      await expect(card.locator(":scope > summary")).toBeFocused();
      await expect(card).not.toHaveAttribute("open", "");
      await expect(card).toBeInViewport();
    }
  });

  test("F-423: the Thought line of reasoning that led to a Messaged card's call is inside that card, not left in the conversation", async ({
    page,
  }) => {
    await openFixture(
      page,
      "gateway=on&scene=messaged-started&commands=show&thinking=show",
      "light",
    );
    const card = page.getByTestId("messaged-card");
    await expect(card).toHaveCount(1);
    // Reasoning before the send, as the engine records it: a reasoning step before the call.
    await setState(
      page,
      `const key = Object.keys(state.transcripts).find((k) =>
         state.transcripts[k].runs.some((r) => r.steps.some((s) => s.toolName === "sessions_send")));
       const t = state.transcripts[key];
       const runs = t.runs.map((r) => {
         const i = r.steps.findIndex((s) => s.toolName === "sessions_send");
         if (i === -1) return r;
         const at = r.steps[i].startedAt;
         const thought = { ...r.steps[i], id: "reasoning:" + r.id + ":start:0", kind: "reasoning",
           title: "Reasoning", toolName: null, toolCallId: null, status: "done",
           startedAt: at - 3000, endedAt: at - 1000, argsText: null,
           output: { text: "Marlow keeps the shared notes, so ask Marlow.", totalChars: 45 },
           result: null, error: null, raw: null, rawSize: null };
         return { ...r, steps: [...r.steps.slice(0, i), thought, ...r.steps.slice(i)] };
       });
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    const thought = page.locator(".transcript .thought");
    await expect(thought).toHaveCount(1);
    // Inside the card, so closed with it.
    await expect(card.locator(".thought")).toHaveCount(1);
    await expect(thought).toBeHidden();
    await card.locator(":scope > summary").click();
    await expect(card.locator(".thought")).toBeVisible();
    await expect(card.locator(".thought")).toContainText("Thought for 2s");
  });

  test("text written beside a tool call is one bubble in the chat, its card in the run's block, never repeated as the streaming reply", async ({
    page,
  }) => {
    await open(page, "actions-running");
    const text = "Both logs are fine. Checking how full the disk is.";
    const bubble = page.getByText(text, { exact: true });
    await expect(bubble).toHaveCount(1);
    // It sits directly above the working line, which holds the call it came with.
    const block = page.getByTestId("status-panel");
    await expect(block.locator('[data-call="call_l3"]')).toHaveCount(1);
    await expect(block.getByText(text, { exact: true })).toHaveCount(0);
    const [above, status] = await boxesAtOnce(bubble, page.getByTestId("status-line"));
    expect(above.y).toBeLessThan(status.y);
    // The run's text is still that message's item, as its stream left it part way: still one bubble.
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const runs = t.runs.map((run) => run.id === "run-live" ? { ...run, text: "Both logs are fine. Checking" } : run);
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    await expect(page.getByText("Both logs are fine. Checking")).toHaveCount(1);
    await expect(page.getByTestId("live-turn")).toHaveCount(0);
  });

  test("F-432: an opened running action shows its output as the gateway streams it", async ({
    page,
  }) => {
    await open(page, "actions-running");
    const running = cards(page).last();
    await line(running).click();
    await expect(running.getByText("Output so far")).toBeVisible();
    await expect(running.locator("pre")).toContainText("182G\t/srv/media/transcode-cache");
    // More output arrives: the open card shows it, before the call completes.
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const runs = t.runs.map((run) => ({ ...run, steps: run.steps.map((step) => step.toolCallId === "call_l3"
         ? { ...step, output: { text: step.output.text + "640G\\t/srv/media/films\\n", totalChars: 60 } }
         : step) }));
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    await expect(running.locator("pre")).toContainText("640G\t/srv/media/films");
    await expect(running).toHaveAttribute("data-status", "running");
  });

  test("F-429: an opened card and fold stay open across scrolling away and back, a switch to another task, and a reconnect", async ({
    page,
  }) => {
    await open(page, "actions-long");
    const fold = cards(page)
      .filter({ has: page.locator(":scope > summary", { hasText: "Read" }) })
      .first();
    await line(fold).click();
    const row = fold.locator(".fold-rows .step").first();
    await row.locator(":scope > summary").click();
    await row.getByRole("tab", { name: "Raw" }).click();
    const thought = fold.locator(".thought").first();
    await thought.locator("summary").click();
    // Scroll away and back.
    await transcript(page).evaluate((element) => (element.scrollTop = element.scrollHeight));
    await settle(page);
    await transcript(page).evaluate((element) => (element.scrollTop = 0));
    await expect(fold).toHaveAttribute("open", "");
    await expect(row).toHaveAttribute("open", "");
    await expect(row.getByRole("tab", { name: "Raw" })).toHaveAttribute("aria-selected", "true");
    // Another task and back.
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Weekly backup check/ })
      .click();
    await expect(page.locator(".title-pill")).toContainText("Weekly backup check");
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Disk almost full/ })
      .click();
    await expect(fold).toHaveAttribute("open", "");
    await expect(row).toHaveAttribute("open", "");
    await expect(row.getByRole("tab", { name: "Raw" })).toHaveAttribute("aria-selected", "true");
    await expect(thought).toHaveAttribute("open", "");
    // A reconnect: the connection drops and comes back; nothing the reader opened closes.
    await setState(
      page,
      `return { ...state, connection: { ...state.connection, status: "reconnecting" } };`,
    );
    await setState(
      page,
      `return { ...state, connection: { ...state.connection, status: "connected" } };`,
    );
    await expect(fold).toHaveAttribute("open", "");
    await expect(row).toHaveAttribute("open", "");
    await expect(thought).toHaveAttribute("open", "");
    // A reconciliation that changes the run's reasoning revision closes the Thought line only.
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const runs = t.runs.map((run) => ({ ...run, reasoningRevision: run.reasoningRevision + 1 }));
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    await expect(thought).not.toHaveAttribute("open", "");
    await expect(fold).toHaveAttribute("open", "");
    await expect(row).toHaveAttribute("open", "");
  });

  test("F-293: while one card is open, other cards keep updating and new ones keep arriving; it stays open and nothing above it moves", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, "actions-becoming-fold", "light", "&hold");
    // An earlier card, opened: the read of AGENTS.md.
    const opened = cards(page).filter({
      has: page.locator(':scope > summary[aria-label^="Read AGENTS.md"]'),
    });
    await line(opened).click();
    await expect(opened).toHaveAttribute("open", "");
    const top = (await line(opened).boundingBox())!.y;
    // A card below updates: the run's read becomes a fold of two as the second read arrives.
    await releaseSecondRead(page);
    const fold = page.locator(".transcript details.card.action[data-fold]");
    await expect(fold).toHaveCount(1, { timeout: 5000 });
    await expect(line(fold)).toHaveAccessibleName(/^Read 2 files/);
    // A new card arrives below it: the command the run starts next, as the gateway's events say.
    await setState(
      page,
      `const key = "agent:otto:disk-space"; const t = state.transcripts[key];
       const runs = t.runs.map((r) => {
         if (r.id !== "run-live") return r;
         const seed = r.steps.find((s) => s.kind === "tool");
         const step = { ...seed, id: "tool:call_new", toolCallId: "call_new", toolName: "exec", title: "exec",
           status: "running", startedAt: Date.now() - 1000, endedAt: null, commandBearing: true,
           args: { command: "df -h /srv" }, argsText: null, result: null, details: null, raw: null, rawSize: null,
           output: { text: "Filesystem  Size  Used", totalChars: 22 } };
         return { ...r, steps: [...r.steps, step] };
       });
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    const arrived = page.locator('.transcript details.card.action[data-call="call_new"]');
    await expect(line(arrived)).toHaveAccessibleName(/^Running df -h \/srv, running$/);
    await expect(arrived).toBeVisible();
    // That card then updates in view: its command finishes.
    await setState(
      page,
      `const key = "agent:otto:disk-space"; const t = state.transcripts[key];
       const runs = t.runs.map((r) => ({ ...r, steps: r.steps.map((s) => s.toolCallId === "call_new"
         ? { ...s, status: "done", endedAt: Date.now(), output: null,
             result: { text: "Filesystem  Size  Used\\n/dev/sda1  1T  61%", totalChars: 40 },
             details: { status: "completed", exitCode: 0 } } : s) }));
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, runs } } };`,
    );
    await expect(line(arrived)).toHaveAccessibleName(/^Ran df -h \/srv, /);
    await expect(arrived.locator(".action-verb")).toHaveText("Ran");
    await settle(page);
    // The opened card stays open, on Readable, and has not moved.
    await expect(opened).toHaveAttribute("open", "");
    await expect(opened.getByRole("tab", { name: "Readable" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect((await line(opened).boundingBox())!.y).toBe(top);
    // Only the card that was opened is open.
    await expect(page.locator(".transcript details.card.action[open]")).toHaveCount(1);
  });

  // On a busy machine the next step can reach the page before the browser reports the
  // reader's scroll, which it does in a later frame, and before or after the opened card's
  // toggle event, a task of its own. The reader's part and the step's release run in one
  // task here, so no frame comes between them on any run; for "after", the check delivers
  // the toggle itself.
  for (const order of ["before", "after"] as const) {
    test(`F-293: a card opened right after scrolling back keeps its place when the next step arrives ${order} its toggle, before the scroll is reported`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      // On a gateway a card stands among the bot's words, above the end the reader is at.
      await onScene(page, "actions-becoming-fold", "light", "&hold&gateway=on");
      const opened = cards(page).filter({
        has: page.locator(':scope > summary[aria-label^="Read AGENTS.md"]'),
      });
      const seen = await line(opened).evaluate(async (summary: HTMLElement, order) => {
        const scroller = summary.closest<HTMLElement>('[data-testid="transcript"]')!;
        const above =
          summary.getBoundingClientRect().bottom <= scroller.getBoundingClientRect().top;
        scroller.addEventListener(
          "scroll",
          () => {
            scroller.dataset.reported = "";
          },
          { once: true },
        );
        summary.scrollIntoView({ block: "center" });
        summary.focus({ preventScroll: true });
        summary.click();
        if (order === "after") {
          summary.parentElement!.dispatchEvent(new Event("toggle"));
          // React draws the card's body in a microtask, still before the frame.
          await Promise.resolve();
        }
        const top = summary.getBoundingClientRect().top;
        const below = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        (window as unknown as { clawtrateFixture: { release(): void } }).clawtrateFixture.release();
        return { above, below, top };
      }, order);
      expect(seen.above, "the card starts above the view, with the reader at the end").toBe(true);
      expect(seen.below, "scrolling back leaves the end").toBeGreaterThan(96);
      await expect(
        line(page.locator(".transcript details.card.action[data-fold]")),
      ).toHaveAccessibleName(/^Read 2 files/);
      // The scroll is reported in a later frame; after it, the card has still not moved.
      await expect(transcript(page)).toHaveAttribute("data-reported", "");
      await settle(page);
      await expect(opened).toHaveAttribute("open", "");
      await expect(opened.getByRole("tab", { name: "Readable" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect((await line(opened).boundingBox())!.y).toBe(seen.top);
    });
  }

  test("an open card becomes a fold with its first row open in its view; focus stays on the same control; nothing above moves", async ({
    page,
  }) => {
    await open(page, "actions-becoming-fold", "light", "&hold");
    const first = cards(page).last();
    await expect(line(first)).toHaveAccessibleName(/^Read backup-2026-11-15\.log/);
    await line(first).click();
    await first.getByRole("tab", { name: "Raw" }).click();
    await expect(first.getByRole("tab", { name: "Raw" })).toBeFocused();
    // Opening Raw reflows the card. Measure its position before the second read arrives.
    await settle(page);
    await expect(line(first)).toHaveAccessibleName(/^Read backup-2026-11-15\.log/);
    const top = (await line(first).boundingBox())!.y;
    // The second read arrives: one fold, open, its first row open on Raw, focus on that Raw tab.
    await releaseSecondRead(page);
    const fold = page.locator(".transcript details.card.action[data-fold]");
    await expect(fold).toHaveCount(1, { timeout: 5000 });
    await expect(line(fold)).toHaveAccessibleName(/^Read 2 files/);
    await expect(fold).toHaveAttribute("open", "");
    const row = fold.locator(".fold-rows .step").first();
    await expect(row).toHaveAttribute("open", "");
    await expect(row.getByRole("tab", { name: "Raw" })).toHaveAttribute("aria-selected", "true");
    await expect(row.getByRole("tab", { name: "Raw" })).toBeFocused();
    expect((await line(fold).boundingBox())!.y).toBe(top);
  });

  test("the reading line holds while a fold above it splits on a reconciliation, and the parts keep their open state", async ({
    page,
  }) => {
    // Short enough that the reading line can sit mid-transcript, with the reader not at the end.
    // On a gateway, where the bot's words stand between a run's cards and split a fold.
    await page.setViewportSize({ width: 1440, height: 520 });
    await onScene(page, "actions-long", "light", "&gateway=on");
    const reads = cards(page).filter({
      has: page.locator(':scope > summary[aria-label^="Read 3 files"]'),
    });
    await line(reads).click();
    const row = reads.locator(".fold-rows .step").nth(3);
    const closed = await transcriptHeight(page);
    await line(row).click();
    // The row's readable view is drawn once it is open, and the place is held through it.
    await expect(row.locator(".step-body")).toBeVisible();
    await waitForTranscriptResize(page, closed, "opening the row");
    // Read further down: the next bubble at the reading line, the fold above it. The wait is
    // for the scroll this asks for, told to the conversation as the browser's own event.
    const marker = page.getByText("The house loses most heat through the loft.");
    await marker.evaluate(
      (element) =>
        new Promise<void>((resolve, reject) => {
          const scroller = element.closest<HTMLElement>('[data-testid="transcript"]')!;
          const band =
            Number.parseFloat(getComputedStyle(scroller.firstElementChild!).paddingTop) || 0;
          const onScroll = (event: Event) => {
            if (!event.isTrusted) return;
            clearTimeout(timer);
            scroller.removeEventListener("scroll", onScroll);
            resolve();
          };
          const timer = setTimeout(() => {
            scroller.removeEventListener("scroll", onScroll);
            reject(new Error("no scroll event within 5 s for the scroll to the marker"));
          }, 5000);
          scroller.addEventListener("scroll", onScroll);
          const from = scroller.scrollTop;
          scroller.scrollTop +=
            element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - band;
          if (scroller.scrollTop === from) {
            clearTimeout(timer);
            scroller.removeEventListener("scroll", onScroll);
            reject(new Error(`the scroll to the marker left scrollTop at ${from}`));
          }
        }),
    );
    // The marker is at the reading line, and the reader is above the follow threshold.
    const placed = await marker.evaluate((element) => {
      const scroller = element.closest<HTMLElement>('[data-testid="transcript"]')!;
      const band = Number.parseFloat(getComputedStyle(scroller.firstElementChild!).paddingTop) || 0;
      return {
        offset: element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - band,
        below: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight,
      };
    });
    expect(Math.abs(placed.offset), "the marker is at the reading line").toBeLessThanOrEqual(1);
    expect(placed.below, "the reader is above the follow threshold").toBeGreaterThan(96);
    const before = (await marker.boundingBox())!.y;
    // The place as the conversation itself holds it, watched in every frame of both changes.
    const held = await markReadingLine(page, marker);
    await watchReadingLine(page);
    // History now shows a bubble between the second and third read: the fold splits in two.
    const unsplit = await transcriptHeight(page);
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const items = t.items.map((item) => {
         const at = item.blocks.findIndex((b) => b.kind === "tool-call" && b.name === "read" && b.argumentsText.includes("energy-bills"));
         if (at === -1) return item;
         const blocks = [...item.blocks];
         blocks.splice(at + 1, 0, { kind: "text", text: "The bills are in. Two more files to read." });
         return { ...item, blocks };
       });
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, items } } };`,
    );
    await expect(page.getByText("The bills are in.")).toBeVisible();
    const split = await waitForTranscriptResize(page, unsplit, "the split");
    await waitForFrameAt(page, split, "the split");
    // A later update grows the same bubble above the mark: a second paragraph.
    await setState(
      page,
      `const key = "agent:otto:disk-space";
       const t = state.transcripts[key];
       const items = t.items.map((item) => ({
         ...item,
         blocks: item.blocks.map((b) =>
           b.kind === "text" && b.text === "The bills are in. Two more files to read."
             ? { ...b, text: b.text + "\\n\\nThe gas bill is the larger one, by about a third." }
             : b,
         ),
       }));
       return { ...state, transcripts: { ...state.transcripts, [key]: { ...t, items } } };`,
    );
    await expect(page.getByText("The gas bill is the larger one")).toBeVisible();
    const grown = await waitForTranscriptResize(page, split, "the second paragraph");
    await waitForFrameAt(page, grown, "the second paragraph");
    await settle(page);
    // Every frame of both changes, and where it is now. Frames at each new height were seen.
    const { samples, heights, now } = await readingLineSamples(page);
    for (const [name, height] of [
      ["the split", split],
      ["the second paragraph", grown],
    ] as const)
      expect(
        heights.some((each) => Math.abs(each - height) < 0.5),
        `a frame drawn at ${height}px, after ${name}; frames at ${heights.join(" ")}`,
      ).toBe(true);
    const drawn = (await marker.boundingBox())!.y;
    expect(
      Math.max(...[...samples, now].map((top) => Math.abs(top - held.top))),
      `text at the reading line, from ${held.top}: ${[...samples, now].map((top) => top.toFixed(1)).join(" ")}`,
    ).toBeLessThanOrEqual(1);
    expect(Math.abs(drawn - before)).toBeLessThanOrEqual(1);
    // The first part keeps the fold's key and its open state; the part after it opens too.
    // The second part holds the failed read, which its plural does not count.
    const parts = cards(page).filter({
      has: page.locator(
        ':scope > summary:is([aria-label^="Read 2 files"], [aria-label^="Read 1 file,"])',
      ),
    });
    await expect(parts).toHaveCount(2);
    await expect(parts.nth(0)).toHaveAttribute("open", "");
    await expect(parts.nth(1).locator(".fold-rows .step").nth(1)).toHaveAttribute("open", "");
  });

  test("F-293: at phone width an opened row of a fold of commands shows its command under its title, and selecting it keeps the row open", async ({
    browser,
  }) => {
    const context = await browser.newContext(
      contextFor(
        SIZES.find((s) => s.phone)!,
        "dark",
      ),
    );
    const page = await context.newPage();
    await open(page, "actions-long");
    const fold = cards(page).filter({ hasText: "Ran 5 commands" });
    await line(fold).click();
    const row = fold.locator(".fold-rows > li > .step").first();
    const detail = row.locator(":scope > summary > .step-detail");
    // Closed, a row's detail has no room at this width.
    await expect(detail).toBeHidden();
    await row.locator(":scope > summary").click();
    await expect(row).toHaveAttribute("open", "");
    // Opened, it shows, and Readable doesn't say it again.
    await expect(detail).toBeVisible();
    const args = (await detail.textContent())!;
    expect(args.length).toBeGreaterThan(0);
    await expect(row.getByRole("tabpanel")).not.toContainText(args);
    // Below its title, whole: nothing cut off at the side.
    const title = (await row.locator(".step-title").boundingBox())!;
    const at = (await detail.boundingBox())!;
    expect(at.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    expect(await detail.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    // A drag that selects it doesn't close the row.
    const text = (await detail.locator(".mono").boundingBox())!;
    await page.mouse.move(text.x + 1, text.y + 6);
    await page.mouse.down();
    await page.mouse.move(text.x + text.width - 1, text.y + text.height - 6, { steps: 8 });
    await page.mouse.up();
    await expect(row).toHaveAttribute("open", "");
    expect(await page.evaluate(() => window.getSelection()?.toString())).not.toBe("");
    await context.close();
  });

  test("F-293: at phone width an opened failed row doesn't repeat its reason, which Readable says", async ({
    browser,
  }) => {
    const context = await browser.newContext(
      contextFor(
        SIZES.find((s) => s.phone)!,
        "dark",
      ),
    );
    const page = await context.newPage();
    await open(page, "actions-failed");
    const fold = cards(page).first();
    await line(fold).click();
    const row = fold.locator(".fold-rows > li > .step").nth(1);
    await row.locator(":scope > summary").click();
    await expect(row.getByRole("tabpanel")).toContainText("ENOENT: no such file or directory");
    await expect(row.locator(":scope > summary > .step-detail")).toBeHidden();
    await context.close();
  });

  test("F-430: at phone width the sentence wraps to at most two lines, the detail is below it or, for a command, goes on after it, and the state word is whole", async ({
    browser,
  }) => {
    const context = await browser.newContext(
      contextFor(
        SIZES.find((s) => s.phone)!,
        "light",
      ),
    );
    const page = await context.newPage();
    await open(page, "actions-failed");
    for (const each of await cards(page).all()) {
      const sentence = each.locator(".action-sentence");
      const height = await sentence.evaluate((element) => element.getBoundingClientRect().height);
      const lineHeight = await sentence.evaluate(
        (element) => Number.parseFloat(getComputedStyle(element).lineHeight) || 20,
      );
      expect(height).toBeLessThanOrEqual(lineHeight * 2 + 1);
      const state = each.locator(".action-state");
      expect(
        await state.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
      ).toBe(true);
      const detail = each.locator(".action-detail");
      if ((await detail.textContent())?.trim()) {
        const [at, under] = [(await detail.boundingBox())!.y, (await sentence.boundingBox())!.y];
        // A command's line goes on after its program (#2811); any other detail is below.
        if ((await each.getAttribute("data-command")) === null) expect(at).toBeGreaterThan(under);
        else expect(Math.abs(at - under)).toBeLessThanOrEqual(lineHeight);
      }
      expect((await each.boundingBox())!.width).toBeLessThanOrEqual(390);
    }
    // The long X search keeps its query on screen.
    await expect(cards(page).nth(2).locator(".action-object")).toBeVisible();
    await context.close();
  });

  test("F-291: a card or fold row that arrives live rises in over 200 ms in ordinary motion; cards drawn with the page and reduced motion do not move", async ({
    page,
  }) => {
    for (const reduce of [false, true]) {
      await page.emulateMedia({ reducedMotion: reduce ? "reduce" : "no-preference" });
      await open(page, "actions-becoming-fold", "light", "&hold");
      // Drawn with the page: no arrival.
      await expect(cards(page).last()).not.toHaveAttribute("data-fresh", "true");
      // The second read arrives: the card becomes a fold, and its new row arrives.
      await releaseSecondRead(page);
      const fold = page.locator(".transcript details.card.action[data-fold]").last();
      await expect(fold).toBeAttached();
      const row = fold.locator(".fold-rows > li").last();
      await expect(row).toHaveAttribute("data-fresh", "true");
      const motion = await row.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.animationName, style.animationDuration];
      });
      expect(motion).toEqual(reduce ? ["none", "0s"] : ["rise", "0.2s"]);
    }
  });

  test("with reduced motion, cards, rows and Thought lines appear and open without animation, and the working mark is still", async ({
    page,
  }) => {
    for (const how of ["system", "app"] as const) {
      if (how === "system") await page.emulateMedia({ reducedMotion: "reduce" });
      else await page.emulateMedia({ reducedMotion: "no-preference" });
      await open(page, "actions-running", "light", how === "app" ? "&motion=reduce" : "");
      if (how === "app")
        await page.evaluate(() => (document.documentElement.dataset.motion = "reduce"));
      const running = cards(page).last();
      await line(running).click();
      const animations = await page.evaluate(() =>
        [
          ...document.querySelectorAll(".action-body, .step-body, .action .glyph, .thought-body"),
        ].map((element) => {
          const style = getComputedStyle(element);
          const before = getComputedStyle(element, "::before");
          return [style.animationName, before.animationName];
        }),
      );
      for (const [own, before] of animations) {
        expect(own).toBe("none");
        expect(before === "none" || before === "").toBe(true);
      }
    }
  });
});
