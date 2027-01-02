// Desktop notifications in the fixture mode (docs/design/notifications.md): a bot's Notifications
// switch in its settings, its state when the system has notifications off, what choosing a
// notification opens, quiet hours in Settings › Conversation, and a task's own setting in its
// Details. The fixture's host is a stand-in: no system notification is shown, and one
// can't be pictured here.
import { test, type Locator, type Page } from "@playwright/test";
import type { ClawtrateState } from "../packages/core/src/types.ts";
import { onEngine } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const DETAILS = `scene=main&${OTTO_DISK}&panel=open&tab=details`;
const PANE = `scene=main&${OTTO_DISK}&panel=open&tab=settings`;
const HEAT_PUMP = "agent:clawtrate-main-bot:heat-pump";

type Stand = {
  shownBot: string | null;
  choose(target: {
    gatewayId: string;
    botId: string;
    taskKey: string;
    sessionId: string;
    card: "question" | "approval" | null;
    requestId?: string;
  }): void;
};
const stand = (page: Page) =>
  page.evaluate(() => {
    const host = (window as unknown as { clawtrateNotifications?: Stand }).clawtrateNotifications;
    return host ? { shownBot: host.shownBot } : null;
  });

/** The chat the page last told the host is on screen. */
const chatOnScreen = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { clawtrateChatOnScreen(): string | null }).clawtrateChatOnScreen(),
  );

/** A task's session id, as the fixture's state has it. */
const sessionOf = (page: Page, botId: string, key: string) =>
  page.evaluate(
    ([bot, taskKey]) =>
      (
        window as unknown as {
          clawtrateFixture: {
            getState(): {
              tasksByBot: Record<string, { key: string; sessionId: string | null }[]>;
            };
          };
        }
      ).clawtrateFixture
        .getState()
        .tasksByBot[bot!]!.find((each) => each.key === taskKey)!.sessionId!,
    [botId, key],
  );

/** The fixture gateway's identity, as its state has it. */
const gatewayOf = (page: Page) =>
  page.evaluate(
    () =>
      (
        window as unknown as {
          clawtrateFixture: { getState(): { connection: { gatewayId: string | null } } };
        }
      ).clawtrateFixture.getState().connection.gatewayId,
  );

test.describe("a bot's Notifications switch", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-202: on for every bot, kept on this device, and turned off and on by keyboard", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&notify=on`);
    const tab = page.getByTestId("bot-settings");
    // One row that carries the card's name: no label above it (rule 14).
    await expect(tab.getByRole("heading", { name: "Notifications", level: 3 })).toHaveCount(0);
    const toggle = tab.getByRole("switch", { name: "Notifications" });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(toggle).toHaveAccessibleDescription("Kept on this device.");
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  });

  test("F-202: a bot switched off shows off; the web preview has no row at all", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&notify=bot-off`);
    await expect(page.getByRole("switch", { name: "Notifications" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await openFixture(page, PANE);
    await expect(page.getByTestId("bot-settings")).toBeVisible();
    await expect(page.getByTestId("bot-notifications")).toHaveCount(0);
  });

  test("#8502: Turn on shows a failed launch beside the bot switch without changing it", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&notify=system-off`);
    const row = page.getByTestId("bot-notifications");
    await expect(
      row.getByText("macOS has notifications off for Clawtrate.", { exact: true }),
    ).toBeVisible();
    await expect(row.getByRole("alert")).toHaveCount(0);
    await row.getByRole("button", { name: "Turn on" }).click();
    await expect(row.getByRole("alert")).toContainText("couldn't open notification settings");
    await expect(row.getByRole("switch")).toBeChecked();
  });

  test("F-204: with the system's notifications off, a warning and Turn on", async ({ page }) => {
    await openFixture(page, `${PANE}&notify=system-off`);
    const toggle = page.getByRole("switch", { name: "Notifications" });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("system-notify-off")).toBeVisible();
    await expect(toggle).toHaveAccessibleDescription(
      "macOS has notifications off for Clawtrate. Kept on this device.",
    );
  });
});

/** The person chooses a notification of this chat, which names no card. */
async function choose(page: Page, botId: string, taskKey: string) {
  const chosen = [(await gatewayOf(page))!, botId, taskKey] as const;
  const session = await sessionOf(page, botId, taskKey);
  await page.evaluate(
    ([gatewayId, botId, taskKey, sessionId]) =>
      (window as unknown as { clawtrateNotifications: Stand }).clawtrateNotifications.choose({
        gatewayId: gatewayId!,
        botId: botId!,
        taskKey: taskKey!,
        sessionId: sessionId!,
        card: null,
      }),
    [...chosen, session],
  );
}

test.describe("what the host is told and what a notification opens", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-204: the host is told which bot is on screen", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&notify=on`);
    await expect.poll(async () => (await stand(page))?.shownBot).toBe("otto");
  });

  test("F-204: Settings shown over the chat leaves no bot on screen, so its notifications come", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&notify=on`);
    await expect.poll(async () => (await stand(page))?.shownBot).toBe("otto");
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settingsPage(page).first()).toBeVisible();
    await expect.poll(async () => (await stand(page))?.shownBot).toBeNull();
    await page.keyboard.press("Escape");
    await expect(settingsPage(page)).toHaveCount(0);
    await expect.poll(async () => (await stand(page))?.shownBot).toBe("otto");
  });

  test("#5276: the host is told which chat is on screen, and none while Settings covers it", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&notify=on`);
    const chat = () => chatOnScreen(page);
    await expect.poll(chat).toMatch(/^agent:otto:/);
    const shown = await chat();
    await page.keyboard.press("ControlOrMeta+,");
    await expect(settingsPage(page).first()).toBeVisible();
    await expect.poll(chat).toBeNull();
    await page.keyboard.press("Escape");
    await expect.poll(chat).toBe(shown);
  });

  test("#5276: a chat behind a file in the whole window, a dialog, a picture or the Work pane isn't on screen", async ({
    page,
  }) => {
    const chat = () => chatOnScreen(page);
    const DISK = "agent:otto:disk-space";
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&notify=on`);
    await expect.poll(chat).toBe(DISK);
    // A file beside the chat leaves it in sight; in the whole window it covers it.
    const row = page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) })
      .locator(".bot-file-open");
    await row.click();
    await expect(page.getByTestId("artifact-reader")).toHaveAttribute("data-state", "content");
    expect(await chat()).toBe(DISK);
    await page.getByTestId("artifact-wide").click();
    await expect(page.locator("[data-covers-window]")).toHaveCount(1);
    await expect.poll(chat).toBeNull();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-covers-window]")).toHaveCount(0);
    await expect.poll(chat).toBe(DISK);

    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.locator("dialog[open]")).toHaveCount(1);
    await expect.poll(chat).toBeNull();
    await page.keyboard.press("Escape");
    await expect.poll(chat).toBe(DISK);

    // The pane beside the chat, then over it once the window is too narrow for both.
    await page.setViewportSize({ width: 900, height: 900 });
    await expect(page.getByRole("dialog", { name: "Work" })).toBeVisible();
    await expect.poll(chat).toBeNull();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(chat).toBe(DISK);

    // A picture opened larger, over the whole window.
    await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed`);
    await page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("deploy-report.md", { exact: true }) })
      .locator(".bot-file-open")
      .click();
    await expect.poll(chat).toBe(DISK);
    await page.getByTestId("artifact-reader").locator(".md-diagram img").first().click();
    await expect(page.getByTestId("picture-viewer")).toBeVisible();
    await expect.poll(chat).toBeNull();
    await page.keyboard.press("Escape");
    await expect.poll(chat).toBe(DISK);
  });

  test("#5276: a bot behind a file in the whole window or a dialog isn't on screen, and one behind only a menu is", async ({
    page,
  }) => {
    const shown = async () => [(await stand(page))?.shownBot, await chatOnScreen(page)];
    const OTTO = ["otto", "agent:otto:disk-space"];
    await openFixture(page, `scene=artifact-pane&${OTTO_DISK}&panel=closed&notify=on`);
    await expect.poll(shown).toEqual(OTTO);

    // The person still reads the chat: nothing of it notifies them.
    await page.locator(':is(.bot, .pin)[data-bot="otto"]').first().click({ button: "right" });
    await expect(page.getByRole("menu")).toBeVisible();
    await settle(page);
    expect(await shown()).toEqual(OTTO);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    await page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("disk-report.md", { exact: true }) })
      .locator(".bot-file-open")
      .click();
    await page.getByTestId("artifact-wide").click();
    await expect(page.locator("[data-covers-window]")).toHaveCount(1);
    await expect.poll(shown).toEqual([null, null]);
    await page.keyboard.press("Escape");
    await expect.poll(shown).toEqual(OTTO);

    await page.keyboard.press("ControlOrMeta+k");
    await expect(page.locator("dialog[open]")).toHaveCount(1);
    await expect.poll(shown).toEqual([null, null]);
    await page.keyboard.press("Escape");
    await expect.poll(shown).toEqual(OTTO);
  });

  test("#5276: choosing a notification closes search and a picture opened larger over its chat, and keeps a dialog", async ({
    page,
  }) => {
    const DISK = "agent:otto:disk-space";
    await openFixture(page, `scene=artifact-diagram&${OTTO_DISK}&panel=closed&notify=on`);
    await expect.poll(() => chatOnScreen(page)).toBe(DISK);
    await page
      .getByTestId("bot-file")
      .filter({ has: page.getByText("deploy-report.md", { exact: true }) })
      .locator(".bot-file-open")
      .click();
    await page.getByTestId("artifact-reader").locator(".md-diagram img").first().click();
    await expect(page.getByTestId("picture-viewer")).toBeVisible();
    // The chat the picture covers is the one chosen.
    await choose(page, "otto", DISK);
    await expect(page.getByTestId("picture-viewer")).toHaveCount(0);
    await expect.poll(() => chatOnScreen(page)).toBe(DISK);

    await page.keyboard.press("ControlOrMeta+k");
    await page.getByTestId("search-palette").getByRole("combobox").fill("disk");
    await choose(page, "clawtrate-main-bot", HEAT_PUMP);
    await expect(page.getByTestId("search-palette")).toHaveCount(0);
    await expect.poll(() => chatOnScreen(page)).toBe(HEAT_PUMP);
    await expect(page.locator(".composer-input")).toBeFocused();

    // What was typed in a dialog stays.
    await page.keyboard.press("ControlOrMeta+n");
    const job = page.getByRole("textbox", { name: "What is it for?" });
    await job.fill("Keeps my notes in order.");
    await choose(page, "clawtrate-main-bot", HEAT_PUMP);
    await expect.poll(async () => (await stand(page))?.shownBot).toBeNull();
    await expect(job).toHaveValue("Keeps my notes in order.");
  });

  test("#5276: choosing a notification closes a page of the bot or of its reply opened larger", async ({
    page,
  }) => {
    const DISK = "agent:otto:disk-space";
    await openFixture(page, `scene=page-study&${OTTO_DISK}&access=admin&panel=closed&notify=on`);
    const sheet = page.getByTestId("interactive-page");
    await sheet.getByRole("button", { name: "Expand page" }).click();
    await expect(sheet.locator("dialog:modal")).toBeVisible();
    await choose(page, "otto", DISK);
    await expect(sheet.locator("dialog:modal")).toHaveCount(0);
    await expect(sheet).toBeVisible();
    await expect(page.locator(".composer-input")).toBeFocused();

    await page.evaluate((task) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: { setState(change: (state: ClawtrateState) => ClawtrateState): void };
      };
      const text = "```html preview\n<!doctype html><title>Route</title><p>The ridge.</p>\n```";
      clawtrateFixture.setState((state) => {
        const transcript = state.transcripts[task]!;
        const like = transcript.items.findLast((item) => item.role === "assistant")!;
        const { files: _files, ...reply } = like;
        const blocks = [{ kind: "text" as const, text, messageId: like.messageId ?? "route" }];
        const items = transcript.items.map((item) => (item === like ? { ...reply, blocks } : item));
        return {
          ...state,
          transcripts: { ...state.transcripts, [task]: { ...transcript, items } },
        };
      });
    }, DISK);
    await page.getByRole("button", { name: "Expand preview" }).click();
    const larger = page.locator("dialog.reply-page-dialog:modal");
    await expect(larger).toBeVisible();
    await choose(page, "clawtrate-main-bot", HEAT_PUMP);
    await expect(larger).toHaveCount(0);
    await expect.poll(() => chatOnScreen(page)).toBe(HEAT_PUMP);
    await expect(page.locator(".composer-input")).toBeFocused();
  });

  test("F-207: choosing a notification opens that very task, only on the gateway it came from", async ({
    page,
  }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&notify=on`);
    await expect(page.locator(".title-pill").first()).toContainText("Otto");
    const choose = (gatewayId: string, sessionId: string) =>
      page.evaluate(
        ([gateway, taskKey, session]) =>
          (window as unknown as { clawtrateNotifications: Stand }).clawtrateNotifications.choose({
            gatewayId: gateway!,
            botId: "clawtrate-main-bot",
            taskKey: taskKey!,
            sessionId: session!,
            card: null,
          }),
        [gatewayId, HEAT_PUMP, sessionId],
      );
    const session = await sessionOf(page, "clawtrate-main-bot", HEAT_PUMP);
    // Another gateway, or the key now another conversation's: nothing opens.
    await choose("f".repeat(64), session);
    const gateway = (await gatewayOf(page))!;
    await choose(gateway, `${session}-other`);
    await expect(page.locator(".title-pill").first()).toContainText("Otto");
    await choose(gateway, session);
    await expect(page.locator(".title-pill").first()).toContainText("Heat pump vs. gas furnace");
    await expect.poll(async () => (await stand(page))?.shownBot).toBe("clawtrate-main-bot");
  });

  test("F-207: of two cards waiting in a task, a notification focuses the one it named, and one already answered none", async ({
    page,
  }) => {
    await openFixture(page, `scene=run-waiting&${OTTO_DISK}&panel=closed&notify=on`);
    const disk = "agent:otto:disk-space";
    // An older question waits beside the approval: Review would go to it first.
    const approvalId = await page.evaluate((key) => {
      const fixture = (
        window as unknown as {
          clawtrateFixture: {
            getState(): ClawtrateState;
            setState(change: (state: ClawtrateState) => ClawtrateState): void;
          };
        }
      ).clawtrateFixture;
      const approval = fixture.getState().transcripts[key]!.approvals[0]!;
      fixture.setState((state) => {
        const transcript = state.transcripts[key]!;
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
      return approval.id;
    }, disk);
    await expect(page.locator('.transcript .card.request[data-pending="true"]')).toHaveCount(2);
    const gateway = (await gatewayOf(page))!;
    const session = await sessionOf(page, "otto", disk);
    const choose = (requestId: string) =>
      page.evaluate(
        ([gatewayId, taskKey, sessionId, id]) =>
          (window as unknown as { clawtrateNotifications: Stand }).clawtrateNotifications.choose({
            gatewayId: gatewayId!,
            botId: "otto",
            taskKey: taskKey!,
            sessionId: sessionId!,
            card: "approval",
            requestId: id!,
          }),
        [gateway, disk, session, requestId],
      );
    const approvalFocused = page.locator('[data-testid="approval-card"]:focus-within');
    const questionFocused = page.locator('[data-testid="question-card"]:focus-within');

    await choose(approvalId);
    await expect(approvalFocused).toHaveCount(1);
    await expect(questionFocused).toHaveCount(0);

    // A request answered meanwhile: the task opens, and no other card takes focus in its place.
    await page.getByTestId("transcript").focus();
    await choose("turn-gone:call-gone");
    await settle(page);
    await expect(page.getByTestId("transcript")).toBeFocused();
    await expect(questionFocused).toHaveCount(0);
    await expect(approvalFocused).toHaveCount(0);
  });
});

test.describe("1440 dark", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-202: the Notifications switch in a bot's settings", async ({ page }) => {
    await openFixture(page, `${PANE}&notify=on`);
    await onEngine(page);
    const row = page.getByTestId("bot-notifications");
    await row.scrollIntoViewIfNeeded();
    await settle(page);
    await expect(page).toHaveScreenshot("notifications-on-dark-1440.png");
  });

  test("F-204: the switch while the system has notifications off, its i open", async ({ page }) => {
    await openFixture(page, `${PANE}&notify=system-off`);
    await onEngine(page);
    const row = page.getByTestId("bot-notifications");
    await row.scrollIntoViewIfNeeded();
    await row.getByRole("button", { name: "About Notifications" }).focus();
    await expect(page.locator("#bot-notify-note")).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot("notifications-system-off-dark-1440.png");
  });
});

/** Settings › Notifications, with the host's notifications as `notify` chooses them. */
async function notificationSettings(page: Page, notify: string, host?: string) {
  await openFixture(
    page,
    `scene=composer&${OTTO_DISK}&panel=closed&notify=${notify}${host ? `&host=${host}` : ""}`,
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Notifications", exact: true }).click();
  await expect(settings.getByTestId("quiet-hours")).toBeVisible();
  return settings;
}

/** Where the host has none, as in the web preview, Settings lists no Notifications. */
async function noNotifications(page: Page) {
  await openFixture(page, `scene=composer&${OTTO_DISK}&panel=closed`);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await expect(settings.getByRole("button", { name: "General", exact: true })).toBeVisible();
  await expect(settings.getByRole("button", { name: "Notifications", exact: true })).toHaveCount(0);
}

/** The host's stand-in as the page left it. */
const kept = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        clawtrateNotifications: {
          get(): Promise<{
            enabled: boolean;
            off: string[];
            quiet: unknown;
            tasks: { taskKey: string; on: boolean }[];
          }>;
        };
      }
    ).clawtrateNotifications.get(),
  );

/** The rows on screen as read before this connection, with no gateway named: nothing is offered. */
const identityUnknown = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        clawtrateFixture: {
          setState(
            change: (state: {
              connection: { gatewayId: string | null };
              discovery: { tasksRead: { gatewayId: string | null } | null };
            }) => unknown,
          ): void;
        };
      }
    ).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: null },
      discovery: {
        ...state.discovery,
        tasksRead: state.discovery.tasksRead && { ...state.discovery.tasksRead, gatewayId: null },
      },
    })),
  );

for (const size of [WIDE, PHONE])
  test.describe(`quiet hours with the system's notifications off ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("F-204: quiet hours carry the system warning; From and Until line up (#2921)", async ({
      page,
    }) => {
      const settings = await notificationSettings(page, "system-off");
      const toggle = settings.getByRole("switch", { name: "Quiet hours" });
      await expect(settings.getByTestId("system-notify-off")).toBeVisible();
      await expect(toggle).toHaveAccessibleDescription(
        "macOS has notifications off for Clawtrate. No notifications from the start to the end time, by this device's clock. When they end, you get one for what still waits for you and what your routines did. Kept on this device.",
      );
      await toggle.click();
      const from = settings.getByLabel("From", { exact: true });
      const to = settings.getByLabel("Until", { exact: true });
      await expect(to).toHaveValue("08:00");
      const [a, b] = [await from.boundingBox(), await to.boundingBox()];
      // Side by side wide; at phone width one under the other, level at their left, each beside
      // its name.
      if (size.phone) expect(b!.x).toBe(a!.x);
      else expect(b!.y).toBe(a!.y);
      const name = await settings.getByText("From", { exact: true }).boundingBox();
      expect(name!.y).toBeLessThan(a!.y + a!.height / 2);
      expect(name!.y + name!.height).toBeGreaterThan(a!.y + a!.height / 2);
      await picture(page, `settings-quiet-hours-system-off-dark-${size.name}.png`);
    });
  });

for (const size of [WIDE, PHONE])
  test.describe(`Windows notifications ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test("#5949: Settings warns about one failed Windows notification and keeps the switch on", async ({
      page,
    }) => {
      const settings = await notificationSettings(page, "windows-failed");
      const row = settings.getByTestId("device-notifications");
      const toggle = row.getByRole("switch", { name: "Notifications on this PC" });
      const message =
        "Windows couldn't show the last notification. Turns off system notifications here without changing your bots, tasks or quiet hours. Unread marks stay. Kept on this device.";
      await expect(row.getByTestId("system-notify-off")).toBeVisible();
      await expect(toggle).toBeChecked();
      await expect(row.getByRole("button", { name: "Open notification settings" })).toBeVisible();
      await expect(toggle).toHaveAccessibleDescription(message);
      await row.getByRole("button", { name: "About Notifications on this PC" }).focus();
      const note = settings.locator("#device-notify-note");
      await expect(note).toBeVisible();
      await expect(note).toHaveText(message);
      await picture(page, `settings-notifications-windows-failed-dark-${size.name}.png`);
    });
  });

/** How the device row's title wraps: "balance" where it is balanced. */
const deviceTitleWrap = (row: Locator) =>
  row
    .locator(".sp-title > span")
    .first()
    .evaluate((title) => getComputedStyle(title).textWrapStyle);

test.describe("the device row's title on the Mac and Windows", () => {
  test.use(contextFor(PHONE, "dark"));

  for (const [host, notify, name] of [
    ["mac", "on", "Notifications on this Mac"],
    ["windows", "windows-failed", "Notifications on this PC"],
  ] as const)
    test(`#6985: on ${host === "mac" ? "the Mac" : "Windows"} the device row's title keeps the usual wrapping`, async ({
      page,
    }) => {
      const settings = await notificationSettings(page, notify, host);
      const row = settings.getByTestId("device-notifications");
      await expect(row.getByRole("switch", { name })).toBeVisible();
      await expect(deviceTitleWrap(row)).resolves.not.toBe("balance");
    });
});

/** What the "i" beside the device's switch says while the system shows them. */
const DEVICE_NOTE =
  "Turns off system notifications here without changing your bots, tasks or quiet hours. Unread marks stay. Kept on this device.";

for (const size of [WIDE, PHONE])
  test.describe(`Linux notifications ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    /** The device's row, its switch, and what its "i" says once opened by keyboard. */
    async function deviceRow(page: Page, notify: string) {
      const settings = await notificationSettings(page, notify, "linux");
      await expect(settings.getByRole("heading", { name: "This computer" })).toBeVisible();
      const row = settings.getByTestId("device-notifications");
      const toggle = row.getByRole("switch", { name: "Notifications on this computer" });
      await expect(toggle).toBeChecked();
      await row.getByRole("button", { name: "About Notifications on this computer" }).focus();
      const note = settings.locator("#device-notify-note");
      await expect(note).toBeVisible();
      return { row, toggle, note };
    }

    test("#6985: Settings names this computer on Linux, with no mark while it shows them", async ({
      page,
    }) => {
      const { row, toggle, note } = await deviceRow(page, "linux");
      await expect(row.getByTestId("system-notify-off")).toHaveCount(0);
      await expect(toggle).toHaveAccessibleDescription(DEVICE_NOTE);
      await expect(note).toHaveText(DEVICE_NOTE);
      await expect(deviceTitleWrap(row)).resolves.toBe("balance");
      await picture(page, `settings-notifications-linux-dark-${size.name}.png`);
    });

    test("#6985: Settings warns about one notification Linux couldn't show, keeps the switch on and offers no settings button", async ({
      page,
    }) => {
      const { row, toggle, note } = await deviceRow(page, "linux-failed");
      await expect(
        row.getByText(
          "Your system couldn't show the last notification. If none show, check that a notification service is running.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        row.getByRole("button", { name: /Turn on|Open notification settings/ }),
      ).toHaveCount(0);
      const message = `Your system couldn't show the last notification. If none show, check that a notification service is running. ${DEVICE_NOTE}`;
      await expect(row.getByTestId("system-notify-off")).toBeVisible();
      await expect(toggle).toHaveAccessibleDescription(message);
      await expect(note).toHaveText(message);
      await picture(page, `settings-notifications-linux-failed-dark-${size.name}.png`);
    });

    test("#6985: Settings says a Linux system without libnotify can't show notifications, keeps the switch on and offers no settings button", async ({
      page,
    }) => {
      const { row, toggle, note } = await deviceRow(page, "linux-unsupported");
      await expect(
        row.getByText(
          "Your system can't show notifications from Clawtrate. Install libnotify to get them.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(
        row.getByRole("button", { name: /Turn on|Open notification settings/ }),
      ).toHaveCount(0);
      const message = `Your system can't show notifications from Clawtrate. Install libnotify to get them. ${DEVICE_NOTE}`;
      await expect(row.getByTestId("system-notify-off")).toBeVisible();
      await expect(toggle).toHaveAccessibleDescription(message);
      await expect(note).toHaveText(message);
      await picture(page, `settings-notifications-linux-unsupported-dark-${size.name}.png`);
    });
  });

test.describe("quiet hours", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-203: off by default; on by keyboard, 22:00 to 08:00 until changed", async ({ page }) => {
    const settings = await notificationSettings(page, "on");
    const toggle = settings.getByRole("switch", { name: "Quiet hours" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      "No notifications from the start to the end time, by this device's clock. When they end, you get one for what still waits for you and what your routines did. Kept on this device.",
    );
    await expect(settings.getByTestId("quiet-hours-from")).toHaveCount(0);
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(settings.getByLabel("From", { exact: true })).toHaveValue("22:00");
    await expect(settings.getByLabel("Until", { exact: true })).toHaveValue("08:00");
    await expect(settings.getByTestId("b-announcer")).toHaveText("Quiet hours on");
    await expect
      .poll(async () => (await kept(page)).quiet)
      .toEqual({
        on: true,
        from: { hour: 22, minute: 0 },
        to: { hour: 8, minute: 0 },
      });
  });

  test("F-203: a time changed is kept at once, as two whole numbers", async ({ page }) => {
    const settings = await notificationSettings(page, "quiet");
    await settings.getByLabel("Until", { exact: true }).fill("06:45");
    await expect
      .poll(async () => (await kept(page)).quiet)
      .toEqual({
        on: true,
        from: { hour: 22, minute: 0 },
        to: { hour: 6, minute: 45 },
      });
    await expect(settings.getByLabel("Until", { exact: true })).toHaveValue("06:45");
  });

  test("F-203: a change the host couldn't keep puts the row back and says so", async ({ page }) => {
    const settings = await notificationSettings(page, "failing");
    const toggle = settings.getByRole("switch", { name: "Quiet hours" });
    await toggle.click();
    await expect(settings.getByRole("alert")).toHaveText("Couldn't keep this on this device.");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  test("F-203: the web preview has no quiet hours", async ({ page }) => {
    await noNotifications(page);
  });
});

test.describe("notifications on this Mac", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-788: on by default above quiet hours; off keeps quiet hours, bot and task values and shows them disabled", async ({
    page,
  }) => {
    const settings = await notificationSettings(page, "quiet");
    const mac = settings.getByRole("switch", { name: "Notifications on this Mac" });
    const quiet = settings.getByRole("switch", { name: "Quiet hours" });
    const from = settings.getByLabel("From", { exact: true });
    const to = settings.getByLabel("Until", { exact: true });
    await expect(mac).toHaveAttribute("aria-checked", "true");
    await expect(mac).toHaveAccessibleDescription(
      "Turns off system notifications here without changing your bots, tasks or quiet hours. Unread marks stay. Kept on this device.",
    );
    await expect(quiet).toHaveAttribute("aria-checked", "true");
    await expect(quiet).toBeEnabled();
    await expect(from).toBeEnabled();
    await expect(to).toBeEnabled();
    // Turn off via keyboard.
    await mac.focus();
    await page.keyboard.press("Space");
    await expect(mac).toHaveAttribute("aria-checked", "false");
    await expect(settings.getByTestId("b-announcer")).toHaveText("Notifications off on this Mac");
    await expect.poll(async () => (await kept(page)).enabled).toBe(false);
    // Quiet hours keeps its checked value and times, disabled with one grey line.
    await expect(quiet).toHaveAttribute("aria-checked", "true");
    await expect(quiet).toBeDisabled();
    await expect(from).toBeDisabled();
    await expect(to).toBeDisabled();
    await expect(settings.getByText("Notifications are off on this Mac.")).toBeVisible();
    // Turn back on: quiet hours is active again with its saved times.
    await mac.focus();
    await page.keyboard.press("Enter");
    await expect(mac).toHaveAttribute("aria-checked", "true");
    await expect(settings.getByTestId("b-announcer")).toHaveText("Notifications on for this Mac");
    await expect(quiet).toHaveAttribute("aria-checked", "true");
    await expect(quiet).toBeEnabled();
    await expect(from).toBeEnabled();
    await expect(to).toBeEnabled();
  });

  test("F-788: a failed toggle puts Notifications on this Mac back and says so; absent in web preview", async ({
    page,
  }) => {
    const settings = await notificationSettings(page, "failing");
    const mac = settings.getByRole("switch", { name: "Notifications on this Mac" });
    await mac.click();
    await expect(settings.getByRole("alert")).toHaveText("Couldn't keep this on this device.");
    await expect(mac).toHaveAttribute("aria-checked", "true");
    await noNotifications(page);
  });

  test("F-788: while off on this Mac, a bot's switch and a task's choice keep their values and show disabled", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&notify=bot-off`);
    const botToggle = page.getByRole("switch", { name: "Notifications" });
    await expect(botToggle).toHaveAttribute("aria-checked", "false");
    await expect(botToggle).toBeEnabled();
    // Turn off Notifications on this Mac via the host stand-in.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateNotifications: { setEnabled(on: boolean): Promise<unknown> };
        }
      ).clawtrateNotifications.setEnabled(false),
    );
    await expect(botToggle).toHaveAttribute("aria-checked", "false");
    await expect(botToggle).toBeDisabled();
    await expect(
      page.getByTestId("bot-notifications").getByText("Notifications are off on this Mac."),
    ).toBeVisible();
    // Task details keeps its choice, disabled with the grey line.
    await openFixture(page, `${DETAILS}&notify=task-off`);
    const taskSelect = page.getByTestId("task-notify-select");
    await expect(taskSelect).toHaveAccessibleName("Notifications: Off");
    await expect(taskSelect).toBeEnabled();
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateNotifications: { setEnabled(on: boolean): Promise<unknown> };
        }
      ).clawtrateNotifications.setEnabled(false),
    );
    await expect(taskSelect).toHaveAccessibleName("Notifications: Off");
    await expect(taskSelect).toBeDisabled();
    await expect(page.getByTestId("task-notify-off")).toHaveText(
      "Notifications are off on this Mac.",
    );
  });
});

test.describe("a task's own setting", () => {
  test.use(contextFor(WIDE, "dark"));

  const select = (page: Page) => page.getByTestId("task-notify-select");
  const choose = async (page: Page, name: string) => {
    await select(page).click();
    await page
      .getByRole("menu", { name: "Notifications" })
      .getByRole("menuitemradio", { name, exact: true })
      .click();
  };

  test("F-367: the bot's own by default, shown with what it is now; On and Off kept at once", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=bot-off`);
    const pane = page.getByTestId("work-panel");
    await expect(pane.getByRole("heading", { name: "Notifications", level: 3 })).toBeVisible();
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (Off)");
    // Its name once, in the heading: the select shows its value alone.
    await expect(select(page)).toHaveText("Otto's own (Off)");
    await choose(page, "On");
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await expect
      .poll(async () => (await kept(page)).tasks)
      .toEqual([expect.objectContaining({ taskKey: "agent:otto:disk-space", on: true })]);
    await choose(page, "Otto's own (Off)");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (Off)");
    await expect.poll(async () => (await kept(page)).tasks).toEqual([]);
  });

  test("F-367: a choice the host kept is drawn for that task; a save that fails puts the row back and says so", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=task-off`);
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
    await openFixture(page, `${DETAILS}&notify=failing`);
    await choose(page, "Off");
    await expect(page.getByTestId("task-notify-line")).toHaveText(
      "Couldn't keep this on this device.",
    );
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
  });

  /**
   * The desktop host's saves of a task's own setting, stood in for in the page as its `setTask`
   * runs them: one at a time in the order they come, and each, when its turn comes, refused
   * unless its task is listed in rows read on the connection open now of its gateway, then
   * refused at the bound when it would be a new one, then written. The first save's write waits
   * for `release`; the writes numbered in `failing` (from 0) fail. A refusal reaches the page as
   * Electron's `invoke` gives an error thrown in the host. Not the host: the fixture's stand-in
   * keeps what is written, no file is written, and the host's other checks of the ids are left
   * out.
   */
  const hostStandIn = async (page: Page, failing: number[] = []) => {
    await page.evaluate(
      ({ failing, bound }) => {
        type Ids = { gatewayId: string; taskKey: string; sessionId: string };
        type Stamp = { gatewayId: string | null; target: unknown; connectedAt: unknown };
        const here = window as unknown as {
          clawtrateNotifications: {
            get(): Promise<{ tasks: Ids[] }>;
            setTask(task: Ids, choice: string): Promise<unknown>;
          };
          clawtrateFixture: {
            getState(): {
              connection: Stamp & { status: string };
              discovery: { tasksRead: Stamp | null };
              tasksByBot: Record<string, { key: string; sessionId: string | null }[]>;
            };
          };
        };
        const host = here.clawtrateNotifications;
        const write = host.setTask.bind(host);
        const refusal = (words: string) =>
          new Error(`Error invoking remote method 'clawtrate:notifications:task': Error: ${words}`);
        // `notifyTaskListed`: the rows on screen read on the connection open now, of the task's
        // gateway, and the task among them by its key and session.
        const listed = (task: Ids) => {
          const { connection, discovery, tasksByBot } = here.clawtrateFixture.getState();
          const read = discovery.tasksRead;
          return (
            connection.status === "connected" &&
            connection.gatewayId === task.gatewayId &&
            read?.gatewayId === connection.gatewayId &&
            read.target === connection.target &&
            read.connectedAt === connection.connectedAt &&
            Object.values(tasksByBot).some((tasks) =>
              tasks.some((each) => each.key === task.taskKey && each.sessionId === task.sessionId),
            )
          );
        };
        const sent: string[] = [];
        const outcomes: string[] = [];
        let release: () => void = () => {};
        const writing = new Promise<void>((resolve) => (release = resolve));
        let last: Promise<unknown> = Promise.resolve();
        host.setTask = (task, choice) => {
          const n = sent.push(choice) - 1;
          const done = last.then(async () => {
            if (!listed(task))
              throw refusal("That task isn't listed on the gateway connected now.");
            const { tasks } = await host.get();
            const had = tasks.some(
              (each) =>
                each.gatewayId === task.gatewayId &&
                each.taskKey === task.taskKey &&
                each.sessionId === task.sessionId,
            );
            if (choice !== "bot" && !had && tasks.length >= bound)
              throw refusal(
                `Only ${bound} tasks can have their own notification setting on this device.`,
              );
            if (n === 0) await writing;
            if (failing.includes(n)) throw refusal("disk full");
            return write(task, choice);
          });
          last = done.then(
            () => outcomes.push("kept"),
            (error: Error) => outcomes.push(error.message.replace(/^.*Error: /, "")),
          );
          return done;
        };
        Object.assign(window, { hostStandIn: { sent, outcomes, release: () => release() } });
      },
      { failing, bound: 64 },
    );
    type Stand = { hostStandIn: { sent: string[]; outcomes: string[]; release(): void } };
    return {
      sent: () => page.evaluate(() => (window as unknown as Stand).hostStandIn.sent),
      /** Each save's end so far: "kept", or the host's own words for a refusal. */
      outcomes: () => page.evaluate(() => (window as unknown as Stand).hostStandIn.outcomes),
      release: () => page.evaluate(() => (window as unknown as Stand).hostStandIn.release()),
    };
  };
  /** The Work pane closed and opened again: its Details drawn anew from what the host has. */
  const reopen = async (page: Page) => {
    await page.getByRole("button", { name: "Hide work panel" }).click();
    await expect(page.getByTestId("work-panel")).toHaveCount(0);
    await page.getByRole("button", { name: "Show work panel" }).click();
  };
  /** Another of Otto's tasks opened from the list; its Details take the pane's place. */
  const openTask = async (page: Page, title: string) => {
    await page
      .getByTestId("bot-list")
      .getByRole("button", { name: new RegExp(`^${title}`) })
      .click();
    await expect(page.locator(".work-task")).toHaveText(title);
  };
  const DISK = "Disk almost full on the media box";
  const BACKUP = "Weekly backup check";
  /** The connection open now, and the rows read on it, as of the gateway with `gatewayId`. */
  const toGateway = (page: Page, gatewayId: string) =>
    page.evaluate(
      (id) =>
        (
          window as unknown as {
            clawtrateFixture: {
              setState(
                change: (state: {
                  connection: { gatewayId: string | null };
                  discovery: { tasksRead: { gatewayId: string | null } | null };
                }) => unknown,
              ): void;
            };
          }
        ).clawtrateFixture.setState((state) => ({
          ...state,
          connection: { ...state.connection, gatewayId: id },
          discovery: {
            ...state.discovery,
            tasksRead: state.discovery.tasksRead && { ...state.discovery.tasksRead, gatewayId: id },
          },
        })),
      gatewayId,
    );
  /** Nothing said: no announcement and no line, a few frames after the saves ended. */
  const saidNothing = async (page: Page) => {
    await settle(page);
    await expect(page.getByTestId("work-announcer")).toHaveText("");
    await expect(page.getByTestId("task-notify-line")).toHaveCount(0);
  };

  test("F-367: back to the bot's own while On is still being kept: the bot's own is kept, as reopening shows", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const host = await hostStandIn(page);
    await choose(page, "On");
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await choose(page, "Otto's own (On)");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await host.release();
    await expect(page.getByTestId("work-announcer")).toHaveText(
      "Notifications as Otto's own for this task",
    );
    expect(await host.sent()).toEqual(["on", "bot"]);
    expect((await kept(page)).tasks).toEqual([]);
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await reopen(page);
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await expect(page.getByTestId("task-notify-line")).toHaveCount(0);
  });

  test("F-367: Off kept, then On and the bot's own, then Off again before they are kept: Off stays", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=task-off`);
    const host = await hostStandIn(page);
    await choose(page, "On");
    await choose(page, "Otto's own (On)");
    await choose(page, "Off");
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
    await host.release();
    await expect(page.getByTestId("work-announcer")).toHaveText("Notifications off for this task");
    expect(await host.sent()).toEqual(["on", "bot", "off"]);
    expect((await kept(page)).tasks).toEqual([
      expect.objectContaining({ taskKey: "agent:otto:disk-space", on: false }),
    ]);
    await reopen(page);
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
  });

  test("F-367: the later choice not kept: the row shows what the host kept, and says so", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const host = await hostStandIn(page, [1]);
    await choose(page, "On");
    await choose(page, "Otto's own (On)");
    await host.release();
    await expect(page.getByTestId("task-notify-line")).toHaveText(
      "Couldn't keep this on this device.",
    );
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    expect((await kept(page)).tasks).toEqual([
      expect.objectContaining({ taskKey: "agent:otto:disk-space", on: true }),
    ]);
    await reopen(page);
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
  });

  test("F-367: the earlier choice refused while a later one is kept: no refusal is said over it", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const host = await hostStandIn(page, [0]);
    await choose(page, "On");
    await choose(page, "Otto's own (On)");
    await host.release();
    await expect(page.getByTestId("work-announcer")).toHaveText(
      "Notifications as Otto's own for this task",
    );
    await expect(page.getByTestId("task-notify-line")).toHaveCount(0);
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    expect((await kept(page)).tasks).toEqual([]);
  });

  test("F-367: a choice still being kept belongs to its gateway: on another, the row shows that one's", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const gateway = (await gatewayOf(page))!;
    const host = await hostStandIn(page);
    await choose(page, "On");
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await toGateway(page, "another-gateway");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await choose(page, "Off");
    await host.release();
    await expect(page.getByTestId("work-announcer")).toHaveText("Notifications off for this task");
    expect(await host.sent()).toEqual(["on", "off"]);
    expect((await kept(page)).tasks).toEqual([
      expect.objectContaining({ gatewayId: gateway, on: true }),
      expect.objectContaining({ gatewayId: "another-gateway", on: false }),
    ]);
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
  });

  test("F-367: On, the Work pane closed and opened before it is kept, then the bot's own: the bot's own is kept", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const host = await hostStandIn(page);
    await choose(page, "On");
    await reopen(page);
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await choose(page, "Otto's own (On)");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await host.release();
    await expect(page.getByTestId("work-announcer")).toHaveText(
      "Notifications as Otto's own for this task",
    );
    expect(await host.sent()).toEqual(["on", "bot"]);
    expect((await kept(page)).tasks).toEqual([]);
    await reopen(page);
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
  });

  test("F-367: On, the Work pane opened again, then the host refuses it: the row there shows the bot's own and says so", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const host = await hostStandIn(page, [0]);
    await choose(page, "On");
    await reopen(page);
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await host.release();
    await expect(page.getByTestId("task-notify-line")).toHaveText(
      "Couldn't keep this on this device.",
    );
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    expect((await kept(page)).tasks).toEqual([]);
  });

  test("F-367: On for one task, Off for another before it is kept, then back: the first still shows On, and the bot's own is kept", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const host = await hostStandIn(page);
    await choose(page, "On");
    await openTask(page, BACKUP);
    // The first task's choice isn't drawn for the second.
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await choose(page, "Off");
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
    await openTask(page, DISK);
    await reopen(page);
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await choose(page, "Otto's own (On)");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    expect(await host.sent()).toEqual(["on", "off", "bot"]);
    expect(await host.outcomes()).toEqual([]);
    await host.release();
    await expect(page.getByTestId("work-announcer")).toHaveText(
      "Notifications as Otto's own for this task",
    );
    expect(await host.outcomes()).toEqual(["kept", "kept", "kept"]);
    expect((await kept(page)).tasks).toEqual([
      expect.objectContaining({ taskKey: "agent:otto:backup-check", on: false }),
    ]);
    await openTask(page, BACKUP);
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
  });

  for (const when of ["while On is being written", "after On is kept"] as const) {
    test(`F-367: changing tasks ${when} gives the new task no old announcement`, async ({
      page,
    }) => {
      await openFixture(page, `${DETAILS}&notify=on`);
      const host = await hostStandIn(page);
      const announcer = page.getByTestId("work-announcer");
      await choose(page, "On");
      if (when === "after On is kept") {
        await host.release();
        await expect(announcer).toHaveText("Notifications on for this task");
      }
      await openTask(page, BACKUP);
      await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
      await host.release();
      await expect.poll(() => host.outcomes()).toEqual(["kept"]);
      await saidNothing(page);
      expect(await host.sent()).toEqual(["on"]);
      await openTask(page, DISK);
      await expect(select(page)).toHaveAccessibleName("Notifications: On");
      await saidNothing(page);
    });
  }

  test("F-367: On being written, then another gateway and no choice there: its end isn't said there; back, the row shows On", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const gateway = (await gatewayOf(page))!;
    const host = await hostStandIn(page);
    await choose(page, "On");
    await toGateway(page, "another-gateway");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await host.release();
    await expect.poll(() => host.outcomes()).toEqual(["kept"]);
    await saidNothing(page);
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await toGateway(page, gateway);
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await saidNothing(page);
    expect((await kept(page)).tasks).toEqual([
      expect.objectContaining({ gatewayId: gateway, on: true }),
    ]);
  });

  test("F-367: On being written, the bot's own queued, then another gateway: the host keeps On and refuses the reset; nothing is said, and back the row shows On", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const gateway = (await gatewayOf(page))!;
    const host = await hostStandIn(page);
    await choose(page, "On");
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await choose(page, "Otto's own (On)");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    expect(await host.sent()).toEqual(["on", "bot"]);
    expect(await host.outcomes()).toEqual([]);
    await toGateway(page, "another-gateway");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await host.release();
    await expect
      .poll(() => host.outcomes())
      .toEqual(["kept", "That task isn't listed on the gateway connected now."]);
    await saidNothing(page);
    await toGateway(page, gateway);
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await saidNothing(page);
    expect((await kept(page)).tasks).toEqual([
      expect.objectContaining({ gatewayId: gateway, on: true }),
    ]);
  });

  test("F-367: 63 kept, then new choices for two tasks before the first is kept: the host refuses the second at the bound, and its row says the bound", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=full`);
    // One of the 64 set back to its bot's own through the fixture's host itself: 63 are left.
    await page.evaluate(() =>
      (
        window as unknown as {
          clawtrateNotifications: { setTask(task: unknown, choice: string): Promise<unknown> };
        }
      ).clawtrateNotifications.setTask(
        { gatewayId: "fixture", taskKey: "agent:otto:kept-0", sessionId: "kept-0" },
        "bot",
      ),
    );
    await expect.poll(async () => (await kept(page)).tasks.length).toBe(63);
    const host = await hostStandIn(page);
    await choose(page, "On");
    await openTask(page, BACKUP);
    await choose(page, "Off");
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
    expect(await host.sent()).toEqual(["on", "off"]);
    expect(await host.outcomes()).toEqual([]);
    await host.release();
    await expect(page.getByTestId("task-notify-line")).toHaveText(
      "Only 64 tasks can have their own notification setting on this device.",
    );
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    expect(await host.outcomes()).toEqual([
      "kept",
      "Only 64 tasks can have their own notification setting on this device.",
    ]);
    // The first task's success isn't said on the second.
    await settle(page);
    await expect(page.getByTestId("work-announcer")).toHaveText("");
    const tasks = (await kept(page)).tasks;
    expect(tasks).toHaveLength(64);
    expect(tasks).toContainEqual(
      expect.objectContaining({ taskKey: "agent:otto:disk-space", on: true }),
    );
    await openTask(page, DISK);
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await expect(page.getByTestId("task-notify-line")).toHaveCount(0);
  });

  test("F-367: at the bound a new choice is refused in one sentence, and nothing kept is dropped", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=full`);
    await choose(page, "Off");
    await expect(page.getByTestId("task-notify-line")).toHaveText(
      "Only 64 tasks can have their own notification setting on this device.",
    );
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    expect((await kept(page)).tasks).toHaveLength(64);
  });

  test("F-367: with the gateway's identity not known, the row is shown and not offered", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=task-off`);
    await expect(select(page)).toBeEnabled();
    await identityUnknown(page);
    await expect(select(page)).toBeDisabled();
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
  });

  test("F-367: the web preview has no row", async ({ page }) => {
    await openFixture(page, DETAILS);
    await expect(page.getByTestId("work-panel")).toBeVisible();
    await expect(page.getByTestId("task-notifications")).toHaveCount(0);
  });
});

for (const size of [WIDE, PHONE]) {
  test.describe(`quiet hours and a task's own setting, dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test(`F-203: quiet hours on in Settings, ${size.name}`, async ({ page }) => {
      const settings = await notificationSettings(page, "quiet");
      const row = settings.getByTestId("quiet-hours");
      await expect(row.getByRole("switch", { name: "Quiet hours" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await row.scrollIntoViewIfNeeded();
      await picture(page, `quiet-hours-on-dark-${size.name}.png`);
    });

    test(`F-788: Notifications on this Mac off in Settings › Notifications, ${size.name}`, async ({
      page,
    }) => {
      const settings = await notificationSettings(page, "quiet");
      const mac = settings.getByRole("switch", { name: "Notifications on this Mac" });
      await mac.click();
      await expect(mac).toHaveAttribute("aria-checked", "false");
      await expect(settings.getByRole("switch", { name: "Quiet hours" })).toBeDisabled();
      await settings.getByTestId("quiet-hours").scrollIntoViewIfNeeded();
      await picture(page, `notifications-mac-off-dark-${size.name}.png`);
    });

    for (const [name, notify, shown] of [
      ["bot", "on", "Otto's own (On)"],
      ["on", "task-on", "On"],
      ["off", "task-off", "Off"],
      ["unknown", "task-off", "Otto's own (On)"],
    ] as const)
      test(`F-367: a task's own setting, ${name}, ${size.name}`, async ({ page }) => {
        await openFixture(page, `${DETAILS}&notify=${notify}`);
        if (name === "unknown") await identityUnknown(page);
        const row = page.getByTestId("task-notify-select");
        await expect(row).toHaveAccessibleName(`Notifications: ${shown}`);
        if (name === "unknown") await expect(row).toBeDisabled();
        await row.scrollIntoViewIfNeeded();
        await settle(page);
        await expect(page).toHaveScreenshot(`task-notify-${name}-dark-${size.name}.png`);
      });
  });
}
