// A message sent on the engine shows at once, dark, at 1440 and at phone width: your bubble on its
// way and Sending in the status line while the engine has not answered, then the engine's own
// message with its run's line in the same place. A send whose answer never came stays in the chat
// and is not given back to the composer to be sent twice.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const KEY = "agent:otto:disk-space";

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  invoke(command: unknown): Promise<unknown>;
};

/**
 * The run-thinking scene's chat as the engine's fold draws it: `held`, its message on its way
 * (the row the engine-client shows until the engine answers) and nothing running; otherwise the
 * engine's own message in the chat and its turn running.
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
        const ask = transcript.outbox[0]!;
        const transcripts = { ...state.transcripts };
        transcripts[key] = held
          ? {
              ...transcript,
              runs: [],
              outbox: [
                {
                  ...ask,
                  id: "sending:1",
                  mode: "new",
                  status: "sending",
                  runId: null,
                  leftAt: null,
                },
              ],
            }
          : {
              ...transcript,
              items: [
                ...transcript.items,
                {
                  id: "m-ask",
                  role: "user",
                  timestamp: ask.createdAt,
                  blocks: [{ kind: "text", text: ask.text }],
                  model: null,
                  messageId: "m-ask",
                },
              ],
              runs: transcript.runs.map((run) => ({
                ...run,
                origin: "gateway" as const,
                messageId: null,
                anchorItemId: "m-ask",
                anchorKeyed: true,
              })),
              outbox: [],
            };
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

/** The composer's answer to `type` is refused once with these words, marked or not. */
async function refuse(page: Page, type: string, unanswered: boolean) {
  await page.evaluate(
    ({ type, unanswered }) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      const asked = window as unknown as { asked?: string[] };
      fixture.invoke = (command: unknown) => {
        const kind = (command as { type: string }).type;
        (asked.asked ??= []).push(kind);
        if (kind !== type) return original(command);
        const error = new Error("The engine didn't confirm it.");
        return Promise.reject(unanswered ? Object.assign(error, { unanswered: true }) : error);
      };
    },
    { type, unanswered },
  );
}

test.describe("A send whose answer never came", () => {
  test.use(contextFor(SIZES[0]!));

  for (const { type, how, keys } of [
    { type: "sendMessage", how: "a message", keys: "Enter" },
    { type: "createTask", how: "a new task's first message", keys: "ControlOrMeta+Shift+Enter" },
  ]) {
    test(`F-081 F-073: ${how} is not given back to the composer, and says nothing went wrong`, async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      await refuse(page, type, true);
      const field = page.getByTestId("composer-input");
      await field.fill("Lost on the way");
      await page.keyboard.press(keys);
      await expect(field).toHaveValue("");
      const asked = await page.evaluate(() => (window as unknown as { asked: string[] }).asked);
      expect(asked).toContain(type);
      await page.keyboard.type("typed meanwhile");
      await expect(field).toHaveValue("typed meanwhile");
      await expect(page.locator(".composer-shelf [role=alert]")).toHaveCount(0);
    });
  }

  test("F-081 F-073: is told by its mark, never its words: the same words unmarked are given back", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await refuse(page, "sendMessage", false);
    const field = page.getByTestId("composer-input");
    await field.fill("Refused on the way");
    await page.keyboard.press("Enter");
    await expect(page.locator(".composer-shelf [role=alert]")).toContainText(
      "Couldn't send this message.",
    );
    await expect(field).toHaveValue("Refused on the way");
  });
});
