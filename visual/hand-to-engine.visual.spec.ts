// A person's message sent from Otto's task straight to Marlow (#4324) on the engine, dark, at 1440
// and at phone width: Marlow chosen with "@" at the start, with the line above the field; Send
// off with a file attached; and the one Messaged card, with Marlow working, answered, asking a
// question or for an approval answered in the card, failed, and finished with no reply. Otto's
// transcript, and Marlow's with what it asks, are the engine client's fold of their events
// (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, MenuRow, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, expect, NOW, openFixture, repeatsAlone, settle, SIZES } from "./fixture.ts";
import { onEngine, OPEN, TASK, type Fixture } from "./link-chips-helpers.ts";

const MINUTE = 60_000;
const START = NOW.getTime() - 30 * MINUTE;
/** The task of Marlow's the message opened. */
const MARLOW_TASK = "agent:marlow:data-disk";
const ASK = "How much room is left on the build server's data disk? Check before tonight's backup.";
const ANSWER =
  "The data disk has 18 GB left of 300 GB. Tonight's backup needs about 25 GB, so it won't fit unless something is cleared first.";
const LATER_ASK = "Now look at the archive disk.";
/** Back through the places opened, by the system's own keys (F-625). */
const BACK = process.platform === "darwin" ? "Meta+[" : "Alt+ArrowLeft";
const QUESTION = "Should I count the archive disk too, or only the data disk?";
const COMMAND = "du -sh /data/* | sort -h";
const BOTS = [
  { id: "otto", name: "Otto" },
  { id: "marlow", name: "Marlow" },
];

type Scene = "working" | "answered" | "question" | "approval" | "failed" | "no-reply";

const taskOf = (id: string, botId: string, title: string): Task => ({
  id,
  botId,
  title,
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
});

/** A task's events folded as the engine client folds them. */
function fold(task: Task, events: [number, string, Record<string, unknown>][]): Transcript {
  const stored = events.map(([at, kind, payload], i): StoredEvent => ({
    sequence: i + 1,
    eventId: `${task.id}:e${i + 1}`,
    commandId: `${task.id}:c${i + 1}`,
    taskId: task.id,
    kind,
    occurredAt: START + at * MINUTE,
    payload,
  }));
  const empty = fromSnapshot({
    t: "task.snapshot",
    taskId: task.id,
    sequence: 0,
    task,
    messages: [],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
  });
  const listed = { otto: [{ key: TASK }], marlow: [{ key: MARLOW_TASK }] };
  return transcriptOf(task.id, applyEvents(empty, stored), NOW.getTime(), undefined, BOTS, listed);
}

/**
 * Otto's task: an earlier exchange with Otto, then the person's message sent to Marlow, and after it
 * with `later` what the person asked Otto and his long answer.
 */
function otto(scene: Scene, later: string | null = null): Transcript {
  const ended: Record<Scene, [number, string, Record<string, unknown>][]> = {
    working: [],
    question: [],
    approval: [],
    answered: [[9, "message.sent", { messageId: "a1", role: "person", text: ANSWER, ordinal: 4 }]],
    failed: [
      [8, "handoff.target", { taskId: MARLOW_TASK, targetState: "open", targetEnd: "failed" }],
    ],
    "no-reply": [
      [8, "handoff.target", { taskId: MARLOW_TASK, targetState: "open", targetEnd: "no-reply" }],
    ],
  };
  const answer = ended[scene].map(
    ([at, kind, payload]): [number, string, Record<string, unknown>] =>
      kind === "message.sent"
        ? [at, kind, { ...payload, fromBot: "marlow", fromTask: MARLOW_TASK, fromMessage: "j2" }]
        : [at, kind, payload],
  );
  return fold(taskOf(TASK, "otto", "Build server backup"), [
    [
      0,
      "message.sent",
      {
        messageId: "m1",
        role: "person",
        text: "Is tonight's backup set?",
        ordinal: 1,
        startsTurn: "u1",
      },
    ],
    [0, "turn.began", { turnId: "u1", canSteer: false }],
    [
      1,
      "bot.message",
      {
        messageId: "b1",
        turnId: "u1",
        text: "Yes, it starts at 2:00.",
        status: "whole",
        ordinal: 2,
      },
    ],
    [1, "turn.ended", { turnId: "u1", status: "finished" }],
    [
      3,
      "message.sent",
      {
        messageId: "h1",
        role: "person",
        text: ASK,
        ordinal: 3,
        byClient: true,
        handedTo: { botId: "marlow", taskId: MARLOW_TASK, state: "open" },
      },
    ],
    ...answer,
    ...(later === null
      ? []
      : ([
          [
            12,
            "message.sent",
            { messageId: "m2", role: "person", text: "Your notes?", ordinal: 5, startsTurn: "u2" },
          ],
          [12, "turn.began", { turnId: "u2", canSteer: false }],
          [
            13,
            "bot.message",
            { messageId: "b2", turnId: "u2", text: later, status: "whole", ordinal: 6 },
          ],
          [13, "turn.ended", { turnId: "u2", status: "finished" }],
        ] satisfies [number, string, Record<string, unknown>][])),
  ]);
}

/** What Marlow waits on the person for. */
const REQUESTS = {
  question: {
    requestId: "q1",
    kind: "question",
    prompt: QUESTION,
    options: [
      { id: "data", label: "Only the data disk" },
      { id: "both", label: "Both disks" },
    ],
  },
  approval: {
    requestId: "w1",
    kind: "approval",
    prompt: COMMAND,
    options: [
      { id: "accept", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
    action: { kind: "command", command: COMMAND, exact: true },
  },
};
const waitsFor = (scene: Scene | null) =>
  scene === "question" || scene === "approval" ? scene : null;

/** Marlow's task, its run waiting on the person's answer. */
const marlow = (waiting: keyof typeof REQUESTS): Transcript =>
  fold(taskOf(MARLOW_TASK, "marlow", "Data disk room"), [
    [
      3,
      "message.sent",
      { messageId: "j1", role: "person", text: ASK, ordinal: 1, startsTurn: "v1" },
    ],
    [3, "turn.began", { turnId: "v1", canSteer: false }],
    [4, "request.changed", { turnId: "v1", ...REQUESTS[waiting], status: "open" }],
  ]);

/** Marlow's task once it answered the message, and works on something else asked there since. */
const movedOn = (): Transcript =>
  fold(taskOf(MARLOW_TASK, "marlow", "Data disk room"), [
    [
      3,
      "message.sent",
      { messageId: "j1", role: "person", text: ASK, ordinal: 1, startsTurn: "v1" },
    ],
    [3, "turn.began", { turnId: "v1", canSteer: false }],
    [
      8,
      "bot.message",
      { messageId: "j2", turnId: "v1", text: ANSWER, status: "whole", ordinal: 2 },
    ],
    [8, "turn.ended", { turnId: "v1", status: "finished" }],
    [
      10,
      "message.sent",
      { messageId: "j3", role: "person", text: LATER_ASK, ordinal: 3, startsTurn: "v2" },
    ],
    [10, "turn.began", { turnId: "v2", canSteer: false }],
  ]);

/**
 * Marlow's task once it did a good deal more there, the last of it answered in the very words of the
 * first answer (`k2`). `gone`: the first answer is no longer there.
 */
const longSince = (gone = false): Transcript =>
  fold(taskOf(MARLOW_TASK, "marlow", "Data disk room"), [
    [
      3,
      "message.sent",
      { messageId: "j1", role: "person", text: ASK, ordinal: 1, startsTurn: "v1" },
    ],
    [3, "turn.began", { turnId: "v1", canSteer: false }],
    ...(gone
      ? []
      : ([
          [
            4,
            "bot.message",
            { messageId: "j2", turnId: "v1", text: ANSWER, status: "whole", ordinal: 2 },
          ],
        ] satisfies [number, string, Record<string, unknown>][])),
    [4, "turn.ended", { turnId: "v1", status: "finished" }],
    ...Array.from({ length: 20 }, (_, n): [number, string, Record<string, unknown>][] => {
      const last = n === 19;
      const turnId = `w${n}`;
      return [
        [
          5 + n,
          "message.sent",
          {
            messageId: last ? "k1" : `p${n}`,
            role: "person",
            text: `Look at disk ${n + 1}.`,
            ordinal: 3 + 2 * n,
            startsTurn: turnId,
          },
        ],
        [5 + n, "turn.began", { turnId, canSteer: false }],
        [
          5 + n,
          "bot.message",
          {
            messageId: last ? "k2" : `r${n}`,
            turnId,
            text: last ? ANSWER : `Disk ${n + 1} has room to spare.`,
            status: "whole",
            ordinal: 4 + 2 * n,
          },
        ],
        [5 + n, "turn.ended", { turnId, status: "finished" }],
      ];
    }).flat(),
  ]);

type Host = {
  clawtrateFixture: Fixture & { invoke: (command: { type: string }) => Promise<unknown> };
  invoked: { type: string }[];
};

/** Otto's conversation on an engine that offers the hand-off; "@" lists Marlow by its id. */
async function onOtto(page: Page, scene: Scene | null, handTo = true) {
  const waiting = waitsFor(scene);
  await openFixture(page, OPEN);
  await onEngine(page);
  const rows: MenuRow[] = [
    { kind: "bot", name: "Marlow", description: null, insert: "@Marlow", botId: "marlow" },
  ];
  await page.evaluate(
    ({ task, transcript, theirs, rows, handTo, marlowTask, waiting }) => {
      const host = window as unknown as Host;
      const { clawtrateFixture } = host;
      host.invoked = [];
      const original = clawtrateFixture.invoke.bind(clawtrateFixture);
      clawtrateFixture.invoke = async (command: { type: string; trigger?: string }) => {
        host.invoked.push(command);
        if (command.type === "readComposerMenu" && command.trigger === "@") return rows;
        if (command.type === "sendMessage") return { messageId: "h2" };
        if (command.type === "answerQuestion" || command.type === "resolveApproval")
          return undefined;
        return original(command);
      };
      clawtrateFixture.setState((state: ClawtrateState) => {
        const { waitingFor: _, ...like } = state.tasksByBot.otto![0]!;
        const listed = {
          ...like,
          key: marlowTask,
          botId: "marlow",
          title: "Data disk room",
          status: "running" as const,
          ...(waiting && { waitingFor: waiting }),
        };
        return {
          ...state,
          connection: { ...state.connection, handTo },
          tasksByBot: { ...state.tasksByBot, marlow: [listed, ...(state.tasksByBot.marlow ?? [])] },
          transcripts: {
            ...state.transcripts,
            ...(transcript && { [task]: transcript }),
            ...(theirs && { [marlowTask]: theirs }),
          },
        };
      });
    },
    {
      task: TASK,
      transcript: scene === null ? null : otto(scene),
      theirs: waiting ? marlow(waiting) : scene === "answered" ? movedOn() : null,
      rows,
      handTo,
      marlowTask: MARLOW_TASK,
      waiting,
    },
  );
}

/** The engine tells that Marlow waits on the person's answer to its question, or that it goes on. */
const marlowAsks = (page: Page, asks: boolean) =>
  page.evaluate(
    ({ key, theirs }) =>
      (window as unknown as Host).clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          marlow: state.tasksByBot.marlow!.map(({ waitingFor: _, ...task }) =>
            theirs && task.key === key ? { ...task, waitingFor: "question" as const } : task,
          ),
        },
        transcripts: { ...state.transcripts, ...(theirs && { [key]: theirs }) },
      })),
    { key: MARLOW_TASK, theirs: asks ? marlow("question") : null },
  );

/** Marlow's task as `theirs` has it. */
const marlowHas = (page: Page, theirs: Transcript) =>
  page.evaluate(
    ({ key, theirs }) =>
      (window as unknown as Host).clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: theirs },
      })),
    { key: MARLOW_TASK, theirs },
  );

const field = (page: Page) => page.getByTestId("composer-input");
const card = (page: Page) => page.getByTestId("handed-card");
const line = (page: Page) => page.getByTestId("hand-to");
const toChip = (page: Page) => page.getByTestId("hand-to-chip");

/** Marlow chosen from "@" where `before` is typed, then `after`. */
async function choose(page: Page, before: string, after = "") {
  await field(page).fill(`${before}@Mar`);
  await page.getByTestId("composer-menu-row").filter({ hasText: "Marlow" }).click();
  if (after) await field(page).pressSequentially(after);
}

async function openCard(page: Page) {
  await card(page).locator(":scope > summary").click();
  await expect(card(page)).toHaveAttribute("open", "");
}

const shot = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
};

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A message sent straight to another bot at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#4324: a bot chosen with @ at the start goes in front, with the line above the field and Send to Otto instead", async ({
      page,
    }) => {
      await onOtto(page, null);
      await choose(page, "", ASK);
      await expect(toChip(page)).toContainText("Marlow");
      await expect(field(page)).toHaveValue(ASK);
      await expect(line(page)).toContainText(
        "Only this message goes to Marlow. Otto reads it on its next run.",
      );
      await expect(line(page).getByRole("button", { name: "Send to Otto instead" })).toBeVisible();
      await shot(page, `hand-to-line-dark-${size.name}.png`);
    });

    test("#4324: with a file in the box, Send stays off and says why, and nothing written or attached is lost", async ({
      page,
    }) => {
      await onOtto(page, null);
      await choose(page, "", ASK);
      await page.locator('.composer input[type="file"]').setInputFiles({
        name: "disk-usage.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("disk,free\ndata,18\n"),
      });
      await expect(line(page)).toHaveText(
        /A message to another bot can carry only words and links\.\s*Send to Otto instead/,
      );
      await expect(page.getByTestId("send")).toBeDisabled();
      await shot(page, `hand-to-carries-dark-${size.name}.png`);
      await line(page).getByRole("button", { name: "Send to Otto instead" }).click();
      await expect(toChip(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue(`@Marlow ${ASK}`);
      await expect(
        page.locator(".attachments .chip").filter({ hasText: "disk-usage.csv" }),
      ).toBeVisible();
      await expect(page.getByTestId("send")).toBeEnabled();
    });

    test("#4324: the card shows Marlow working on the message", async ({ page }) => {
      await onOtto(page, "working");
      await openCard(page);
      await expect(card(page).locator("summary")).toContainText(/You messaged\s*Marlow/);
      await expect(card(page).locator("summary")).toContainText("Working");
      const you = card(page).locator(".exchange-meta").first();
      await expect(you.locator("b")).toHaveText("You");
      await expect(you.locator("span").first()).toHaveText("sent");
      await expect(card(page).locator(".exchange-text")).toHaveText([ASK]);
      await shot(page, `hand-to-working-dark-${size.name}.png`);
    });

    test("#4324: Marlow's answer is in the card, and nowhere else in Otto's task", async ({
      page,
    }) => {
      await onOtto(page, "answered");
      await openCard(page);
      await expect(card(page).locator(".exchange-text")).toHaveText([ASK, ANSWER]);
      await expect(page.getByText(ANSWER)).toHaveCount(1);
      await expect(page.getByText("Message from Marlow")).toHaveCount(0);
      await shot(page, `hand-to-answered-dark-${size.name}.png`);
    });

    test("#6763: Marlow's task, which has moved on, opens from the folded Replied line by click and by Enter, and what was being written is there on the way back", async ({
      page,
    }) => {
      await onOtto(page, "answered");
      const summary = card(page).locator(":scope > summary");
      const open = page.getByRole("button", { name: "Open in Marlow", exact: true });
      await expect(card(page)).not.toHaveAttribute("open", "");
      await expect(summary).toContainText("Replied");
      await expect(open).toHaveCount(1);
      await expect(open).toBeInViewport({ ratio: 1 });
      for (const part of [summary.locator(".peer-line-who"), summary.locator(".state"), open])
        expect(await part.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(false);
      // Marlow answered this message and works on something else there now.
      expect(
        await page.evaluate(
          (key) =>
            (window as unknown as Host).clawtrateFixture
              .getState()
              .tasksByBot.marlow!.find((task) => task.key === key)?.status,
          MARLOW_TASK,
        ),
      ).toBe("running");
      const draft = "Ask about the archive disk too.";
      await field(page).fill(draft);
      for (const by of ["click", "Enter"]) {
        await expect(card(page)).not.toHaveAttribute("open", "");
        if (by === "click") await open.click();
        else {
          await summary.focus();
          await page.keyboard.press("Tab");
          await expect(open).toBeFocused();
          await page.keyboard.press("Enter");
        }
        // Marlow's own task, with the answer and what it was asked since.
        await expect(page.getByRole("heading", { name: "Data disk room" })).toBeVisible();
        await expect(card(page)).toHaveCount(0);
        await expect(field(page)).toHaveAccessibleName("Message Marlow");
        const said = page.getByTestId("transcript").locator(".msg .bubble");
        for (const [at, words] of [ASK, ANSWER, LATER_ASK].entries())
          await expect(said.nth(at)).toHaveText(words);
        await expect(field(page)).toHaveValue("");
        // Back, the card is open, with the one way there on its first row.
        await page.keyboard.press(BACK);
        await expect(field(page)).toHaveValue(draft);
        await expect(card(page)).toHaveAttribute("open", "");
        await expect(open).toHaveCount(1);
        await expect(card(page).getByRole("button", { name: "Open in Marlow" })).toBeFocused();
        await summary.press("Space");
      }
    });

    test("#6802: after a good deal more in Marlow's task, Open goes to the very answer, folded and open, and what was being written is there on the way back", async ({
      page,
    }) => {
      await onOtto(page, "answered");
      await marlowHas(page, longSince());
      const draft = "Ask about the archive disk too.";
      await field(page).fill(draft);
      const open = page.getByRole("button", { name: "Open in Marlow", exact: true });
      const transcript = page.getByTestId("transcript");
      const found = transcript.locator("[data-found]");
      await expect(card(page)).not.toHaveAttribute("open", "");
      // The way back leaves the card open.
      for (const from of ["folded", "open"]) {
        if (from === "open") await expect(card(page)).toHaveAttribute("open", "");
        await expect(open).toHaveCount(1);
        await open.click();
        await expect(page.getByRole("heading", { name: "Data disk room" })).toBeVisible();
        await expect(found).toHaveCount(1);
        await expect(found).toHaveAttribute("data-message", "j2");
        await expect(found).toBeInViewport();
        // The later one says the same, and isn't what was opened.
        await expect(transcript.locator('[data-message="k2"]')).not.toBeInViewport();
        await expect(page.getByTestId("newer-note")).toHaveCount(0);
        await expect(field(page)).toHaveValue("");
        await page.keyboard.press(BACK);
        await expect(field(page)).toHaveValue(draft);
        await expect(found).toHaveCount(0);
      }
    });

    test("#6802: with the answer no longer in Marlow's task, Open shows the task and says so, and points at no other message", async ({
      page,
    }) => {
      await onOtto(page, "answered");
      await marlowHas(page, longSince(true));
      await page.getByRole("button", { name: "Open in Marlow", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Data disk room" })).toBeVisible();
      await expect(
        page.getByText("That answer can't be shown here. This task is open at its latest message."),
      ).toBeVisible();
      const transcript = page.getByTestId("transcript");
      await expect(transcript.locator('[data-message="k2"]')).toBeInViewport();
      await expect(transcript.locator("[data-found]")).toHaveCount(0);
    });

    test("#4324: Marlow's question is answered in the card, in Marlow's task", async ({ page }) => {
      await onOtto(page, "question");
      // Open from the start: it opens by itself while Marlow waits.
      await expect(card(page)).toHaveAttribute("open", "");
      await expect(card(page).locator("summary")).toContainText("Waiting for you");
      await expect(card(page)).toContainText(QUESTION);
      await shot(page, `hand-to-question-dark-${size.name}.png`);
      // One question with one choice is sent as it is chosen.
      await card(page).getByRole("button", { name: "Only the data disk" }).click();
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as Host).invoked.find((each) => each.type === "answerQuestion"),
          ),
        )
        .toMatchObject({ key: MARLOW_TASK });
      // Marlow goes on: the card folds to its line, which has the focus the answer had.
      await marlowAsks(page, false);
      await expect(card(page)).not.toHaveAttribute("open");
      const line = card(page).locator(":scope > summary");
      await expect(line).toContainText("Working");
      await expect(line).toBeFocused();
    });

    test("#4324: a command Marlow asks to run is approved in the card, in Marlow's task", async ({
      page,
    }) => {
      await onOtto(page, "approval");
      await expect(card(page)).toHaveAttribute("open", "");
      const line = card(page).locator(":scope > summary");
      await expect(line).toContainText("Waiting for you");
      const asked = card(page).getByTestId("approval-card");
      await expect(asked.getByRole("heading")).toHaveText("Marlow wants to run a command");
      await asked.locator("summary").click();
      await expect(asked).toContainText(COMMAND);
      await expect(asked.getByRole("button", { name: "Always allow" })).toBeVisible();
      await expect(asked.getByRole("button", { name: "Don't allow" })).toBeVisible();
      await shot(page, `hand-to-approval-dark-${size.name}.png`);
      const allow = asked.locator('[data-decision="allow-once"]');
      await allow.focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() =>
          page.evaluate(() =>
            (window as unknown as Host).invoked.find((each) => each.type === "resolveApproval"),
          ),
        )
        .toMatchObject({ key: MARLOW_TASK, decision: "allow-once" });
      // Marlow goes on: the card folds to its line, which has the focus the approval had.
      await marlowAsks(page, false);
      await expect(card(page)).not.toHaveAttribute("open");
      await expect(asked).toHaveCount(0);
      await expect(line).toContainText("Working");
      await expect(line).toBeFocused();
    });

    test("#4324: a run of Marlow's that failed says so in the card", async ({ page }) => {
      await onOtto(page, "failed");
      await openCard(page);
      await expect(card(page)).toContainText("Marlow's run for this message failed.");
      await shot(page, `hand-to-failed-dark-${size.name}.png`);
    });

    test("#4324: a run of Marlow's that finished with no words says so in the card", async ({
      page,
    }) => {
      await onOtto(page, "no-reply");
      await openCard(page);
      await expect(card(page)).toContainText("Marlow's run finished without a reply.");
      await shot(page, `hand-to-no-reply-dark-${size.name}.png`);
    });
  });
}

test.describe("A message sent straight to another bot", () => {
  test.use(contextFor(SIZES[0]!));

  test("#4324: Send hands the words to the engine for Marlow, and the box empties", async ({
    page,
  }) => {
    await onOtto(page, null);
    await choose(page, "", ASK);
    await field(page).press("Enter");
    await expect(toChip(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue("");
    const sent = await page.evaluate(() =>
      (window as unknown as Host).invoked.find((each) => each.type === "sendMessage"),
    );
    expect(sent).toMatchObject({ key: TASK, text: ASK, handTo: "marlow", attachmentIds: [] });
  });

  test("#5578: a held Enter or Space allows nothing Marlow asks for in Otto's card, and a new press does", async ({
    page,
  }) => {
    await onOtto(page, "approval");
    const decided = () =>
      page.evaluate(() =>
        (window as unknown as Host).invoked.filter((each) => each.type === "resolveApproval"),
      );
    // A new card takes no press at all for its first half second (STILL_MS).
    await expect(card(page).locator('[data-decision="allow-once"]')).toBeEnabled();
    for (const decision of ["allow-always", "allow-once"]) {
      await card(page).locator(`[data-decision="${decision}"]`).focus();
      for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
    }
    await settle(page);
    expect(await decided()).toEqual([]);
    await page.keyboard.press("Enter");
    await expect.poll(decided).toMatchObject([{ key: MARLOW_TASK, decision: "allow-once" }]);
  });

  test("#4324: a card the person folded stays folded when Marlow asks again", async ({ page }) => {
    await onOtto(page, "question");
    await expect(card(page)).toHaveAttribute("open", "");
    await card(page).locator(":scope > summary").click();
    await expect(card(page)).not.toHaveAttribute("open");
    await marlowAsks(page, false);
    await expect(card(page)).toContainText("Working");
    await marlowAsks(page, true);
    await expect(card(page).locator(":scope > summary")).toContainText("Waiting for you");
    await expect(card(page)).not.toHaveAttribute("open");
  });

  test("#4324: a card folded just as Marlow goes on stays folded when Marlow asks again", async ({
    page,
  }) => {
    await onOtto(page, "question");
    await expect(card(page)).toHaveAttribute("open", "");
    // The engine's change lands before the browser's toggle event for the fold, every time.
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('[data-testid="handed-card"] > summary')!.click();
      (window as unknown as Host).clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          marlow: state.tasksByBot.marlow!.map(({ waitingFor: _, ...task }) => task),
        },
      }));
    });
    await expect(card(page)).toContainText("Working");
    await marlowAsks(page, true);
    await expect(card(page).locator(":scope > summary")).toContainText("Waiting for you");
    await expect(card(page)).not.toHaveAttribute("open");
  });

  test("#4324: a card that opens and folds above what the person reads leaves it in place", async ({
    page,
  }) => {
    await onOtto(page, "working");
    const notes = Array.from({ length: 60 }, (_, i) => `Note ${i + 1} on the disk.`).join("\n\n");
    await page.evaluate(
      ({ key, transcript }) =>
        (window as unknown as Host).clawtrateFixture.setState((state: ClawtrateState) => ({
          ...state,
          transcripts: { ...state.transcripts, [key]: transcript },
        })),
      { key: TASK, transcript: otto("working", notes) },
    );
    const read = page.getByText("Note 40 on the disk.");
    await read.evaluate((node) => node.scrollIntoView({ block: "center" }));
    await settle(page);
    const top = () => read.evaluate((node) => node.getBoundingClientRect().top);
    const before = await top();
    const height = () => card(page).evaluate((node) => node.getBoundingClientRect().height);
    const folded = await height();
    await marlowAsks(page, true);
    await expect(card(page)).toHaveAttribute("open", "");
    await expect.poll(height).toBeGreaterThan(folded + 50);
    await settle(page);
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
    await marlowAsks(page, false);
    await expect(card(page)).not.toHaveAttribute("open");
    await settle(page);
    expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
  });

  test("#4324: Backspace at the start of the words sends it to Otto instead, Marlow named in front", async ({
    page,
  }) => {
    await onOtto(page, null);
    await choose(page, "", "the disk");
    await field(page).press("Home");
    await field(page).press("Backspace");
    await expect(toChip(page)).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue("@Marlow the disk");
  });

  test("#4324: Marlow chosen anywhere but the start is named in the words for Otto", async ({
    page,
  }) => {
    await onOtto(page, null);
    await choose(page, "Ask ");
    await expect(toChip(page)).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue("Ask @Marlow ");
  });

  test("#4324: an engine that doesn't offer it keeps Marlow chosen at the start as words for Otto", async ({
    page,
  }) => {
    await onOtto(page, null, false);
    await choose(page, "");
    await expect(toChip(page)).toHaveCount(0);
    await expect(field(page)).toHaveValue("@Marlow ");
  });
});
