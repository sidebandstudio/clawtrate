// Desktop notifications in the fixture mode (docs/design/notifications.md): a bot's Notifications
// switch in its settings, its state when the system has notifications off, what choosing a
// notification opens, quiet hours in Settings › Conversation, and a task's own setting in its
// Details. The fixture's host is a stand-in: no system notification is shown, and one
// can't be pictured here.
import { test, type Page } from "@playwright/test";
import { contextFor, expect, openFixture, OTTO_DISK, settle, SIZES } from "./fixture.ts";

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
    card: null;
  }): void;
};
const stand = (page: Page) =>
  page.evaluate(() => {
    const host = (window as unknown as { clawtrateNotifications?: Stand }).clawtrateNotifications;
    return host ? { shownBot: host.shownBot } : null;
  });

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
    await expect(tab.getByRole("heading", { name: "Notifications", level: 3 })).toBeVisible();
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

  test("F-204: with the system's notifications off, a mark and where to turn them on", async ({
    page,
  }) => {
    await openFixture(page, `${PANE}&notify=system-off`);
    const toggle = page.getByRole("switch", { name: "Notifications" });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("system-notify-off")).toBeVisible();
    await expect(toggle).toHaveAccessibleDescription(
      "Your system has notifications off for Clawtrate. Turn them on in System Settings › Notifications › Clawtrate. Kept on this device.",
    );
  });
});

test.describe("what the host is told and what a notification opens", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-204: the host is told which bot is on screen", async ({ page }) => {
    await openFixture(page, `scene=main&${OTTO_DISK}&notify=on`);
    await expect.poll(async () => (await stand(page))?.shownBot).toBe("otto");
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
});

test.describe("1440 dark", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-202: the Notifications switch in a bot's settings", async ({ page }) => {
    await openFixture(page, `${PANE}&notify=on`);
    const row = page.getByTestId("bot-notifications");
    await row.scrollIntoViewIfNeeded();
    await settle(page);
    await expect(page).toHaveScreenshot("notifications-on-dark-1440.png");
  });

  test("F-204: the switch while the system has notifications off, its i open", async ({ page }) => {
    await openFixture(page, `${PANE}&notify=system-off`);
    const row = page.getByTestId("bot-notifications");
    await row.scrollIntoViewIfNeeded();
    await row.getByRole("button", { name: "About Notifications" }).focus();
    await expect(page.locator("#bot-notify-note")).toBeVisible();
    await settle(page);
    await expect(page).toHaveScreenshot("notifications-system-off-dark-1440.png");
  });
});

/** Settings › Conversation, with the host's notifications as `notify` chooses them. */
async function conversationSettings(page: Page, notify: string | null) {
  await openFixture(
    page,
    `scene=composer&${OTTO_DISK}&panel=closed${notify ? `&notify=${notify}` : ""}`,
  );
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Conversation", exact: true }).click();
  await expect(settings.getByTestId("turn-limit")).toBeVisible();
  return settings;
}

/** The host's stand-in as the page left it. */
const kept = (page: Page) =>
  page.evaluate(() =>
    (
      window as unknown as {
        clawtrateNotifications: {
          get(): Promise<{ quiet: unknown; tasks: { taskKey: string; on: boolean }[] }>;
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

test.describe("quiet hours", () => {
  test.use(contextFor(WIDE, "dark"));

  test("F-203: off by default, beside the turn limit; on by keyboard, 22:00 to 08:00 until changed", async ({
    page,
  }) => {
    const settings = await conversationSettings(page, "on");
    const toggle = settings.getByRole("switch", { name: "Quiet hours" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(toggle).toHaveAccessibleDescription(
      "No notifications from the start to the end time, by this device's clock. Kept on this device.",
    );
    await expect(settings.getByTestId("quiet-hours-from")).toHaveCount(0);
    await toggle.focus();
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(settings.getByLabel("From", { exact: true })).toHaveValue("22:00");
    await expect(settings.getByLabel("To", { exact: true })).toHaveValue("08:00");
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
    const settings = await conversationSettings(page, "quiet");
    await settings.getByLabel("To", { exact: true }).fill("06:45");
    await expect
      .poll(async () => (await kept(page)).quiet)
      .toEqual({
        on: true,
        from: { hour: 22, minute: 0 },
        to: { hour: 6, minute: 45 },
      });
    await expect(settings.getByLabel("To", { exact: true })).toHaveValue("06:45");
  });

  test("F-203: a change the host couldn't keep puts the row back and says so", async ({ page }) => {
    const settings = await conversationSettings(page, "failing");
    const toggle = settings.getByRole("switch", { name: "Quiet hours" });
    await toggle.click();
    await expect(settings.getByRole("alert")).toHaveText("Couldn't keep this on this device.");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
  });

  test("F-203: the web preview has no quiet hours", async ({ page }) => {
    const settings = await conversationSettings(page, null);
    await expect(settings.getByTestId("quiet-hours")).toHaveCount(0);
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
   * The host's saves of a task's own setting held in the page: each starts once the one before it
   * has ended, as the desktop host keeps them, and the first waits for `release`. The saves
   * numbered in `refused` (from 0) are refused. Gives the choices sent so far.
   */
  const holdTaskSaves = async (page: Page, refused: number[] = []) => {
    await page.evaluate((refused) => {
      type Host = { setTask(task: unknown, choice: string): Promise<unknown> };
      const host = (window as unknown as { clawtrateNotifications: Host }).clawtrateNotifications;
      const setTask = host.setTask.bind(host);
      const sent: string[] = [];
      let release: () => void = () => {};
      let last: Promise<unknown> = new Promise<void>((resolve) => (release = resolve));
      Object.assign(window, { taskSaves: { sent, release: () => release() } });
      host.setTask = (task, choice) => {
        const n = sent.push(choice) - 1;
        const done = last.then(() =>
          refused.includes(n) ? Promise.reject(new Error("not kept")) : setTask(task, choice),
        );
        last = done.catch(() => {});
        return done;
      };
    }, refused);
    return {
      sent: () =>
        page.evaluate(
          () => (window as unknown as { taskSaves: { sent: string[] } }).taskSaves.sent,
        ),
      release: () =>
        page.evaluate(() =>
          (window as unknown as { taskSaves: { release(): void } }).taskSaves.release(),
        ),
    };
  };
  /** The Work pane closed and opened again: its Details drawn anew from what the host has. */
  const reopen = async (page: Page) => {
    await page.getByRole("button", { name: "Hide work panel" }).click();
    await expect(page.getByTestId("work-panel")).toHaveCount(0);
    await page.getByRole("button", { name: "Show work panel" }).click();
  };

  test("F-367: back to the bot's own while On is still being kept: the bot's own is kept, as reopening shows", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const saves = await holdTaskSaves(page);
    await choose(page, "On");
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await choose(page, "Otto's own (On)");
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await saves.release();
    await expect(page.getByTestId("work-announcer")).toHaveText(
      "Notifications as Otto's own for this task",
    );
    expect(await saves.sent()).toEqual(["on", "bot"]);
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
    const saves = await holdTaskSaves(page);
    await choose(page, "On");
    await choose(page, "Otto's own (On)");
    await choose(page, "Off");
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
    await saves.release();
    await expect(page.getByTestId("work-announcer")).toHaveText("Notifications off for this task");
    expect(await saves.sent()).toEqual(["on", "bot", "off"]);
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
    const saves = await holdTaskSaves(page, [1]);
    await choose(page, "On");
    await choose(page, "Otto's own (On)");
    await saves.release();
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
    const saves = await holdTaskSaves(page, [0]);
    await choose(page, "On");
    await choose(page, "Otto's own (On)");
    await saves.release();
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
    const saves = await holdTaskSaves(page);
    await choose(page, "On");
    await expect(select(page)).toHaveAccessibleName("Notifications: On");
    await page.evaluate(() =>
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
        connection: { ...state.connection, gatewayId: "another-gateway" },
        discovery: {
          ...state.discovery,
          tasksRead: state.discovery.tasksRead && {
            ...state.discovery.tasksRead,
            gatewayId: "another-gateway",
          },
        },
      })),
    );
    await expect(select(page)).toHaveAccessibleName("Notifications: Otto's own (On)");
    await choose(page, "Off");
    await saves.release();
    await expect(page.getByTestId("work-announcer")).toHaveText("Notifications off for this task");
    expect(await saves.sent()).toEqual(["on", "off"]);
    expect((await kept(page)).tasks).toEqual([
      expect.objectContaining({ gatewayId: gateway, on: true }),
      expect.objectContaining({ gatewayId: "another-gateway", on: false }),
    ]);
    await expect(select(page)).toHaveAccessibleName("Notifications: Off");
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

    for (const [name, notify] of [
      ["off", "on"],
      ["on", "quiet"],
    ] as const)
      test(`F-203: quiet hours ${name} in Settings, ${size.name}`, async ({ page }) => {
        const settings = await conversationSettings(page, notify);
        const row = settings.getByTestId("quiet-hours");
        await expect(row.getByRole("switch", { name: "Quiet hours" })).toHaveAttribute(
          "aria-checked",
          name === "on" ? "true" : "false",
        );
        await row.scrollIntoViewIfNeeded();
        await settle(page);
        await expect(page).toHaveScreenshot(`quiet-hours-${name}-dark-${size.name}.png`);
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
