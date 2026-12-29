// A writable chat on this Mac's engine while its connection comes back (#2569), dark, at 1440 and at
// phone width: the composer stays with its draft, focus and caret, Send waits with its reason, and
// no read-only words show. Nothing is sent by any route until the connection is back, this chat's
// catch-up has come, and Send is pressed, once. A real read-only host, an ended session, another
// engine and a gateway are unchanged. The connection is the engine's as its client folds it.
import { test, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/index.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const AWAY = "Can't reach this bot's computer right now.";
const AFTER_RESTART = "You can keep writing. Sending works again after the restart.";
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

/** Every command the window has sent the host so far: what a press asked to go out, by type. */
const commands = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.sent.map(
      (each) => each.type,
    ),
  );

/**
 * What keeps the window's own view, never a press of the chat: opening and closing a task, marking
 * it read, reading accounts as Settings opens, keeping the reader's place.
 */
const VIEW = new Set(["openSession", "closeSession", "markTask", "refreshAccounts", "keepPlace"]);

/** What the window sent since `from` commands, the view's own aside: while held, nothing at all. */
const sentSince = async (page: Page, from: number) =>
  (await commands(page)).slice(from).filter((type) => !VIEW.has(type));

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
      gatewayRequestedScopes: [],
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

/** Presses `press` in `scene` while held, and says what the window sent meanwhile. */
async function heldPress(
  page: Page,
  scene: string,
  press: () => Promise<void>,
  before?: () => Promise<void>,
) {
  await onEngine(page, scene);
  await before?.();
  const from = (await commands(page)).length;
  await drop(page);
  await expect(page.locator(".status-strip")).toContainText("Connecting to this Mac…");
  await press();
  // The engine comes back: what was pressed while it was away doesn't go by itself.
  await welcomeBack(page);
  return sentSince(page, from);
}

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
      await expect(page.locator(".status-strip")).toContainText("Connecting to this Mac…");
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
      await expect(
        page.getByTestId("composer").getByText(AWAY).filter({ visible: true }),
      ).toBeVisible();
      await expect(send(page)).toHaveAccessibleDescription(AWAY);
      await expect(field(page)).toHaveAccessibleDescription(AWAY);
      await expect(field(page)).not.toHaveAttribute("placeholder", /reconnect/i);
      // Editing goes on while it reconnects. End stops at the first line if the
      // chosen typeface wraps the draft, so place the caret after the last word.
      await field(page).evaluate((input: HTMLTextAreaElement) =>
        input.setSelectionRange(input.value.length, input.value.length),
      );
      await page.keyboard.type(", please");
      await expect(field(page)).toHaveValue(`${DRAFT}, please`);
      await picture(page, `reconnect-composer-dark-${size.name}.png`);
    });

    test("#6007: while another computer's engine restarts, the line at the box and Send say that sending works again after it, and else that it can't be reached", async ({
      page,
    }) => {
      await onEngine(page);
      await fixture(page, (state) => ({
        ...state,
        connection: {
          ...state.connection,
          computer: "Devbox",
          scopes: ["read", "operate", "manage"],
        },
      }));
      await field(page).fill(DRAFT);
      const from = (await commands(page)).length;
      await fixture(page, (state) => ({
        ...state,
        engineUpdate: { phase: "restarting" as const },
        connection: { ...state.connection, status: "reconnecting" as const, retryAt: null },
      }));
      await expect(page.locator(".status-strip")).toContainText("Restarting Clawtrate on Devbox…");
      const said = (words: string) =>
        page.getByTestId("composer").getByText(words).filter({ visible: true });
      await expect(said(AFTER_RESTART)).toHaveCount(1);
      await expect(send(page)).toBeDisabled();
      await expect(send(page)).toHaveAccessibleDescription(AFTER_RESTART);
      await expect(page.getByText(AWAY)).toHaveCount(0);
      // Its promise: writing goes on, and nothing goes out by itself.
      await field(page).press("End");
      await page.keyboard.type(", please");
      await field(page).press("Enter");
      await expect(field(page)).toHaveValue(/, please/);
      // The same wait with no restart known.
      await fixture(page, (state) => {
        const { engineUpdate: _engineUpdate, ...rest } = state;
        return rest;
      });
      await expect(said(AWAY)).toHaveCount(1);
      await expect(send(page)).toHaveAccessibleDescription(AWAY);
      await expect(page.getByText(AFTER_RESTART)).toHaveCount(0);
      expect(await sentSince(page, from)).toEqual([]);
      await fixture(page, (state) => ({
        ...state,
        connection: { ...state.connection, status: "connected" as const, connectedAt: Date.now() },
      }));
      await caughtUp(page);
      await expect(send(page)).toBeEnabled();
    });

    test("F-287: an approval waits for the machine without calling the chat read-only", async ({
      page,
    }) => {
      await onEngine(page, "run-waiting");
      const card = page.getByTestId("approval-card");
      const allow = card.getByRole("button", { name: "Allow", exact: true });
      const deny = card.getByRole("button", { name: "Don't allow" });
      await expect(allow).toBeEnabled();
      const from = (await commands(page)).length;
      await drop(page);
      await expect(page.locator(".status-strip")).toContainText("Connecting to this Mac…");
      await expect(page.getByTestId("read-only-wait")).toHaveCount(0);
      await expect(allow).toBeDisabled();
      await expect(deny).toBeDisabled();
      await expect(page.getByText(AWAY, { exact: true }).filter({ visible: true })).toHaveCount(1);
      await picture(page, `reconnect-approval-dark-${size.name}.png`);
      // ⌘J still brings the person to the request, which waits with its decisions held.
      await page.locator("body").focus();
      await page.keyboard.press("ControlOrMeta+j");
      expect(await card.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      await card.press("ControlOrMeta+Enter");
      await welcomeBack(page);
      await caughtUp(page);
      await expect(allow).toBeEnabled();
      await expect(deny).toBeEnabled();
      await expect(page.getByText(AWAY)).toHaveCount(0);
      expect(await sentSince(page, from)).toEqual([]);
    });

    test("F-287: a stop notice's Try again is disabled while held, and writes nothing", async ({
      page,
    }) => {
      // The engine's own words for a Stop it refused: it has no such turn.
      const refused = (state: ClawtrateState) => {
        const key = "agent:otto:disk-space";
        const transcript = state.transcripts[key]!;
        const runs = transcript.runs.map((run) => ({
          ...run,
          stopError: "That turn does not exist.",
        }));
        return { ...state, transcripts: { ...state.transcripts, [key]: { ...transcript, runs } } };
      };
      const sent = await heldPress(
        page,
        "stop-failed",
        async () => {
          const notice = page.getByRole("alert").filter({ hasText: "Couldn't stop Otto." });
          await expect(notice).toContainText("That turn does not exist.");
          const retry = notice.getByRole("button", { name: "Try again" });
          await expect(retry).toHaveAttribute("aria-disabled", "true");
          await picture(page, `reconnect-stop-notice-held-dark-${size.name}.png`);
          await retry.click({ force: true });
        },
        () => fixture(page, refused),
      );
      expect(sent).toEqual([]);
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
    const from = (await commands(page)).length;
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
    expect(await sentSince(page, from)).toEqual([]);
    await expect(field(page)).toHaveValue(DRAFT);
    await expect(page.locator(".status-strip")).toContainText("Connecting to this Mac…");
    // Back, but this chat's catch-up hasn't come: still held, still nothing sent.
    await welcomeBack(page);
    await expect(page.locator(".status-strip")).toContainText("catching up");
    await expect(send(page)).toBeDisabled();
    await expect(send(page)).toHaveAccessibleDescription(HOLD);
    await expect(page.getByText(AWAY)).toHaveCount(0);
    await field(page).press("Enter");
    expect(await sentSince(page, from)).toEqual([]);
    // Caught up: Send as usual, the strip no longer catching up, and nothing sent by itself.
    await caughtUp(page);
    await expect(page.locator(".status-strip")).not.toContainText("catching up");
    await expect(page.locator(".status-strip")).not.toContainText("Connecting to");
    await expect(send(page)).toBeEnabled();
    await expect(field(page)).not.toHaveAccessibleDescription(HOLD);
    await expect(field(page)).toHaveValue(DRAFT);
    expect(await sentSince(page, from)).toEqual([]);
    await send(page).click();
    await expect.poll(() => sentSince(page, from)).toEqual(["sendMessage"]);
    await expect(field(page)).toHaveValue("");
  });

  test("F-287: a running turn's steer and queue wait too", async ({ page }) => {
    await onEngine(page, "run-working");
    await field(page).fill("Also look at the logs");
    const from = (await commands(page)).length;
    await drop(page);
    await field(page).press("Enter");
    await field(page).press("Alt+Enter");
    expect(await sentSince(page, from)).toEqual([]);
    await expect(field(page)).toHaveValue("Also look at the logs");
  });

  const row = (page: Page) => page.getByTestId("shelf-row");

  test("F-287: a queued message's Tell it now, Edit and Cancel write nothing while held", async ({
    page,
  }) => {
    const sent = await heldPress(page, "run-queued", async () => {
      for (const name of ["Tell it now", "Edit", "Cancel"]) {
        const button = row(page).getByRole("button", { name });
        await expect(button).toHaveCount(1);
        await expect(button).toHaveAttribute("aria-disabled", "true");
        await button.click({ force: true });
      }
    });
    expect(sent).toEqual([]);
  });

  test("F-287: a not-sent message's Send writes nothing while held", async ({ page }) => {
    const sent = await heldPress(page, "stopped-not-sent", async () => {
      const button = row(page).getByRole("button", { name: "Send" });
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await button.click({ force: true });
    });
    expect(sent).toEqual([]);
  });

  test("F-287: a refused start's Try again writes nothing while held", async ({ page }) => {
    const sent = await heldPress(page, "queued-refused", async () => {
      const button = row(page).getByRole("button", { name: "Try again" });
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await button.click({ force: true });
    });
    expect(sent).toEqual([]);
  });

  test("F-287: a failed turn's Try again writes nothing while held", async ({ page }) => {
    const sent = await heldPress(page, "run-failed", async () => {
      const button = page.getByTestId("turn-error").getByRole("button", { name: "Try again" });
      await expect(button).toBeDisabled();
      await button.click({ force: true });
    });
    expect(sent).toEqual([]);
  });

  test("F-287: Stop's button isn't offered while held", async ({ page }) => {
    const sent = await heldPress(page, "run-working", async () => {
      await expect(page.getByTestId("stop")).toHaveCount(0);
    });
    expect(sent).toEqual([]);
  });

  test("F-287: ⌘. stops nothing while held", async ({ page }) => {
    const sent = await heldPress(page, "run-working", async () => {
      await field(page).focus();
      await page.keyboard.press("ControlOrMeta+.");
    });
    expect(sent).toEqual([]);
  });

  test("F-287: Escape stops nothing while held", async ({ page }) => {
    const sent = await heldPress(page, "run-working", async () => {
      await field(page).focus();
      await page.keyboard.press("Escape");
    });
    expect(sent).toEqual([]);
  });

  test("F-287: a task first opened while its engine is away shows no read-only words", async ({
    page,
  }) => {
    await onEngine(page);
    await drop(page);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Weekly backup check/ })
      .click();
    await expect(page.getByText(READ_ONLY)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Request access" })).toHaveCount(0);
  });

  test("#4175: a chat first opened while its engine is away keeps Send off, sends nothing and promises nothing for later", async ({
    page,
  }) => {
    await onEngine(page);
    const from = (await commands(page)).length;
    await drop(page);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Weekly backup check/ })
      .click();
    await expect(field(page)).toHaveAttribute("placeholder", "Message Otto");
    await field(page).fill(DRAFT);
    await expect(send(page)).toBeDisabled();
    await expect(send(page)).toHaveAccessibleDescription(AWAY);
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue(DRAFT);
    expect(await sentSince(page, from)).toEqual([]);
  });

  /** A draft with words, a linked task and an attached file, as a person leaves one. */
  async function fullDraft(page: Page) {
    await page
      .locator('.composer input[type="file"]')
      .setInputFiles([
        { name: "disk-notes.txt", mimeType: "text/plain", buffer: Buffer.from("du") },
      ]);
    await expect(page.locator(".composer .attachments")).toContainText("disk-notes.txt");
    await field(page).fill("@Weekly");
    await page
      .getByRole("option", { name: /Weekly backup check/ })
      .first()
      .click();
    await expect(page.locator(".composer").getByTestId("thread-chip")).toHaveCount(1);
    await field(page).fill(DRAFT);
  }

  /** The held composer as it was left: words, linked task, file, Send waiting. */
  async function heldAsLeft(page: Page) {
    await expect(field(page)).toHaveValue(DRAFT);
    await expect(page.locator(".composer").getByTestId("thread-chip")).toHaveCount(1);
    await expect(page.locator(".composer .attachments")).toContainText("disk-notes.txt");
    await expect(page.getByText(READ_ONLY)).toHaveCount(0);
    await expect(send(page)).toBeDisabled();
    await expect(send(page)).toHaveAccessibleDescription(AWAY);
  }

  /** Back and caught up: nothing went since `from`, and one press sends once. */
  async function thenOnePress(page: Page, from: number) {
    await welcomeBack(page);
    await expect(send(page)).toBeDisabled();
    await caughtUp(page);
    await expect(send(page)).toBeEnabled();
    expect(await sentSince(page, from)).toEqual([]);
    await send(page).click();
    // One message, sent once with the task linked in it.
    await expect.poll(() => sentSince(page, from)).toEqual(["linkTasks", "sendMessage"]);
  }

  test("F-287: Settings opened and closed while it reconnects keeps the held draft whole", async ({
    page,
  }) => {
    await onEngine(page);
    await fullDraft(page);
    const from = (await commands(page)).length;
    await drop(page);
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settingsPage(page).first()).toBeVisible();
    await page.getByRole("button", { name: "Back to chats" }).click();
    await heldAsLeft(page);
    await thenOnePress(page, from);
  });

  test("F-287: Routines opened and left while it reconnects keeps the held draft whole", async ({
    page,
  }) => {
    await onEngine(page);
    await fullDraft(page);
    const from = (await commands(page)).length;
    await drop(page);
    await page.locator(".rail-routines").getByRole("button", { name: "Routines" }).click();
    await expect(page.getByTestId("routines-view")).toBeVisible();
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Disk almost full/ })
      .click();
    await heldAsLeft(page);
    await thenOnePress(page, from);
  });

  test("F-287: going to another task and back while it reconnects keeps the held draft whole", async ({
    page,
  }) => {
    await onEngine(page);
    await fullDraft(page);
    const from = (await commands(page)).length;
    await drop(page);
    const rail = page.getByTestId("bot-list");
    await rail.getByRole("button", { name: /^Weekly backup check/ }).click();
    await expect(page.getByText(READ_ONLY)).toHaveCount(0);
    await rail.getByRole("button", { name: /^Disk almost full/ }).click();
    await heldAsLeft(page);
    await thenOnePress(page, from);
  });

  test("F-287: a read-only chat is read-only again after Settings while it reconnects", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=read&panel=closed`);
    await fixture(page, (state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true as const,
        computer: "this Mac",
        gatewayRequestedScopes: [],
      },
    }));
    await expect(page.getByText(READ_ONLY)).toBeVisible();
    await drop(page);
    await page.keyboard.press("ControlOrMeta+,");
    await page.getByRole("button", { name: "Back to chats" }).click();
    await expect(page.getByText(READ_ONLY)).toBeVisible();
    await expect(field(page)).toHaveCount(0);
  });

  test("F-287: a held file away on Routines still makes a restart ask first, and comes back", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed&updates=ready`);
    await fixture(page, (state) => ({
      ...state,
      connection: {
        ...state.connection,
        engine: true as const,
        computer: "this Mac",
        gatewayRequestedScopes: [],
      },
    }));
    await page
      .locator('.composer input[type="file"]')
      .setInputFiles([
        { name: "disk-notes.txt", mimeType: "text/plain", buffer: Buffer.from("du") },
      ]);
    await expect(page.locator(".composer .attachments")).toContainText("disk-notes.txt");
    await drop(page);
    await page.locator(".rail-routines").getByRole("button", { name: "Routines" }).click();
    await expect(page.getByTestId("routines-view")).toBeVisible();
    // Settings > Updates: restarting asks first, the file still counted though no composer shows.
    await page.keyboard.press("ControlOrMeta+,");
    const settings = settingsPage(page);
    await settings.getByRole("button", { name: "Updates", exact: true }).click();
    await settings.getByRole("button", { name: "Restart to Update" }).click();
    const confirm = page
      .locator(":popover-open")
      .getByRole("button", { name: "Restart", exact: true });
    if (await confirm.count()) await confirm.click();
    const ask = page.getByRole("alertdialog", { name: "Restart to update?" });
    await expect(ask).toContainText(
      "1 file added to a message hasn't been sent yet. Restarting discards it.",
    );
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(ask).toHaveCount(0);
    await settings.getByRole("button", { name: "Back to chats" }).click();
    await expect(settings).toHaveCount(0);
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: /^Disk almost full/ })
      .click();
    await expect(page.locator(".composer .attachments")).toContainText("disk-notes.txt");
  });

  test("F-287: a skill chosen while held from a menu read before changes nothing", async ({
    page,
  }) => {
    await onEngine(page);
    await page.evaluate(() => {
      const fixture = (
        window as unknown as { clawtrateFixture: { invoke: (c: unknown) => Promise<unknown> } }
      ).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      fixture.invoke = async (command: unknown) => {
        const each = command as { type: string; trigger?: string };
        const answer = await invoke(command);
        if (each.type !== "readComposerMenu" || each.trigger !== "/") return answer;
        return [
          {
            kind: "your-skill",
            name: "moon-phase",
            description: "Use when someone asks about tonight's moon.",
            insert: "/skill s_moon_phase",
            attach: { skillId: "moon-phase-skill", revision: "0123456789abcdef" },
          },
          ...(answer as unknown[]),
        ];
      };
    });
    await field(page).click();
    await page.keyboard.type("/moon");
    await expect(page.getByRole("option", { name: /moon-phase/ })).toBeVisible();
    const from = (await commands(page)).length;
    await drop(page);
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("token-chip")).toHaveCount(0);
    await expect(field(page)).toHaveValue("/moon");
    expect(await sentSince(page, from)).toEqual([]);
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
        gatewayRequestedScopes: [],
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
    const from = (await commands(page)).length;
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
    expect(await sentSince(page, from)).toEqual([]);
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
  });

  test("F-073: the same engine at a new address shows this chat's draft again (#2559)", async ({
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
    // Dialled again where the network moved it, by a new client that knows no engine yet.
    await fixture(page, (state) => ({
      ...state,
      connection: {
        ...state.connection,
        status: "connecting" as const,
        gatewayUrl: "wss://192.0.2.20:4790/ws",
        gatewayId: null,
      },
    }));
    // Its welcome names the same engine.
    await page.evaluate((id) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      fixture.setState((state) => ({
        ...state,
        connection: {
          ...state.connection,
          status: "connected" as const,
          gatewayId: id,
          connectedAt: Date.now(),
        },
      }));
    }, first);
    await expect(field(page)).toBeVisible();
    await expect(field(page)).toHaveValue(DRAFT);
  });

  test("F-287: on a gateway, a drop is as before", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&access=admin&panel=closed`);
    await field(page).fill(DRAFT);
    await drop(page);
    await expect(page.getByText(HOLD)).toHaveCount(0);
    await expect(send(page)).not.toHaveAccessibleDescription(HOLD);
  });
});
