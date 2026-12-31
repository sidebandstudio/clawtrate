// A message sent on the engine shows at once, dark, at 1440 and at phone width: your bubble on its
// way and Sending in the status line while the engine has not answered, then the engine's own
// message with its run's line in the same place. A send whose answer never came stays in the chat
// and is not given back to the composer to be sent twice; a new task's says so once where it was
// sent from, dark, at 1440 and at phone width.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { onEngine } from "./link-chips-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const KEY = "agent:otto:disk-space";

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  invoke(command: unknown): Promise<unknown>;
};

/**
 * The run-thinking scene's chat as the engine's fold draws it: `held`, its message on its way
 * (the row the engine-client shows until the engine answers) and nothing running; otherwise the
 * engine's own message in the chat and its turn running, as the scene opened.
 */
async function sent(page: Page, held: boolean) {
  await page.evaluate(
    ({ key, held }) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      // Both are drawn from the scene as it opened, kept on the window.
      const kept = window as unknown as { scene?: ClawtrateState };
      fixture.setState((state) => {
        const scene = (kept.scene ??= state);
        const transcript = scene.transcripts[key]!;
        const ask = transcript.items.find((item) => item.id === "msg-1")!;
        const transcripts = { ...state.transcripts };
        transcripts[key] = held
          ? {
              ...transcript,
              items: transcript.items.filter((item) => item !== ask),
              runs: [],
              outbox: [
                {
                  id: "sending:1",
                  text: ask.blocks
                    .flatMap((block) => (block.kind === "text" ? [block.text] : []))
                    .join(""),
                  mode: "new",
                  status: "sending",
                  runId: null,
                  messageSeq: null,
                  leftAt: null,
                  createdAt: ask.timestamp ?? 0,
                  error: null,
                  attachments: [],
                },
              ],
            }
          : transcript;
        return { ...state, transcripts };
      });
    },
    { key: KEY, held },
  );
}

/** The conversation, which a phone shows alone. */
const conversation = (page: Page) => page.getByRole("region", { name: "Conversation" });

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A sent message shows at once at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-081: your message on its way with Sending, then the engine's own with its run's line", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-thinking&${OTTO_DISK}&panel=closed`);
      await sent(page, true);
      const chat = conversation(page);
      const going = chat.getByTestId("outgoing");
      await expect(going).toHaveAttribute("data-status", "sending");
      await expect(going.locator(".msg")).toHaveAttribute("data-pending", "held");
      await expect(going).not.toContainText("Sends when reconnected");
      const line = chat.getByTestId("status-line");
      await expect(line).toHaveCount(1);
      await expect(line.getByTestId("status-phrase")).toHaveText("Sending");
      // It says what the app knows, nothing of what the bot is doing.
      await expect(line).toHaveAccessibleName("Sending");
      await picture(page, `send-held-dark-${size.name}.png`);

      await sent(page, false);
      await expect(chat.getByTestId("outgoing")).toHaveCount(0);
      await expect(line).toHaveCount(1);
      await expect(line.getByTestId("status-phrase")).toHaveText("Thinking");
      await expect(line).toHaveAccessibleName("Otto, thinking.");
      await picture(page, `send-confirmed-dark-${size.name}.png`);
    });
  });
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A message sent while a question waits, on its way, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-468: is held with nothing to press until the engine's own message replaces it", async ({
      page,
    }) => {
      await openFixture(page, `scene=run-question&${OTTO_DISK}&panel=closed`);
      await onEngine(page);
      const row = page.getByTestId("shelf-row");
      for (const unanswered of [false, true]) {
        await page.evaluate(
          ({ key, unanswered }) => {
            const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
            const kept = window as unknown as { scene?: ClawtrateState };
            fixture.setState((state) => {
              const transcript = (kept.scene ??= state).transcripts[key]!;
              // The scene's steer before the engine answered: this device's, on its way.
              const steer = transcript.items.find((item) => item.id === "msg-2")!;
              return {
                ...state,
                transcripts: {
                  ...state.transcripts,
                  [key]: {
                    ...transcript,
                    items: transcript.items.filter((item) => item !== steer),
                    outbox: [
                      {
                        id: "sending:1",
                        text: "Also keep anything from this month.",
                        mode: "steer",
                        status: "held",
                        runId: "run-live",
                        messageSeq: null,
                        leftAt: null,
                        createdAt: steer.timestamp ?? 0,
                        error: null,
                        attachments: [
                          { fileName: "keep-list.txt", mimeType: "text/plain", sizeBytes: 2048 },
                        ],
                        onItsWay: true,
                        ...(unanswered && { unanswered: true as const }),
                      },
                    ],
                  },
                },
              };
            });
          },
          { key: KEY, unanswered },
        );
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(unanswered ? "Send unconfirmed" : "Sending");
        await expect(row.getByRole("button")).toHaveCount(0);
        const name = unanswered ? "send-unconfirmed-question" : "send-held-question";
        await picture(page, `${name}-dark-${size.name}.png`);
      }
    });
  });
}

/** The fields an unanswered send's error carries: whether it went, and whether its task was made. */
type Marks = { unanswered?: true; taskMade?: true };

/** The composer's answer to `type` is refused with these words, with these marks. */
async function refuse(page: Page, type: string, marks: Marks) {
  await page.evaluate(
    ({ type, marks }) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      const asked = window as unknown as { asked?: string[] };
      fixture.invoke = (command: unknown) => {
        const kind = (command as { type: string }).type;
        (asked.asked ??= []).push(kind);
        if (kind !== type) return original(command);
        return Promise.reject(
          Object.assign(
            new Error(
              "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
            ),
            marks,
          ),
        );
      };
    },
    { type, marks },
  );
}

const field = (page: Page) => page.getByTestId("composer-input");
const notices = (page: Page) => page.locator(".composer-shelf [role=alert]");
const START_NEW = "ControlOrMeta+Shift+Enter";
const UNCONFIRMED = "Couldn't confirm your message was sent.";

/**
 * The notice's words as drawn: how many lines they take, and whether any of them is cut, by the
 * text's own bounds (its words are all in the DOM even when cut): wider or taller than its box,
 * outside the notice or the window, or under its Dismiss. Dismiss and the composer stay in view.
 */
async function noticeLayout(page: Page) {
  const notice = notices(page);
  await expect(notice.getByRole("button", { name: "Dismiss" })).toBeInViewport({ ratio: 1 });
  await expect(field(page)).toBeInViewport();
  return notice.evaluate((row) => {
    const text = row.querySelector<HTMLElement>(".shelf-text")!;
    const dismiss = row.querySelector<HTMLElement>("button[aria-label=Dismiss]")!;
    const box = text.getBoundingClientRect();
    const outer = row.getBoundingClientRect();
    const close = dismiss.getBoundingClientRect();
    const words = document.createRange();
    words.selectNodeContents(text);
    const drawn = words.getBoundingClientRect();
    const inside = (
      inner: DOMRect,
      around: { left: number; right: number; top: number; bottom: number },
    ) =>
      inner.left >= around.left - 0.5 &&
      inner.right <= around.right + 0.5 &&
      inner.top >= around.top - 0.5 &&
      inner.bottom <= around.bottom + 0.5;
    const viewport = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    return {
      lines: Math.round(box.height / parseFloat(getComputedStyle(text).lineHeight)),
      overflows: text.scrollWidth > text.clientWidth || text.scrollHeight > text.clientHeight,
      inNotice: inside(box, outer) && inside(drawn, box),
      inViewport: inside(drawn, viewport),
      clearOfDismiss: drawn.right <= close.left + 0.5,
    };
  });
}

/** Whole: every word drawn, none cut, Dismiss beside it. */
const WHOLE = { overflows: false, inNotice: true, inViewport: true, clearOfDismiss: true };

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A new task whose answer never came at ${size.name}`, () => {
    test.use(contextFor(size));

    for (const { made, reason, name } of [
      {
        made: false,
        reason: "Check Otto's tasks before sending again.",
        name: "send-new-task-unconfirmed",
      },
      {
        made: true,
        reason: "Check the new task before sending again.",
        name: "send-new-task-made-unconfirmed",
      },
    ]) {
      test(`F-282: ${made ? "made, its message's answer lost" : "made with its message, unconfirmed"}: one notice here, nothing given back, no Try again`, async ({
        page,
      }) => {
        await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
        await refuse(
          page,
          "createTask",
          made ? { unanswered: true, taskMade: true } : { unanswered: true },
        );
        const heading = page.getByRole("heading", { level: 1 });
        const title = await heading.textContent();
        await field(page).fill("Look at the printer instead");
        await page.keyboard.press(START_NEW);
        const notice = notices(page);
        await expect(notice).toHaveCount(1);
        await expect(notice).toContainText(`${UNCONFIRMED} ${reason}`);
        await expect(notice.getByRole("button", { name: "Try again" })).toHaveCount(0);
        await expect(field(page)).toHaveValue("");
        await expect(page.getByTestId("announcer")).not.toHaveText("Started as a new task");
        // Still the conversation it was sent from.
        await expect(heading).toHaveText(title!);
        // Said in full: on one line where it fits, wrapped at phone width, never cut.
        const layout = await noticeLayout(page);
        expect(layout).toMatchObject(WHOLE);
        if (size.name === "phone") expect(layout.lines).toBeGreaterThan(1);
        else expect(layout.lines).toBe(1);
        await picture(page, `${name}-dark-${size.name}.png`);

        await notice.getByRole("button", { name: "Dismiss" }).click();
        await expect(notices(page)).toHaveCount(0);
      });
    }
  });
}

test.describe("A new task whose answer never came, for a bot with a long name, at phone", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "phone")!));

  test("F-282: the bot's name breaks inside the notice's column, and every word shows", async ({
    page,
  }) => {
    const name = "Quartermaster-of-the-overnight-media-box-backups";
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await page.evaluate((name) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        bots: state.bots.map((bot) => (bot.id === "otto" ? { ...bot, name } : bot)),
      }));
    }, name);
    await refuse(page, "createTask", { unanswered: true });
    await field(page).fill("Look at the printer instead");
    await page.keyboard.press(START_NEW);
    await expect(notices(page)).toHaveText([
      `${UNCONFIRMED} Check ${name}'s tasks before sending again.`,
    ]);
    const layout = await noticeLayout(page);
    expect(layout).toMatchObject(WHOLE);
    expect(layout.lines).toBeGreaterThan(2);
  });
});

test.describe("A send whose answer never came", () => {
  test.use(contextFor(SIZES[0]!));

  for (const { type, how, keys, said } of [
    { type: "sendMessage", how: "a message", keys: "Enter", said: "says nothing went wrong" },
    {
      type: "createTask",
      how: "a new task's first message",
      keys: START_NEW,
      said: "says once it couldn't confirm it",
    },
  ]) {
    test(`F-081 F-073 F-282: ${how} is not given back to the composer, and ${said}`, async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      await refuse(page, type, { unanswered: true });
      await field(page).fill("Lost on the way");
      await page.keyboard.press(keys);
      await expect(field(page)).toHaveValue("");
      const asked = await page.evaluate(() => (window as unknown as { asked: string[] }).asked);
      expect(asked).toContain(type);
      await page.keyboard.type("typed meanwhile");
      await expect(field(page)).toHaveValue("typed meanwhile");
      if (type === "sendMessage") await expect(notices(page)).toHaveCount(0);
      else
        await expect(notices(page)).toHaveText([
          `${UNCONFIRMED} Check Otto's tasks before sending again.`,
        ]);
    });
  }

  test("F-282: a new task whose message is confirmed says it started, with no notice", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await field(page).fill("Look at the printer instead");
    await page.keyboard.press(START_NEW);
    await expect(page.getByTestId("announcer")).toHaveText("Started as a new task");
    await expect(field(page)).toHaveValue("");
    await expect(notices(page)).toHaveCount(0);
  });

  test("F-282: a new task's send that never went is given back, by its mark, never its words", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await refuse(page, "createTask", {});
    await field(page).fill("Never went");
    await page.keyboard.press(START_NEW);
    await expect(notices(page)).toContainText("Couldn't start a new task.");
    await expect(notices(page)).not.toContainText(UNCONFIRMED);
    await expect(field(page)).toHaveValue("Never went");
  });

  test("F-745: a send error comes before the restored draft's missing file when folded", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 450 });
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await onEngine(page);
    await page.locator('.composer input[type="file"]').setInputFiles({
      name: "schedule.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Friday"),
    });
    await field(page).fill("Check the schedule");
    await expect(page.getByTestId("send")).toBeEnabled();
    await page.reload();
    await onEngine(page);
    const missing = page.getByText(/schedule.txt wasn't kept/);
    await expect(missing).toBeVisible();
    await refuse(page, "sendMessage", {});
    await field(page).press("Enter");
    const more = page.getByRole("button", { name: "1 more notice" });
    await expect(more).toBeVisible();
    await expect(notices(page)).toContainText("Couldn't send this message.");
    await expect(notices(page)).toBeVisible();
    await expect(missing).toBeHidden();
    await more.click();
    await expect(missing).toBeVisible();
    await expect(notices(page)).toBeVisible();
  });

  test("F-081 F-073: is told by its mark, never its words: the same words unmarked are given back", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await refuse(page, "sendMessage", {});
    await field(page).fill("Refused on the way");
    await page.keyboard.press("Enter");
    await expect(notices(page)).toContainText("Couldn't send this message.");
    await expect(field(page)).toHaveValue("Refused on the way");
  });
});
