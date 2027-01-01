// A sent message whose connection was lost before its answer, dark, at 1440 and at phone width: what
// its row says while it waits and goes again, with Take back while it waits; the box, free for the
// next message meanwhile; and the original message kept apart until its engine answers.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState, OutgoingMessage } from "../packages/core/src/index.ts";
import { onEngine } from "./link-chips-helpers.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const KEY = "agent:otto:disk-space";
const TEXT = "Also keep anything from this month.";

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  invoke(command: unknown): Promise<unknown>;
  send(command: unknown): Promise<unknown>;
};
type Kept = { clawtrateFixture: Fixture; asked: unknown[]; ends: ((error: Error) => void)[] };

const field = (page: Page) => page.getByTestId("composer-input");
const outgoing = (page: Page) => page.getByTestId("outgoing");
const notices = (page: Page) => page.locator(".composer-shelf [role=alert]");

/** The chat with one message of this device's on its way, as the engine-client shows it. */
async function going(page: Page, carried?: OutgoingMessage["carried"]) {
  await page.evaluate(
    ({ key, text, carried }) => {
      const { clawtrateFixture } = window as unknown as Kept;
      clawtrateFixture.setState((state) => ({
        ...state,
        transcripts: {
          ...state.transcripts,
          [key]: {
            ...state.transcripts[key]!,
            outbox: [
              {
                ...{ id: "sending:1", text, mode: "new", status: "sending", runId: null },
                ...{ messageSeq: null, leftAt: null, createdAt: 0, error: null, attachments: [] },
                onItsWay: true,
                ...(carried && { carried }),
              },
            ],
          },
        },
      }));
    },
    { key: KEY, text: TEXT, carried },
  );
}

/** Every message sent waits for its answer until `end` gives it one. */
async function unanswered(page: Page) {
  await page.evaluate(() => {
    const kept = window as unknown as Kept;
    kept.asked = [];
    kept.ends = [];
    const { clawtrateFixture: fixture } = kept;
    const original = fixture.invoke.bind(fixture);
    fixture.invoke = (command) => {
      const { type } = command as { type: string };
      if (type === "findSent") return Promise.resolve({ found: "unsure" });
      if (type !== "sendMessage") return original(command);
      kept.asked.push((command as { text: string }).text);
      return new Promise((_resolve, reject) => kept.ends.push(reject));
    };
  });
}

/** The `at`th message sent comes back, as the engine-client gives it back. */
const end = (page: Page, at: number, message: string, kind?: string) =>
  page.evaluate(
    ({ at, message, kind }) =>
      (window as unknown as Kept).ends[at]!(
        Object.assign(new Error(message), kind === undefined ? {} : { kind }),
      ),
    { at, message, kind },
  );

/** A message for another bot that came back waits in the chat while other words are in the box. */
async function waitsBesideOther(page: Page) {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
  await onEngine(page);
  await unanswered(page);
  await field(page).fill("First");
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("");
  await field(page).fill("Typed since");
  // Beside the one on its way, as another window of the app leaves it.
  await page.evaluate((text) => {
    const start = "clawtrate.draft-sending.";
    const first = Object.keys(localStorage).find((name) => name.startsWith(start))!;
    const send = JSON.parse(localStorage.getItem(first)!) as object;
    const name = first.replace(/[^|]*$/, "waits-1");
    const waits = {
      ...send,
      ...{ id: "waits-1", at: 1, emptied: true, text },
      handTo: { botId: "juniper", name: "Juniper", insert: "@Juniper" },
      said: {
        title: "Couldn't send this message.",
        reason: "The connection was lost. Your message is back here.",
      },
    };
    localStorage.setItem(name, JSON.stringify(waits));
    window.dispatchEvent(new StorageEvent("storage", { key: name }));
  }, TEXT);
}

/** A real tap on a button of a message's row, `down` of the way from its top to its bottom. */
async function tap(page: Page, row: Locator, name: string, down: number) {
  const box = (await row.getByRole("button", { name }).boundingBox())!;
  await page.touchscreen.tap(box.x + box.width / 2, box.y + down * box.height);
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`A message whose connection was lost at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#5864: its row says that it waits, with Take back, and then that it goes again", async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      await onEngine(page, "reconnecting");
      await going(page, "waiting");
      await expect(outgoing(page)).toContainText("Send unconfirmed");
      const takeBack = outgoing(page).getByRole("button", { name: "Take back" });
      await expect(takeBack).toBeEnabled();
      await picture(page, `lost-send-waits-dark-${size.name}.png`);

      await onEngine(page);
      await going(page, "again");
      await expect(outgoing(page)).toContainText("Sending again…");
      await expect(takeBack).toHaveCount(0);
      await picture(page, `lost-send-again-dark-${size.name}.png`);
    });

    test("#5864: an unconfirmed message stays separate from what was typed since", async ({
      page,
    }) => {
      await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
      await onEngine(page);
      await unanswered(page);
      await field(page).fill(TEXT);
      await field(page).press("Enter");
      await expect(field(page)).toHaveValue("");
      await field(page).fill("Typed since");
      await end(
        page,
        0,
        "It may have arrived. Look in the chat before you send it again.",
        "send-unsure",
      );
      const row = page.getByTestId("waiting-send");
      await expect(row).toContainText(TEXT);
      await expect(row).toContainText("Clawtrate is checking whether it arrived.");
      await expect(row.getByRole("button", { name: "Copy" })).toBeEnabled();
      await expect(notices(page)).toHaveCount(0);
      await expect(field(page)).toHaveValue("Typed since");
      await picture(page, `lost-send-back-dark-${size.name}.png`);
    });

    test("#5864: one for another bot stands in the chat with why while other words are in the box, and goes in once it is empty", async ({
      page,
    }) => {
      await waitsBesideOther(page);
      const row = page.getByTestId("waiting-send");
      await expect(row).toContainText("Goes to Juniper");
      await expect(row).toContainText("The connection was lost.");
      await expect(row).toContainText("It goes back to the message box once that's empty.");
      await expect(row).not.toContainText("Your message is back here.");
      for (const name of ["Copy", "Delete"])
        await expect(row.getByRole("button", { name })).toBeEnabled();
      await expect(field(page)).toHaveValue("Typed since");
      await picture(page, `lost-send-waiting-dark-${size.name}.png`);
      await field(page).fill("");
      await expect(row).toHaveCount(0);
      await expect(field(page)).toHaveValue(TEXT);
    });
  });
}

test.describe("A message that came back, on a phone", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "phone")!));

  test("#9076: a tap anywhere on Copy copies the message, and only one on Delete deletes it", async ({
    page,
  }) => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    await waitsBesideOther(page);
    const row = page.getByTestId("waiting-send");
    for (const down of [0.05, 0.25, 0.5, 0.75, 0.95]) {
      await page.evaluate(() => navigator.clipboard.writeText("before the tap"));
      await tap(page, row, "Copy", down);
      const copied = () => page.evaluate(() => navigator.clipboard.readText());
      await expect.poll(copied, `tapped ${down} of the way down`).toBe(TEXT);
      await expect(row).toHaveCount(1);
      // A tap while the check shows could count as the second of two, which Delete ignores.
      await expect(row.locator(".copy-face-check")).toHaveCount(0);
    }
    await tap(page, row, "Delete", 0.05);
    await expect(row).toHaveCount(0);
  });

  test("#9076: a tap anywhere on Resend sends it again, and only one on Delete deletes it", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await going(page);
    await page.evaluate((key) => {
      const kept = window as unknown as Kept;
      kept.asked = [];
      kept.clawtrateFixture.send = (command) => {
        kept.asked.push((command as { type: string }).type);
        return Promise.resolve();
      };
      kept.clawtrateFixture.setState((state) => {
        const open = state.transcripts[key]!;
        const outbox = open.outbox.map(({ onItsWay: _gone, ...each }) => ({
          ...each,
          status: "unconfirmed" as const,
        }));
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...open, outbox } } };
      });
    }, KEY);
    await expect(outgoing(page)).toContainText("its history doesn't show it");
    const asked = () => page.evaluate(() => (window as unknown as Kept).asked);
    const again: string[] = [];
    for (const down of [0.05, 0.25, 0.5, 0.75, 0.95]) {
      await tap(page, outgoing(page), "Resend", down);
      again.push("retryMessage");
      await expect.poll(asked, `tapped ${down} of the way down`).toEqual(again);
    }
    await tap(page, outgoing(page), "Delete", 0.05);
    await expect.poll(asked).toEqual([...again, "deleteMessage"]);
  });
});

test.describe("A message whose connection was lost", () => {
  test.use(contextFor(SIZES[0]!));

  test("#5864: with no answer for five seconds, its row says that it is still sending, with Take back", async ({
    page,
  }) => {
    await page.clock.install();
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await onEngine(page);
    await going(page);
    await expect(outgoing(page)).toBeVisible();
    await expect(outgoing(page)).not.toContainText("Still sending…");
    await page.clock.runFor(5_000);
    await expect(outgoing(page)).toContainText("Still sending…");
    await expect(outgoing(page).getByRole("button", { name: "Take back" })).toBeEnabled();
  });

  test("#5864: the box is free while the first message waits, and the next one is sent after it", async ({
    page,
  }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await onEngine(page);
    await unanswered(page);
    for (const text of ["First", "Second"]) {
      await field(page).fill(text);
      await field(page).press("Enter");
      await expect(field(page)).toHaveValue("");
    }
    await expect(notices(page)).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as Kept).asked)).toEqual([
      "First",
      "Second",
    ]);
  });

  test("#5864: taken back, its words are in the box again and it says so", async ({ page }) => {
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await onEngine(page);
    await unanswered(page);
    await field(page).fill(TEXT);
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("");
    await end(page, 0, "", "send-taken-back");
    await expect(field(page)).toHaveValue(TEXT);
    await expect(notices(page).locator(".shelf-text")).toHaveText("Message taken back.");
  });

  test("#5864: words that come back while Routines is open say why once the chat is, also after a restart, until they are changed", async ({
    page,
  }) => {
    const reason = "The connection was lost. Your message is back here.";
    await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
    await onEngine(page);
    await unanswered(page);
    await field(page).fill(TEXT);
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("");
    await page.getByRole("button", { name: "Routines", exact: true }).click();
    await expect(field(page)).toHaveCount(0);
    await end(page, 0, reason);
    await page.getByTestId("task").filter({ hasText: "Disk almost full" }).click();
    await expect(field(page)).toHaveValue(TEXT);
    await expect(notices(page)).toHaveText(`Couldn't send this message. ${reason}`);
    await page.reload();
    await onEngine(page);
    await expect(field(page)).toHaveValue(TEXT);
    await expect(notices(page)).toHaveText(`Couldn't send this message. ${reason}`);
    await field(page).press("End");
    await field(page).pressSequentially(" Thanks");
    await expect(notices(page)).toHaveCount(0);
  });
});
