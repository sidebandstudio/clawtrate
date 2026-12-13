// A writable chat on this Mac's engine while its connection comes back (#2569), dark, at 1440 and at
// phone width: the composer stays with its draft, focus and caret, Send waits with its reason, and
// no read-only words show. Nothing is sent by any route until the connection is back, this chat's
// catch-up has come, and Send is pressed, once. A real read-only host, an ended session, another
// engine and a gateway are unchanged. The connection is the engine's as its client folds it.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import { contextFor, expect, openFixture, OTTO_DISK, picture, SIZES } from "./fixture.ts";

const KEY = "agent:otto:disk-space";
const HOLD = "You can send when this chat finishes syncing.";
const DRAFT = "Can you check the disk again tonight";
const READ_ONLY = /Read-only/;

type Fixture = {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
  sent: { type: string }[];
};

const fixture = (page: Page, change: (state: ClawtrateState) => ClawtrateState) =>
  page.evaluate(
    (source) =>
      (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.setState(
        new Function(`return ${source}`)() as (state: ClawtrateState) => ClawtrateState,
      ),
    change.toString(),
  );

/** What was asked to go out: a message, a steer or queue, a new task. */
const submissions = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent
      .map((each) => each.type)
      .filter((type) => /^(sendMessage|steerRun|queueMessage|createTask|newTask)/.test(type)),
  );

/** Otto's chat on this Mac's engine, writable, with the panel closed. */
async function onEngine(page: Page, scene = "main") {
  await openFixture(page, `scene=${scene}&${OTTO_DISK}&access=admin&panel=closed`);
  await fixture(page, (state) => ({
    ...state,
    // As the engine client folds it: no scopes asked for, so offline asks nothing itself.
    connection: {
      ...state.connection,
      engine: true as const,
      computer: "this Mac",
      requestedScopes: [],
    },
  }));
  await expect(page.getByTestId("composer-input")).toBeVisible();
}

/** The engine connection drops and starts coming back. */
const drop = (page: Page) =>
  fixture(page, (state) => ({
    ...state,
    connection: { ...state.connection, status: "reconnecting" as const, retryAt: null },
  }));

/** The same engine says welcome again: connected, its follow of the open task not yet answered. */
const welcomeBack = (page: Page) =>
  fixture(page, (state) => {
    const at = Date.now();
    const key = "agent:otto:disk-space";
    return {
      ...state,
      connection: { ...state.connection, status: "connected" as const, connectedAt: at },
      transcripts: {
        ...state.transcripts,
        [key]: { ...state.transcripts[key]!, behind: true as const },
      },
    };
  });

/** The open task's follow is answered, with nothing new in it. */
const caughtUp = (page: Page) =>
  fixture(page, (state) => {
    const key = "agent:otto:disk-space";
    const { behind: _behind, ...transcript } = state.transcripts[key]!;
    return {
      ...state,
      transcripts: { ...state.transcripts, [key]: { ...transcript, loadedAt: Date.now() + 1 } },
    };
  });

const field = (page: Page) => page.getByTestId("composer-input");
const send = (page: Page) => page.getByTestId("send");

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone")) {
  test.describe(`a chat on this Mac's engine reconnecting, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("F-287: the composer stays with its draft and Send waits, with no read-only words", async ({
      page,
    }) => {
      await onEngine(page);
      await field(page).fill(DRAFT);
      // The caret inside the words, as a person leaves it while thinking.
      await field(page).evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(10, 14));
      await drop(page);
      await expect(page.locator(".status-strip")).toContainText("Reconnecting");
      await expect(field(page)).toBeVisible();
      await expect(field(page)).toHaveValue(DRAFT);
      await expect(field(page)).toBeFocused();
      expect(
        await field(page).evaluate((input: HTMLTextAreaElement) => [
          input.selectionStart,
          input.selectionEnd,
        ]),
      ).toEqual([10, 14]);
      await expect(page.getByText(READ_ONLY)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Request access" })).toHaveCount(0);
      await expect(send(page)).toBeDisabled();
      await expect(send(page)).toHaveAccessibleDescription(HOLD);
      await expect(field(page)).toHaveAccessibleDescription(HOLD);
      await expect(field(page)).not.toHaveAttribute("placeholder", /reconnect/i);
      // Editing goes on while it reconnects.
      await field(page).press("End");
      await page.keyboard.type(", please");
      await expect(field(page)).toHaveValue(`${DRAFT}, please`);
      await picture(page, `reconnect-composer-dark-${size.name}.png`);
    });
  });
}

test.describe("a chat on this Mac's engine reconnecting", () => {
  test.use(contextFor(SIZES.find(({ name }) => name === "1440")!));

  test("F-287: no route sends while it reconnects or catches up; Send then sends once", async ({
    page,
  }) => {
    await onEngine(page);
    await field(page).fill(DRAFT);
    await drop(page);
    // Every way a message goes out, while offline.
    await field(page).press("Enter");
    await field(page).press("Alt+Enter");
    await field(page).press("ControlOrMeta+Shift+Enter");
    await send(page).click({ force: true });
    // Each item of its menu (send now, steer, queue, Start as new task) asks nothing either.
    const menu = page.getByRole("menu", { name: "How to send" });
    await send(page).click({ button: "right", force: true });
    const count = await menu.getByRole("menuitem").count();
    expect(count).toBeGreaterThan(0);
    for (let at = 0; at < count; at += 1) {
      if (!(await menu.isVisible())) await send(page).click({ button: "right", force: true });
      await menu.getByRole("menuitem").nth(at).click();
    }
    expect(await submissions(page)).toEqual([]);
    await expect(field(page)).toHaveValue(DRAFT);
    await expect(page.locator(".status-strip")).toContainText("Reconnecting");
    // Back, but this chat's catch-up hasn't come: still held, still nothing sent.
    await welcomeBack(page);
    await expect(page.locator(".status-strip")).toContainText("catching up");
    await expect(send(page)).toBeDisabled();
    await expect(send(page)).toHaveAccessibleDescription(HOLD);
    await field(page).press("Enter");
    expect(await submissions(page)).toEqual([]);
    // Caught up: Send as usual, the strip no longer catching up, and nothing sent by itself.
    await caughtUp(page);
    await expect(page.locator(".status-strip")).not.toContainText("catching up");
    await expect(page.locator(".status-strip")).not.toContainText("Reconnecting");
    await expect(send(page)).toBeEnabled();
    await expect(field(page)).not.toHaveAccessibleDescription(HOLD);
    await expect(field(page)).toHaveValue(DRAFT);
    expect(await submissions(page)).toEqual([]);
    await send(page).click();
    await expect.poll(() => submissions(page)).toEqual(["sendMessage"]);
    await expect(field(page)).toHaveValue("");
  });

  test("F-287: a running turn's steer and queue wait too", async ({ page }) => {
    await onEngine(page, "run-working");
    await field(page).fill("Also look at the logs");
    await drop(page);
    await field(page).press("Enter");
    await field(page).press("Alt+Enter");
    expect(await submissions(page)).toEqual([]);
    await expect(field(page)).toHaveValue("Also look at the logs");
  });

  test("F-287: a read-only host keeps its read-only bar, reconnecting or not", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=read&panel=closed`);
    await fixture(page, (state) => ({
      ...state,
      // As the engine client folds it: no scopes asked for, so offline asks nothing itself.
      connection: {
        ...state.connection,
        engine: true as const,
        computer: "this Mac",
        requestedScopes: [],
      },
    }));
    await expect(page.getByText(READ_ONLY)).toBeVisible();
    await drop(page);
    await expect(page.getByText(READ_ONLY)).toBeVisible();
    await expect(field(page)).toHaveCount(0);
  });

  test("F-287: an ended session and another engine get no held composer", async ({ page }) => {
    await onEngine(page);
    await field(page).fill(DRAFT);
    await fixture(page, (state) => ({
      ...state,
      connection: {
        ...state.connection,
        status: "reconnecting" as const,
        retryAt: null,
        error: {
          code: "DEVICE_SESSION_ENDED",
          message: "This device was removed on that machine.",
          hint: null,
        },
      },
    }));
    await expect(field(page)).toHaveCount(0);
    expect(await submissions(page)).toEqual([]);
  });

  test("F-287: another engine at the same address never shows this engine's draft", async ({
    page,
  }) => {
    await onEngine(page);
    const first = await page.evaluate(
      () =>
        (
          window as unknown as {
            clawtrateFixture: { getState(): ClawtrateState };
          }
        ).clawtrateFixture.getState().connection.gatewayId,
    );
    await field(page).fill(DRAFT);
    await drop(page);
    await expect(field(page)).toHaveValue(DRAFT);
    // A different engine answers at the same address, writable, its task under the same key.
    await fixture(page, (state) => ({
      ...state,
      connection: {
        ...state.connection,
        status: "connected" as const,
        gatewayId: "another-engine",
        connectedAt: Date.now(),
      },
    }));
    await expect(field(page)).toBeVisible();
    await expect(field(page)).toHaveValue("");
    // The first engine back: its draft is still its own.
    await page.evaluate((id) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: { ...state.connection, gatewayId: id },
      }));
    }, first);
    await expect(field(page)).toHaveValue(DRAFT);
    expect(KEY).toBe("agent:otto:disk-space");
  });

  test("F-287: on a gateway, a drop is as before", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
    await field(page).fill(DRAFT);
    await drop(page);
    await expect(page.getByText(HOLD)).toHaveCount(0);
    await expect(send(page)).not.toHaveAccessibleDescription(HOLD);
  });
});
