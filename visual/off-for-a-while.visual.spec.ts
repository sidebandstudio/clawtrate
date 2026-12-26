// Notifications off for a while in the fixture mode (#5081): the choice beside a switch that is off, the
// line that says until when, the time "Until…" opens, and a task's own in its Details. The fixture's
// host is a stand-in (`notify=`): no system notification is shown. Its clock stands at 5:40 PM.
import { test, type Page } from "@playwright/test";
import type {
  DesktopNotifications,
  NotificationsSnapshot,
} from "../packages/core/src/notifications.ts";
import { onEngine } from "./bots-helpers.ts";
import {
  contextFor,
  expect,
  openFixture,
  OTTO_DISK,
  picture,
  settingsPage,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const PHONE = SIZES.find((size) => size.name === "phone")!;
const DETAILS = `scene=main&${OTTO_DISK}&panel=open&tab=details`;

/** Settings › Notifications, with the host's as `notify` chooses them. */
async function notificationsPage(page: Page, notify: string) {
  await openFixture(
    page,
    `scene=main&${OTTO_DISK}&access=admin&panel=closed&notify=${notify}`,
    "dark",
  );
  await onEngine(page);
  await page.keyboard.press("ControlOrMeta+,");
  const settings = settingsPage(page);
  await settings.getByRole("button", { name: "Notifications", exact: true }).click();
  return settings.getByTestId("notifications-page");
}

/**
 * What the host's ends do by themselves, by the stand-in: `whose` is on again, as after its end, and
 * the window is told.
 */
const ends = (page: Page, whose: "device" | "otto" | "task") =>
  page.evaluate((whose) => {
    type Task = { gatewayId: string; taskKey: string; sessionId: string; until: number };
    const host = (
      window as unknown as {
        clawtrateNotifications: {
          get(): Promise<{ forAWhile?: { tasks: Task[] } }>;
          setEnabled(on: boolean): Promise<unknown>;
          setBot(id: string, on: boolean): Promise<unknown>;
          setTask(task: Task, choice: string): Promise<unknown>;
        };
      }
    ).clawtrateNotifications;
    if (whose === "device") return host.setEnabled(true).then(() => {});
    if (whose === "otto") return host.setBot("otto", true).then(() => {});
    return host
      .get()
      .then((now) => host.setTask(now.forAWhile!.tasks[0]!, "bot"))
      .then(() => {});
  }, whose);

/** The connection drops, or is back: its status alone changes, as in the app. */
const connection = (page: Page, status: "reconnecting" | "connected") =>
  page.evaluate((status) => {
    type State = { connection: { status: string } };
    const fixture = (
      window as unknown as {
        clawtrateFixture: { setState(change: (state: State) => State): void };
      }
    ).clawtrateFixture;
    fixture.setState((state) => ({ ...state, connection: { ...state.connection, status } }));
  }, status);

const said = (page: Page) => page.getByTestId("b-announcer").filter({ hasText: /./ });

/** Refuse the first save at once or when the next arrives. The fixture keeps the rest. */
const holdFirstSave = (page: Page, rejectOn: 1 | 2 = 2) =>
  page.evaluate((rejectOn) => {
    const host = (window as unknown as { clawtrateNotifications: DesktopNotifications })
      .clawtrateNotifications;
    const first = Promise.withResolvers<NotificationsSnapshot>();
    let sent = 0;
    const hold =
      <Args extends unknown[]>(write: (...args: Args) => Promise<NotificationsSnapshot>) =>
      (...args: Args) => {
        if (++sent === rejectOn) first.reject(new Error("not kept"));
        return sent === 1 ? first.promise : write(...args);
      };
    host.setBot = hold(host.setBot);
    host.setOffFor = hold(host.setOffFor);
  }, rejectOn);

test.describe("notifications off for a while", () => {
  test.use(contextFor(WIDE, "dark"));

  for (const rejectOn of [1, 2] as const)
    test(`#1414: retrying in Settings clears the bot's own error even when the first save fails ${rejectOn === 1 ? "before" : "during"} the retry`, async ({
      page,
    }) => {
      await openFixture(
        page,
        `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings&notify=on`,
      );
      await onEngine(page);
      await holdFirstSave(page, rejectOn);
      const row = page.getByRole("region", { name: "Notifications" });
      const toggle = row.getByRole("switch");
      await toggle.click();
      if (rejectOn === 1)
        await expect(row.getByRole("alert")).toHaveText("Couldn't keep this on this device.");
      await page.keyboard.press("ControlOrMeta+,");
      const settings = settingsPage(page);
      await settings.getByRole("button", { name: "Notifications", exact: true }).click();
      const otto = settings.getByRole("switch", { name: "Otto" });
      await otto.click();
      await expect(otto).toHaveAttribute("aria-checked", "false");
      await page.keyboard.press("Escape");
      await expect(toggle).toBeVisible();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(row.getByRole("alert")).toHaveCount(0);
    });

  for (const view of ["Settings", "the bot's own settings"])
    for (const retry of ["switch", "pause"])
      test(`#1414: retrying a ${retry} in ${view} keeps focus and leaves no earlier error`, async ({
        page,
      }) => {
        const settings = view === "Settings";
        if (settings) await notificationsPage(page, "bot-off");
        else {
          await openFixture(
            page,
            `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings&notify=bot-off`,
          );
          await onEngine(page);
        }
        await holdFirstSave(page);
        const name = settings ? "Otto" : "Notifications";
        const toggle = page.getByRole("switch", { name, exact: true });
        if (retry === "switch") {
          await toggle.click();
          await toggle.click();
          await expect(toggle).toHaveAttribute("aria-checked", "true");
          await expect(toggle).toBeFocused();
        } else {
          const menu = page.getByRole("button", { name: `${name}: Off for a while` });
          for (const choice of ["For an hour", "Until…"]) {
            await menu.click();
            await page.getByRole("menuitem", { name: choice }).click();
          }
          await expect(toggle).toHaveAccessibleDescription(/^Off until 7 PM/);
          await expect(page.getByTestId("off-until-time")).toBeFocused();
        }
        await expect(page.getByRole("alert")).toHaveCount(0);
      });

  test("#1414: saving another bot's switch or pause keeps the first bot's error", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "bot-off");
    await holdFirstSave(page);
    await shown.getByRole("switch", { name: "Pip" }).click();
    await shown.getByRole("button", { name: "Otto: Off for a while" }).click();
    await page.getByRole("menuitem", { name: "Until…" }).click();
    const otto = shown.getByRole("switch", { name: "Otto" });
    await expect(otto).toHaveAccessibleDescription("Off until 7 PM");
    await expect(shown.getByTestId("off-until-time")).toBeFocused();
    await expect(shown.getByRole("alert")).toHaveText("Couldn't keep this for Pip.");
    await otto.click();
    await expect(otto).toHaveAttribute("aria-checked", "true");
    await expect(shown.getByRole("alert")).toHaveText("Couldn't keep this for Pip.");
  });

  test("#5081: a bot's switch off, then an hour by keyboard: the row says until when, and one press turns it on", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "on");
    const otto = shown.getByRole("switch", { name: "Otto" });
    const choice = shown.getByRole("button", { name: "Otto: Off for a while" });
    await expect(choice).toHaveCount(0);
    await otto.focus();
    await page.keyboard.press("Space");
    // The choice comes before the switch in the row.
    await page.keyboard.press("Shift+Tab");
    await expect(choice).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "For an hour" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(otto).toHaveAccessibleDescription("Off until 6:40 PM");
    await expect(otto).toHaveAttribute("aria-checked", "false");
    await expect(choice).toBeFocused();
    await expect(said(page)).toHaveText("Notifications off for Otto until 6:40 PM");
    await otto.click();
    await expect(otto).toHaveAttribute("aria-checked", "true");
    await expect(choice).toHaveCount(0);
    await expect(shown.getByText("Off until")).toHaveCount(0);
  });

  test("#5081: Until… holds at once, takes another time in its field, and is said once, on leaving it", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "bot-off");
    await shown.getByRole("button", { name: "Otto: Off for a while" }).click();
    await page.getByRole("menuitem", { name: "Until…" }).click();
    const time = shown.getByRole("group", { name: "Otto" }).getByLabel("Until");
    await expect(time).toBeFocused();
    await expect(time).toHaveValue("19:00");
    await expect(shown.getByText("Off until 7 PM")).toBeVisible();
    await time.fill("21:30");
    await expect(shown.getByText("Off until 9:30 PM")).toBeVisible();
    // A time already past today is tomorrow's.
    await time.fill("07:00");
    await expect(shown.getByText("Off until tomorrow, 7 AM")).toBeVisible();
    await expect(said(page)).toHaveCount(0);
    await time.blur();
    await expect(said(page)).toHaveText("Notifications off for Otto until tomorrow, 7 AM");
    await expect(time).toBeVisible();
  });

  test("#5081: a time field with the keyboard, and a menu, that go as the end passes leave it on the row's switch", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "bot-off");
    const otto = shown.getByRole("switch", { name: "Otto" });
    const choice = shown.getByRole("button", { name: "Otto: Off for a while" });
    await choice.click();
    await page.getByRole("menuitem", { name: "Until…" }).click();
    const time = shown.getByTestId("off-until-time");
    await expect(time).toBeFocused();
    await ends(page, "otto");
    await expect(time).toHaveCount(0);
    await expect(otto).toHaveAttribute("aria-checked", "true");
    await expect(otto).toBeFocused();

    await otto.press("Space");
    await choice.click();
    await expect(page.getByRole("menuitem", { name: "For an hour" })).toBeFocused();
    await ends(page, "otto");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(otto).toBeFocused();

    const mac = shown.getByRole("switch", { name: "Notifications on this Mac" });
    await mac.click();
    await shown.getByRole("button", { name: "Notifications on this Mac: Off for a while" }).click();
    await page.getByRole("menuitem", { name: "Until…" }).click();
    await expect(time).toBeFocused();
    await expect(mac).toHaveAccessibleDescription(/^Off until 7 PM/);
    await ends(page, "device");
    await expect(time).toHaveCount(0);
    await expect(mac).toBeFocused();
  });

  test("#5081: this Mac off until tomorrow morning: its own row says so, and every other is as while it is off", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "paused");
    const mac = shown.getByRole("switch", { name: "Notifications on this Mac" });
    await mac.click();
    await shown.getByRole("button", { name: "Notifications on this Mac: Off for a while" }).click();
    await page.getByRole("menuitem", { name: "Until tomorrow morning" }).click();
    await expect(shown.getByTestId("device-notifications")).toContainText(
      "Off until tomorrow, 8 AM",
    );
    await expect(said(page)).toHaveText("Notifications off on this Mac until tomorrow, 8 AM");
    await expect(shown.getByRole("switch", { name: "Otto" })).toBeDisabled();
    await expect(shown.getByRole("button", { name: /: Off for a while$/ })).toHaveCount(1);
    await mac.click();
    await expect(mac).toHaveAttribute("aria-checked", "true");
    await expect(shown.getByText("Off until tomorrow, 8 AM")).toHaveCount(1);
  });

  test("#5081: a bot's own settings have the choice too", async ({ page }) => {
    await openFixture(
      page,
      `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings&notify=bot-off`,
    );
    const row = page.getByTestId("bot-notifications");
    await row.getByRole("button", { name: "Notifications: Off for a while" }).click();
    await page.getByRole("menuitem", { name: "For an hour" }).click();
    const toggle = row.getByRole("switch", { name: "Notifications" });
    await expect(toggle).toHaveAccessibleDescription(/^Off until 6:40 PM/);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(row.getByRole("button", { name: /Off for a while/ })).toHaveCount(0);
  });

  test("#5081: a choice the host couldn't keep leaves the row as it was and says so", async ({
    page,
  }) => {
    const shown = await notificationsPage(page, "failing-off");
    const choice = shown.getByRole("button", { name: "Otto: Off for a while" });
    for (const words of ["For an hour", "Until…"]) {
      await choice.click();
      await page.getByRole("menuitem", { name: words }).click();
      await expect(shown.getByRole("alert")).toHaveText("Couldn't keep this for Otto.");
      await expect(choice).toBeFocused();
      await expect(shown.getByText("Off until")).toHaveCount(0);
      await expect(shown.getByTestId("off-until-time")).toHaveCount(0);
    }
    await expect(shown.getByRole("switch", { name: "Otto" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    await expect(said(page)).toHaveCount(0);
  });

  test("#5081: a task's Details: off for an hour, on again with one press, and Until… with its field", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const select = page.getByTestId("task-notify-select");
    await select.click();
    await page.getByRole("menuitem", { name: "For an hour" }).click();
    await expect(select).toHaveAccessibleName("Notifications: Off until 6:40 PM");
    await expect(select).toBeFocused();
    await page.getByRole("button", { name: "Turn on now" }).click();
    await expect(select).toHaveAccessibleName("Notifications: Otto's own (On)");
    await expect(page.getByRole("button", { name: "Turn on now" })).toHaveCount(0);
    await select.click();
    await page.getByRole("menuitem", { name: "Until…" }).click();
    const time = page.getByTestId("off-until-time");
    await expect(time).toBeFocused();
    await time.fill("21:30");
    await expect(select).toHaveAccessibleName("Notifications: Off until 9:30 PM");
    // Its own setting ends it too.
    await select.click();
    await page.getByRole("menuitemradio", { name: "On", exact: true }).click();
    await expect(select).toHaveAccessibleName("Notifications: On");
    await expect(time).toHaveCount(0);
  });

  test("#5081: a task's time field takes the keyboard on the press alone: after a lost connection it is gone, and what is typed stays in the message", async ({
    page,
  }) => {
    await openFixture(page, `${DETAILS}&notify=on`);
    const select = page.getByTestId("task-notify-select");
    await select.click();
    await page.getByRole("menuitem", { name: "Until…" }).click();
    const time = page.getByTestId("off-until-time");
    await expect(time).toBeFocused();
    const message = page.getByTestId("composer-input");
    await message.click();
    await message.pressSequentially("at ");
    await connection(page, "reconnecting");
    await expect(select).toBeDisabled();
    await connection(page, "connected");
    await expect(select).toHaveAccessibleName("Notifications: Off until 7 PM");
    await expect(time).toHaveCount(0);
    await page.keyboard.type("1130");
    // In the message, wherever its cursor is, and not in the time.
    await expect(message).toHaveValue(/1130/);
    await expect(select).toHaveAccessibleName("Notifications: Off until 7 PM");
    // Its end leaves the keyboard where it is, and takes it from "Turn on now" to the setting.
    await ends(page, "task");
    await expect(select).toHaveAccessibleName("Notifications: Otto's own (On)");
    await expect(message).toBeFocused();
    await select.click();
    await page.getByRole("menuitem", { name: "For an hour" }).click();
    await page.getByRole("button", { name: "Turn on now" }).focus();
    await ends(page, "task");
    await expect(select).toBeFocused();
  });
});

for (const size of [{ ...WIDE, height: 1040 }, PHONE])
  test.describe(`off for a while in Settings, dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    test(`#1414: a failed switch names the bot in Settings and leaves it on, ${size.name}`, async ({
      page,
    }) => {
      const shown = await notificationsPage(page, "failing");
      const bots = shown.getByTestId("notify-bots");
      const toggle = bots.getByRole("switch", { name: "Otto" });
      await toggle.click();
      await expect(bots.getByRole("alert")).toHaveText("Couldn't keep this for Otto.");
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await picture(bots, `notification-switch-refused-dark-${size.name}.png`);
    });

    test(`#5081: until tomorrow morning, a time being chosen, and the choice open, ${size.name}`, async ({
      page,
    }) => {
      const shown = await notificationsPage(page, "paused");
      await shown.getByRole("switch", { name: "Marlow" }).click();
      await shown.getByRole("button", { name: "Marlow: Off for a while" }).click();
      await page.getByRole("menuitem", { name: "Until…" }).click();
      await expect(shown.getByTestId("off-until-time")).toHaveValue("19:00");
      const pip = shown.getByRole("button", { name: "Pip: Off for a while" });
      // In the middle of the window: the menu has room under it.
      await pip.evaluate((button) => button.scrollIntoView({ block: "center" }));
      await picture(page, `off-for-a-while-rows-dark-${size.name}.png`);
      await pip.click();
      await expect(page.getByRole("menuitem", { name: "For an hour" })).toBeVisible();
      await picture(page, `off-for-a-while-menu-dark-${size.name}.png`);
    });

    test(`#5081: this Mac off until a time, ${size.name}`, async ({ page }) => {
      const shown = await notificationsPage(page, "quiet");
      await shown.getByRole("switch", { name: "Notifications on this Mac" }).click();
      await shown
        .getByRole("button", { name: "Notifications on this Mac: Off for a while" })
        .click();
      await page.getByRole("menuitem", { name: "Until…" }).click();
      await expect(shown.getByTestId("off-until-time")).toHaveValue("19:00");
      await picture(page, `off-for-a-while-mac-dark-${size.name}.png`);
    });
  });

for (const size of [WIDE, PHONE])
  test.describe(`off for a while in a task and a bot's settings, dark ${size.name}`, () => {
    test.use(contextFor(size, "dark"));

    for (const pause of [false, true])
      test(`#1414: the bot's own settings explain a failed ${pause ? "pause" : "switch"} and keep the switch as it was, ${size.name}`, async ({
        page,
      }) => {
        const notify = pause ? "failing-off" : "failing";
        await openFixture(
          page,
          `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings&notify=${notify}`,
          "dark",
        );
        await onEngine(page);
        const row = page.getByRole("region", { name: "Notifications" });
        const toggle = row.getByRole("switch", { name: "Notifications" });
        if (pause) {
          await row.getByRole("button", { name: "Notifications: Off for a while" }).click();
          await page.getByRole("menuitem", { name: "For an hour" }).click();
        } else await toggle.click();
        await expect(row.getByRole("alert")).toHaveText("Couldn't keep this on this device.");
        await expect(toggle).toHaveAttribute("aria-checked", String(!pause));
        await expect(row.getByText(/Off until/)).toHaveCount(0);
        await expect(said(page)).toHaveCount(0);
        if (pause) await picture(row, `notification-pause-refused-dark-${size.name}.png`);
      });

    test(`#5081: a task's Details, closed, open and with a time being chosen, ${size.name}`, async ({
      page,
    }) => {
      await openFixture(page, `${DETAILS}&notify=paused`, "dark");
      const select = page.getByTestId("task-notify-select");
      await expect(select).toHaveText("Off until tomorrow, 8 AM");
      await picture(page, `off-for-a-while-task-dark-${size.name}.png`);
      await select.click();
      await expect(page.getByRole("menuitem", { name: "For an hour" })).toBeVisible();
      await picture(page, `off-for-a-while-task-menu-dark-${size.name}.png`);
      await page.getByRole("menuitem", { name: "Until…" }).click();
      await expect(page.getByTestId("off-until-time")).toHaveValue("19:00");
      await picture(page, `off-for-a-while-task-time-dark-${size.name}.png`);
    });

    test(`#5081: a bot's own settings with a time being chosen, ${size.name}`, async ({ page }) => {
      await openFixture(
        page,
        `scene=main&${OTTO_DISK}&access=admin&panel=open&tab=settings&notify=bot-off`,
        "dark",
      );
      await onEngine(page);
      const row = page.getByTestId("bot-notifications");
      await row.getByRole("button", { name: "Notifications: Off for a while" }).click();
      await page.getByRole("menuitem", { name: "Until…" }).click();
      await expect(row.getByTestId("off-until-time")).toHaveValue("19:00");
      await row.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await picture(page, `off-for-a-while-bot-dark-${size.name}.png`);
    });
  });
