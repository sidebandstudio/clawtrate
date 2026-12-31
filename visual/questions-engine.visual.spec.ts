// A bot's questions in one long turn on the engine, with the person's messages between them,
// against approved records at 1440 and at phone width, dark, and answered in light at 1440 too.
// Asking: everything in time order, the first question already answered and the second one the
// card at the end. Answered: no card; each answer is the person's own message, at the time it was
// given, under its question as one muted line that opens to the whole question. Every bot message
// is drawn one way, and no message of the person's says "Steer". Each transcript is the engine
// client's fold of the task's events (packages/engine-client/src/fold/transcript.ts).
import { test, type Page } from "@playwright/test";
import type { ClawtrateState, Transcript } from "../packages/core/src/index.ts";
import type { StoredEvent, Task } from "../packages/engine/src/wire/frames.ts";
import { applyEvents, fromSnapshot } from "../packages/engine-client/src/fold/record.ts";
import { transcriptOf } from "../packages/engine-client/src/fold/transcript.ts";
import { contextFor, enableExtended, expect, NOW, openFixture, settle, SIZES } from "./fixture.ts";
import { OPEN, TASK, onEngine, type Fixture } from "./link-chips-helpers.ts";

const START = NOW.getTime() - 30 * 60_000;
const ASKED = "Clear space on the build server's data disk.";
const FIRST =
  "The build cache takes 41 GB and the old container images 12 GB. Which should I clear first?";
const SECOND =
  "Last year's backup copies take 9 GB. Should I delete them, or move them to the archive disk first? It has 120 GB free.";
const SAID = {
  start: "I'll check which folders are largest.",
  clearing: "Clearing the build cache now.",
  backups: "The backups folder holds copies from last year.",
  moved: "Moved 9 GB of backups to the archive disk. The data disk now has 62 GB free.",
};
// One unbroken run of characters, wider than any column: opened, it wraps anywhere.
const LONG =
  "Should I move backups_2025_nightly_artifacts_linux_x86_64_release_candidates_from_the_old_build_server.tar.gz first?";
const SECRET = "What is the key to the archive disk?";
const STEERS = { logs: "Leave this week's logs.", backups: "Also look at the backups folder." };
const SEVERAL = [
  { id: "1", label: "Backups" },
  { id: "2", label: "Old logs" },
  { id: "3", label: "Images" },
  { id: "decline", label: "Decline" },
];
const ANSWERS = { first: "Build cache", second: "Move them to the archive disk" };

const task: Task = {
  id: TASK,
  botId: "otto",
  title: "Build server disks",
  status: "running",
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
/** The minute from START an event came in: one each, but a steer's handover comes with it. */
let minute = 0;
const event = (kind: string, payload: Record<string, unknown>, at = ++minute): StoredEvent => ({
  sequence: ++sequence,
  eventId: `e${sequence}`,
  commandId: `c${sequence}`,
  taskId: TASK,
  kind,
  occurredAt: START + at * 60_000,
  payload,
});

let ordinal = 0;
const person = (messageId: string, text: string, more: Record<string, unknown> = {}) =>
  event("message.sent", { messageId, role: "person", text, ordinal: ++ordinal, ...more });
/** A steer of the turn, given to the agent's program as it came (`message.handed`). */
const steer = (messageId: string, text: string) => [
  person(messageId, text, { status: "steered", turnId: "u1" }),
  event("message.handed", { messageId }, minute),
];
const said = (messageId: string, text: string) =>
  event("bot.message", { messageId, turnId: "u1", text, status: "whole", ordinal: ++ordinal });
const asked = (
  requestId: string,
  prompt: string,
  options: { id: string; label: string }[],
  secret = false,
  several = false,
) =>
  event("request.changed", {
    turnId: "u1",
    requestId,
    kind: "question",
    prompt,
    options,
    status: "open",
    ...(secret && { secret }),
    ...(several && { several }),
  });
/** The person's answer as the engine keeps it while the turn runs: answered, and their message. */
const answered = (requestId: string, answer: object, messageId: string, words: string) => [
  event("request.answered", { turnId: "u1", requestId, answer }),
  person(messageId, words, {
    turnId: "u1",
    byClient: true,
    answers: { turnId: "u1", requestId },
  }),
];

type Scene =
  | "asking"
  | "answered"
  | "path"
  | "several"
  | "messaged"
  | "queued"
  | "stopped"
  | "working"
  | "secret"
  | "secret-closed"
  | "secret-given"
  | "secret-lost"
  | "secret-over";

/** Otto's long turn as the engine client folds it: up to the second question, or past it. */
function folded(scene: Scene): Transcript {
  // The same times in every scene, whichever ran before it in this worker.
  sequence = 0;
  minute = 0;
  ordinal = 0;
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
  const events = [
    person("m1", ASKED, { startsTurn: "u1" }),
    event("turn.began", { turnId: "u1", canSteer: true }),
    said("b1", SAID.start),
    // Otto asks Pip before the person steers and answers: its card stays above both.
    ...(scene === "messaged"
      ? ["running", "completed"].map((status) =>
          event("item.changed", {
            turnId: "u1",
            itemId: "i1",
            kind: "tool_call",
            status,
            title: "clawtrate: message_bot",
            engineTool: "message_bot",
            startedTaskId: "p2",
            messagedBotId: "pip",
          }),
        )
      : []),
    ...steer("s1", STEERS.logs),
    asked("q1", FIRST, [
      { id: "cache", label: ANSWERS.first },
      { id: "images", label: "Old container images" },
    ]),
    ...answered("q1", { optionId: "cache" }, "a1", ANSWERS.first),
    said("b2", SAID.clearing),
    ...steer("s2", STEERS.backups),
    said("b3", SAID.backups),
    ...(scene === "working"
      ? []
      : scene.startsWith("secret")
        ? [asked("q2", SECRET, [], true)]
        : scene === "several"
          ? [asked("q2", SECOND, SEVERAL, false, true)]
          : [asked("q2", scene === "path" ? LONG : SECOND, [])]),
  ];
  if (scene === "answered" || scene === "path") {
    events.push(
      ...answered("q2", { text: ANSWERS.second }, "a2", ANSWERS.second),
      said("b4", SAID.moved),
      event("turn.ended", { turnId: "u1", status: "finished" }),
    );
  } else if (scene === "secret-closed") {
    // Answered on another device, while the turn goes on.
    events.push(...answered("q2", { text: "made-up-key-1" }, "a2", "made-up-key-1"));
  } else if (scene === "secret-given" || scene === "secret-lost" || scene === "secret-over") {
    const which = { turnId: "u1", requestId: "q2" };
    events.push(event("request.answered", { ...which, answer: null, delivery: "sending" }));
    events.push(
      event(
        "request.delivery",
        scene === "secret-given"
          ? { ...which, delivery: "given" }
          : { ...which, delivery: "not-given", reopened: true },
      ),
    );
    if (scene === "secret-over")
      events.push(event("turn.ended", { turnId: "u1", status: "stopped" }));
  } else if (scene === "queued") {
    events.push(person("m2", "Send the plan", { startsTurn: "u2" }));
  } else if (scene === "stopped") {
    events.push(
      event("turn.stopping", { turnId: "u1" }),
      event("turn.ended", { turnId: "u1", status: "stopped" }),
    );
  }
  const bots = [
    { id: "otto", name: "Otto" },
    { id: "pip", name: "Pip" },
  ];
  return transcriptOf(TASK, applyEvents(empty, events), NOW.getTime(), undefined, bots, {});
}

async function onScene(page: Page, scene: Scene, theme: "dark" | "light") {
  await openFixture(page, OPEN, theme);
  await onEngine(page);
  await show(page, scene);
}

async function show(page: Page, scene: Scene) {
  await page.evaluate(
    ({ key, transcript }) => {
      const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
      clawtrateFixture.setState((state: ClawtrateState) => ({
        ...state,
        transcripts: { ...state.transcripts, [key]: transcript },
      }));
    },
    { key: TASK, transcript: folded(scene) },
  );
}

const transcript = (page: Page) => page.getByTestId("transcript");

/** The bubbles, the questions' lines and the open question's card, in the order drawn. */
const rows = (page: Page) =>
  transcript(page)
    .locator(
      '.bubble, [data-testid="question-quote"], [data-testid="question-card"], [data-testid="messaged-card"]',
    )
    .evaluateAll((nodes) =>
      nodes.map((node) =>
        node.matches('[data-testid="question-card"]')
          ? `[card] ${node.querySelector(".request-title")!.textContent!.trim()}`
          : node.matches('[data-testid="question-quote"]')
            ? `[quote] ${node.textContent!.trim()}`
            : node.matches('[data-testid="messaged-card"]')
              ? "[messaged]"
              : node.textContent!.trim(),
      ),
    );

const IN_ORDER = [
  ASKED,
  SAID.start,
  STEERS.logs,
  `[quote] ${FIRST}`,
  ANSWERS.first,
  SAID.clearing,
  STEERS.backups,
  SAID.backups,
];

/** Every bot message has the same surface, including the words on either side of a question. */
async function botMessages(page: Page, extended = true) {
  if (extended) await expect(page.locator(".chat-landscape canvas")).toBeVisible();
  const looks = await transcript(page)
    .locator('.msg[data-role="assistant"] .bubble')
    .evaluateAll((nodes) =>
      nodes.map((node) => {
        const style = getComputedStyle(node);
        return `${style.backgroundColor} ${style.paddingLeft}`;
      }),
    );
  expect(looks.length).toBeGreaterThanOrEqual(3);
  const glass = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = "color-mix(in srgb, var(--bg-bubble) 94%, transparent)";
    document.body.append(probe);
    const fill = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return fill;
  });
  expect(new Set(looks)).toEqual(new Set([extended ? `${glass} 15px` : "rgba(0, 0, 0, 0) 0px"]));
}

const shoot = async (page: Page, name: string) => {
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot(name);
};

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A bot's questions on the engine at ${size.name}`, () => {
    test.use(contextFor(size));
    test.beforeEach(async ({ page }) => enableExtended(page));

    test("F-112: asking: in time order, the answered question a line over the person's answer, the open one the card at the end", async ({
      page,
    }) => {
      await onScene(page, "asking", "dark");
      await expect.poll(() => rows(page)).toEqual([...IN_ORDER, `[card] ${SECOND}`]);
      await expect(transcript(page).getByTestId("question-card")).toHaveAttribute(
        "data-state",
        "pending",
      );
      await expect(transcript(page).locator(".msg-caption")).toHaveCount(0);
      await botMessages(page);
      await shoot(page, `engine-questions-asking-dark-${size.name}.png`);
    });

    for (const scene of ["asking", "queued", "stopped"] as const) {
      test(`F-468: the composer with an open question, ${scene}`, async ({ page }) => {
        await onScene(page, scene, "dark");
        await expect(page.getByTestId("question-card")).toBeVisible();
        if (scene === "queued")
          await expect(page.getByTestId("shelf-row")).toContainText("Sends when it's done");
        else await page.getByTestId("composer-input").fill("Send the plan");
        const notice = page.getByTestId("needs-you").locator(".shelf-text");
        expect(await notice.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await shoot(page, `engine-question-${scene}-composer-dark-${size.name}.png`);
        if (scene === "asking") {
          await page.getByRole("button", { name: "How to send: Answer" }).click();
          await expect(page.getByRole("menu", { name: "How to send" })).toBeVisible();
          await shoot(page, `engine-question-menu-dark-${size.name}.png`);
        }
        // Its run has ended: the words still answer, or go as a message (#5356).
        if (scene === "stopped") {
          await page.getByRole("button", { name: "How to send: Answer" }).click();
          const instead = page.getByRole("menuitemradio", { name: "Send as message" });
          await expect(instead).toBeVisible();
          await shoot(page, `engine-question-stopped-menu-dark-${size.name}.png`);
          await instead.click();
          await expect(page.getByRole("button", { name: "How to send: Message" })).toBeVisible();
          await shoot(page, `engine-question-stopped-message-dark-${size.name}.png`);
        }
      });
    }

    test("#4124: a secret answer whose question closed stays in the box, says why, and Clear ends it", async ({
      page,
    }) => {
      await onScene(page, "secret", "dark");
      const input = page.getByTestId("composer-input");
      await input.fill("made-up-key-2");
      const notice = page.getByTestId("secret-stays");
      await expect(notice).toHaveCount(0);
      await show(page, "secret-closed");
      await expect(notice).toContainText("That question has closed.");
      await expect(page.getByTestId("send")).toBeDisabled();
      const text = notice.locator(".shelf-text");
      expect(await text.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await shoot(page, `engine-question-secret-closed-dark-${size.name}.png`);
      await notice.getByRole("button", { name: "Clear" }).click();
      await expect(notice).toHaveCount(0);
      await expect(input).toHaveValue("");
      await expect(input).toBeFocused();
    });

    for (const [scene, state, words] of [
      ["given", "answered", "You answered"],
      ["lost", "pending", "The answer didn't reach Otto. Answer again."],
      [
        "over",
        "pending",
        "The answer didn't reach Otto. Otto has to ask again before you can answer.",
      ],
    ] as const) {
      test(`#6447: the card of a secret question says what became of its answer, ${scene}`, async ({
        page,
      }) => {
        await onScene(page, `secret-${scene}`, "dark");
        const card = transcript(page).getByTestId("question-card");
        await expect(card).toHaveAttribute("data-state", state);
        await expect(card).toContainText(words);
        await expect(card.getByRole("textbox")).toHaveCount(scene === "lost" ? 1 : 0);
        // Nothing over the box sends the person to one that takes no answer.
        if (scene !== "lost") await expect(page.getByTestId("needs-you")).toHaveCount(0);
        await shoot(page, `engine-question-secret-${scene}-dark-${size.name}.png`);
      });
    }

    test("#4124: with a message begun before a secret was asked for, the box says what to remove, and Clear brings the message back", async ({
      page,
    }) => {
      await onScene(page, "working", "dark");
      const input = page.getByTestId("composer-input");
      await input.fill("Send the plan");
      await show(page, "secret");
      const notice = page.getByTestId("secret-stays");
      await expect(notice).toHaveCount(0);
      await input.press("End");
      await input.pressSequentially(" made-up-key-2");
      await expect(notice).toContainText("That question is still open.");
      // It is all that is said over the box, and the question can still be opened from there.
      await expect(page.getByTestId("needs-you")).toHaveCount(0);
      await expect(notice.getByRole("button", { name: "Review" })).toBeVisible();
      await expect(page.getByTestId("send")).toBeDisabled();
      await shoot(page, `engine-question-secret-open-dark-${size.name}.png`);
      await notice.getByRole("button", { name: "Clear" }).click();
      await expect(notice).toHaveCount(0);
      await expect(input).toHaveValue("Send the plan");
      // Selected and typed over, the answer stands alone.
      await input.press("ControlOrMeta+a");
      await input.pressSequentially("made-up-key-2");
      await expect(input).toHaveValue("made-up-key-2");
      await expect(notice).toHaveCount(0);
      await expect(page.getByTestId("send")).toBeEnabled();
    });

    test("#5975: over a picture, the question above an answer stands on the same ground as the date", async ({
      page,
    }) => {
      await onScene(page, "answered", "dark");
      await expect(page.locator(".conversation > .chat-landscape > canvas")).toBeVisible();
      const ground = (node: Element) => getComputedStyle(node).backgroundColor;
      const date = await transcript(page).locator(".stamp").first().evaluate(ground);
      expect(date).not.toBe("rgba(0, 0, 0, 0)");
      const quote = transcript(page).getByTestId("question-quote").last();
      expect(await quote.evaluate(ground)).toBe(date);
      const [line, bubble] = await Promise.all([
        quote.boundingBox(),
        transcript(page).locator('.msg[data-role="user"] .bubble').last().boundingBox(),
      ]);
      // Three pixels of its ground stand around it.
      expect(line!.y + line!.height + 3).toBeLessThanOrEqual(bubble!.y);
      expect(line!.x + line!.width + 3).toBeCloseTo(bubble!.x + bubble!.width, 0);
    });

    test("#6374: over a picture, the Context line stands in the middle, as the date under it does", async ({
      page,
    }) => {
      await onScene(page, "answered", "dark");
      await expect(page.locator(".conversation > .chat-landscape > canvas")).toBeVisible();
      const middle = (node: Element) => {
        const { left, width } = node.getBoundingClientRect();
        return Math.round(left + width / 2);
      };
      const context = transcript(page).getByTestId("task-context");
      await expect(context).toContainText("Context:");
      const date = await transcript(page).locator(".stamp").first().evaluate(middle);
      expect(await context.evaluate(middle)).toBeCloseTo(date, -1);
    });

    test("F-113 F-303: answered: no card, each answer the person's message under its question, which opens whole", async ({
      page,
    }) => {
      await onScene(page, "answered", "dark");
      await expect
        .poll(() => rows(page))
        .toEqual([...IN_ORDER, `[quote] ${SECOND}`, ANSWERS.second, SAID.moved]);
      await expect(transcript(page).getByTestId("question-card")).toHaveCount(0);
      await expect(transcript(page).locator(".msg-caption")).toHaveCount(0);
      await botMessages(page);
      // One line, cut with an ellipsis where it doesn't fit; pressed, the whole question.
      const quote = transcript(page).getByTestId("question-quote").last();
      await expect(quote).toHaveAccessibleName(`Answer to: ${SECOND}`);
      const line = quote.locator("span");
      const height = async () => (await line.boundingBox())!.height;
      const one = await height();
      if (size.phone) {
        expect(await line.evaluate((node) => node.scrollWidth > node.clientWidth)).toBe(true);
        expect(await line.evaluate((node) => getComputedStyle(node).textOverflow)).toBe("ellipsis");
      }
      await shoot(page, `engine-questions-answered-dark-${size.name}.png`);
      await quote.click();
      await expect(quote).toHaveAttribute("aria-expanded", "true");
      if (size.phone) expect(await height()).toBeGreaterThan(one);
      await quote.click();
      await expect(quote).toHaveAttribute("aria-expanded", "false");
      expect(await height()).toBe(one);
    });

    test("#6256: a question that takes several answers takes them by mouse and by keyboard, and sends them together", async ({
      page,
    }) => {
      await onScene(page, "several", "dark");
      const answers = () =>
        page.evaluate(() =>
          (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.flatMap(
            (command) => (command.type === "answerQuestion" ? [command.answers] : []),
          ),
        );
      const card = transcript(page).getByTestId("question-card");
      await expect(card).toContainText("Choose all that apply.");
      // The hint in the message box is read whole, at phone width too.
      const hint = page.getByTestId("composer-input");
      await expect(hint).toHaveAttribute("placeholder", "Type here, or choose above");
      const [words, room] = await hint.evaluate((node: HTMLTextAreaElement) => {
        const { font, paddingLeft, paddingRight } = getComputedStyle(node);
        const drawn = document.createElement("canvas").getContext("2d")!;
        drawn.font = font;
        const { width } = drawn.measureText(node.placeholder);
        return [width, node.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)];
      });
      expect(words).toBeLessThanOrEqual(room!);
      const boxes = card.getByRole("checkbox");
      await expect(boxes).toHaveText([/Backups/, /Old logs/, /Images/]);
      const send = card.getByRole("button", { name: "Send answer" });
      await expect(send).toBeDisabled();
      await boxes.nth(0).click();
      await expect(card).toContainText("1 chosen");
      await page.keyboard.press("End");
      await page.keyboard.press("Space");
      await expect(boxes.nth(0)).toBeChecked();
      await expect(boxes.nth(2)).toBeChecked();
      await expect(card).toContainText("2 chosen");
      expect(await answers()).toEqual([]);
      expect(await card.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      await send.click();
      await expect.poll(answers).toEqual([{ answer: [{ option: 0 }, { option: 2 }] }]);
    });

    test("F-119: while the turn works, a Messaged card stays where its call was made, above the answer given after it", async ({
      page,
    }) => {
      await onScene(page, "messaged", "dark");
      await expect
        .poll(() => rows(page))
        .toEqual([ASKED, SAID.start, "[messaged]", ...IN_ORDER.slice(2), `[card] ${SECOND}`]);
      await shoot(page, `engine-questions-messaged-dark-${size.name}.png`);
    });

    test("F-113: an opened question with a long path wraps inside its column", async ({ page }) => {
      await onScene(page, "path", "dark");
      const quote = transcript(page).getByTestId("question-quote").last();
      await expect(quote).toHaveAccessibleName(`Answer to: ${LONG}`);
      await quote.click();
      await expect(quote).toHaveAttribute("aria-expanded", "true");
      const line = quote.locator("span");
      expect(await line.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      const right = async (node: {
        boundingBox(): Promise<{ x: number; width: number } | null>;
      }) => {
        const box = (await node.boundingBox())!;
        return box.x + box.width;
      };
      expect(await right(line)).toBeLessThanOrEqual(await right(quote));
      await shoot(page, `engine-questions-long-path-open-dark-${size.name}.png`);
    });
  });
}

test.describe("A bot's questions on the engine at 1440, light", () => {
  test.use(contextFor(SIZES[0]!, "light"));
  test.beforeEach(async ({ page }) => enableExtended(page));

  test("F-113: answered, in light: the same rows, each bot message one way", async ({ page }) => {
    await onScene(page, "answered", "light");
    await expect
      .poll(() => rows(page))
      .toEqual([...IN_ORDER, `[quote] ${SECOND}`, ANSWERS.second, SAID.moved]);
    await botMessages(page);
    await shoot(page, "engine-questions-answered-light-1440.png");
  });
});

for (const theme of ["dark", "light"] as const)
  for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
    test.describe(`Words in the box as a question comes at ${size.name}, ${theme}`, () => {
      test.use(contextFor(size, theme));
      test.beforeEach(async ({ page }) => enableExtended(page));

      test("#6328: a line says that they go as a message, and its button sends them as the answer", async ({
        page,
      }) => {
        await onScene(page, "working", theme);
        await page.evaluate(() => {
          const { clawtrateFixture } = window as unknown as { clawtrateFixture: Fixture };
          clawtrateFixture.setState((state: ClawtrateState) => ({
            ...state,
            connection: { ...state.connection, queueSends: true },
          }));
        });
        const input = page.getByTestId("composer-input");
        const line = page.getByTestId("as-message");
        const send = page.getByTestId("send");
        await input.fill("Send the plan");
        await expect(line).toHaveCount(0);
        await show(page, "asking");
        await expect(line).toContainText("This goes as a message, not as the answer.");
        await expect(send).toHaveAccessibleName("Send when it's done");
        const text = line.locator(".shelf-text");
        expect(await text.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        await shoot(page, `engine-question-as-message-${theme}-${size.name}.png`);
        await line.getByRole("button", { name: "Send as the answer" }).click();
        await expect(line).toHaveCount(0);
        await expect(input).toHaveValue("");
        await expect(input).toBeFocused();
      });
    });

test("Colors only keeps replies on the plain column on both sides of a question", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("clawtrate.extended", "off"));
  await onScene(page, "answered", "dark");
  await expect
    .poll(() => rows(page))
    .toEqual([...IN_ORDER, `[quote] ${SECOND}`, ANSWERS.second, SAID.moved]);
  await botMessages(page, false);
});
