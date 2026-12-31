// What a restart did to Otto's run, drawn from the record's summary (`Turn.recovery`) as the engine
// client folds it, at 1440 and at phone width, dark, and at 1440 light: a run whose message never
// reached its agent kept back by a limit (one reason, two joined, its time limit, three restarts in
// five minutes), with today's note and Try again and why under it; work whose outcome is unknown,
// with Review work where its target is drawn (#3888), with and without the line to check the last
// action; a question it waits on,
// which says nothing of its own; an approval the restart closed; and a run its agent took again. Each scene is the engine client's
// fold of the task's events (packages/engine-client/src/fold/transcript.ts). Beside them, a run the
// person stopped before its bot had the message (#8692).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import type { StoredEvent, Task, TurnRecovery } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, settle, SIZES, type Theme } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 30 * 60_000;

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Thumbnail cache",
  status: "idle",
  waitingFor: null,
  agentSessionId: null,
  agentSubscription: null,
  titleSource: "first-message",
  pinned: false,
  unread: false,
  archivedAt: null,
  startedBy: null,
  isMain: false,
  model: null,
  effort: null,
  fast: null,
  fastUnavailable: false,
  createdAt: START,
  updatedAt: START,
  lastSequence: 0,
};

let sequence = 0;
const event = (kind: string, payload: Record<string, unknown>): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: TASK,
  kind,
  occurredAt: START + sequence * 60_000,
  payload,
});

const message = () =>
  event("message.sent", {
    messageId: "m1",
    role: "person",
    text: "Clear the old thumbnails on the media disk.",
    ordinal: 1,
    startsTurn: "u1",
  });
const reply = (text: string, status = "whole") =>
  event("bot.message", { messageId: "u1/r1", turnId: "u1", text, status, ordinal: 2 });
const action = (status: string) =>
  event("item.changed", {
    turnId: "u1",
    itemId: "c1",
    kind: "command",
    status,
    title: "rm -r /srv/media/cache/thumbs",
    ordinal: 1,
  });
const ended = (recovery: TurnRecovery, status = "stopped") =>
  event("turn.ended", {
    turnId: "u1",
    status,
    ...(status === "stopped" ? { failureKind: "engine-restarted" } : {}),
    recovery,
  });
const at = START + 10 * 60_000;
const approvalAsked = () =>
  event("request.changed", {
    turnId: "u1",
    requestId: "r1",
    kind: "approval",
    prompt: "Delete /srv/media/cache/thumbs?",
    options: [
      { id: "approved", label: "Allow" },
      { id: "denied", label: "Decline" },
    ],
    status: "open",
  });

const stoppedBy = (handed: boolean) => [
  event("turn.stopping", { turnId: "u1", handed }),
  event("turn.ended", { turnId: "u1", status: "stopped", handed }),
];

/** Each state, as the events that make it. */
const SCENES: Record<string, () => StoredEvent[]> = {
  "not-resumed-one": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ended({ generation: 2, outcome: "not-resumed", at, reasons: ["model"] }),
  ],
  "not-resumed-two": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ended({ generation: 2, outcome: "not-resumed", at, reasons: ["model", "folder"] }),
  ],
  "time-limit": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ended({ generation: 1, outcome: "not-resumed", at, reasons: ["time-limit"] }),
  ],
  restarts: () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ended({ generation: 4, outcome: "not-resumed", at, reasons: ["restarts"] }),
  ],
  "unknown-action": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    reply("The thumbnail cache takes 18 GB. I'll clear it."),
    action("running"),
    ended({ generation: 1, outcome: "unknown", at, action: true, boundary: { item: 1 } }),
  ],
  "unknown-reply": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    reply("The thumbnail cache takes 18 GB. I'll clear the oldest", "streaming"),
    ended({ generation: 1, outcome: "unknown", at, boundary: { message: 2 } }),
  ],
  // Stopped by the person, before and after the bot's program was given the message.
  "stopped-early": () => [message(), ...stoppedBy(false)],
  "stopped-given": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("turn.handed", { turnId: "u1", handed: true }),
    ...stoppedBy(true),
  ],
  waiting: () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    reply("The thumbnail cache takes 18 GB."),
    event("request.changed", {
      turnId: "u1",
      requestId: "q1",
      kind: "question",
      prompt: "Which disk should I clear?",
      options: [
        { id: "media", label: "The media disk" },
        { id: "backup", label: "The backup disk" },
      ],
      status: "open",
    }),
    ended({ generation: 1, outcome: "waiting", at }),
  ],
  approval: () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    reply("The thumbnail cache takes 18 GB. I'll clear it."),
    event("request.changed", {
      turnId: "u1",
      requestId: "r1",
      kind: "approval",
      prompt: "Delete /srv/media/cache/thumbs?",
      options: [
        { id: "approved", label: "Allow" },
        { id: "denied", label: "Decline" },
      ],
      status: "open",
    }),
    ended({ generation: 1, outcome: "unknown", at, boundary: { message: 2 } }),
  ],
  resumed: () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("turn.recovery", {
      turnId: "u1",
      recovery: { generation: 2, outcome: "resumed", at },
    }),
    event("bot.message", {
      messageId: "u1~2/r1",
      turnId: "u1",
      text: "Cleared 18 GB of old thumbnails from the media disk.",
      status: "whole",
      ordinal: 2,
    }),
    event("turn.ended", { turnId: "u1", status: "finished" }),
  ],
  // Two whole replies, then the restart: the second is where the work stood.
  double: () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("bot.message", {
      messageId: "u1/r1",
      turnId: "u1",
      text: "First part.",
      status: "whole",
      ordinal: 2,
    }),
    event("bot.message", {
      messageId: "u1/r2",
      turnId: "u1",
      text: "Second part.",
      status: "whole",
      ordinal: 3,
    }),
    ended({ generation: 1, outcome: "unknown", at, boundary: { message: 3 } }),
  ],
  // An action done, then thinking, kept as a record from before thinking was left out of it.
  thinking: () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    action("completed"),
    event("item.changed", {
      turnId: "u1",
      itemId: "th2",
      kind: "thinking",
      status: "running",
      title: "Considering",
      ordinal: 2,
    }),
    ended({ generation: 1, outcome: "unknown", at, boundary: { item: 2 } }),
  ],
  // A run its agent took again that wrote two whole replies.
  "resumed-two": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("turn.recovery", { turnId: "u1", recovery: { generation: 2, outcome: "resumed", at } }),
    event("bot.message", {
      messageId: "u1~2/r1",
      turnId: "u1",
      text: "First part.",
      status: "whole",
      ordinal: 2,
    }),
    event("bot.message", {
      messageId: "u1~2/r2",
      turnId: "u1",
      text: "Second part.",
      status: "whole",
      ordinal: 3,
    }),
    event("turn.ended", { turnId: "u1", status: "finished" }),
  ],
  // Two turns whose actions share the id c1: the restart stopped the second.
  "same-id": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    action("completed"),
    event("turn.ended", { turnId: "u1", status: "finished" }),
    event("message.sent", {
      messageId: "m2",
      role: "person",
      text: "Only check the second task.",
      ordinal: 2,
      startsTurn: "u2",
    }),
    event("turn.began", { turnId: "u2", canSteer: false }),
    event("item.changed", {
      turnId: "u2",
      itemId: "c1",
      kind: "command",
      status: "running",
      title: "ls /srv/media",
      ordinal: 1,
    }),
    event("turn.ended", {
      turnId: "u2",
      status: "stopped",
      failureKind: "engine-restarted",
      recovery: { generation: 1, outcome: "unknown", at, action: true, boundary: { item: 1 } },
    }),
  ],
  // Five actions done, drawn folded together; the last is where the work stood.
  grouped: () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    ...Array.from({ length: 5 }, (_, index) =>
      event("item.changed", {
        turnId: "u1",
        itemId: `a${index}`,
        kind: "command",
        status: "completed",
        title: `ls /srv/media/${index}`,
        ordinal: index + 1,
      }),
    ),
    ended({ generation: 1, outcome: "unknown", at, boundary: { item: 5 } }),
  ],
  // An approval asked after the run went again, closed by the person's Stop.
  "approval-after-stop": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    event("turn.recovery", { turnId: "u1", recovery: { generation: 2, outcome: "resumed", at } }),
    approvalAsked(),
    event("turn.stopping", { turnId: "u1" }),
    event("turn.ended", { turnId: "u1", status: "stopped" }),
  ],
  // An approval its agent stopped waiting on before the restart.
  "approval-before": () => [
    message(),
    event("turn.began", { turnId: "u1", canSteer: false }),
    approvalAsked(),
    event("request.closed", { turnId: "u1", requestId: "r1" }),
    reply("All done."),
    ended({ generation: 1, outcome: "unknown", at, boundary: { message: 2 } }),
  ],
};

/** Otto's turn in the scene `name`, as the engine client folds it. */
function folded(name: string) {
  sequence = 0;
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: TASK,
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const bots = [{ id: "otto", name: "Otto" }];
  return transcriptOf(
    TASK,
    applyEvents(empty, SCENES[name]!()),
    NOW.getTime(),
    undefined,
    bots,
    {},
  );
}

async function onScene(page: Page, name: string, theme: Theme, extra = "") {
  await openFixture(page, `${OPEN}${extra}`, theme);
  await onEngine(page);
  await page.evaluate(
    ({ key, transcript }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: transcript },
      }));
    },
    { key: TASK, transcript: folded(name) },
  );
}

const shoot = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
};

const SHOTS = [
  ...SIZES.filter(({ name }) => name === "1440" || name === "phone").map((size) => ({
    size,
    theme: "dark" as const,
  })),
  { size: SIZES.find(({ name }) => name === "1440")!, theme: "light" as const },
];

for (const { size, theme } of SHOTS) {
  test.describe(`What a restart did to a run at ${size.name} ${theme}`, () => {
    test.use(contextFor(size));
    const name = (scene: string) => `restart-recovery-${scene}-${theme}-${size.name}.png`;

    test(`a run whose message never reached its agent, kept back by a limit: today's note, Try again and why, ${theme}`, async ({
      page,
    }) => {
      for (const [scene, reason] of [
        ["not-resumed-one", "Not resumed: its model changed while the engine was off."],
        ["not-resumed-two", "Not resumed: its model and folder changed while the engine was off."],
        ["time-limit", "Not resumed: its time limit passed while the engine was off."],
        ["restarts", "Not resumed: the engine restarted three times in five minutes."],
      ] as const) {
        await onScene(page, scene, theme);
        const note = page.getByTestId("transcript").getByTestId("stop-note");
        await expect(note).toHaveCount(1);
        await expect(note.locator("p b")).toHaveText("Otto stopped when Clawtrate restarted.");
        await expect(note.getByRole("button", { name: "Try again" })).toBeEnabled();
        await expect(note.getByTestId("restart-line")).toHaveText([reason]);
        await expect(note).not.toContainText("The reason is under Details.");
        await shoot(page, name(scene));
      }
    });

    test(`#8692: a run stopped before its bot had the message says so with Send again, and one stopped after reads as before, ${theme}`, async ({
      page,
    }) => {
      await onScene(page, "stopped-given", theme);
      const note = page.getByTestId("transcript").getByTestId("stop-note");
      await expect(note).toContainText("Completed actions are not undone.");
      await expect(note.getByRole("button")).toHaveCount(0);

      await onScene(page, "stopped-early", theme);
      await expect(note).toHaveCount(1);
      await expect(note.locator("p")).toHaveText(
        "Stopped before it reached the bot. Send it again if you still want it. Send again",
      );
      await expect(note.getByRole("button", { name: "Send again" })).toBeEnabled();
      await shoot(page, name("stopped-early"));
    });

    test(`work whose outcome is unknown: couldn't continue, the line to check an open action, and Review work where its reply is drawn, ${theme}`, async ({
      page,
    }) => {
      await onScene(page, "unknown-action", theme);
      const note = page.getByTestId("transcript").getByTestId("stop-note");
      await expect(note.locator("p b")).toHaveText(
        "Otto couldn't continue after the engine restarted.",
      );
      await expect(note.getByTestId("restart-line")).toHaveText([
        "Check whether the last action finished.",
        "Send a message to pick up where it left off.",
      ]);
      // Its step is drawn only with Show commands on, so there is nowhere to review (#3888).
      await expect(note.getByRole("button", { name: "Review work" })).toHaveCount(0);
      await expect(note.getByRole("button", { name: "Try again" })).toHaveCount(0);
      await shoot(page, name("unknown-action"));

      await onScene(page, "unknown-reply", theme);
      const plain = page.getByTestId("transcript").getByTestId("stop-note");
      await expect(plain.locator("p b")).toHaveText(
        "Otto couldn't continue after the engine restarted.",
      );
      await expect(plain.getByTestId("restart-line")).toHaveText([
        "Send a message to pick up where it left off.",
      ]);
      await expect(plain.getByRole("button", { name: "Review work" })).toBeVisible();
      await shoot(page, name("unknown-reply"));
    });

    test(`a question it waits on: no line of its own, and the card takes the answer, ${theme}`, async ({
      page,
    }) => {
      await onScene(page, "waiting", theme);
      const transcript = page.getByTestId("transcript");
      await expect(transcript.getByTestId("stop-note")).toHaveCount(0);
      const card = transcript.getByTestId("question-card");
      await expect(card).toHaveCount(1);
      await expect(card).not.toHaveAttribute("data-state", "closed");
      await expect(transcript.getByText(/can't be answered|Not answered/i)).toHaveCount(0);
      // No record: drawn as any question waiting on its answer, which other specs record.
    });

    test(`an approval the restart closed, in work that couldn't continue: the restart closed it, no more, ${theme}`, async ({
      page,
    }) => {
      await onScene(page, "approval", theme);
      const card = page.getByTestId("transcript").getByTestId("approval-card");
      await expect(card.locator(".tag")).toHaveText("Closed");
      await card.locator("summary").first().click();
      await expect(card).toContainText("Closed when the engine restarted.");
      await expect(card).not.toContainText("will ask again");
      await expect(card).not.toContainText("Nothing was done");
      await shoot(page, name("approval"));
    });

    test(`a run its agent took again: it picked up where it left off, ${theme}`, async ({
      page,
    }) => {
      await onScene(page, "resumed", theme);
      const transcript = page.getByTestId("transcript");
      await expect(transcript.getByTestId("restart-note")).toHaveText(
        "Otto picked up where it left off after the engine restarted.",
      );
      await expect(transcript.getByTestId("stop-note")).toHaveCount(0);
      await shoot(page, name("resumed"));
    });
  });
}

// Where Review work takes the person, and what each closed approval and resumed run says, checked
// in the page with no record: the scenes above record how they look.
test.describe("What a restart did to a run, in the page", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  /**
   * Records each element brought into view, by its call or row, and which of the transcript's
   * elements with that call it is, in order.
   */
  const watchScrolls = (page: Page) =>
    page.evaluate(() => {
      const kept: [string | null, string | null, number, boolean][] = [];
      (window as unknown as { scrolled: typeof kept }).scrolled = kept;
      const original = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: Element, ...args) {
        const call = this.getAttribute("data-call");
        const same = call
          ? [...document.querySelectorAll(`.transcript [data-call="${CSS.escape(call)}"]`)]
          : [];
        kept.push([
          call,
          this.getAttribute("data-item"),
          same.indexOf(this),
          this.checkVisibility(),
        ]);
        return original.apply(this, args);
      };
    });
  const scrolled = (page: Page) =>
    page.evaluate(() => (window as unknown as { scrolled: unknown[] }).scrolled);

  // The last is which element with that call: in same-id, the later run's, never the first.
  for (const [scene, call, item, nth] of [
    ["unknown-action", "c1", null, 0],
    ["unknown-reply", null, "u1/r1", -1],
    ["approval", null, "u1/r1", -1],
    ["double", null, "u1/r2", -1],
    ["thinking", "c1", null, 0],
    ["same-id", "c1", null, 1],
    ["grouped", "a4", null, 0],
  ] as const) {
    // A run's actions are drawn only with Show commands on (#3888).
    test(`Review work reaches where the work stood, shown: ${scene}`, async ({ page }) => {
      await onScene(page, scene, "dark", "&commands=show");
      await settle(page);
      const transcript = page.getByTestId("transcript");
      const review = transcript.getByRole("button", { name: "Review work" });
      await expect(review).toHaveCount(1);
      await watchScrolls(page);
      await review.click();
      await settle(page);
      const reached = (await scrolled(page)) as [string | null, string | null, number, boolean][];
      expect(reached).toHaveLength(1);
      expect(reached[0]).toEqual([call, item, nth, true]);
    });
  }

  test("a run its agent took again with two replies says so once, before the first", async ({
    page,
  }) => {
    await onScene(page, "resumed-two", "dark");
    const transcript = page.getByTestId("transcript");
    await expect(transcript.getByTestId("restart-note")).toHaveCount(1);
    const text = await transcript.innerText();
    expect(text.indexOf("picked up where it left off")).toBeGreaterThan(-1);
    expect(text.indexOf("picked up where it left off")).toBeLessThan(text.indexOf("First part."));
  });

  test("#3888: with Show commands off, work that stood at a step offers no Review work, and the note still says what happened", async ({
    page,
  }) => {
    await onScene(page, "unknown-action", "dark");
    const note = page.getByTestId("transcript").getByTestId("stop-note");
    await expect(note.locator("p b")).toHaveText(
      "Otto couldn't continue after the engine restarted.",
    );
    await expect(note.getByTestId("restart-line")).toHaveText([
      "Check whether the last action finished.",
      "Send a message to pick up where it left off.",
    ]);
    await expect(page.getByRole("button", { name: "Review work" })).toHaveCount(0);
  });

  test("#3888: with Show commands off, work that stood at a reply offers Review work, which reaches the reply", async ({
    page,
  }) => {
    await onScene(page, "unknown-reply", "dark");
    await settle(page);
    const review = page.getByTestId("transcript").getByRole("button", { name: "Review work" });
    await expect(review).toHaveCount(1);
    await watchScrolls(page);
    await review.click();
    await settle(page);
    const reached = (await scrolled(page)) as [string | null, string | null, number, boolean][];
    expect(reached).toEqual([[null, "u1/r1", -1, true]]);
  });

  for (const scene of ["approval-after-stop", "approval-before"]) {
    test(`an approval the restart didn't close keeps its own words: ${scene}`, async ({ page }) => {
      await onScene(page, scene, "dark");
      const card = page.getByTestId("transcript").getByTestId("approval-card");
      await expect(card).toHaveCount(1);
      await card.locator("summary").first().click();
      await expect(card).not.toContainText("Closed when the engine restarted.");
    });
  }
});
