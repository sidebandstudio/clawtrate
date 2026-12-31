// How the live conversation behaves, in the fixture mode: sending, the keys,
// Stop, queueing, steering and holding, the access request, notices, motion
// and attachments (docs/design/conversation.md). The fixture answers the
// engine's commands closely enough for the interface; what depends on the
// gateway is proven in e2e/. Each title starts with the rows it covers.
import type { OutgoingMessage, Run } from "../packages/core/src/runs.ts";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  contextFor,
  keysIn,
  openFixture,
  openRunActions,
  OTTO_DISK,
  settingsPage,
  settle,
  SIZES,
  unevenShortcuts,
} from "./fixture.ts";

const open = (page: Page, scene: string, extra = "") =>
  openFixture(page, `scene=${scene}&${OTTO_DISK}&panel=closed${extra}`, "light");

const field = (page: Page) => page.getByTestId("composer-input");
const announcer = (page: Page) => page.getByTestId("announcer");

/**
 * Hold the fixture's delayed answers, or let them through: a state that lasts only until the
 * answer (Stopping…) is held while the check looks at it, never timed.
 */
const answers = (page: Page, action: "hold" | "release") =>
  page.evaluate(
    (name) =>
      (window as unknown as { clawtrateFixture: Record<string, () => void> }).clawtrateFixture[
        name
      ]!(),
    action,
  );

/** How many Stops the interface has asked the host for. */
const stopsSent = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as { clawtrateFixture: { sent: Array<{ type: string }> } }
      ).clawtrateFixture.sent.filter((each) => each.type === "stopRun").length,
  );

/** Change the fixture's state from the test, as the host's next snapshot would. */
async function setRun(page: Page, change: Record<string, unknown>) {
  await page.evaluate((patch) => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const key = "agent:otto:disk-space";
      const transcript = state.transcripts[key]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...transcript,
            runs: transcript.runs.map((run: Run) =>
              run.id === "run-live" ? { ...run, ...patch } : run,
            ),
          },
        },
      };
    });
  }, change);
}

/** Change every outgoing message of the task, as the host's next snapshot would. */
async function setOutbox(page: Page, change: (message: OutgoingMessage) => OutgoingMessage) {
  await page.evaluate((source) => {
    const map = new Function(`return ${source}`)() as (m: OutgoingMessage) => OutgoingMessage;
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const key = "agent:otto:disk-space";
      const transcript = state.transcripts[key]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: { ...transcript, outbox: transcript.outbox.map(map) },
        },
      };
    });
  }, change.toString());
}

test.describe("sending", () => {
  test("#7428: Up in a shared chat brings back only your own message", async ({ page }) => {
    await open(page, "composer");
    const history = (mine: boolean) =>
      page.evaluate((mine) => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
        };
        clawtrateFixture.setState((state) => {
          const key = "agent:otto:disk-space";
          const chat = state.transcripts[key]!;
          const row = (id: string, text: string) => ({
            id,
            messageId: id,
            role: "user" as const,
            blocks: [{ kind: "text" as const, text }],
            timestamp: Date.now(),
            model: null,
          });
          const items = [
            ...(mine ? [{ ...row("first", "Check the draft"), from: { you: true as const } }] : []),
            { ...row("second", "Publish it"), from: { name: "Sam" } },
            { ...row("third", "Old note"), writerUnknown: true as const },
          ];
          return { ...state, transcripts: { ...state.transcripts, [key]: { ...chat, items } } };
        });
      }, mine);
    await history(false);
    await expect(page.getByText("Publish it", { exact: true })).toBeVisible();
    await field(page).press("ArrowUp");
    await expect(field(page)).toHaveValue("");
    await history(true);
    await expect(page.getByText("Check the draft", { exact: true })).toBeVisible();
    await field(page).press("ArrowUp");
    await expect(field(page)).toHaveValue("Check the draft");
  });

  test("F-068 F-072: Enter sends and clears the draft, Shift+Enter adds a line, and an empty draft sends nothing", async ({
    page,
  }) => {
    await open(page, "composer");
    await expect(field(page)).toHaveAttribute("placeholder", "Message Otto");
    await expect(page.getByRole("button", { name: "Attach files" })).toBeVisible();
    const send = page.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();
    await field(page).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("outgoing")).toHaveCount(0);

    await field(page).fill("First line");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("second line");
    await expect(field(page)).toHaveValue("First line\nsecond line");
    await expect(send).toBeEnabled();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("outgoing")).toContainText("second line");
    await expect(field(page)).toHaveValue("");
    await expect(field(page)).toBeFocused();
  });

  test("F-068 F-073: one submit sends once, and a send still on its way never clears the next draft", async ({
    page,
  }) => {
    await open(page, "composer");
    // The host answers slowly.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
      ).clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      (window as unknown as { __calls: number }).__calls = 0;
      fixture.invoke = (command: unknown) => {
        if ((command as { type: string }).type === "sendMessage")
          (window as unknown as { __calls: number }).__calls += 1;
        return new Promise((resolve) => setTimeout(resolve, 600)).then(() => original(command));
      };
    });
    await field(page).fill("Only once, please");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue("");
    await page.keyboard.type("The next thought");
    await expect(page.getByTestId("outgoing")).toHaveCount(1);
    await page.waitForTimeout(800);
    expect(await page.evaluate(() => (window as unknown as { __calls: number }).__calls)).toBe(1);
    await expect(page.getByTestId("outgoing").locator(".bubble")).toHaveText(["Only once, please"]);
    await expect(field(page)).toHaveValue("The next thought");
  });

  test("F-106: Enter while the prior send is still being taken sends the next message behind it", async ({
    page,
  }) => {
    await open(page, "composer");
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> };
        sentTexts: string[];
        releaseFirst?: () => void;
      };
      const fixture = w.clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      w.sentTexts = [];
      fixture.invoke = (command: unknown) => {
        const each = command as { type: string; text?: string };
        if (each.type !== "sendMessage") return original(command);
        w.sentTexts.push(each.text ?? "");
        // The first send's answer is held until the check releases it.
        if (w.sentTexts.length === 1)
          return new Promise<void>((resolve) => (w.releaseFirst = resolve)).then(() =>
            original(command),
          );
        return original(command);
      };
    });
    const sent = () =>
      page.evaluate(() => (window as unknown as { sentTexts: string[] }).sentTexts);
    await field(page).fill("First words");
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue("");
    await page.keyboard.type("Second words");
    await page.keyboard.press("Enter");
    // Its words are out, each once and in the order they were pressed, and the box is free.
    await expect.poll(sent).toEqual(["First words", "Second words"]);
    await expect(field(page)).toHaveValue("");
    await page.evaluate(() => (window as unknown as { releaseFirst: () => void }).releaseFirst());
    await expect(page.getByTestId("outgoing")).toHaveCount(2);
    expect(await sent()).toEqual(["First words", "Second words"]);
    await expect(field(page)).toHaveValue("");
    await expect(page.locator(".composer-shelf [role=alert]")).toHaveCount(0);
  });

  test("F-074: Enter while a file is still being added leaves the draft with an explicit notice", async ({
    page,
  }) => {
    await open(page, "composer");
    await page.evaluate(() => {
      const w = window as unknown as {
        clawtrateFixture: {
          attach: (file: unknown) => Promise<unknown>;
          invoke: (c: unknown) => Promise<unknown>;
        };
        sentTexts: string[];
        releaseFile?: () => void;
      };
      const fixture = w.clawtrateFixture;
      const attach = fixture.attach.bind(fixture);
      const invoke = fixture.invoke.bind(fixture);
      w.sentTexts = [];
      // The host takes the file when the check says so.
      fixture.attach = (file: unknown) =>
        new Promise<void>((resolve) => (w.releaseFile = resolve)).then(() => attach(file));
      fixture.invoke = (command: unknown) => {
        const each = command as { type: string; text?: string };
        if (each.type === "sendMessage") w.sentTexts.push(each.text ?? "");
        return invoke(command);
      };
    });
    const sent = () =>
      page.evaluate(() => (window as unknown as { sentTexts: string[] }).sentTexts);
    await page
      .locator('.composer input[type="file"]')
      .setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
    await expect(page.locator(".attachments .chip")).toHaveCount(1);
    await field(page).fill("With the notes");
    await page.keyboard.press("Enter");
    await expect(page.locator(".composer-shelf [role=alert]")).toContainText(
      "This message is still in the composer.",
    );
    await expect(field(page)).toHaveValue("With the notes");
    expect(await sent()).toEqual([]);
    await page.evaluate(() => (window as unknown as { releaseFile: () => void }).releaseFile());
    await expect(page.locator(".attachments .chip[aria-busy=true]")).toHaveCount(0);
    await field(page).focus();
    await page.keyboard.press("Enter");
    await expect.poll(sent).toEqual(["With the notes"]);
    await expect(page.locator(".composer-shelf [role=alert]")).toHaveCount(0);
  });

  test("F-073: a refused send gives its words and files back, ahead of anything typed since", async ({
    page,
  }) => {
    await open(page, "composer");
    await page.evaluate(() => {
      const fixture = (
        window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
      ).clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      // The refusal comes when the check says so, not after a time: the words and files must be
      // seen to leave first, on a machine of any speed.
      const held = window as unknown as { refuse?: () => void };
      fixture.invoke = (command: unknown) =>
        (command as { type: string }).type === "sendMessage"
          ? new Promise((_, reject) => {
              held.refuse = () => reject(new Error("The message is too long."));
            })
          : original(command);
    });
    await page
      .locator('.composer input[type="file"]')
      .setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
    await expect(page.locator(".attachments .chip")).toHaveCount(1);
    await field(page).fill("Refused words");
    await page.keyboard.press("Enter");
    await expect(page.locator(".attachments .chip")).toHaveCount(0);
    await page.keyboard.type("typed meanwhile");
    await expect(field(page)).toHaveValue("typed meanwhile");
    await page.evaluate(() => (window as unknown as { refuse: () => void }).refuse());
    await expect(page.locator(".composer-shelf [role=alert]")).toContainText(
      "Couldn't send this message.",
    );
    await expect(field(page)).toHaveValue("Refused words\ntyped meanwhile");
    await expect(page.locator(".attachments .chip")).toHaveText([/notes\.txt/]);
  });

  test("F-073: a draft belongs to one gateway as well as one task", async ({ page }) => {
    await open(page, "composer", "&gateway=on");
    await field(page).fill("Draft on the first gateway");
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: { connection: { gatewayUrl: string | null } }) => unknown) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, gatewayUrl: "ws://127.0.0.1:18790" },
      }));
    });
    await expect(field(page)).toHaveValue("");
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: { connection: { gatewayUrl: string | null } }) => unknown) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, gatewayUrl: "ws://127.0.0.1:18789" },
      }));
    });
    await expect(field(page)).toHaveValue("Draft on the first gateway");
  });

  test("F-072: Cmd/Ctrl+Enter sends from anywhere in the window", async ({ page }) => {
    await open(page, "composer");
    await field(page).fill("Sent from the transcript");
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(page.getByTestId("outgoing")).toContainText("Sent from the transcript");
  });

  test("F-081 F-085: within a second of a send the status line shows the avatar and Thinking", async ({
    page,
  }) => {
    await open(page, "composer");
    await field(page).fill("Check the disk again");
    const sent = Date.now();
    await page.keyboard.press("Enter");
    const line = page.getByTestId("status-line");
    await expect(line).toBeVisible({ timeout: 1000 });
    expect(Date.now() - sent).toBeLessThan(1000);
    await expect(line.getByTestId("status-phrase")).toHaveText("Thinking");
    await expect(line.locator(".presence")).toHaveAttribute("data-state", "thinking");
    // Nothing to bring into view: a plain line, not a control (7.11).
    await expect(line).toHaveAccessibleName("Otto, thinking.");
    await expect(line).not.toHaveAttribute("tabindex");
    expect(await line.evaluate((el) => el.tagName)).toBe("DIV");
    // The gateway has not reported when the run started: no clock.
    await expect(line.locator(".status-elapsed")).toHaveCount(0);
  });

  test("F-465 F-466: Cmd/Ctrl+I focuses the composer, and Cmd/Ctrl+L puts exactly the selected text in it", async ({
    page,
  }) => {
    await open(page, "composer");
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+i");
    await expect(field(page)).toBeFocused();
    await page.evaluate(() => {
      const heading = document.querySelector(".task-line")!;
      const range = document.createRange();
      range.selectNodeContents(heading);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      (document.querySelector(".transcript") as HTMLElement).focus();
    });
    await page.keyboard.press("ControlOrMeta+l");
    await expect(field(page)).toHaveValue("Disk almost full on the media box");
    await expect(field(page)).toBeFocused();
  });

  test("F-466: Cmd/Ctrl+L appends the selected text after an existing draft, on a new line, and focuses the field", async ({
    page,
  }) => {
    await open(page, "composer");
    await field(page).fill("About this:");
    await page.evaluate(() => {
      const heading = document.querySelector(".task-line")!;
      const range = document.createRange();
      range.selectNodeContents(heading);
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(range);
      (document.querySelector(".transcript") as HTMLElement).focus();
    });
    await expect(field(page)).not.toBeFocused();
    await page.keyboard.press("ControlOrMeta+l");
    await expect(field(page)).toHaveValue("About this:\nDisk almost full on the media box");
    await expect(field(page)).toBeFocused();
    // Nothing was sent: the words wait in the field.
    await expect(page.getByTestId("outgoing")).toHaveCount(0);
  });

  test("F-073: an unsent draft is kept per task", async ({ page }) => {
    await open(page, "composer");
    await field(page).fill("Half a thought about the disk");
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
    await expect(field(page)).toHaveValue("");
    await field(page).fill("Something about backups");
    await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
    await expect(field(page)).toHaveValue("Half a thought about the disk");
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
    await expect(field(page)).toHaveValue("Something about backups");
  });

  test("F-260: a line starting with > is sent as a block quote", async ({ page }) => {
    await open(page, "composer");
    await field(page).fill("> the disk is 94% full\n\nIs that still true?");
    await page.keyboard.press("Enter");
    const bubble = page.getByTestId("outgoing");
    await expect(bubble.locator("blockquote")).toHaveText("the disk is 94% full");
    await expect(bubble.locator("p").last()).toHaveText("Is that still true?");
  });

  test("F-106: several messages sent quickly each appear once, in order", async ({ page }) => {
    await open(page, "composer");
    for (const text of ["one", "two", "three"]) {
      await field(page).fill(text);
      await page.keyboard.press("Enter");
    }
    await expect(page.getByTestId("outgoing").locator(".bubble")).toHaveText([
      "one",
      "two",
      "three",
    ]);
  });

  test("F-075: a failed send says so, and Resend and Delete act on it", async ({ page }) => {
    await open(page, "send-failed", "&gateway=on");
    const bubble = page.getByTestId("outgoing");
    await expect(bubble).toContainText("Failed to send");
    // Not in your colour: the gateway never accepted it.
    await expect(bubble.locator(".msg")).toHaveAttribute("data-pending", "held");
    await bubble.getByRole("button", { name: "Resend" }).click();
    await expect(bubble).toHaveAttribute("data-status", "sending");
    await expect(bubble).not.toContainText("Failed to send");
    await open(page, "send-failed", "&gateway=on");
    await page.getByTestId("outgoing").getByRole("button", { name: "Delete" }).click();
    await expect(page.getByTestId("outgoing")).toHaveCount(0);
  });

  test("F-075: a send whose outcome is unknown is never shown as received, and Resend sends it again", async ({
    page,
  }) => {
    await open(page, "send-unknown", "&gateway=on");
    const bubble = page.getByTestId("outgoing");
    await expect(bubble).toContainText("Not known whether the gateway received it");
    await expect(bubble).not.toContainText(/took it|Sent|Steer/);
    // Not in your colour: nothing establishes that the gateway took it.
    await expect(bubble.locator(".msg")).toHaveAttribute("data-pending", "held");
    await bubble.getByRole("button", { name: "Resend" }).click();
    await expect(bubble).toHaveAttribute("data-status", "sending");
  });

  test("F-287: a message written offline is held in the neutral fill and marked to send when reconnected", async ({
    page,
  }) => {
    await open(page, "offline-send", "&gateway=on");
    const held = page.getByTestId("outgoing").filter({ hasText: "Skip the photos folder." });
    await expect(held).toContainText("Sends when reconnected");
    await expect(held.locator(".msg")).toHaveAttribute("data-pending", "held");
    await expect(field(page)).toHaveAttribute(
      "placeholder",
      "Offline. Messages send when you reconnect.",
    );
    // Offline the composer is Send alone.
    await expect(page.getByTestId("stop")).toHaveCount(0);
    // When the connection returns and the gateway takes it, it takes your colour and loses the mark.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        return {
          ...state,
          connection: { ...state.connection, status: "connected", retryAt: null },
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              outbox: transcript.outbox.map((each) =>
                each.status === "awaiting-access" ? { ...each, status: "sent" } : each,
              ),
            },
          },
        };
      });
    });
    await expect(held).not.toContainText("Sends when reconnected");
    await expect(held.locator(".msg")).not.toHaveAttribute("data-pending", "held");
  });

  test("F-074 F-285: files attach as chips; one over the limit is refused before sending and can be removed", async ({
    page,
  }) => {
    await open(page, "composer", "&gateway=on");
    const input = page.locator('.composer input[type="file"]');
    await input.setInputFiles([
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.alloc(1024 * 1024) },
      { name: "photo.png", mimeType: "image/png", buffer: Buffer.alloc(8.2 * 1024 * 1024) },
    ]);
    const chips = page.locator(".attachments .chip");
    await expect(chips).toHaveCount(2);
    await expect(chips.nth(0)).toContainText("1.0 MB");
    await expect(chips.nth(1)).toContainText("8.2 MB. Images can be up to 6 MB.");
    await expect(chips.nth(1)).toHaveAttribute("data-tone", "danger");
    const send = page.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();
    await page.getByRole("button", { name: "Remove photo.png" }).click();
    await expect(chips).toHaveCount(1);
    await expect(send).toBeEnabled();
    await send.click();
    await expect(page.getByTestId("outgoing")).toHaveCount(1);
    await expect(page.getByTestId("outgoing")).toContainText("notes.txt");
    await expect(chips).toHaveCount(0);
  });

  test("F-074 F-285: the gateway's own file ceiling, and a message too large as sent, each hold Send with the reason", async ({
    page,
  }) => {
    await open(page, "composer", "&gateway=on");
    const input = page.locator('.composer input[type="file"]');
    // The fixture's gateway advertises what OpenClaw 2026.10.6 does: files up to 18.6 MB.
    await input.setInputFiles([
      { name: "scan.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(19 * 1024 * 1024) },
    ]);
    const chips = page.locator(".attachments .chip");
    await expect(chips).toContainText("19.0 MB. Files can be up to 18.6 MB.");
    const send = page.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();
    await page.getByRole("button", { name: "Remove scan.pdf" }).click();
    // Four files of 5 MB each fit, one by one, but not together once encoded for the request.
    await input.setInputFiles(
      [1, 2, 3, 4].map((n) => ({
        name: `part-${n}.pdf`,
        mimeType: "application/pdf",
        buffer: Buffer.alloc(5 * 1024 * 1024),
      })),
    );
    await expect(chips).toHaveCount(4);
    const reason = "26.7 MB to send with its files. A message can carry up to 25 MB.";
    await expect(page.locator(".attachments-note")).toHaveText(reason);
    await expect(send).toBeDisabled();
    await expect(send).toHaveAttribute("title", reason);
    await page.getByRole("button", { name: "Remove part-4.pdf" }).click();
    await expect(page.locator(".attachments-note")).toHaveCount(0);
    await expect(send).toBeEnabled();
  });
});

test("F-074: files can be dragged into the composer or pasted into its field", async ({ page }) => {
  await open(page, "composer");
  await page.locator(".composer-box").evaluate((box) => {
    const data = new DataTransfer();
    data.items.add(new File(["dragged"], "dragged.txt", { type: "text/plain" }));
    box.dispatchEvent(
      new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }),
    );
  });
  await field(page).evaluate((input) => {
    const data = new DataTransfer();
    data.items.add(new File(["pasted"], "pasted.png", { type: "image/png" }));
    input.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }),
    );
  });
  await expect(page.locator(".attachments .chip")).toHaveText([/dragged\.txt/, /pasted\.png/]);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // Each file is on the message, in the order added (F-557).
  await expect(page.getByTestId("outgoing").getByTestId("sent-files").locator("> *")).toHaveText([
    /dragged\.txt/,
    /pasted\.png/,
  ]);
});

test("F-282: Start as new task with files attached keeps the words and the files, and says why", async ({
  page,
}) => {
  await open(page, "composer");
  await page
    .locator('.composer input[type="file"]')
    .setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
  await field(page).fill("Start this elsewhere");
  await page.keyboard.press("ControlOrMeta+Shift+Enter");
  await expect(page.locator(".composer-shelf [role=alert]")).toContainText(
    "A new task can't take files yet.",
  );
  await expect(field(page)).toHaveValue("Start this elsewhere");
  await expect(page.locator(".attachments .chip")).toHaveText([/notes\.txt/]);
  await expect(announcer(page)).not.toHaveText("Started as a new task");
});

test.describe("the status line", () => {
  test("F-082 F-086 F-087: a running step's title is the phrase, the avatar works, and the phrase is its own tooltip", async ({
    page,
  }) => {
    // With commands shown the phrase is the card's own words (7.8); F-529 checks the default.
    await open(page, "run-working", "&commands=show");
    const line = page.getByTestId("status-line");
    await expect(line.getByTestId("status-phrase")).toHaveText("Reading backup-2026-11-15.log");
    await expect(line.locator(".presence")).toHaveAttribute("data-state", "working");
    await expect(line).toHaveAttribute("title", "Reading backup-2026-11-15.log");
    await expect(line).toHaveAccessibleName("Otto, working: Reading backup-2026-11-15.log.");
  });

  test("F-084: a light crosses the phrase while the bot works, and stops when it waits or stops", async ({
    page,
  }) => {
    const shimmer = (page: Page) =>
      page.getByTestId("status-phrase").evaluate((el) => getComputedStyle(el).animationName);
    await open(page, "run-working");
    expect(await shimmer(page)).toContain("shimmer");
    await open(page, "run-waiting");
    expect(await shimmer(page)).not.toContain("shimmer");
    await open(page, "run-stopping");
    expect(await shimmer(page)).not.toContain("shimmer");
  });

  test("F-291 F-086: with reduced motion nothing loops or moves: the avatar, the phrase, and a reply arriving whole", async ({
    page,
  }) => {
    await open(page, "run-working", "&motion=reduce");
    const still = await page.evaluate(() =>
      [".status-line .presence svg", ".status-line .presence", ".status-phrase"].map((selector) => {
        const element = document.querySelector(selector)!;
        return [
          getComputedStyle(element).animationName,
          getComputedStyle(element, "::before").animationName,
        ];
      }),
    );
    expect(still.flat().every((name) => name === "none")).toBe(true);
    // The working state still shows: the creature holds still at its open laptop.
    const presence = page.locator(".status-line .presence");
    expect(
      await presence
        .locator("svg.creature *")
        .evaluateAll((all) => all.filter((el) => getComputedStyle(el).animationName !== "none")),
    ).toHaveLength(0);
    const desk = presence.locator('[data-part="desk"]');
    expect(await desk.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    expect(await desk.evaluate((el) => getComputedStyle(el).scale)).toBe("none");
    // A reply that arrives whole takes the dots' place at once: no fade.
    await open(page, "run-streaming", "&motion=reduce");
    await expect(page.getByTestId("reply-writing")).toBeVisible();
    await setRun(page, { textComplete: true });
    const arrived = page.locator("[data-testid=live-turn][data-arrived] .bubble").first();
    expect(await arrived.evaluate((el) => getComputedStyle(el).animationName)).toBe("none");
  });

  test("F-292: a pending card reads Waiting for you, and the running phrase returns when it settles", async ({
    page,
  }) => {
    await open(page, "run-waiting");
    const phrase = page.getByTestId("status-phrase");
    await expect(phrase).toHaveText("Waiting for you");
    await expect(page.locator(".status-line .presence")).toHaveAttribute("data-state", "waiting");
    await expect(page.getByTestId("needs-you")).toContainText(
      "Delete thumbs, and everything inside if it's a folder?",
    );
    await setRun(page, {
      state: "running",
      pendingCards: [],
      steps: [],
    });
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: { ...state.transcripts[key]!, approvals: [] },
          },
        };
      });
    });
    await expect(phrase).toHaveText("Thinking");
    await expect(page.getByTestId("needs-you")).toHaveCount(0);
  });

  test("F-292: on a grant that can answer questions but not decide approvals, Cmd/Ctrl+J goes to the question it can answer", async ({
    page,
  }) => {
    await open(page, "run-waiting", "&gateway=on");
    // A full pairing the gateway granted questions but neither approvals nor sending; the
    // question came after the approval this device can't decide.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const approval = transcript.approvals[0]!;
        return {
          ...state,
          connection: {
            ...state.connection,
            canOperate: false,
            canApprove: false,
            canAnswer: true,
            scopes: ["operator.read", "operator.questions"],
          },
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              questions: [
                {
                  id: "question-new",
                  runId: "run-live",
                  status: "pending",
                  questions: [
                    {
                      id: "which",
                      header: "Which",
                      question: "Which disk first?",
                      options: [
                        { index: 0, label: "The media disk", description: null, value: null },
                      ],
                      optionsOmitted: 0,
                      multiSelect: false,
                      allowsOther: true,
                    },
                  ],
                  createdAt: (approval.createdAt ?? Date.now()) + 60_000,
                  expiresAt: null,
                  answers: null,
                  submitting: false,
                  error: null,
                  raw: null,
                  ordinary: true,
                  sent: null,
                  settledBy: [],
                },
              ],
            },
          },
        };
      });
    });
    const firstOption = page.getByTestId("question-card").locator('.option[tabindex="0"]');
    await expect(firstOption).toBeVisible();
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+j");
    await expect(firstOption).toBeFocused();
  });

  test("F-292: a form Clawtrate can't answer gets no Needs you, on a grant that answers questions", async ({
    page,
  }) => {
    await openFixture(page, "gateway=on&scene=question-unanswerable", "light");
    const card = page.getByTestId("question-card");
    await expect(card).toHaveAttribute("data-state", "unanswerable");
    // Questions granted, nothing else; older messages above, so the reader can scroll away.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const task = Object.values(state.transcripts).find((each) => each.questions.length > 0)!;
        const first = task.items[0]!;
        const older = Array.from({ length: 35 }, (_, index) => ({
          ...first,
          id: `older-${index}`,
          blocks: [{ kind: "text" as const, text: `Older message ${index}` }],
          timestamp: (first.timestamp ?? Date.now()) - (35 - index) * 1000,
        }));
        return {
          ...state,
          connection: {
            ...state.connection,
            scopes: ["operator.read", "operator.questions"],
            canOperate: false,
            canApprove: false,
            canAnswer: true,
          },
          transcripts: {
            ...state.transcripts,
            [task.sessionKey]: { ...task, items: [...older, ...task.items] },
          },
        };
      });
    });
    await settle(page);
    await page.getByTestId("transcript").evaluate((el) => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event("scroll"));
    });
    await settle(page);
    const jump = page.getByTestId("jump-latest");
    await expect(jump).toBeVisible();
    await expect(jump).not.toHaveAttribute("data-state", "needs-you");
  });

  test("F-292: Review and Cmd/Ctrl+J go to the oldest pending card by arrival, questions and approvals mixed", async ({
    page,
  }) => {
    await open(page, "run-waiting");
    // An older question arrives in the state beside the newer approval.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const approval = transcript.approvals[0]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              questions: [
                {
                  id: "question-old",
                  runId: "run-live",
                  status: "pending",
                  questions: [
                    {
                      id: "which",
                      header: "Which",
                      question: "Which disk first?",
                      options: [
                        { index: 0, label: "The media disk", description: null, value: null },
                      ],
                      optionsOmitted: 0,
                      multiSelect: false,
                      allowsOther: true,
                    },
                  ],
                  createdAt: (approval.createdAt ?? Date.now()) - 60_000,
                  expiresAt: null,
                  answers: null,
                  submitting: false,
                  error: null,
                  raw: null,
                  ordinary: true,
                  sent: null,
                  settledBy: [],
                },
              ],
            },
          },
        };
      });
    });
    await expect(page.getByTestId("needs-you")).toContainText("Otto asked you a question");
    // In the transcript too, the real cards in the order they arrived.
    const cards = page.locator('.transcript .card.request[data-pending="true"]');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toHaveAttribute("data-kind", "question");
    await expect(cards.nth(1)).toHaveAttribute("data-kind", "approval");
    const firstOption = page.getByTestId("question-card").locator('.option[tabindex="0"]');
    await page.getByTestId("needs-you").getByRole("button", { name: "Review" }).click();
    await expect(firstOption).toBeFocused();
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+j");
    await expect(firstOption).toBeFocused();
  });

  test("F-163: an approval card the reader has open stays open when its run settles into history, and Raw stays usable", async ({
    page,
  }) => {
    // Raw on a card: with "Show commands" on (conversation.md, 7.11). The gateway's: its run
    // settles into history and its Raw is the gateway's call.
    await open(page, "run-waiting", "&commands=show&gateway=on");
    const card = page.getByTestId("approval-card");
    await card.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(card.locator(".tag")).toHaveText("Allowed once", { timeout: 5_000 });
    await card.locator("summary").first().click();
    await expect(card.locator(".request-resolved-body")).toBeVisible();

    // The live reply is reconciled into its history row: the run is history's
    // now, its message is in the transcript and the outbox holds nothing.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const user = [...transcript.items].reverse().find((item) => item.role === "user")!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              runs: transcript.runs.map((run: Run) =>
                run.id === "run-live"
                  ? {
                      ...run,
                      state: "completed" as const,
                      endedAt: Date.now(),
                      outcomeKnown: true,
                      anchorItemId: user.id,
                      textComplete: true,
                      text: "The cache is gone; 4 GB free again.",
                      pendingCards: [],
                    }
                  : run,
              ),
              outbox: [],
              items: [
                ...transcript.items,
                {
                  id: "row-reply:1",
                  role: "assistant" as const,
                  timestamp: Date.now(),
                  model: "scripted/dev-1",
                  blocks: [
                    {
                      kind: "tool-call" as const,
                      callId: "call-exec-1",
                      name: "exec",
                      argumentsText: '{\n  "command": "rm -rf /srv/media/cache/thumbs"\n}',
                      result: { isError: false, text: "Removed the cache." },
                    },
                    { kind: "text" as const, text: "The cache is gone; 4 GB free again." },
                  ],
                },
              ],
            },
          },
        };
      });
    });
    await expect(page.getByTestId("transcript")).toContainText("The cache is gone", {
      timeout: 5_000,
    });
    // The card kept its identity: still open, at its row, with Raw usable.
    await expect(card.locator(".tag")).toHaveText("Allowed once");
    await expect(card).toHaveAttribute("open", "");
    await card.getByRole("button", { name: "Raw" }).click();
    const panel = card.getByRole("region", { name: "What the gateway sent" });
    await expect(panel).toContainText("What this app sent (exec.approval.resolve)");
    await expect(panel).toContainText('"decision": "allow-once"');
  });

  test("F-089: the status line stays while replies and cards arrive and leaves only when the run ends", async ({
    page,
  }) => {
    await open(page, "run-working");
    await setRun(page, { text: "Half of the reply." });
    await expect(page.getByTestId("status-line")).toBeVisible();
    await setRun(page, {
      state: "waiting",
      pendingCards: [{ id: "x", kind: "approval", since: 1 }],
    });
    await expect(page.getByTestId("status-line")).toBeVisible();
    await setRun(page, { state: "completed", textComplete: true, endedAt: Date.now() });
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    // No message that only says it is done.
    await expect(page.locator(".transcript")).not.toContainText(/Otto is done|finished\./);
    await expect(announcer(page)).toHaveText("Otto: Half of the reply.");
  });

  test("F-089: a run whose ending nothing established is not announced as finished or stopped", async ({
    page,
  }) => {
    await open(page, "run-working");
    await setRun(page, { state: "stopped", outcomeKnown: false, endedAt: Date.now() });
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    await page.waitForTimeout(100);
    await expect(announcer(page)).not.toHaveText(/Stopped|finished|couldn't finish/);
    await expect(page.getByTestId("stop-note")).toHaveCount(0);
  });

  test("F-095 F-433: a reply waits behind three dots until the gateway says it is complete, then shows whole", async ({
    page,
  }) => {
    await open(page, "run-streaming");
    const turn = page.getByTestId("live-turn");
    await expect(turn.getByTestId("reply-writing")).toBeVisible();
    await expect(turn).not.toContainText("The backup finished");
    await setRun(page, { text: "The backup finished at 02:14 and wrote 41 GB in all." });
    await expect(turn).not.toContainText("41 GB");
    await setRun(page, { textComplete: true });
    await expect(turn.getByTestId("reply-writing")).toHaveCount(0);
    await expect(turn).toContainText("wrote 41 GB in all.");
    // It takes the dots' place in one short fade.
    await expect(turn).toHaveAttribute("data-arrived", "true");
    expect(
      await turn
        .locator(".bubble")
        .first()
        .evaluate((el) => getComputedStyle(el).animationName),
    ).toBe("reply-arrives");
  });

  test("F-433: the dots last until the gateway says the reply is complete, through Stopping…", async ({
    page,
  }) => {
    await open(page, "run-streaming");
    const turn = page.getByTestId("live-turn");
    await setRun(page, { state: "stopping", stopRequestedAt: Date.now() });
    await expect(page.getByTestId("status-phrase")).toHaveText("Stopping…");
    await expect(turn.getByTestId("reply-writing")).toBeVisible();
    await setRun(page, { state: "stopped", endedAt: Date.now() });
    await expect(turn.getByTestId("reply-writing")).toHaveCount(0);
    await expect(turn).toContainText("Two folders were skipped because they were");
    await expect(page.getByTestId("stop-note")).toHaveCount(1);
    await expect(page.getByTestId("incomplete")).toHaveCount(0);
  });

  test("#3080: while the reply is written the line says Writing and the dots pulse; under reduced motion they hold still", async ({
    page,
  }) => {
    await open(page, "run-streaming");
    const phrase = page.getByTestId("status-phrase");
    await expect(phrase).toHaveText("Writing");
    await expect(page.locator(".status-line")).toHaveAccessibleName("Otto, thinking: Writing.");
    const motion = () =>
      page
        .getByTestId("reply-writing")
        .locator("i")
        .evaluateAll((dots) => dots.map((dot) => getComputedStyle(dot).animationName));
    expect(await motion()).toEqual(["breathe", "breathe", "breathe"]);
    await setRun(page, { textComplete: true });
    await expect(phrase).toHaveText("Thinking");

    await open(page, "run-streaming", "&motion=reduce");
    await expect(phrase).toHaveText("Writing");
    expect(await motion()).toEqual(["none", "none", "none"]);
  });

  test("F-433: a reply the gateway reported complete is never captioned Couldn't finish when the run then fails", async ({
    page,
  }) => {
    await open(page, "run-streaming");
    await setRun(page, { textComplete: true });
    await setRun(page, {
      state: "failed",
      endedAt: Date.now(),
      error: { message: "The provider went away.", kind: "provider" },
    });
    await expect(page.getByTestId("turn-error")).toBeVisible();
    await expect(page.getByTestId("incomplete")).toHaveCount(0);
  });

  test("F-433: a reply cut off by a stop or a failure keeps its text; a failure's is captioned Couldn't finish, a stop's ends in its note alone", async ({
    page,
  }) => {
    for (const [scene, incomplete, stopNote] of [
      ["run-stopped", 0, 1],
      ["run-failed", 1, 0],
    ] as const) {
      await open(page, scene);
      // On the engine the cut-off reply is the engine's message, not the live turn's text.
      const reply = page.locator('.turn[data-role="assistant"]').last();
      await expect(reply).toContainText("Two folders were skipped because they were");
      await expect(reply.getByTestId("incomplete")).toHaveCount(incomplete);
      await expect(page.getByTestId("stop-note")).toHaveCount(stopNote);
    }
  });
});

test.describe("Stop", () => {
  test("#103: Cmd/Ctrl+. still stops while an input method composes, unless the input method took it", async ({
    page,
  }) => {
    await open(page, "run-working");
    await expect(page.getByRole("button", { name: "Stop Otto" })).toBeVisible();
    await field(page).focus();
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "に", selectionStart: 1, selectionEnd: 1 });
    const press = (windowsVirtualKeyCode: number) =>
      cdp.send("Input.dispatchKeyEvent", {
        type: "rawKeyDown",
        key: ".",
        code: "Period",
        windowsVirtualKeyCode,
        modifiers: mac ? 4 : 2,
      });
    await press(229);
    await settle(page);
    expect(await stopsSent(page)).toBe(0);
    await press(190);
    await expect.poll(() => stopsSent(page)).toBe(1);
    await expect(field(page)).toHaveValue("に");
  });

  test("F-097: Stop sits beside Send; Cmd/Ctrl+. stops; Stopping… replaces it, then the run ends as stopped", async ({
    page,
  }) => {
    await open(page, "run-working");
    await expect(page.getByRole("button", { name: "Stop Otto" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Tell it now" })).toBeVisible();
    await page.getByTestId("transcript").focus();
    await answers(page, "hold");
    await page.keyboard.press("ControlOrMeta+.");
    await expect(page.getByTestId("status-phrase")).toHaveText("Stopping…");
    await expect(page.getByRole("button", { name: "Stop Otto" })).toHaveCount(0);
    await expect(page.locator(".composer-status")).toHaveText("Stopping…");
    await answers(page, "release");
    await expect(page.getByTestId("stop-note")).toContainText("Completed actions are not undone.");
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    await expect(announcer(page)).toHaveText("Stopped");
  });

  test("F-097: Escape in an empty message field stops; an open / menu takes Escape first, and a draft keeps the run", async ({
    page,
  }) => {
    await open(page, "run-working");
    const field = page.getByTestId("composer-input");
    await field.click();
    await page.keyboard.type("/");
    await expect(page.getByRole("listbox")).toBeVisible();
    await answers(page, "hold");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Stop Otto" })).toBeVisible();
    // The "/" is still typed: a draft, and the run goes on.
    await page.keyboard.press("Escape");
    expect(await stopsSent(page)).toBe(0);
    await expect(field).toHaveValue("/");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("status-phrase")).toHaveText("Stopping…");
    await expect(page.getByRole("button", { name: "Stop Otto" })).toHaveCount(0);
    await answers(page, "release");
    await expect(announcer(page)).toHaveText("Stopped");
  });

  test("F-097: a held Escape that closes the / menu stops nothing as it repeats", async ({
    page,
  }) => {
    await open(page, "run-working");
    await field(page).click();
    await page.keyboard.type("/");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.down("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    // Held, the key's next keydowns are repeats.
    await page.keyboard.down("Escape");
    await page.keyboard.down("Escape");
    await page.keyboard.up("Escape");
    expect(await stopsSent(page)).toBe(0);
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Escape");
    await expect.poll(() => stopsSent(page)).toBe(1);
  });

  test("F-097: Escape in the field closes the How to send menu left open, and the run goes on", async ({
    page,
  }) => {
    await open(page, "run-working");
    await field(page).fill("Then send me a summary");
    await page.getByRole("button", { name: "How to send: Now" }).click();
    const menu = page.getByRole("menu", { name: "How to send" });
    await expect(menu).toBeVisible();
    await page.keyboard.press("ControlOrMeta+i");
    await expect(menu.locator(":focus")).toHaveCount(1);
    // Move focus without a pointer press. The shortcut itself stays in the menu (#7463).
    await field(page).focus();
    await expect(field(page)).toBeFocused();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    expect(await stopsSent(page)).toBe(0);
    await expect(field(page)).toBeFocused();
    // The words are a draft: Escape leaves them and the run alone, and stops once they're gone.
    await page.keyboard.press("Escape");
    expect(await stopsSent(page)).toBe(0);
    await expect(field(page)).toHaveValue("Then send me a summary");
    await field(page).fill("");
    await page.keyboard.press("Escape");
    await expect.poll(() => stopsSent(page)).toBe(1);
  });

  test("F-097: Escape in the field closes the Sort bots menu left open in the rail, focus stays in the field, and the next Escape stops", async ({
    page,
  }) => {
    await open(page, "run-working");
    await page.getByRole("button", { name: /^Sort bots/ }).click();
    const menu = page.getByRole("menu", { name: "Sort bots" });
    await expect(menu).toBeVisible();
    await field(page).focus();
    await expect(field(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    expect(await stopsSent(page)).toBe(0);
    await page.keyboard.press("Escape");
    await expect.poll(() => stopsSent(page)).toBe(1);
  });

  test("F-097: a menu left open in a rail the window narrowed out of sight doesn't keep Escape from stopping", async ({
    page,
  }) => {
    await open(page, "run-working");
    await page.getByRole("button", { name: /^Sort bots/ }).click();
    const menu = page.getByRole("menu", { name: "Sort bots" });
    await expect(menu).toBeVisible();
    await field(page).focus();
    await page.setViewportSize({ width: 620, height: 720 });
    await expect(page.getByRole("menu", { name: "Sort bots", includeHidden: true })).toBeHidden();
    await expect(page.getByRole("menu", { name: "Sort bots", includeHidden: true })).toHaveCount(1);
    await expect(field(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect.poll(() => stopsSent(page)).toBe(1);
  });

  test("F-097: Escape in the field closes the Model or Effort menu left open in the docked Work pane, then stops", async ({
    page,
  }) => {
    await openFixture(
      page,
      `scene=run-working&${OTTO_DISK}&access=admin&panel=open&tab=settings`,
      "light",
    );
    for (const [select, name] of [
      ["model-select", "Model"],
      ["effort-select", "How hard it thinks"],
    ] as const) {
      await page.getByTestId(select).click();
      const menu = page.getByRole("menu", { name });
      await expect(menu).toBeVisible();
      await field(page).focus();
      await expect(field(page)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(field(page)).toBeFocused();
      expect(await stopsSent(page)).toBe(0);
    }
    await page.keyboard.press("Escape");
    await expect.poll(() => stopsSent(page)).toBe(1);
  });

  test("F-097: an Escape an input method took doesn't stop the run", async ({ page }) => {
    await open(page, "run-working");
    await field(page).click();
    await field(page).evaluate((input) => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "keyCode", { value: 229 });
      input.dispatchEvent(event);
    });
    expect(await stopsSent(page)).toBe(0);
    await page.keyboard.press("Escape");
    await expect.poll(() => stopsSent(page)).toBe(1);
  });

  test("F-097: after a stop, Up in the empty field brings back the last message; in a draft or an open menu it moves as before", async ({
    page,
  }) => {
    await open(page, "run-stopped");
    const field = page.getByTestId("composer-input");
    const said = (await page.locator('.msg[data-role="user"]').last().innerText()).trim();
    expect(said).not.toBe("");
    await field.click();
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue(said);
    // The caret is at the end, ready to edit.
    expect(await field.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe(said.length);
    // In a draft, Up only moves the caret.
    await field.fill("a draft");
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue("a draft");
    // In an open menu, Up moves through its rows.
    await field.fill("");
    await page.keyboard.type("/");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("ArrowUp");
    await expect(field).toHaveValue("/");
  });

  test("F-299: the stop note says how long the run took and that completed actions are not undone", async ({
    page,
  }) => {
    await open(page, "run-stopped");
    await expect(page.getByTestId("stop-note")).toHaveText(
      "Stopped after 40s. Completed actions are not undone.",
    );
    await open(page, "run-stopped-elsewhere", "&gateway=on");
    await expect(page.getByTestId("stop-note")).toContainText(
      "with no local Stop confirmed. Completed actions are not undone.",
    );
  });

  test("F-299: after a stop, completed actions and their results stay in the transcript, under the note", async ({
    page,
  }) => {
    await open(page, "run-stopped", "&commands=show");
    // History now holds the stopped turn: its message, and a tool call that completed with its result.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const at = Date.now();
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              outbox: [],
              items: [
                ...transcript.items,
                {
                  id: "h-ask",
                  role: "user",
                  timestamp: at - 40_000,
                  blocks: [
                    { kind: "text", text: "Can you check the backup log from last night too?" },
                  ],
                  model: null,
                },
                {
                  id: "h-work",
                  role: "assistant",
                  timestamp: at - 30_000,
                  blocks: [
                    {
                      kind: "tool-call",
                      callId: "call-read-1",
                      name: "read",
                      argumentsText: '{\n  "path": "/var/log/backup/backup-2026-11-15.log"\n}',
                      result: { isError: false, text: "02:14 backup finished, 41 GB written" },
                    },
                    { kind: "text", text: "The backup finished at 02:14 and wrote 41 GB." },
                  ],
                  model: null,
                },
              ],
              runs: transcript.runs.map((run) => ({
                ...run,
                messageId: null,
                anchorItemId: "h-ask",
              })),
            },
          },
        };
      });
    });
    await expect(page.getByTestId("stop-note")).toContainText("Completed actions are not undone.");
    await openRunActions(page);
    const call = page.getByTestId("run-line").last().getByTestId("tool-call");
    await expect(call.locator(":scope > summary")).toHaveAccessibleName(
      /^Read backup-2026-11-15\.log/,
    );
    await call.locator("summary").click();
    await expect(call).toContainText("02:14 backup finished, 41 GB written");
    await expect(page.locator(".transcript")).toContainText(
      "The backup finished at 02:14 and wrote 41 GB.",
    );
  });

  test("F-419: a run that completed before Stop took effect says so", async ({ page }) => {
    await open(page, "run-finished-before-stop", "&gateway=on");
    await expect(page.getByTestId("stop-note")).toHaveText(
      "Finished before Stop took effect. The turn completed normally.",
    );
    await expect(page.getByTestId("incomplete")).toHaveCount(0);
  });

  test("#8548: Go on sends one new message after a time limit and leaves the draft alone", async ({
    page,
  }) => {
    await open(page, "run-turn-limit");
    const card = page.getByTestId("turn-error");
    await field(page).fill("My draft");
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { invoke: (command: unknown) => Promise<unknown> };
        }
      ).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = (command) => {
        if ((command as { type: string }).type !== "sendMessage") return invoke(command);
        if (!document.body.dataset.refused) {
          document.body.dataset.refused = "yes";
          return Promise.reject(new Error("This chat is busy."));
        }
        document.body.dataset.continued = JSON.stringify(command);
        return Promise.resolve({ messageId: "continued" });
      };
    });
    const button = card.getByRole("button", { name: "Go on" });
    await button.click();
    await expect(card.getByText("This chat is busy.")).toBeVisible();
    await button.click();
    await expect(card.getByText("This chat is busy.")).toHaveCount(0);
    await expect(button).toBeDisabled();
    expect(JSON.parse((await page.locator("body").getAttribute("data-continued"))!)).toMatchObject({
      key: "agent:otto:disk-space",
      text: "Go on",
      attachmentIds: [],
    });
    await expect(field(page)).toHaveValue("My draft");
    await card.getByRole("button", { name: "Change the limit" }).click();
    await expect(settingsPage(page).getByTestId("turn-limit")).toBeFocused();
  });

  test("#8548: a read-only device gets neither Go on nor Change the limit", async ({ page }) => {
    await open(page, "run-turn-limit");
    await page.evaluate(() => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState: (update: (s: ClawtrateState) => ClawtrateState) => void };
      };
      clawtrateFixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, onlyReads: true, canManage: false, canOperate: false },
      }));
    });
    const card = page.getByTestId("turn-error");
    await expect(card).toBeVisible();
    await expect(card.getByRole("button", { name: /^(Go on|Change the limit)$/ })).toHaveCount(0);
  });

  test("F-100: a run Clawtrate stopped at its time limit ends with a card naming the limit and who stopped it", async ({
    page,
  }) => {
    await open(page, "run-turn-limit", "&gateway=on");
    const card = page.getByTestId("turn-error");
    await expect(card).toContainText("Otto's turn reached its 50 minute limit");
    await expect(card).toContainText("The gateway confirmed that Clawtrate stopped this reply.");
    await expect(card).not.toContainText("The gateway ended the turn");
  });
});

test.describe("steering, queueing and holding", () => {
  test("F-096: a message sent while the run works is a steer, captioned until the run took it in, then with no caption", async ({
    page,
  }) => {
    await open(page, "run-working");
    await field(page).fill("Skip the photos folder");
    await expect(page.getByRole("button", { name: "How to send: Now" })).toBeVisible();
    await page.keyboard.press("Enter");
    const steer = page.getByTestId("outgoing").filter({ hasText: "Skip the photos folder" });
    await expect(steer.locator(".msg-caption")).toHaveText("Telling it now…");
    // No caption once the gateway's record says the run took it in.
    await setOutbox(page, (message) =>
      message.text === "Skip the photos folder" ? { ...message, steer: "joined" } : message,
    );
    await expect(steer).toHaveCount(1);
    await expect(steer.locator(".msg-caption")).toHaveCount(0);
    // A row history places inside a run that began before it has none either.
    const words = await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      let steered = "";
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const last = transcript.items.findLast((item) => item.role === "user")!;
        const block = last.blocks.find((each) => each.kind === "text");
        steered = block?.kind === "text" ? block.text : "";
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              items: transcript.items.map((item) =>
                item === last ? { ...item, steered: true } : item,
              ),
            },
          },
        };
      });
      return steered;
    });
    expect(words).not.toBe("");
    await expect(page.getByTestId("transcript-turn").filter({ hasText: words })).toHaveCount(1);
    await expect(page.getByTestId("transcript-turn").locator(".msg-caption")).toHaveCount(0);
  });

  test("F-097 F-468: Stop withdraws a steer the gateway still holds: it is Not sent, Send sends it again, and the note says nothing may still run", async ({
    page,
  }) => {
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Skip the photos folder");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Stop Otto" }).click();
    const note = page.getByTestId("stop-note");
    await expect(note).toContainText("Completed actions are not undone.");
    await expect(note).not.toContainText("may still run");
    const row = page.getByTestId("shelf-row");
    await expect(row).toContainText("Not sent");
    await expect(row).toContainText("Skip the photos folder");
    const steer = page.getByTestId("outgoing").filter({ hasText: "Skip the photos" });
    await expect(steer).toHaveCount(0);
    // A steer whose withdrawal the gateway did not confirm: the note says it may still run.
    await setOutbox(page, (message) => {
      if (message.steer !== "withdrawn") return message;
      const sent = { ...message, status: "sent" as const, runId: "run-live", leftAt: Date.now() };
      delete sent.steer;
      return sent;
    });
    await expect(note).toContainText("The gateway may still run messages it already accepted.");
    // One the gateway's record shows the run took in is part of the stopped turn.
    await setOutbox(page, (message) =>
      message.text === "Skip the photos folder" ? { ...message, steer: "joined" } : message,
    );
    await expect(note).not.toContainText("may still run");
    await setOutbox(page, (message) =>
      message.text === "Skip the photos folder"
        ? { ...message, status: "not-sent", runId: null, steer: "withdrawn" }
        : message,
    );
    await row.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
    await expect(steer).toHaveCount(1);
  });

  test("F-097: a steer whose send timed out and that the gateway did not withdraw keeps the Stop note's warning", async ({
    page,
  }) => {
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Skip the photos folder");
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Stop Otto" }).click();
    const note = page.getByTestId("stop-note");
    await expect(note).toContainText("Completed actions are not undone.");
    // Its send's answer never came (no run named), its withdrawal was declined: only the alias
    // its key got as it left names the stopped run.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const steer = transcript.outbox.find((each) => each.text === "Skip the photos folder")!;
        const unknown = { ...steer, status: "unknown" as const, runId: null, leftAt: Date.now() };
        delete unknown.steer;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              outbox: transcript.outbox.map((each) => (each === steer ? unknown : each)),
              steerAliases: { ...transcript.steerAliases, [steer.id]: "run-live" },
            },
          },
        };
      });
    });
    await expect(note).toContainText("The gateway may still run messages it already accepted.");
  });

  test("F-101: a run stopped after three steps in a row got no answer says so, in the stop note's form", async ({
    page,
  }) => {
    await open(page, "run-stopped-timeouts", "&gateway=on");
    const note = page.getByTestId("stop-note");
    await expect(note.locator("b")).toHaveText("Stopped: 3 steps in a row got no answer.");
    await expect(note).toContainText("The computer Otto works on may not be responding.");
    await expect(note.locator(".glyph")).toHaveAttribute("data-state", "stopped");
  });

  test("F-296: when some of the run's actions are no longer kept, the Stop note says other bots' work may continue", async ({
    page,
  }) => {
    await open(page, "run-stopped-with", "&gateway=on");
    const note = page.getByTestId("stop-note");
    await expect(note).not.toContainText("Some actions are no longer shown.");
    await setRun(page, { omittedTools: 3 });
    await expect(note).toContainText(
      "Some actions are no longer shown. Other bots' work may continue.",
    );
  });

  test("F-298 F-296: after a Stop the note lists what stopped with the run, named, and what may not have been delivered", async ({
    page,
  }) => {
    await open(page, "run-stopped-with", "&gateway=on");
    const note = page.getByTestId("stop-note");
    await expect(note.locator("p")).toContainText("Completed actions are not undone.");
    await expect(note.getByTestId("stopped-with").getByRole("listitem")).toHaveText([
      "Also stopped: 1 helper run and Marlow.",
      "The message to Pip may or may not have been delivered.",
    ]);
    // A plain stop claims nothing more.
    await open(page, "run-stopped");
    await expect(page.getByTestId("stop-note")).toBeVisible();
    await expect(page.getByTestId("stopped-with")).toHaveCount(0);
  });

  test("F-097: with two runs active and nothing tying them, Stop is not offered, and a typed Stop now keeps the words", async ({
    page,
  }) => {
    await open(page, "run-working");
    await expect(page.getByRole("button", { name: "Stop Otto" })).toBeVisible();
    // A second run beside it, as after a reconnect that missed the first one's end.
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const first = transcript.runs.find((run: Run) => run.id === "run-live")!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              runs: [...transcript.runs, { ...first, id: "run-current", steps: [] }],
            },
          },
        };
      });
    });
    await expect(page.getByRole("button", { name: "Stop Otto" })).toHaveCount(0);
    await field(page).fill("Stop now");
    await page.keyboard.press("Enter");
    await expect(page.locator(".composer-shelf [role=alert]")).toContainText(
      "Couldn't ask for Stop.",
    );
    await expect(field(page)).toHaveValue("Stop now");
  });

  test("F-097: a typed Stop now during a run stops it as Stop does, and is not sent as words", async ({
    page,
  }) => {
    await open(page, "run-working");
    await answers(page, "hold");
    await field(page).fill("Stop now.");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("status-phrase")).toHaveText("Stopping…");
    await expect(page.getByRole("button", { name: "Stop Otto" })).toHaveCount(0);
    await expect(field(page)).toHaveValue("");
    await expect(page.getByTestId("outgoing").filter({ hasText: "Stop now" })).toHaveCount(0);
    await expect(announcer(page)).toHaveText("Stopping");
    await answers(page, "release");
    await expect(page.getByTestId("stop-note")).toContainText("Completed actions are not undone.");
    // With no run, the same words are an ordinary message.
    await field(page).fill("Stop now");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("outgoing").filter({ hasText: "Stop now" })).toHaveCount(1);
  });

  test("F-061: the mode word's menu is keyboard operable; Send when it's done queues as a shelf row", async ({
    page,
  }) => {
    // The gateway's choice: on the engine a turn that takes steers offers no queue.
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Then send me a summary");
    const word = page.getByRole("button", { name: "How to send: Now" });
    await word.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "How to send" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitemradio", { name: /Tell it now/ })).toBeFocused();
    await expect(menu.getByRole("menuitemradio", { name: /Tell it now/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(word).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "How to send: After" })).toBeVisible();
    await field(page).focus();
    await page.keyboard.press("Enter");
    const row = page.getByTestId("shelf-row");
    await expect(row).toContainText("Sends when it's done");
    await expect(row).toContainText("Then send me a summary");
    await expect(page.getByTestId("outgoing").filter({ hasText: "Then send me" })).toHaveCount(0);
    await expect(announcer(page)).toHaveText("Sends when it's done");
  });

  for (const by of ["mouse", "keyboard"] as const)
    test(`#7273: the run ends as the Send menu is open: the row pressed by ${by} sends nothing, and the words stay in the box`, async ({
      page,
    }) => {
      await open(page, "run-working", "&gateway=on");
      await field(page).fill("Then send me a");
      await page.getByRole("button", { name: "How to send: Now" }).click();
      const menu = page.getByRole("menu", { name: "How to send" });
      const rows = menu.locator(".menu-item");
      const named = await keysIn(page);
      const names = ["Tell it now↵", "Send when it's done⌥↵", "Start as new task⇧⌘↵"].map(named);
      await expect(rows).toHaveText(names);
      await page.keyboard.press("ArrowDown");
      const place = (await rows.nth(1).boundingBox())!;
      await setRun(page, { state: "completed", textComplete: true, endedAt: Date.now() });
      // Every row is where it was: the ones for the run are over, the new task is not.
      await expect(rows.nth(1)).toHaveAttribute("aria-disabled", "true");
      await expect(rows).toHaveText(names);
      await expect(rows.nth(0)).toHaveAttribute("aria-disabled", "true");
      await expect(rows.nth(2)).not.toHaveAttribute("aria-disabled");
      await expect(rows.nth(1)).toBeFocused();
      if (by === "mouse") {
        await page.mouse.click(place.x + place.width / 2, place.y + place.height / 2);
      } else await page.keyboard.press("Enter");
      await expect(menu).toHaveCount(0);
      await expect(field(page)).toBeFocused();
      await expect(field(page)).toHaveValue("Then send me a");
      await expect(page.getByTestId("outgoing").filter({ hasText: "Then send me a" })).toHaveCount(
        0,
      );
    });

  test("#7273: with focus back in the box, Escape still closes the Send menu once the run has ended", async ({
    page,
  }) => {
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Then send me a");
    await page.getByRole("button", { name: "How to send: Now" }).click();
    const menu = page.getByRole("menu", { name: "How to send" });
    await page.keyboard.press("ControlOrMeta+i");
    await expect(menu.locator(":focus")).toHaveCount(1);
    // A focused menu keeps window shortcuts (#7463). Move focus without a pointer press.
    await field(page).focus();
    await expect(field(page)).toBeFocused();
    await setRun(page, { state: "completed", textComplete: true, endedAt: Date.now() });
    await expect(menu.locator(".menu-item").first()).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("Then send me a");
  });

  test("#7273: Escape returns to How to send when another run takes over with the menu open", async ({
    page,
  }) => {
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Then send me a");
    const word = page.getByRole("button", { name: "How to send: Now" });
    await word.press("Enter");
    const menu = page.getByRole("menu", { name: "How to send" });
    const now = menu.getByRole("menuitemradio", { name: "Tell it now" });
    await expect(now).toBeFocused();
    // The next snapshot has a different run, with the same button and different choices.
    await setRun(page, { id: "run-next" });
    await expect(now).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(word).toBeFocused();
    await expect(field(page)).toHaveValue("Then send me a");
  });

  test("#7273: Escape goes back to the box when what opened the Send menu went with the run", async ({
    page,
  }) => {
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Then send me a");
    const word = page.getByRole("button", { name: "How to send: Now" });
    await word.click();
    await setRun(page, { state: "completed", textComplete: true, endedAt: Date.now() });
    await expect(word).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu", { name: "How to send" })).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue("Then send me a");
  });

  test("F-061: the shortcuts in the Send menu end on one line, with the tick's column free beside them", async ({
    page,
  }) => {
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Then send me a summary");
    await page.getByRole("button", { name: "How to send: Now" }).click();
    const menu = page.getByRole("menu", { name: "How to send" });
    await expect(menu.locator(".menu-hint")).toHaveText(["↵", "⌥↵", "⇧⌘↵"].map(await keysIn(page)));
    expect(await unevenShortcuts(page)).toEqual([]);
    const tick = (await menu.locator('[aria-checked="true"] .glyph').boundingBox())!;
    for (const hint of await menu.locator(".menu-hint").all()) {
      const box = (await hint.boundingBox())!;
      expect(box.x + box.width).toBeLessThan(tick.x);
    }
  });

  test("#6306: a waiting message shows the files that go with it, under its words", async ({
    page,
  }) => {
    await open(page, "run-queued-files");
    const row = page.getByTestId("shelf-row");
    const files = row.getByTestId("shelf-files");
    await expect(files.locator(".shelf-file")).toHaveText([
      /^garden-plan\.pdf\s+\S.*$/u,
      /^beds\.csv\s+\S.*$/u,
    ]);
    const words = (await row.getByText("Then add these to the plan.").boundingBox())!;
    const under = (await files.boundingBox())!;
    expect(under.y).toBeGreaterThanOrEqual(words.y + words.height - 1);
    // The buttons stay beside the words, and the files have the row's whole width.
    const edit = (await row.getByRole("button", { name: "Edit" }).boundingBox())!;
    expect(edit.y).toBeLessThan(words.y + words.height);
    expect(under.y).toBeGreaterThanOrEqual(edit.y + edit.height - 1);
    expect(under.width).toBeGreaterThan((await row.boundingBox())!.width - 40);
  });

  test("#6306: many files stay in two lines with the number of the rest, a long name keeps its ending, and Edit brings them all", async ({
    page,
  }) => {
    await open(page, "run-queued-many-files");
    const files = page.getByTestId("shelf-row").getByTestId("shelf-files");
    const each = files.locator(".shelf-file:not([hidden])");
    /** How many lines the files take, and how many of the eight are shown or counted. */
    const drawn = async () => {
      const tops = await files
        .locator(".shelf-file:not([hidden]), .shelf-files-more:not([data-unseen])")
        .evaluateAll((all) => all.map((one) => Math.round(one.getBoundingClientRect().top)));
      const more = Number.parseInt(await files.locator(".shelf-files-more").innerText(), 10);
      return { lines: new Set(tops).size, files: (await each.count()) + more };
    };
    await expect.poll(drawn).toEqual({ lines: 2, files: 8 });
    // The long name's ending and its size are there, whatever its middle lost.
    const long = each.first();
    const box = (await files.boundingBox())!;
    for (const part of [
      long.locator(".shelf-file-name > :last-child"),
      long.locator("> :last-child"),
    ]) {
      const at = (await part.boundingBox())!;
      expect(at.width).toBeGreaterThan(0);
      expect(at.x + at.width).toBeLessThanOrEqual(box.x + box.width);
    }
    await expect(long.locator(".shelf-file-name > :last-child")).toHaveText(/ater\.pdf$/);
    // Narrower, it is two lines still.
    await page.setViewportSize({ width: 620, height: 800 });
    await expect.poll(drawn).toEqual({ lines: 2, files: 8 });
    await page.getByTestId("shelf-row").getByRole("button", { name: "Edit" }).click();
    await expect(page.locator(".composer .attachments .chip")).toHaveCount(8);
  });

  for (const scene of ["run-queued", "run-queued-files"])
    test(`#6309: in a narrow window a waiting message's words are whole, above its buttons (${scene})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page, scene);
      const row = page.getByTestId("shelf-row");
      const text = row.locator(".shelf-text");
      expect(await text.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      const box = async (at: Locator) => (await at.boundingBox())!;
      const [all, words] = [await box(row), await box(text)];
      let under = words.y + words.height;
      if (scene === "run-queued-files") {
        const files = await box(row.getByTestId("shelf-files"));
        expect(files.y).toBeGreaterThanOrEqual(under - 1);
        under = files.y + files.height;
      }
      const buttons = await Promise.all((await row.getByRole("button").all()).map(box));
      expect(buttons).toHaveLength(3);
      for (const button of buttons) expect(button.y).toBeGreaterThanOrEqual(under - 1);
      expect(new Set(buttons.map(({ y }) => Math.round(y))).size).toBe(1);
      const last = buttons.at(-1)!;
      expect(all.x + all.width - (last.x + last.width)).toBeLessThan(16);
    });

  test("F-061: Alt+Enter queues one message without changing the mode", async ({ page }) => {
    // The gateway's choice: on the engine a turn that takes steers offers no queue.
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Queue just this one");
    await page.keyboard.press("Alt+Enter");
    await expect(page.getByTestId("shelf-row")).toContainText("Queue just this one");
    await field(page).fill("x");
    await expect(page.getByRole("button", { name: "How to send: Now" })).toBeVisible();
  });

  test("#6418: a queued service question offers Edit and Cancel and a failed one says where to ask again", async ({
    page,
  }) => {
    await open(page, "run-queued");
    await setOutbox(page, (message) => ({ ...message, via: "slack" }));
    const row = page.getByTestId("shelf-row");
    await expect(row.getByRole("button", { name: "Edit" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Cancel" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Tell it now" })).toHaveCount(0);

    await open(page, "run-failed");
    for (const service of ["slack", "discord"] as const) {
      await page.evaluate((via: "slack" | "discord") => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        };
        clawtrateFixture.setState((state) => {
          const key = "agent:otto:disk-space";
          const transcript = state.transcripts[key]!;
          const items = transcript.items.map((item) =>
            item.id === transcript.runs.at(-1)?.anchorItemId ? { ...item, via } : item,
          );
          return {
            ...state,
            transcripts: { ...state.transcripts, [key]: { ...transcript, items } },
          };
        });
      }, service);
      const card = page.getByTestId("turn-error");
      await expect(card).toContainText(
        service === "slack" ? "Ask again in Slack." : "Ask again in Discord.",
      );
      await expect(card.getByRole("button", { name: "Try again" })).toHaveCount(0);
    }
  });

  test("F-280 F-281: Tell it now steers a queued message into the run; Cancel removes another, which never runs", async ({
    page,
  }) => {
    await open(page, "run-queued");
    const row = page.getByTestId("shelf-row");
    await row.getByRole("button", { name: "Tell it now" }).click();
    await expect(row).toHaveCount(0);
    const sent = page.getByTestId("outgoing").filter({ hasText: "Then send me a summary." });
    await expect(sent.locator(".msg-caption")).toHaveText("Telling it now…");

    await open(page, "run-queued");
    await page.getByTestId("shelf-row").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
    await expect(page.getByTestId("outgoing").filter({ hasText: "Then send me" })).toHaveCount(0);
  });

  test("F-468: after a confirmed Stop a queued message stays on the shelf, Not sent, until Send or Remove", async ({
    page,
  }) => {
    // The gateway's choice: on the engine a turn that takes steers offers no queue.
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Then send me a summary.");
    await page.keyboard.press("Alt+Enter");
    await expect(page.getByTestId("shelf-row")).toContainText("Sends when it's done");
    await page.getByRole("button", { name: "Stop Otto" }).click();
    await expect(page.getByTestId("stop-note")).toBeVisible();
    // Nothing starts by itself.
    const row = page.getByTestId("shelf-row");
    await expect(row).toContainText("Not sent");
    await expect(row).toContainText("Then send me a summary.");
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    await expect(page.getByTestId("outgoing").filter({ hasText: "Then send me" })).toHaveCount(0);
    await row.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
    await expect(page.getByTestId("outgoing").filter({ hasText: "Then send me" })).toHaveCount(1);
    await expect(page.getByTestId("status-line")).toBeVisible();

    await open(page, "stopped-not-sent", "&gateway=on");
    await page.getByTestId("shelf-row").getByRole("button", { name: "Remove" }).click();
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
    await expect(field(page)).toBeFocused();
  });

  test("F-061: a queued message the gateway refused to start stays on the shelf: Couldn't start, Try again, Delete", async ({
    page,
  }) => {
    await open(page, "queued-refused", "&gateway=on");
    const row = page.getByTestId("shelf-row");
    await expect(row).toHaveAttribute("data-tone", "danger");
    await expect(row).toContainText("Couldn't start");
    await expect(row).toContainText("the session's budget is used up");
    await expect(page.getByTestId("outgoing")).toHaveCount(0);
    await row.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
    await expect(page.getByTestId("outgoing")).toHaveCount(1);
    await open(page, "queued-refused", "&gateway=on");
    await page.getByTestId("shelf-row").getByRole("button", { name: "Delete" }).click();
    await expect(page.getByTestId("shelf-row")).toHaveCount(0);
  });

  test("F-421: a message sent while the run is stopping is queued, with no Tell it now", async ({
    page,
  }) => {
    await open(page, "run-stopping");
    await expect(field(page)).toHaveAttribute("placeholder", "Queue a message for Otto");
    await field(page).fill("Try again afterwards");
    await page.keyboard.press("Enter");
    const rows = page.getByTestId("shelf-row");
    await expect(rows).toHaveCount(2);
    await expect(rows.last()).toContainText("Try again afterwards");
    await expect(page.getByRole("button", { name: "Tell it now" })).toHaveCount(0);
  });

  test("F-468: while a question is pending every message is held, never offered Tell it now, and Edit takes it back without losing the draft", async ({
    page,
  }) => {
    await open(page, "run-question", "&gateway=on");
    await expect(page.getByTestId("status-phrase")).toHaveText("Waiting for you");
    // Words alone answer the question (#3746); a file makes them a message, held.
    await page
      .locator('.composer input[type="file"]')
      .setInputFiles([{ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("notes") }]);
    await expect(page.locator(".attachments .chip:not([aria-busy=true])")).toHaveCount(1);
    await field(page).fill("Keep the yearly ones too");
    await expect(page.getByRole("button", { name: "How to send: Wait" })).toBeVisible();
    await expect(page.getByTestId("needs-you")).toHaveText(
      "Otto asked a question. A message sent now is held until you answer.Review",
    );
    await expect(page.getByRole("button", { name: "Wait for my answer" })).toBeVisible();
    await page.keyboard.press("Enter");
    const held = page.getByTestId("shelf-row").filter({ hasText: "Held until you answer" });
    await expect(held).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Tell it now" })).toHaveCount(0);
    await expect(page.getByTestId("outgoing").filter({ hasText: "yearly" })).toHaveCount(0);

    await field(page).fill("A draft in progress");
    await held.first().getByRole("button", { name: "Edit" }).click();
    await expect(field(page)).toHaveValue(
      "A draft in progress\nAlso keep anything from this month.",
    );
    // Its file comes back with it, as one record.
    await expect(page.locator(".attachments .chip")).toHaveText([/keep-list\.txt/]);
    await expect(held).toHaveCount(1);
  });

  test("F-468: Alt+Enter while a question is pending holds the message too", async ({ page }) => {
    await open(page, "run-question", "&gateway=on");
    await field(page).fill("Queue this after the turn");
    await page.keyboard.press("Alt+Enter");
    const held = page.getByTestId("shelf-row").filter({ hasText: "Queue this after the turn" });
    await expect(held).toContainText("Held until you answer");
    await expect(held.getByRole("button", { name: "Tell it now" })).toHaveCount(0);
    await expect(announcer(page)).toHaveText("Held until you answer");
  });

  test("F-282: Start as new task runs the message in a new task and keeps this one open", async ({
    page,
  }) => {
    await open(page, "run-working");
    await field(page).fill("Look at the printer instead");
    await page.keyboard.press("ControlOrMeta+Shift+Enter");
    await expect(announcer(page)).toHaveText("Started as a new task");
    await expect(field(page)).toHaveValue("");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "Disk almost full on the media box",
    );
  });
});

test.describe("keyboard", () => {
  test("F-072: inside a pending approval or question card Cmd/Ctrl+Enter answers that card and sends nothing; outside it, it sends", async ({
    page,
  }) => {
    const record = () =>
      page.evaluate(() => {
        const w = window as unknown as {
          clawtrateFixture: Record<string, (command: unknown) => Promise<unknown>>;
          sent: Array<{ type: string }>;
        };
        w.sent = [];
        const fixture = w.clawtrateFixture;
        const invoke = fixture.invoke!.bind(fixture);
        const send = fixture.send!.bind(fixture);
        fixture.invoke = (command) => (w.sent.push(command as { type: string }), invoke(command));
        fixture.send = (command) => (w.sent.push(command as { type: string }), send(command));
      });
    const types = () =>
      page.evaluate(() =>
        (window as unknown as { sent: Array<{ type: string }> }).sent.map((each) => each.type),
      );

    // An approval: ⌘↵ on its Deny button is Allow once, and the draft stays unsent.
    await openFixture(page, "scene=approval-pending&panel=closed", "light");
    await record();
    await field(page).fill("A draft that must not go");
    const approval = page.getByTestId("approval-card");
    await approval.getByRole("button", { name: "Deny" }).focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(approval.locator(".tag")).toHaveText("Allowed once");
    expect(await types()).toEqual(["resolveApproval"]);
    await expect(field(page)).toHaveValue("A draft that must not go");
    await expect(page.getByTestId("outgoing")).toHaveCount(0);

    // A question: ⌘↵ inside the card sends its answer, not the draft.
    await openFixture(page, "scene=question-single&panel=closed", "light");
    await record();
    await field(page).fill("Another draft that stays");
    const question = page.getByTestId("question-card");
    await question.getByRole("group").getByRole("button").first().click();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(question).toHaveAttribute("data-state", "answered");
    expect(await types()).toEqual(["answerQuestion"]);
    await expect(field(page)).toHaveValue("Another draft that stays");

    // Outside any card the same keys send the draft.
    await page.getByTestId("transcript").focus();
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(field(page)).toHaveValue("");
    expect(await types()).toEqual(["answerQuestion", "sendMessage"]);
  });

  test("F-097 F-102: focus is never left on a control that has gone", async ({ page }) => {
    await open(page, "run-working");
    await page.getByRole("button", { name: "Stop Otto" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Stop Otto" })).toHaveCount(0);
    await expect(field(page)).toBeFocused();

    await open(page, "run-queued");
    await page.getByTestId("shelf-row").getByRole("button", { name: "Cancel" }).focus();
    await page.keyboard.press("Enter");
    await expect(field(page)).toBeFocused();

    await open(page, "run-failed");
    await page.getByRole("button", { name: "Dismiss this error" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("turn-error-line")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Dismiss this error" })).toBeFocused();
  });

  test("#531: a dialog gives focus back to what opened it as the chat redraws, though a control used in the chat before has gone", async ({
    page,
  }) => {
    await open(page, "main", "&commands=show&engine=on&access=admin");
    const card = page.getByTestId("transcript").locator("[data-call] > summary:visible").first();
    await card.focus();
    await expect(card).toBeFocused();
    const plus = page.getByTestId("plus");
    await plus.focus();
    // The chat's next snapshot, down to its first message. With a dialog open, it comes in the
    // same task as Escape closes it.
    const redraw = () =>
      page.evaluate(() => {
        const { clawtrateFixture } = window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        };
        document
          .querySelector("dialog[open]")
          ?.dispatchEvent(new Event("cancel", { cancelable: true }));
        clawtrateFixture.setState((state) => {
          const key = "agent:otto:disk-space";
          const transcript = state.transcripts[key]!;
          const items = transcript.items.slice(0, 1);
          return {
            ...state,
            transcripts: { ...state.transcripts, [key]: { ...transcript, items } },
          };
        });
      });
    await redraw();
    await expect(card).toHaveCount(0);
    await expect(plus).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("new-bot")).toBeVisible();
    await redraw();
    await expect(page.getByTestId("new-bot")).toHaveCount(0);
    await settle(page);
    await expect(plus).toBeFocused();
  });

  test("F-075 F-089 #4730: focus moves to the field when a failed message's Delete or Resend goes, and from the working line to the line its run ends with", async ({
    page,
  }) => {
    await open(page, "send-failed", "&gateway=on");
    await page.getByTestId("outgoing").getByRole("button", { name: "Delete" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("outgoing")).toHaveCount(0);
    await expect(field(page)).toBeFocused();

    await open(page, "send-failed", "&gateway=on");
    await page.getByTestId("outgoing").getByRole("button", { name: "Resend" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("outgoing").getByRole("button", { name: "Resend" })).toHaveCount(
      0,
    );
    await expect(field(page)).toBeFocused();

    // The working line, which folds the run's actions with commands shown.
    await open(page, "run-working", "&commands=show");
    await page.getByTestId("status-line").focus();
    await setRun(page, { state: "completed", textComplete: true, endedAt: Date.now() });
    await expect(page.getByTestId("status-line")).toHaveCount(0);
    await expect(page.getByTestId("run-line").last().locator(":scope > summary")).toBeFocused();
  });

  test("F-282 F-072: with no run, Shift+F10 on Send opens its menu: Send and Start as new task", async ({
    page,
  }) => {
    await open(page, "composer");
    await field(page).fill("Start this somewhere new");
    await page.getByRole("button", { name: "Send", exact: true }).focus();
    await page.keyboard.press("Shift+F10");
    const menu = page.getByRole("menu", { name: "How to send" });
    await expect(menu.getByRole("menuitem")).toHaveText(
      ["Send↵", "Start as new task⇧⌘↵"].map(await keysIn(page)),
    );
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(announcer(page)).toHaveText("Started as a new task");
  });
});

test("F-467: Cmd/Ctrl+/ shows every keyboard shortcut; Escape closes the list and returns focus", async ({
  page,
}) => {
  await open(page, "composer");
  await field(page).focus();
  await page.keyboard.press("ControlOrMeta+/");
  const list = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(list).toBeFocused();
  const named = await keysIn(page);
  for (const keys of [
    "↵",
    "⇧↵",
    "⌥↵",
    "⇧⌘↵",
    "⌘↵",
    "⌘.",
    "Esc",
    "⌘J",
    "⌘I",
    "⌘L",
    "⌘F",
    "⇧⌘F",
    "⌘1–9",
    "⌥↑ ⌥↓",
    "⌃Tab",
    "⌘\\",
    "⌘,",
    "⌘/",
  ]) {
    await expect(list.locator("kbd", { hasText: named(keys) }).first()).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(field(page)).toBeFocused();
});

test.describe("access", () => {
  test("F-456: while a bot waits on the read tier, a note says this device can't see what it waits for", async ({
    page,
  }) => {
    await open(page, "read-wait", "&gateway=on");
    const note = page.getByTestId("read-only-wait");
    await expect(note).toContainText(
      "Otto is waiting for an approval or an answer. This device can't see it on a read-only connection.",
    );
    // Above the status line, which says what it can.
    const order = await page.evaluate(() => {
      const note = document.querySelector("[data-testid=read-only-wait]")!;
      const line = document.querySelector("[data-testid=status-line]")!;
      return note.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING;
    });
    expect(order).toBeTruthy();
    // The note asks for nothing.
    await expect(note.getByRole("button")).toHaveCount(0);
  });

  test("#4212: on the engine, a read-only device is told it can read a bot's approvals and questions but not answer them", async ({
    page,
  }) => {
    await open(page, "read-wait");
    await expect(page.getByTestId("read-only-wait")).toHaveText(
      "Otto is waiting for an approval or an answer. This device can read it but not answer it.",
    );
    const bar = page.getByRole("region", { name: "Access" });
    await expect(bar).toHaveText(
      "Read-only. You can follow Otto's work and read its approvals and questions here, but not answer them.",
    );
    await expect(bar.getByRole("button")).toHaveCount(0);
  });
});

test.describe("errors and resync", () => {
  test("#8425: a failure or time limit speaks through its alert alone, or the polite line without a card", async ({
    page,
  }) => {
    for (const ending of [
      { state: "failed", error: { message: "It ended.", kind: "other" } },
      { state: "stopped", turnLimit: 5 },
    ]) {
      await open(page, "run-working");
      await setRun(page, { ...ending, endedAt: Date.now() });
      await expect(page.getByTestId("turn-error")).toHaveRole("alert");
      await expect(announcer(page)).toBeEmpty();
    }
    await open(page, "run-working");
    await setRun(page, {
      state: "failed",
      endedAt: Date.now(),
      error: { message: "It never started.", kind: "not-started" },
    });
    await expect(announcer(page)).toHaveText("Otto couldn't finish");
    await expect(page.getByTestId("turn-error")).toHaveCount(0);
  });

  test("F-102: a failed turn shows its card; Dismiss folds it to a line that opens it again; Try again sends the message", async ({
    page,
  }) => {
    await open(page, "run-failed");
    const card = page.getByRole("group").filter({ hasText: "Otto couldn't finish this turn" });
    await expect(card).toContainText("The model provider is overloaded.");
    // A warning triangle, a bold title, the reason on its own line, and a round close button.
    await expect(card.locator(":scope > svg.icon")).toBeVisible();
    expect(
      Number(
        await card.locator(".turn-error-title").evaluate((el) => getComputedStyle(el).fontWeight),
      ),
    ).toBeGreaterThanOrEqual(600);
    await expect(card.locator(".turn-error-reason")).toHaveText(/overloaded/);
    const close = card.getByRole("button", { name: "Dismiss this error" });
    const round = await close.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      return Number.parseFloat(getComputedStyle(el).borderTopLeftRadius) >= rect.width / 2 - 0.5;
    });
    expect(round).toBe(true);
    await card.getByRole("button", { name: "Dismiss this error" }).click();
    await expect(card).toHaveCount(0);
    await page.getByTestId("turn-error-line").click();
    await expect(page.getByTestId("turn-error")).toBeVisible();
    await page.getByTestId("turn-error").getByRole("button", { name: "Try again" }).click();
    await expect(page.getByTestId("status-line")).toBeVisible();
  });

  test("F-301: a failure's Raw is not in the state the window holds until it is opened", async ({
    page,
  }) => {
    // The gateway's raw event: the engine keeps none.
    await open(page, "run-failed", "&gateway=on");
    const held = () =>
      page.evaluate(() =>
        JSON.stringify(
          (
            window as unknown as { clawtrateFixture: { getState: () => unknown } }
          ).clawtrateFixture.getState(),
        ),
      );
    // The event's own fields, such as its sequence number, are not in the state.
    expect(await held()).not.toContain('"seq":14');
    expect(await held()).toContain('"holds":"chat-event"');
  });

  test("F-301: Copy request ID puts exactly the request id that Raw shows on the clipboard, and says so", async ({
    page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await open(page, "run-failed", "&gateway=on");
    const card = page.getByTestId("turn-error");
    const raw = card.getByRole("button", { name: "Details" });
    await expect(raw).toHaveAttribute("aria-expanded", "false");
    await raw.click();
    await expect(raw).toHaveAttribute("aria-expanded", "true");
    const shown = (await card.getByTestId("request-id").textContent())!;
    expect(shown).toBe("b3f0c2a1-4d5e-4f60-8a71-92c3d4e5f607");
    // Raw is read when it is opened, and labelled as exactly what it holds.
    await expect(card.getByTestId("turn-error-raw")).toContainText(
      "The chat event that ended the turn",
    );
    await expect(card.getByTestId("run-raw")).toContainText('"errorKind": "provider"');
    await page.evaluate(() => navigator.clipboard.writeText("something else"));
    await card.getByRole("button", { name: "Copy request ID" }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(shown);
    await expect(page.getByTestId("card-announcer")).toHaveText("Copied request ID");
    // A failure Clawtrate decided itself has no request of its own to copy.
    await open(page, "run-turn-limit");
    await expect(page.getByTestId("turn-error")).toBeVisible();
    await expect(
      page.getByTestId("turn-error").getByRole("button", { name: "Copy request ID" }),
    ).toHaveCount(0);
  });

  test("F-301: when the clipboard refuses, Copy request ID selects the request ID in Details, with the failure read", async ({
    page,
  }) => {
    await open(page, "run-failed", "&gateway=on");
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { writeText: () => Promise.reject(new Error("denied")) },
      });
      document.execCommand = () => false;
    });
    const card = page.getByTestId("turn-error");
    await card.getByRole("button", { name: "Details" }).click();
    await card.getByRole("button", { name: "Copy request ID" }).click();
    await expect(page.getByTestId("card-announcer")).toHaveText(
      "Couldn't copy. The text is selected.",
    );
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toBe("b3f0c2a1-4d5e-4f60-8a71-92c3d4e5f607");
    // The failure itself is read too, as opening Raw reads it.
    await expect(card.getByTestId("run-raw")).toContainText('"errorKind": "provider"');
  });

  test("#3774: a failed reply leads with Try again; its request id and Copy request ID are behind Details", async ({
    page,
  }) => {
    // The gateway's request id: the engine's turn has none.
    await open(page, "run-failed", "&gateway=on");
    const card = page.getByTestId("turn-error");
    const actions = card.locator(".turn-error-actions button");
    await expect(actions).toHaveText(["Try again", "Get help", "Details"]);
    await expect(actions.first()).toHaveAttribute("data-variant", "primary");
    await expect(card.getByRole("button", { name: "Get help" })).not.toHaveAttribute(
      "data-variant",
      "primary",
    );
    await expect(card.getByRole("button", { name: "Copy request ID" })).toHaveCount(0);
    await card.getByRole("button", { name: "Details" }).click();
    const details = card.getByTestId("turn-error-raw");
    await expect(details.getByText("Request ID", { exact: true })).toBeVisible();
    await expect(details.getByRole("button", { name: "Copy request ID" })).toBeVisible();
  });

  test("F-100 F-296: a run stopped at its turn limit says what happened to the other bots' runs it started", async ({
    page,
  }) => {
    await open(page, "run-turn-limit", "&gateway=on");
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: ClawtrateState) => ClawtrateState) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              runs: transcript.runs.map((run) => ({
                ...run,
                omittedTools: 2,
                stoppedWith: {
                  helpers: 0,
                  bots: [],
                  uncertain: [],
                  refused: ["agent:marlow:main"],
                  unanswered: [],
                  followUps: [],
                  omitted: 0,
                  recipientsAsked: true,
                },
              })),
            },
          },
        };
      });
    });
    const card = page.getByTestId("turn-error");
    await expect(card).toContainText("turn reached its");
    await expect(card.getByTestId("stopped-with")).toHaveText(
      "The gateway refused to stop Marlow's run for this message.",
    );
    await expect(card).toContainText(
      "Some actions are no longer shown. Other bots' work may continue.",
    );
  });

  test("F-102: Try again sends the failed turn's message again with its files", async ({
    page,
  }) => {
    // The files this device still holds: on the engine, the engine sends its own record again.
    await open(page, "run-failed", "&gateway=on");
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            setState: (f: (s: ClawtrateState) => ClawtrateState) => void;
          };
        }
      ).clawtrateFixture;
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        return {
          ...state,
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              outbox: transcript.outbox.map((each) => ({
                ...each,
                attachments: [{ fileName: "backup.log", mimeType: "text/plain", sizeBytes: 900 }],
              })),
            },
          },
        };
      });
    });
    await page.getByTestId("turn-error").getByRole("button", { name: "Try again" }).click();
    const again = page.getByTestId("outgoing");
    await expect(again).toHaveCount(2);
    await expect(again.last()).toContainText("Can you check the backup log from last night too?");
    await expect(again.last()).toContainText("backup.log");
  });

  test("F-103 F-300: errors collect above the composer, each can be dismissed, and Clear all clears them", async ({
    page,
  }) => {
    await open(page, "stop-failed", "&gateway=on");
    const notices = page.getByRole("group", { name: "Notifications" }).getByRole("alert");
    await expect(notices).toHaveCount(1);
    await expect(notices).toContainText("Couldn't stop Otto.");
    await notices.getByRole("button", { name: "Dismiss" }).click();
    await expect(notices).toHaveCount(0);

    await open(page, "stop-failed", "&gateway=on");
    // A second error: a message too long for the gateway.
    await field(page).fill("x");
    await page.evaluate(() => {
      const fixture = (window as unknown as { clawtrateFixture: { invoke: unknown } })
        .clawtrateFixture as { invoke: (c: unknown) => Promise<unknown> };
      const original = fixture.invoke;
      fixture.invoke = (command: unknown) =>
        (command as { type: string }).type === "sendMessage"
          ? Promise.reject(new Error("The message is too long."))
          : original(command);
    });
    await page.keyboard.press("Enter");
    await expect(notices).toHaveCount(2);
    await expect(notices.last()).toContainText(
      "Couldn't send this message. The message is too long.",
    );
    await page.getByRole("button", { name: "Clear all" }).click();
    await expect(notices).toHaveCount(0);
  });

  test("#1313: a dismissed refusal of Stop stays away as Stop is pressed again, and the next one is said in the same words", async ({
    page,
  }) => {
    await open(page, "stop-failed", "&gateway=on");
    // A Stop from here waits for its answer: `answer` gives what the client then says of the run.
    await page.evaluate(() => {
      const fixture = (window as unknown as { clawtrateFixture: { send: unknown } })
        .clawtrateFixture as { send: (c: unknown) => Promise<unknown> };
      const original = fixture.send;
      fixture.send = (command: unknown) =>
        (command as { type: string }).type === "stopRun"
          ? new Promise(() => {})
          : original(command);
    });
    /** The run with a refusal that came at `at`, always in the same words, or with none. */
    const answer = (at: number | null) =>
      page.evaluate((at) => {
        const said = at === null ? { stopError: null } : { stopError: "Busy.", stopErrorAt: at };
        (
          window as unknown as {
            clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
          }
        ).clawtrateFixture.setState((state) => {
          const key = "agent:otto:disk-space";
          const transcript = state.transcripts[key]!;
          const runs = transcript.runs.map((run: Run) => ({ ...run, ...said }));
          return {
            ...state,
            transcripts: { ...state.transcripts, [key]: { ...transcript, runs } },
          };
        });
      }, at);
    const notice = page.getByRole("alert").filter({ hasText: "Couldn't stop Otto. Busy." });
    const dismiss = async () => {
      await expect(notice).toHaveCount(1);
      await notice.getByRole("button", { name: "Dismiss" }).click();
      await expect(notice).toHaveCount(0);
    };
    await answer(1);
    await dismiss();
    await page.getByTestId("stop").click();
    // The page has the old words until the client says they are over: they aren't said again.
    await expect(page.getByText("Stopping", { exact: true })).not.toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await answer(null);
    await expect(notice).toHaveCount(0);
    await answer(2);
    await dismiss();
    // Refused so fast that the page hears of the new refusal alone, never that the old one is over.
    await field(page).press("Escape");
    await answer(3);
    await expect(notice).toHaveCount(1);
  });

  test("#1313: a Stop no answer came to says the bot may still be working, and Try again stops that run, never a newer one", async ({
    page,
  }) => {
    await open(page, "stop-failed", "&gateway=on");
    const asked = await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      let id = "";
      fixture.setState((state) => {
        const [key, transcript] = Object.entries(state.transcripts).find(([, each]) =>
          each.runs.some((run: Run) => run.stopError !== null),
        )!;
        const run = transcript.runs.find((each: Run) => each.stopError !== null)!;
        id = run.id;
        const runs = [
          {
            ...run,
            stopError:
              "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
            stopUnconfirmed: true as const,
          },
          { ...run, id: "newer", stopError: null },
        ];
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...transcript, runs } } };
      });
      return id;
    });
    const notice = page.getByRole("group", { name: "Notifications" }).getByRole("alert");
    await expect(notice).toHaveCount(1);
    await expect(notice.locator(".shelf-text")).toHaveText(
      "Otto may still be working. Clawtrate couldn't confirm that it stopped.",
    );
    await notice.getByRole("button", { name: "Try again" }).click();
    const stopped = await page.evaluate(() =>
      (
        window as unknown as { clawtrateFixture: { sent: { type: string; runId?: string }[] } }
      ).clawtrateFixture.sent
        .filter((each) => each.type === "stopRun")
        .map((each) => each.runId),
    );
    expect(stopped).toEqual([asked]);
  });

  test("F-103: a notice belongs to its task: another task does not show it, and it is there on return", async ({
    page,
  }) => {
    await open(page, "composer");
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> };
        }
      ).clawtrateFixture;
      const original = fixture.invoke.bind(fixture);
      fixture.invoke = (command: unknown) =>
        (command as { type: string }).type === "sendMessage"
          ? Promise.reject(new Error("The message is too long."))
          : original(command);
    });
    await field(page).fill("Too long for the gateway");
    await page.keyboard.press("Enter");
    const notices = page.getByRole("group", { name: "Notifications" });
    await expect(notices.getByRole("alert")).toContainText("Couldn't send this message.");
    await page.getByTestId("task").filter({ hasText: "Weekly backup check" }).click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Weekly backup check" }),
    ).toBeVisible();
    await expect(page.getByRole("group", { name: "Notifications" })).toHaveCount(0);
    await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
    await expect(notices.getByRole("alert")).toContainText("Couldn't send this message.");
  });

  test("F-104: while the connection is lost nothing moves, the status line says what was last seen, and the composer is offline", async ({
    page,
  }) => {
    await open(page, "offline-send", "&gateway=on");
    await expect(page.locator(".app")).toHaveAttribute("data-connection", "lost");
    await expect(page.getByTestId("status-phrase")).toHaveText(
      // The default status line names the kind of work (conversation.md, 7.11).
      "Reconnecting. Last seen reading files",
    );
    const moving = await page.evaluate(() =>
      [...document.querySelectorAll(".presence, .presence svg, .status-phrase, .glyph")].some(
        (el) =>
          getComputedStyle(el).animationName !== "none" ||
          getComputedStyle(el, "::before").animationName !== "none",
      ),
    );
    expect(moving).toBe(false);
    await expect(page.locator(".status-elapsed")).toHaveCount(0);
    await expect(page.getByTestId("status-strip")).toContainText("Reconnecting");
  });

  test("F-104: back on the connection but not yet caught up, live work stays last seen until the task reloads", async ({
    page,
  }) => {
    await open(page, "run-working");
    const set = (patch: "drop" | "hello" | "loaded") =>
      page.evaluate((step) => {
        const fixture = (
          window as unknown as {
            clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
          }
        ).clawtrateFixture;
        fixture.setState((state) => {
          const key = "agent:otto:disk-space";
          if (step === "drop")
            return {
              ...state,
              connection: {
                ...state.connection,
                status: "reconnecting",
                retryAt: Date.now() + 4000,
              },
            };
          if (step === "hello")
            return {
              ...state,
              connection: {
                ...state.connection,
                status: "connected",
                retryAt: null,
                connectedAt: Date.now() + 5,
              },
              discovery: { ...state.discovery, status: "loading" },
            };
          return {
            ...state,
            discovery: { ...state.discovery, status: "ready" },
            transcripts: {
              ...state.transcripts,
              [key]: { ...state.transcripts[key]!, loadedAt: Date.now() + 10 },
            },
          };
        });
      }, patch);
    await set("drop");
    await expect(page.locator(".app")).toHaveAttribute("data-connection", "lost");
    await set("hello");
    await expect(page.getByTestId("status-strip")).toContainText("catching up");
    // Connected is not caught up: the run line stays last seen until the task reloads, but
    // nothing says the connection is down, and the composer sends (#592).
    await expect(page.locator(".app")).not.toHaveAttribute("data-connection", "lost");
    await expect(page.getByTestId("status-phrase")).toHaveText(
      // The default status line names the kind of work (conversation.md, 7.11).
      "Catching up. Last seen reading files",
    );
    await expect(page.locator(".status-elapsed")).toHaveCount(0);
    await expect(field(page)).toHaveAttribute("placeholder", "Message Otto");
    expect(
      await page
        .locator(".status-line .presence")
        .evaluate((el) => getComputedStyle(el, "::before").animationName),
    ).toBe("none");
    await set("loaded");
    await expect(page.getByTestId("status-strip")).toContainText("Synced");
    await expect(page.locator(".app")).not.toHaveAttribute("data-connection", "lost");
    // The default status line names the kind of work (conversation.md, 7.11).
    await expect(page.getByTestId("status-phrase")).toHaveText("Reading files");
    await expect(field(page)).toHaveAttribute("placeholder", "Message Otto");
  });

  test("F-107: after a reconnect the conversation catches up without showing a message twice", async ({
    page,
  }) => {
    // The gateway's catch-up, from its history.
    await open(page, "run-working", "&gateway=on");
    await expect(page.getByTestId("outgoing")).toHaveCount(1);
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, status: "reconnecting", retryAt: Date.now() + 4000 },
      }));
    });
    await expect(page.getByTestId("status-strip")).toContainText("Reconnecting");
    await page.evaluate(() => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: { setState: (f: (s: ClawtrateState) => ClawtrateState) => void };
        }
      ).clawtrateFixture;
      // History now holds the message: it leaves the outbox and the run is anchored to it.
      fixture.setState((state) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const sent = transcript.outbox[0]!;
        return {
          ...state,
          connection: { ...state.connection, status: "connected", connectedAt: Date.now() + 1 },
          transcripts: {
            ...state.transcripts,
            [key]: {
              ...transcript,
              loadedAt: Date.now() + 2,
              outbox: [],
              items: [
                ...transcript.items,
                {
                  id: "h-sent",
                  role: "user",
                  timestamp: Date.now(),
                  blocks: [{ kind: "text", text: sent.text }],
                  model: null,
                },
              ],
              runs: transcript.runs.map((run: Run) => ({
                ...run,
                messageId: null,
                anchorItemId: "h-sent",
              })),
            },
          },
        };
      });
    });
    await expect(page.getByTestId("status-strip")).toContainText("Synced");
    await expect(
      page.locator(".transcript").getByText("Can you check the backup log from last night too?"),
    ).toHaveCount(1);
    await expect(page.getByTestId("status-line")).toBeVisible();
    await settle(page);
  });
});

test.describe("the phone", () => {
  test.use(
    contextFor(
      SIZES.find((size) => size.phone)!,
      "light",
    ),
  );

  test("F-072: a conversation that is not on screen does not answer Cmd/Ctrl+Enter, Cmd/Ctrl+. or Cmd/Ctrl+J", async ({
    page,
  }) => {
    await open(page, "run-working");
    await field(page).fill("Not from the list");
    await page.getByRole("button", { name: "Back to bots" }).click();
    await expect(page.getByTestId("bot-list")).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.keyboard.press("ControlOrMeta+.");
    await page.waitForTimeout(200);
    await expect(page.getByTestId("outgoing")).toHaveCount(0);
    await expect(page.getByTestId("status-phrase")).not.toHaveText("Stopping…");
    // Back on the conversation: the draft was not sent.
    await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
    await expect(field(page)).toHaveValue("Not from the list");
  });

  test("F-072: under Settings the conversation does not answer Cmd/Ctrl+Enter", async ({
    page,
  }) => {
    await open(page, "composer");
    await field(page).fill("Not while Settings is open");
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settingsPage(page).first()).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.waitForTimeout(200);
    await page.keyboard.press("Escape");
    await expect(settingsPage(page)).toHaveCount(0);
    await expect(page.getByTestId("outgoing")).toHaveCount(0);
    await expect(field(page)).toHaveValue("Not while Settings is open");
  });

  test("F-061 F-282: the Send menu opens as a sheet from the foot of the screen with 52 px rows, from the mode word or a long press on Send, and Escape returns focus", async ({
    page,
  }) => {
    // The gateway's choice: on the engine a turn that takes steers offers no queue.
    await open(page, "run-working", "&gateway=on");
    await field(page).fill("Then look at the photos");
    await page.getByRole("button", { name: "How to send: Now" }).tap();
    const sheet = page.getByTestId("send-sheet");
    await expect(sheet.getByRole("menu", { name: "How to send" })).toBeVisible();
    const box = (await sheet.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(Math.round(box.x)).toBe(0);
    expect(Math.round(box.width)).toBe(viewport.width);
    expect(Math.round(box.y + box.height)).toBe(viewport.height);
    for (const item of await sheet.getByRole("menuitemradio").all())
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(52);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("button", { name: "How to send: Now" })).toBeFocused();

    // Touch and hold on Send opens the same sheet; the release does not send.
    const send = page.getByTestId("send");
    await send.dispatchEvent("pointerdown", { pointerType: "touch", isPrimary: true });
    await page.waitForTimeout(650);
    await send.dispatchEvent("pointerup", { pointerType: "touch", isPrimary: true });
    await send.dispatchEvent("click");
    await expect(sheet.getByRole("menuitemradio", { name: /Send when it's done/ })).toBeVisible();
    await expect(page.getByTestId("outgoing")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(send).toBeFocused();
    await expect(field(page)).toHaveValue("Then look at the photos");
  });

  test("F-068: every control in the composer and the shelf has at least a 44 px hit area on touch", async ({
    page,
  }) => {
    await open(page, "run-queued");
    await field(page).fill("Something to send");
    const sizes = await page.evaluate(() =>
      [
        ...document.querySelectorAll<HTMLElement>(
          ".composer-box button, .shelf-row button, .access-bar button",
        ),
      ]
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => {
          const rect = element.getBoundingClientRect();
          const after = getComputedStyle(element, "::after");
          const extended = after.content !== "none" && after.position === "absolute";
          return {
            name: element.getAttribute("aria-label") ?? element.textContent ?? "",
            width: Math.max(rect.width, extended ? Number.parseFloat(after.width) : 0),
            height: Math.max(rect.height, extended ? Number.parseFloat(after.height) : 0),
          };
        }),
    );
    expect(sizes.length).toBeGreaterThan(4);
    expect(sizes.filter((each) => each.width < 44 || each.height < 44)).toEqual([]);
  });

  test("F-480 F-654: a failed turn's Get help and Details stay on the same line at phone width", async ({
    page,
  }) => {
    await open(page, "not-run-computer-use-off");
    const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
    const box = async (name: string) => (await card.getByRole("button", { name }).boundingBox())!;
    await expect(card.getByRole("button", { name: "Details" })).toBeVisible();
    const [tryBox, putBox, helpBox, detailsBox] = await Promise.all([
      box("Try again"),
      box("Put back"),
      box("Get help"),
      box("Details"),
    ]);
    expect(Math.abs(tryBox.y - putBox.y)).toBeLessThanOrEqual(2);
    expect(Math.abs(helpBox.y - detailsBox.y)).toBeLessThanOrEqual(2);
    expect(detailsBox.x).toBeGreaterThan(helpBox.x);
    expect(helpBox.y).toBeGreaterThan(tryBox.y);
  });

  test("F-480 F-654 #2068: a failed turn's Details never stands alone on a line at phone width", async ({
    page,
  }) => {
    const phone = SIZES.find((size) => size.phone)!;
    for (const [scene, buttons] of [
      ["not-run-computer-use-off-request", ["Try again", "Put back", "Get help"]],
      ["run-failed", ["Try again", "Get help"]],
    ] as const) {
      await page.setViewportSize({ width: phone.width, height: phone.height });
      await open(page, scene);
      const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
      await expect(card.locator(".turn-error-actions button")).toHaveText([...buttons, "Details"]);
      expect(await quietAlone(card), scene).toEqual([]);
      await page.setViewportSize({ width: 320, height: 700 });
      await settle(page);
      expect(await quietAlone(card), scene).toEqual([]);
      // A column a little narrower than the pair needs, as larger text makes it (#2206): the pair
      // stays on one line rather than leaving Get help alone above Details.
      await card
        .locator(".turn-error-actions")
        .evaluate((actions) => (actions.style.maxWidth = "160px"));
      // Both read at one moment, as `quietAlone` reads them: the transcript can still scroll after
      // the step, and two reads apart would each see the pair at another height. Each must be
      // there and drawn: a hidden one would read a top of 0, as would the other.
      const [help, details] = await card.locator(".turn-error-actions").evaluate((actions) =>
        ["Get help", "Details"].map((name) => {
          const button = [...actions.querySelectorAll("button")].find(
            (each) => each.textContent?.trim() === name,
          );
          const box = button?.getBoundingClientRect();
          return box && box.width > 0 && box.height > 0 ? box.y : null;
        }),
      );
      expect(help, scene).not.toBeNull();
      expect(details, scene).not.toBeNull();
      expect(Math.abs(help! - details!), scene).toBeLessThanOrEqual(2);
    }
  });
});

/**
 * The buttons with no fill that share no line with a filled one: rule 8 of
 * docs/design/standard.md says a button with no fill on a card never stands alone.
 */
const quietAlone = (card: Locator) =>
  card.locator(".turn-error-actions button").evaluateAll((all) => {
    const buttons = all.map((button) => ({
      name: button.textContent ?? "",
      y: button.getBoundingClientRect().y,
      quiet: button.getAttribute("data-variant") === "quiet",
    }));
    return buttons
      .filter(
        (each) =>
          each.quiet && !buttons.some((other) => !other.quiet && Math.abs(other.y - each.y) <= 2),
      )
      .map((each) => each.name);
  });

test("F-480 F-654: a failed turn's actions stay on one line at desktop widths", async ({
  page,
}) => {
  await open(page, "not-run-computer-use-off");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  const buttons = card.locator(".turn-error-actions button");
  await expect(buttons).toHaveText(["Try again", "Put back", "Get help", "Details"]);
  for (const size of SIZES.filter((each) => !each.phone)) {
    await page.setViewportSize({ width: size.width, height: size.height });
    await settle(page);
    const boxes = await Promise.all([0, 1, 2, 3].map((i) => buttons.nth(i).boundingBox()));
    const ys = boxes.map((box) => box!.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(2);
  }
});

test("F-480 #988: an unknown reason is behind Details", async ({ page }) => {
  await open(page, "not-run-other", "&gateway=on");
  const card = page.getByTestId("turn-error");
  const raw = "The session is being moved to another machine. Try again in a minute.";
  await expect(card.getByText(raw, { exact: true })).toHaveCount(0);
  await expect(card.locator(".turn-error-actions button").nth(0)).toHaveText("Try again");
  await card.getByRole("button", { name: "Details" }).click();
  await expect(card.getByText(raw, { exact: true })).toBeVisible();
});

test("F-480 #988: Try again sends the message again, shown once and with no card while it goes", async ({
  page,
}) => {
  await open(page, "not-run-other", "&gateway=on");
  const card = page.getByTestId("turn-error");
  const mine = page.locator('.msg[data-role="user"]');
  const before = await mine.count();
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card).toHaveCount(0);
  await expect(mine).toHaveCount(before);
});

test("F-480 #988: Try again on a reply goes as the same reply", async ({ page }) => {
  await open(page, "not-run-other", "&gateway=on");
  type Fixture = {
    clawtrateFixture: {
      setState: (update: (state: ClawtrateState) => ClawtrateState) => void;
      getState: () => ClawtrateState;
    };
  };
  await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState((state) => {
      const key = "agent:otto:disk-space";
      const transcript = state.transcripts[key]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...transcript,
            outbox: transcript.outbox.map((each) => ({ ...each, replyToId: "msg-parent" })),
          },
        },
      };
    }),
  );
  const card = page.getByTestId("turn-error");
  await card.getByRole("button", { name: "Try again" }).click();
  const retried = await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture
      .getState()
      .transcripts["agent:otto:disk-space"]!.outbox.filter((each) => each.id.startsWith("retry_"))
      .map((each) => each.replyToId ?? null),
  );
  expect(retried).toEqual(["msg-parent"]);
});

test("F-480 #988: Try again comes back once its queued retry is cancelled", async ({ page }) => {
  await open(page, "not-run-other", "&gateway=on");
  const card = page.getByTestId("turn-error");
  const again = card.getByRole("button", { name: "Try again" });
  await again.click();
  await expect(card).toHaveCount(0);
  // The retry is cancelled before it left this device: nothing is on its way.
  await page.evaluate(() =>
    (
      window as unknown as {
        clawtrateFixture: { setState: (update: (state: ClawtrateState) => ClawtrateState) => void };
      }
    ).clawtrateFixture.setState((state) => {
      const key = "agent:otto:disk-space";
      const transcript = state.transcripts[key]!;
      const sent = transcript.outbox.filter((each) => each.status === "sending").map((m) => m.id);
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...transcript,
            outbox: transcript.outbox.map((each) =>
              sent.includes(each.id) ? { ...each, status: "cancelled" as const } : each,
            ),
            runs: transcript.runs.map((run) =>
              sent.includes(run.id) ? { ...run, state: "cancelled" as const } : run,
            ),
          },
        },
      };
    }),
  );
  await expect(again).toBeEnabled();
  // Pressed again, a new attempt starts under the same key.
  await again.click();
  await expect(card).toHaveCount(0);
});

test("F-480 #988: the card says its retry and setting belong to the previous gateway", async ({
  page,
}) => {
  await open(page, "not-run-computer-use-off");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  await expect(card.getByRole("button", { name: "Put back" })).toBeVisible();
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState: (update: (state: ClawtrateState) => ClawtrateState) => void;
        };
      }
    ).clawtrateFixture;
    fixture.setState(({ computerUseUndo: _, ...state }) => {
      const key = "agent:otto:disk-space";
      const transcript = state.transcripts[key]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...transcript,
            runs: transcript.runs.map((run) =>
              run.id === "run-live"
                ? {
                    ...run,
                    retryFiles: "gone",
                    retryGatewayChanged: true,
                    computerUseGatewayChanged: true,
                  }
                : run,
            ),
          },
        },
      };
    });
  });
  await expect(
    card.getByText(
      "This message went to a different gateway. Its files are no longer available to retry.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    card.getByText("The Computer Use setting belongs to the previous gateway.", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByRole("button", { name: /Try again|Put back|Turn off Computer Use/ }),
  ).toHaveCount(0);
});

test("F-075 #1175: a failed turn whose gateway was replaced says so, and offers no Try again", async ({
  page,
}) => {
  await open(page, "run-failed", "&gateway=on");
  const card = page.getByTestId("turn-error");
  await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
  await setRun(page, { retryGatewayChanged: true });
  await expect(
    card.getByText("This message went to a different gateway, so it can't be retried here.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("F-480 #988: Put back leaves at its expiry, and a read-back after a lost reply offers none", async ({
  page,
}) => {
  await open(page, "not-run-computer-use-off");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  const putBack = card.getByRole("button", { name: "Put back" });
  await expect(putBack).toBeVisible();
  type Fixture = {
    clawtrateFixture: { setState: (update: (state: ClawtrateState) => ClawtrateState) => void };
  };
  // The host refuses Put back after its week; the card stops offering it then too. The fixture's
  // clock is fixed, so it moves past the expiry before the card's timer reads it.
  const now = await page.evaluate(() => Date.now());
  await page.evaluate(
    (expiresAt) =>
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        computerUseUndo: { ...state.computerUseUndo!, expiresAt },
      })),
    now + 1500,
  );
  await page.clock.setFixedTime(now + 60_000);
  await expect(putBack).toHaveCount(0);
  // Past its week, a new change is the way back.
  await expect(card.getByRole("button", { name: "Turn it back on" })).toBeVisible();
  // A disable whose reply was lost, read back as off: what is true, and no Put back.
  await page.evaluate(() =>
    (window as unknown as Fixture).clawtrateFixture.setState(({ computerUseUndo: _, ...state }) => {
      const key = "agent:otto:disk-space";
      const transcript = state.transcripts[key]!;
      return {
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...transcript,
            runs: transcript.runs.map((run) =>
              run.id === "run-live" ? { ...run, computerUseReadback: "already-off" as const } : run,
            ),
          },
        },
      };
    }),
  );
  await expect(
    card.getByText("The Computer Use startup check is off on this gateway.", { exact: true }),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: /Put back|Turn off Computer Use/ })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("F-480 #988: with no receipt, Turn it back on is a new change that turns the check on", async ({
  page,
}) => {
  await open(page, "not-run-computer-use-unreceipted");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  await expect(
    card.getByText("The Computer Use startup check is off on this gateway.", { exact: true }),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: "Put back" })).toHaveCount(0);
  await page.evaluate(() => {
    const w = window as unknown as {
      sent: unknown[];
      clawtrateFixture: { invoke: (command: { type: string }) => unknown };
    };
    w.sent = [];
    const invoke = w.clawtrateFixture.invoke.bind(w.clawtrateFixture);
    w.clawtrateFixture.invoke = (command) => (w.sent.push(command), invoke(command));
  });
  const turnOn = card.getByRole("button", { name: "Turn it back on" });
  await turnOn.press("Enter");
  await expect(
    card.getByText("The Computer Use startup check is back on.", { exact: true }),
  ).toBeVisible();
  const sent = await page.evaluate(() => (window as unknown as { sent: unknown[] }).sent);
  expect(sent).toEqual([
    expect.objectContaining({ type: "changeNotRunComputerUse", restore: false, turnOn: true }),
  ]);
  await expect(turnOn).toHaveCount(0);
  const turnOff = card.getByRole("button", { name: "Turn off Computer Use on this gateway" });
  await expect(turnOff).toBeFocused();
});

test("F-480 #988: after Put back's week, Turn it back on turns the check on and the card says so", async ({
  page,
}) => {
  await open(page, "not-run-computer-use-off");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  await expect(card.getByRole("button", { name: "Put back" })).toBeVisible();
  type Fixture = {
    clawtrateFixture: { setState: (update: (state: ClawtrateState) => ClawtrateState) => void };
  };
  const now = await page.evaluate(() => Date.now());
  await page.evaluate(
    (expiresAt) =>
      (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
        ...state,
        computerUseUndo: { ...state.computerUseUndo!, expiresAt },
      })),
    now + 1500,
  );
  await page.clock.setFixedTime(now + 60_000);
  const turnOn = card.getByRole("button", { name: "Turn it back on" });
  await turnOn.click();
  await expect(
    card.getByText("The Computer Use startup check is back on.", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText("The Computer Use startup check is off on this gateway.", { exact: true }),
  ).toHaveCount(0);
  await expect(turnOn).toHaveCount(0);
});

test("F-480 #988: a message held for its files' gateway says why, and Send goes only where the files can", async ({
  page,
}) => {
  await open(page, "not-sent-another-gateway", "&gateway=on");
  const kept = page.getByTestId("shelf-row");
  await expect(kept).toContainText(
    "Not sent It was written for another gateway, so its files stay on this device. Send it once you're connected to that gateway again.",
  );
  await expect(kept.getByRole("button", { name: "Send" })).toBeVisible();
  await expect(kept.getByRole("button", { name: "Remove" })).toBeVisible();
  await open(page, "not-sent-files-unavailable", "&gateway=on");
  const gone = page.getByTestId("shelf-row");
  await expect(gone).toContainText(
    "Not sent Clawtrate couldn't tell which gateway its files were for, so it didn't send them. To send it, attach them to a new message.",
  );
  // Its files are gone: Send could only fail.
  await expect(gone.getByRole("button", { name: "Send" })).toHaveCount(0);
  await expect(gone.getByRole("button", { name: "Remove" })).toBeVisible();
});

test("F-480 #988: a Turn it back on the gateway refuses leaves the card off and says so", async ({
  page,
}) => {
  await open(page, "not-run-computer-use-unreceipted");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke: (command: { type: string; turnOn?: boolean }) => unknown };
      }
    ).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "changeNotRunComputerUse" && command.turnOn
        ? Promise.resolve("refused")
        : invoke(command);
  });
  const turnOn = card.getByRole("button", { name: "Turn it back on" });
  await turnOn.click();
  await expect(
    card.getByText("The gateway refused the Computer Use change.", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText("The Computer Use startup check is off on this gateway.", { exact: true }),
  ).toBeVisible();
  await expect(turnOn).toBeVisible();
  await expect(card.getByRole("button", { name: /Turn off Computer Use/ })).toHaveCount(0);
});

test("F-480 #988: below admin, the card says where the check can be turned back on", async ({
  page,
}) => {
  await open(page, "not-run-computer-use-unreceipted-access");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  await expect(
    card.getByText("A device with full control of the gateway can turn it back on.", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: /Turn it back on|Put back/ })).toHaveCount(0);
});

test("F-480 #988: a Put back the gateway refuses says so, and Put back stays", async ({ page }) => {
  await open(page, "not-run-computer-use-off");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  const putBack = card.getByRole("button", { name: "Put back" });
  await expect(putBack).toBeVisible();
  // The host answers `refused` and keeps the undo, as it does for CONFLICT or FORBIDDEN.
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: { invoke: (command: { type: string; restore?: boolean }) => unknown };
      }
    ).clawtrateFixture;
    const invoke = fixture.invoke.bind(fixture);
    fixture.invoke = (command) =>
      command.type === "changeNotRunComputerUse" && command.restore
        ? Promise.resolve("refused")
        : invoke(command);
  });
  await putBack.click();
  await expect(
    card.getByText("The gateway refused the Computer Use change.", { exact: true }),
  ).toBeVisible();
  await expect(
    card.getByText("The Computer Use startup check is off on this gateway.", { exact: true }),
  ).toBeVisible();
  await expect(putBack).toBeVisible();
});

test("F-480 #988: after a repeated Computer Use timeout the card can turn it off and put it back", async ({
  page,
}) => {
  await open(page, "not-run-computer-use-repeat");
  const card = page.locator('[data-testid="turn-error"][data-run="run-live"]');
  await expect(card).toContainText(
    "This happened on the previous attempt too. Sending again is unlikely to help.",
  );
  await expect(
    card.getByText(
      "This skips the Computer Use check at startup and automatic installation. Native tools set up separately can still work.",
      { exact: true },
    ),
  ).toBeVisible();
  const actions = card.locator(".turn-error-actions button");
  await expect(actions.nth(0)).toHaveText("Turn off Computer Use on this gateway");
  await expect(actions.nth(1)).toHaveText("Try again");
  await actions.nth(0).press("Enter");
  await expect(
    card.getByText("The Computer Use startup check is off on this gateway.", { exact: true }),
  ).toBeVisible();
  await expect(actions.nth(0)).toHaveText("Try again");
  await expect(actions.nth(0)).toBeFocused();
  await card.getByRole("button", { name: "Put back" }).press("Enter");
  await expect(card.getByText("The previous Computer Use setting is back.")).toBeVisible();
  await expect(actions.nth(0)).toBeFocused();
});
