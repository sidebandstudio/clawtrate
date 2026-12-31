// The rail's task actions in the fixture: keyboard paths, where focus goes
// after each action, what the host is asked, and that a read-only connection
// offers none of them.
import type { BridgeCommand } from "../packages/core/src/bridge.ts";
import { expect, test, type Page } from "@playwright/test";
import { RAIL_NOTICE_MS } from "../packages/ui/src/task-menu.ts";
import {
  contextFor,
  moveTarget,
  NOW,
  openFixture,
  picture,
  repeatsAlone,
  sentStamp,
  settle,
  SIZES,
} from "./fixture.ts";

const WIDE = SIZES.find((size) => size.name === "1440")!;
const OTTO = "bot=otto&task=agent:otto:disk-space";
/** What the circle says on a task with something running, queued or waiting. */
const BUSY = "This task is still working. Stop it first.";

test.use(contextFor(WIDE, "light"));

const rail = (page: Page) => page.getByRole("navigation", { name: "Bots" });
const bot = (page: Page, name: string) =>
  page.getByTestId("bot").and(page.getByRole("button", { name: new RegExp(`^${name}\\b`) }));
const tasksOf = (page: Page, name: string) =>
  page.getByRole("list", { name: `${name}'s tasks` }).getByTestId("task");
const taskRow = (page: Page, title: string) =>
  page.getByTestId("task").filter({ hasText: title }).first();
/** The commands the interface sent the host, of one kind. */
const sent = (page: Page, type: string) =>
  page.evaluate(
    (kind) =>
      (
        window as unknown as { clawtrateFixture: { sent: BridgeCommand[] } }
      ).clawtrateFixture.sent.filter((command) => command.type === kind),
    type,
  );

async function taskMenu(page: Page, title: string) {
  if (!(await taskRow(page, title).isVisible()))
    await page.locator(".show-all[aria-expanded=false]").click();
  await taskRow(page, title).focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu", { name: new RegExp(`^${title}`) })).toBeVisible();
}

test("F-012 F-054: on a writing connection each bot has a New task button, and the bots' + adds a bot; New task creates an empty task, selects it and focuses its composer", async ({
  page,
}) => {
  await openFixture(page, `gateway=on&scene=rail-write&${OTTO}`, "light");
  const create = page.getByRole("button", { name: "New task with Otto" });
  await expect(create).toHaveAttribute("title", "New task with Otto");
  const [c, r] = await Promise.all([create.boundingBox(), rail(page).boundingBox()]);
  expect(r!.x + r!.width - (c!.x + c!.width)).toBeLessThan(20);
  const plus = page.locator(".rail-bots-head").getByTestId("plus");
  await expect(plus).toHaveAccessibleName("Add a bot");
  await expect(plus).toHaveAttribute("aria-haspopup", "dialog");
  // A writing connection without admin: Import is in the machine menu, shown and not offered.
  await page.locator(".rail-footer .gateway-pill").click();
  await expect(
    page.getByRole("menuitem", { name: /^Import a bot file…/ }),
  ).toHaveAccessibleDescription("Importing a bot needs admin access.");
  await page.keyboard.press("Escape");

  await create.click();
  // Selected, first in Otto's tasks, and the composer has focus.
  await expect(page.locator(".title-pill-task")).toHaveText("New task");
  await expect(tasksOf(page, "Otto").first()).toHaveAttribute("aria-current", "true");
  await expect(tasksOf(page, "Otto").first()).toHaveAccessibleName("New task");
  await expect(page.locator(".composer-input")).toBeFocused();
  expect(await sent(page, "newTask")).toEqual([{ type: "newTask", botId: "otto", label: null }]);
});

test("F-054: Show more lists the rest of the open bot's tasks, says it is open, and turns its chevron down", async ({
  page,
}) => {
  await openFixture(page, `scene=main&${OTTO}`, "light");
  const more = page.getByRole("list", { name: "Otto's tasks" }).locator(".show-all");
  const turn = () =>
    more.locator(".icon").evaluate((icon) => {
      const m = new DOMMatrix(getComputedStyle(icon).transform);
      return Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI);
    });
  await expect(more).toHaveAccessibleName("Show 11 more");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect.poll(turn).toBe(0);
  await more.click();
  // Fourteen tasks and Main.
  await expect(tasksOf(page, "Otto")).toHaveCount(14);
  await expect(more).toHaveAccessibleName("Show less");
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect.poll(turn).toBe(90);
});

test("F-054: New task from the bot's menu, from its row and with ⌥T, each selects the new task with focus in its composer", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  // A bot that is not open: its menu.
  await bot(page, "Juniper").focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "New task" }).click();
  await expect(page.locator(".composer-input")).toBeFocused();
  await expect(tasksOf(page, "Juniper").first()).toHaveAttribute("aria-current", "true");
  await page.getByRole("button", { name: "New task with Juniper" }).click();
  await expect(page.locator(".composer-input")).toBeFocused();
  expect((await sent(page, "newTask")).length).toBe(2);
  // The shortcut, from anywhere.
  await page.locator(".transcript, .conversation").first().click();
  await page.keyboard.press("Alt+KeyT");
  await expect.poll(async () => (await sent(page, "newTask")).length).toBe(3);
  await expect(page.locator(".composer-input")).toBeFocused();
});

test("F-054: one create per activation, however fast the presses; one read per open of an unread task", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  // Two clicks dispatched in the same moment, before any answer.
  await page.getByRole("button", { name: "New task with Otto" }).evaluate((row: HTMLElement) => {
    row.click();
    row.click();
  });
  await expect(page.locator(".composer-input")).toBeFocused();
  await expect(tasksOf(page, "Otto").filter({ hasText: "New task" })).toHaveCount(1);
  expect(await sent(page, "newTask")).toHaveLength(1);
  // A double-click once that one is made: one more.
  await page.getByRole("button", { name: "New task with Otto" }).dblclick();
  await expect.poll(async () => (await sent(page, "newTask")).length).toBe(2);
  await expect(page.locator(".composer-input")).toBeFocused();
  await expect(tasksOf(page, "Otto").filter({ hasText: "New task" })).toHaveCount(2);
  await page.locator(".show-all").click();
  // Opening an unread task: one read, though the row changes as it is read.
  await taskRow(page, "Weekly backup check").click();
  await expect(taskRow(page, "Weekly backup check").locator(".unread-dot")).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await sent(page, "markTask")).filter(
          (command) => "key" in command && command.key === "agent:otto:backup-check",
        ).length,
    )
    .toBe(1);
  await page.waitForFunction(() => document.querySelector(".composer-input") !== null);
  expect(
    (await sent(page, "markTask")).filter(
      (command) => "key" in command && command.key === "agent:otto:backup-check",
    ),
  ).toEqual([{ type: "markTask", key: "agent:otto:backup-check", unread: false, opened: true }]);
});

test("F-022: a refused unread change leaves the rail and the badge as the gateway reports them", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  const badge = () =>
    page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: { badge: number | null } }).clawtrateFixture
          .badge,
    );
  await expect.poll(badge).not.toBeNull();
  const before = await badge();
  await page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { refuse(type: string): void } }
    ).clawtrateFixture.refuse("markTask"),
  );
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Mark as unread" }).click();
  await expect(page.getByTestId("rail-notice")).toContainText(
    "Couldn't mark it unread. The gateway refused the change.",
  );
  await expect(taskRow(page, "Certificate renewal")).toHaveAccessibleName(
    "Certificate renewal warning",
  );
  expect(await badge()).toBe(before);
  await taskMenu(page, "Weekly backup check");
  await page.getByRole("menuitem", { name: "Mark as read" }).click();
  await expect(page.getByTestId("rail-notice")).toContainText("Couldn't mark it read.");
  await expect(taskRow(page, "Weekly backup check").locator(".unread-dot")).toHaveCount(1);
  expect(await badge()).toBe(before);
});

test("F-022: two clicks at once on an unread task open it with one read", async ({ page }) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  // Both clicks dispatched in the same moment, before any answer.
  await taskRow(page, "Weekly backup check").evaluate((row: HTMLElement) => {
    row.click();
    row.click();
  });
  await expect(page.locator(".title-pill-task")).toHaveText("Weekly backup check");
  const reads = async () =>
    (await sent(page, "markTask")).filter(
      (command) => "key" in command && command.key === "agent:otto:backup-check",
    );
  await expect.poll(async () => (await reads()).length).toBe(1);
  await page.waitForFunction(() => document.querySelector(".composer-input") !== null);
  expect(await reads()).toEqual([
    { type: "markTask", key: "agent:otto:backup-check", unread: false, opened: true },
  ]);
});

test("F-022: a refused read on opening leaves the task unread in the rail and the badge, as the gateway has it", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  const badge = () =>
    page.evaluate(
      () =>
        (window as unknown as { clawtrateFixture: { badge: number | null } }).clawtrateFixture
          .badge,
    );
  await expect.poll(badge).not.toBeNull();
  const before = await badge();
  await page.evaluate(() =>
    (
      window as unknown as { clawtrateFixture: { refuse(type: string): void } }
    ).clawtrateFixture.refuse("markTask"),
  );
  const unread = taskRow(page, "Weekly backup check");
  await expect(unread.locator(".unread-dot")).toHaveCount(1);
  await unread.click();
  await expect.poll(async () => (await sent(page, "markTask")).length).toBeGreaterThan(0);
  // Leaving it, its read is refused again: the dot and the badge stay as the gateway reports.
  await taskRow(page, "Disk almost full on the media box").click();
  await expect.poll(async () => (await sent(page, "markTask")).length).toBeGreaterThanOrEqual(2);
  await expect(unread.locator(".unread-dot")).toHaveCount(1);
  await expect.poll(badge).toBe(before);
});

test("F-278: a confirmed delete of a settled task removes its row and its menu at once", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await page.getByRole("button", { name: "Settled" }).click();
  const archived = page.getByRole("list", { name: "Otto's settled tasks" });
  await expect(archived.getByTestId("archived-task")).toHaveCount(2);
  await archived
    .getByTestId("archived-task")
    .filter({ hasText: "Old printer driver" })
    .click({ button: "right" });
  // The host is pointed at a gateway anew while the menu is open: its Delete keeps the menu's stamp.
  const before = await moveTarget(page);
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => sentStamp(page, "deleteTask")).toEqual(before);
  await expect(
    archived.getByTestId("archived-task").filter({ hasText: "Old printer driver" }),
  ).toHaveCount(0);
  await expect(archived.getByTestId("archived-task")).toHaveCount(1);
  await expect(page.getByRole("menu")).toHaveCount(0);
});

/** Otto with 120 settled tasks, as the engine lists them, 50 at a time; `fails`: the next page, once. */
async function manySettled(page: Page, fails: boolean) {
  await page.evaluate(
    ([now, fails]) => {
      const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      const invoke = fixture.invoke.bind(fixture);
      const task = (n: number) => ({
        ...{ key: `settled-${n}`, botId: "otto", sessionId: null, preview: null },
        ...{ title: `Check ${n + 1} of the disks`, updatedAt: null },
        archivedAt: now - n * 3_600_000,
      });
      const all = Array.from({ length: 120 }, (_, n) => task(n));
      const count = () =>
        fixture.setState((state) => ({
          ...state,
          bots: (state.bots as { id: string }[]).map((bot) =>
            bot.id === "otto" ? { ...bot, archivedTasks: all.length } : bot,
          ),
        }));
      let failed = !fails;
      fixture.invoke = (command) => {
        if (command.type !== "listArchived") return invoke(command);
        const after = command.after as { key: string } | undefined;
        if (after && !failed) {
          failed = true;
          return Promise.reject(new Error("Clawtrate isn't connected."));
        }
        const from = after ? all.findIndex(({ key }) => key === after.key) + 1 : 0;
        return Promise.resolve({
          tasks: all.slice(from, from + 50),
          more: from + 50 < all.length,
        });
      };
      Object.assign(window, {
        settleOneMore: () => {
          all.unshift(task(-1));
          count();
        },
        leaveSettled: (many: number) => {
          all.length = many;
          count();
        },
      });
      count();
    },
    [NOW.getTime(), fails] as const,
  );
}

for (const size of SIZES.filter(({ name }) => name === "1440" || name === "phone"))
  test.describe(`Settled tasks past the first 50, at ${size.name}`, () => {
    test.use(contextFor(size));

    test("#5364: Show 50 more leaves the list where it is, moves the keyboard to the first new task, and is still there after a page that failed", async ({
      page,
    }) => {
      await openFixture(page, `scene=rail-write&${OTTO}`, "dark");
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await manySettled(page, true);
      await page.getByRole("button", { name: "Settled" }).click();
      const list = page.getByRole("list", { name: "Otto's settled tasks" });
      const rows = list.getByTestId("archived-task");
      await expect(rows).toHaveCount(50);
      const older = list.getByRole("button", { name: "Show 50 more" });
      await older.focus();
      await page.keyboard.press("Enter");
      await expect(list.getByRole("alert")).toHaveText(
        "Couldn't read the settled tasks. Clawtrate isn't connected.",
      );
      await expect(older).toBeFocused();
      await expect(rows).toHaveCount(50);
      await picture(page, `rail-settled-older-failed-dark-${size.name}.png`);
      const last = await rows.last().boundingBox();
      await page.keyboard.press("Enter");
      await expect(rows).toHaveCount(100);
      await expect(list.getByRole("alert")).toHaveCount(0);
      await expect(rows.nth(50)).toBeFocused();
      expect(await rows.nth(49).boundingBox()).toEqual(last);
      // The last page takes the button with it: the keyboard still goes to the first new task.
      await expect(older).toHaveCount(0);
      const rest = list.getByRole("button", { name: "Show 20 more" });
      await rest.focus();
      await page.keyboard.press("Enter");
      await expect(rows).toHaveCount(120);
      await expect(rest).toHaveCount(0);
      await expect(rows.nth(100)).toBeFocused();
    });

    test("#5364: read again, the settled tasks keep the keyboard when its row or the button goes", async ({
      page,
    }) => {
      await openFixture(page, `scene=rail-write&${OTTO}`, "dark");
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).click();
      await manySettled(page, false);
      await page.getByRole("button", { name: "Settled" }).click();
      const list = page.getByRole("list", { name: "Otto's settled tasks" });
      const rows = list.getByTestId("archived-task");
      await expect(rows).toHaveCount(50);
      // One settled elsewhere pushes the last row off.
      await rows.last().focus();
      await page.evaluate(() => (window as unknown as { settleOneMore(): void }).settleOneMore());
      await expect(rows.last()).toHaveAccessibleName("Reopen Check 49 of the disks");
      await expect(rows).toHaveCount(50);
      await expect(rows.last()).toBeFocused();
      // The rest reopened elsewhere, the button goes.
      const older = list.getByRole("button", { name: "Show 50 more" });
      await older.focus();
      await page.evaluate(() =>
        (window as unknown as { leaveSettled(many: number): void }).leaveSettled(40),
      );
      await expect(older).toHaveCount(0);
      await expect(rows).toHaveCount(40);
      await expect(rows.last()).toBeFocused();
    });
  });

test("#450: a settled row read before the host's target moved acts with the stamp of its read; a failed read again shows no stale rows", async ({
  page,
}) => {
  type Rail = {
    clawtrateFixture: {
      refuse(type: string): void;
      allow(type: string): void;
      holdRail(type: string): void;
      releaseRail(): void;
      getState(): { connection: { gatewayId: string | null; target: number } };
    };
  };
  /** One of the fixture's rail hooks, with the command type it is for. */
  const rail = (hook: "refuse" | "allow" | "holdRail" | "releaseRail", type = "listArchived") =>
    page.evaluate(
      ([hook, type]) => {
        const fixture = (window as unknown as Rail).clawtrateFixture;
        if (hook === "releaseRail") fixture.releaseRail();
        else fixture[hook](type);
      },
      [hook, type] as const,
    );
  const stampNow = () =>
    page.evaluate(() => {
      const { gatewayId, target } = (window as unknown as Rail).clawtrateFixture.getState()
        .connection;
      return { gatewayId, target };
    });
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await page.getByRole("button", { name: "Settled" }).click();
  const archived = page.getByRole("list", { name: "Otto's settled tasks" });
  const rows = archived.getByTestId("archived-task");
  await expect(rows).toHaveCount(2);

  // The host is pointed at a gateway anew; until the list is read again, the rows shown are the
  // ones read before, and a row's Delete carries the stamp of that read.
  await rail("holdRail");
  const before = await moveTarget(page);
  await expect.poll(async () => (await sent(page, "listArchived")).length).toBe(2);
  await rows.filter({ hasText: "Old printer driver" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => sentStamp(page, "deleteTask")).toEqual(before);
  await rail("releaseRail");

  // When that read again fails, the list says so and shows no rows to act on.
  await rail("refuse");
  await moveTarget(page);
  await expect(archived.getByRole("alert")).toContainText("Couldn't read the settled tasks.");
  await expect(rows).toHaveCount(0);

  // A later read that works brings the rows back, and they act with the stamp of that read.
  await rail("allow");
  await page.getByRole("button", { name: "Settled" }).click();
  await page.getByRole("button", { name: "Settled" }).click();
  await expect(rows.filter({ hasText: "Flush the DNS cache" })).toHaveCount(1);
  const now = await stampNow();
  await rows.filter({ hasText: "Flush the DNS cache" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => sentStamp(page, "deleteTask")).toEqual(now);
});

type Fixture = {
  setState: (change: (state: Record<string, unknown>) => Record<string, unknown>) => void;
  invoke: (command: Record<string, unknown>) => Promise<unknown>;
  send: (command: Record<string, unknown>) => Promise<void>;
  refuse: (type: string) => void;
  raceArchive: () => void;
  badge: number | null;
  getState: () => { tasksByBot: Record<string, Array<{ key: string; unread: boolean }>> };
};

test("F-769: Settle: a task that starts working as Settle goes out gets the Stop and settle question, not an error", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await taskMenu(page, "Certificate renewal");
  const archive = page.getByRole("menuitem", { name: "Settle", exact: true });
  // Where Settle is offered, it says where the task goes.
  await expect(archive).toHaveAccessibleDescription("Find it again under Settled.");
  // The gateway's task starts working while the request is out, before it answers.
  await page.evaluate(() => {
    const bridge = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = (command) => {
      if (command.type === "archiveTask")
        bridge.setState((state) => {
          const tasksByBot = state.tasksByBot as Record<string, Array<Record<string, unknown>>>;
          return {
            ...state,
            tasksByBot: {
              ...tasksByBot,
              otto: tasksByBot.otto!.map((task) =>
                task.key === command.key ? { ...task, status: "running" } : task,
              ),
            },
          };
        });
      return invoke(command);
    };
  });
  await archive.click();
  const dialog = page.getByRole("dialog", { name: /Stop and settle/ });
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("rail-notice")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Stop and settle" }).click();
  await expect(taskRow(page, "Certificate renewal")).toHaveCount(0);
});

test("F-769: Settle: the circle on a running, waiting or queued task settles nothing, stops nothing and asks nothing; it says why", async ({
  page,
}) => {
  for (const [botId, botName, title] of [
    ["otto", "Otto", "Rotate the logs"],
    ["pip", "Pip", "Birthday dinner"],
    [
      "quartermaster",
      "Quartermaster of the Family Calendar and Errands",
      "Pick up the dry cleaning",
    ],
  ] as const) {
    await page.clock.install({ time: NOW });
    await openFixture(page, `scene=rail-waiting&bot=${botId}`, "light");
    await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
    const row = tasksOf(page, botName).filter({ hasText: title });
    const circle = page
      .getByRole("list", { name: `${botName}'s tasks` })
      .getByRole("button", { name: new RegExp(`^Settle ${title}`) });
    // Faint, said to be unavailable, and why, before any press.
    await expect(circle).toHaveAttribute("aria-disabled", "true");
    await expect(circle).toHaveAccessibleDescription("This task is still working. Stop it first.");
    // A press still reaches it (Playwright waits for an aria-disabled control to be enabled).
    await circle.click({ force: true });
    // Nothing failed: the ordinary notice, the line alone, a status said once, no Undo.
    const notice = page.getByTestId("rail-notice");
    await expect(notice).toHaveText(BUSY);
    await expect(notice).toHaveRole("status");
    await expect(notice).toHaveAttribute("data-tone", "info");
    // Its one control is Dismiss: no Undo.
    await expect(notice.getByRole("button")).toHaveCount(1);
    await expect(notice.getByRole("button")).toHaveAccessibleName("Dismiss notice");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.getByRole("status").filter({ hasText: BUSY })).toHaveCount(1);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    // It goes by itself after a line alone's time.
    await page.clock.runFor(RAIL_NOTICE_MS.alone);
    await expect(notice).toHaveCount(0);
    // The keyboard gets the same answer.
    await circle.focus();
    await page.keyboard.press("Enter");
    await expect(notice).toHaveText(BUSY);
    await expect(notice).toHaveRole("status");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row).toHaveCount(1);
    expect(await sent(page, "archiveTask")).toEqual([]);
    expect(await sent(page, "stopRun")).toEqual([]);
  }
});

test("F-769 F-770: Settle: a task that starts working as the circle's settle goes out says why in the ordinary notice, and nothing stops", async ({
  page,
}) => {
  await page.clock.install({ time: NOW });
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  await page.evaluate(() => {
    const bridge = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const invoke = bridge.invoke.bind(bridge);
    bridge.invoke = (command) => {
      if (command.type === "archiveTask")
        bridge.setState((state) => {
          const tasksByBot = state.tasksByBot as Record<string, Array<Record<string, unknown>>>;
          return {
            ...state,
            tasksByBot: {
              ...tasksByBot,
              otto: tasksByBot.otto!.map((task) =>
                task.key === command.key ? { ...task, status: "running" } : task,
              ),
            },
          };
        });
      return invoke(command);
    };
  });
  await page.locator(".show-all").click();
  await page
    .getByRole("list", { name: "Otto's tasks" })
    .getByRole("button", { name: /^Settle Certificate renewal/ })
    .click();
  // The fixture answers after 120 ms: the refusal, with its kind, as the engine client gives it.
  await page.clock.runFor(200);
  // Told apart by the refusal's kind, never its words: the same ordinary notice as a task the app
  // already knew was working. The line alone, a status said once, no Undo.
  const notice = page.getByTestId("rail-notice");
  await expect(notice).toHaveText(BUSY);
  await expect(notice).toHaveRole("status");
  await expect(notice).toHaveAttribute("data-tone", "info");
  await expect(notice.getByRole("button")).toHaveCount(1);
  await expect(notice.getByRole("button")).toHaveAccessibleName("Dismiss notice");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: BUSY })).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(taskRow(page, "Certificate renewal")).toHaveCount(1);
  // Only the one settle went, and nothing was stopped.
  expect(await sent(page, "archiveTask")).toEqual([
    { type: "archiveTask", key: "agent:otto:cert-renewal", stop: false, stamp: expect.any(Object) },
  ]);
  expect(await sent(page, "stopRun")).toEqual([]);
  // It goes by itself after the ordinary notice's time.
  await page.clock.runFor(RAIL_NOTICE_MS.alone);
  await expect(notice).toHaveCount(0);
});

test("F-769: Settle: a settle that really fails keeps the red notice with the task's name, and the row stays", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.refuse("archiveTask"),
  );
  await page.locator(".show-all").click();
  await page
    .getByRole("list", { name: "Otto's tasks" })
    .getByRole("button", { name: /^Settle Certificate renewal/ })
    .click();
  const notice = page.getByTestId("rail-notice");
  await expect(notice).toHaveRole("alert");
  await expect(notice).not.toHaveAttribute("data-tone");
  await expect(notice).toContainText("Couldn't settle Certificate renewal warning.");
  await expect(taskRow(page, "Certificate renewal")).toHaveCount(1);
});

test("F-769: Settle: the menu's note says the run ends while one runs, waits or is queued, and where the task goes otherwise", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await taskMenu(page, "Rotate the logs");
  await expect(
    page.getByRole("menuitem", { name: "Stop and settle…" }),
  ).toHaveAccessibleDescription("Ends anything running in this task.");
  await page.keyboard.press("Escape");
  await taskMenu(page, "Router firmware");
  await expect(
    page.getByRole("menuitem", { name: "Settle", exact: true }),
  ).toHaveAccessibleDescription("Find it again under Settled.");
});

test("F-769: Settle: when the settle stopped a run that had just started, the notice says so, with Undo", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await page.evaluate(() =>
    (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.raceArchive(),
  );
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  const notice = page.getByTestId("rail-notice");
  await expect(notice).toContainText("Settled. A run that had just started was stopped.");
  await expect(notice).toHaveAttribute("role", "status");
  await notice.getByRole("button", { name: "Undo" }).click();
  await expect(taskRow(page, "Certificate renewal")).toBeVisible();
  // A settle that met no run says only that it settled, with Undo.
  await taskMenu(page, "Router firmware");
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  await expect(taskRow(page, "Router firmware")).toHaveCount(0);
  await expect(notice).toHaveText(/^Settled “Router firmware[^”]*”Undo$/);
});

/** Settles Router firmware on the page's held clock: its notice, with Undo. */
async function settledWithUndo(page: Page) {
  await page.clock.install({ time: NOW });
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await page.clock.pauseAt(new Date(NOW.getTime() + 60_000));
  await taskMenu(page, "Router firmware");
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  await page.clock.runFor(200);
  const notice = page.getByTestId("rail-notice");
  await expect(notice).toHaveText(/^Settled “Router firmware[^”]*”Undo$/);
  return notice;
}

/**
 * The window going behind another (or hidden) and coming back, as the page sees it: its document
 * reports no keyboard focus (or hidden), then the event. Sent in the page, so nothing races (#3405).
 */
async function leaveWindow(page: Page, how: "behind" | "hidden") {
  await page.evaluate((how) => {
    if (how === "behind") {
      Object.defineProperty(document, "hasFocus", { configurable: true, value: () => false });
      window.dispatchEvent(new Event("blur"));
    } else {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => "hidden",
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }
  }, how);
}
async function returnToWindow(page: Page, how: "behind" | "hidden") {
  await page.evaluate((how) => {
    if (how === "behind") {
      delete (document as { hasFocus?: unknown }).hasFocus;
      window.dispatchEvent(new Event("focus"));
    } else {
      delete (document as { visibilityState?: unknown }).visibilityState;
      document.dispatchEvent(new Event("visibilitychange"));
    }
  }, how);
}

for (const how of ["behind", "hidden"] as const)
  test(`#3405: a notice with Undo waits while its window is ${how === "behind" ? "behind another" : "hidden"}, and starts its whole time again on return`, async ({
    page,
  }) => {
    const notice = await settledWithUndo(page);
    await page.mouse.move(0, 0);
    await page.clock.runFor(RAIL_NOTICE_MS.action - 500);
    await leaveWindow(page, how);
    await page.clock.runFor(RAIL_NOTICE_MS.action * 4);
    await expect(notice).toBeVisible();
    await returnToWindow(page, how);
    await page.clock.runFor(RAIL_NOTICE_MS.action - 100);
    await expect(notice).toBeVisible();
    await page.clock.runFor(100);
    await expect(notice).toHaveCount(0);
  });

for (const wait of ["its window behind another", "the pointer on it"] as const)
  test(`#3405: with ${wait}, a notice still runs its Undo on Cmd/Ctrl+Z, and leaves nothing to run out`, async ({
    page,
  }) => {
    const notice = await settledWithUndo(page);
    if (wait === "the pointer on it") {
      await notice.hover();
      await expect(notice).toHaveAttribute("data-held", "true");
    } else {
      await page.mouse.move(0, 0);
      await leaveWindow(page, "behind");
    }
    await page.clock.runFor(RAIL_NOTICE_MS.action * 4);
    await expect(notice).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");
    // The Undo's own round trip, on the page's held clock.
    await page.clock.runFor(200);
    await expect(taskRow(page, "Router firmware")).toBeVisible();
    await expect(notice.filter({ hasText: "Settled “Router firmware" })).toHaveCount(0);
    // Its time gone with it: a later stretch takes nothing more down and runs nothing again.
    await page.clock.runFor(RAIL_NOTICE_MS.action * 2);
    await expect(taskRow(page, "Router firmware")).toBeVisible();
  });

test("#3345: a notice with Undo outlasts a line alone, holds while hovered, and starts its time again when left", async ({
  page,
}) => {
  const notice = await settledWithUndo(page);
  await expect(notice.getByRole("button", { name: "Dismiss notice" })).toBeVisible();
  // A line alone's time goes by: a notice with Undo is still there.
  await page.clock.runFor(RAIL_NOTICE_MS.alone);
  await expect(notice).toBeVisible();
  // Hovered, it stays well past its own time.
  await notice.hover();
  await expect(notice).toHaveAttribute("data-held", "true");
  await page.clock.runFor(RAIL_NOTICE_MS.action * 3);
  await expect(notice).toBeVisible();
  // Left, its whole time starts again: there just short of it, gone at it.
  await page.mouse.move(0, 0);
  await expect(notice).not.toHaveAttribute("data-held");
  await page.clock.runFor(RAIL_NOTICE_MS.action - 100);
  await expect(notice).toBeVisible();
  await page.clock.runFor(100);
  await expect(notice).toHaveCount(0);
});

test("#3345: with the keyboard on the notice's buttons it stays, and moving out starts its time again", async ({
  page,
}) => {
  const notice = await settledWithUndo(page);
  await page.mouse.move(0, 0);
  await notice.getByRole("button", { name: "Undo" }).focus();
  await expect(notice).toHaveAttribute("data-held", "true");
  await page.clock.runFor(RAIL_NOTICE_MS.action * 3);
  // From Undo to Dismiss notice: still in it, still held.
  await page.keyboard.press("Tab");
  await expect(notice.getByRole("button", { name: "Dismiss notice" })).toBeFocused();
  await expect(notice).toHaveAttribute("data-held", "true");
  await page.clock.runFor(RAIL_NOTICE_MS.action * 3);
  await expect(notice).toBeVisible();
  // Out of it.
  await page.keyboard.press("Tab");
  await expect(notice).not.toHaveAttribute("data-held");
  await page.clock.runFor(RAIL_NOTICE_MS.action - 100);
  await expect(notice).toBeVisible();
  await page.clock.runFor(100);
  await expect(notice).toHaveCount(0);
});

test("#3345: Dismiss notice pressed from the keyboard gives the keyboard to Routines, not the page", async ({
  page,
}) => {
  const notice = await settledWithUndo(page);
  const close = notice.getByRole("button", { name: "Dismiss notice" });
  await close.focus();
  await expect(close).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(notice).toHaveCount(0);
  // The keyboard moves on a frame later, on the page's held clock.
  await page.clock.runFor(100);
  await expect(
    page.locator(".rail-routines").getByRole("button", { name: "Routines" }),
  ).toBeFocused();
});

test("F-054: a double-click's second click creates nothing, however fast the first create was answered; a deliberate second New task creates one", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  const row = page.getByRole("button", { name: "New task with Otto" });
  // The first click's create is answered before the gesture's second click lands.
  await row.evaluate((el) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 })),
  );
  await expect(page.locator(".composer-input")).toBeFocused();
  await row.evaluate((el) =>
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 })),
  );
  // A double-click held for longer than the answer takes.
  await row.dblclick({ delay: 180 });
  await expect.poll(async () => (await sent(page, "newTask")).length).toBe(2);
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="task"]').length > 0);
  expect(await sent(page, "newTask")).toHaveLength(2);
  // Once that one has opened, New task again is a new task.
  await expect(page.locator(".composer-input")).toBeFocused();
  await row.click();
  await expect.poll(async () => (await sent(page, "newTask")).length).toBe(3);
});

test("#5578: a held Enter or Space on New task creates nothing, and a new press creates one", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await page.getByRole("button", { name: "New task with Otto" }).focus();
  for (const key of ["Enter", " "] as const) await repeatsAlone(page, key);
  await settle(page);
  expect(await sent(page, "newTask")).toHaveLength(0);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await sent(page, "newTask")).length).toBe(1);
});

test("F-022 #6366: the open chat retries the same mark after losing its host or getting a new reply", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  const key = "agent:otto:backup-check";
  const reply = (readThrough: number, unreadMarker: number) =>
    page.evaluate(
      ({ key, readThrough, unreadMarker }) => {
        const bridge = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
        bridge.setState((state) => {
          const { tasksByBot } = bridge.getState();
          return {
            ...state,
            tasksByBot: {
              ...tasksByBot,
              otto: tasksByBot.otto!.map((task) =>
                task.key === key ? { ...task, unread: true, unreadMarker, readThrough } : task,
              ),
            },
          };
        });
        bridge.refuse("markTask");
      },
      { key, readThrough, unreadMarker },
    );
  const reads = async () =>
    (await sent(page, "markTask")).filter((c) => c.type === "markTask" && c.key === key);
  await reply(40, 10);
  await taskRow(page, "Weekly backup check").click();
  await expect.poll(reads).toHaveLength(1);
  // Only the preview host connection drops. The engine hello and the task stay the same.
  const connect = (status: "reconnecting" | "connected") =>
    page.evaluate((status) => {
      const bridge = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
      bridge.setState((state) => ({
        ...state,
        connection: { ...(state.connection as object), status },
      }));
      bridge.refuse("markTask");
    }, status);
  await connect("reconnecting");
  await settle(page);
  await connect("connected");
  await expect.poll(reads).toHaveLength(2);
  expect((await reads())[1]).toMatchObject({ readThrough: 40, unreadMarker: 10 });
  await reply(41, 10);
  await expect.poll(reads).toHaveLength(3);
  expect((await reads())[2]).toMatchObject({ readThrough: 41, unreadMarker: 10 });
  await connect("reconnecting");
  await reply(42, 20);
  await settle(page);
  await connect("connected");
  await settle(page);
  expect(await reads()).toHaveLength(3);
});

test("F-022 #6366: a read-only viewer keeps the dot of a chat another device marked unread while it was open, until it is opened again", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-read&${OTTO}&access=read`, "light");
  // The engine never hears a read-only viewer's reads. The fixture would take them.
  await page.evaluate(() => {
    const bridge = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    const send = bridge.send.bind(bridge);
    bridge.send = async (command) => (command.type === "markTask" ? undefined : send(command));
  });
  const key = "agent:otto:backup-check";
  const row = taskRow(page, "Weekly backup check");
  const open = async (title: string) => {
    await taskRow(page, title).click();
    await expect(page.locator(".title-pill-task")).toHaveText(title);
  };
  await open("Weekly backup check");
  await page.evaluate((key) => {
    const bridge = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    bridge.setState((state) => {
      const { tasksByBot } = bridge.getState();
      return {
        ...state,
        tasksByBot: {
          ...tasksByBot,
          otto: tasksByBot.otto!.map((task) =>
            task.key === key ? { ...task, unread: true, unreadMarker: 10 } : task,
          ),
        },
      };
    });
  }, key);
  await settle(page);
  await open("Disk almost full on the media box");
  await expect(row.locator(".unread-dot")).toHaveCount(1);
  await open("Weekly backup check");
  await expect(
    page.getByText("Yes. Last night's backup finished at 3:25 AM.", { exact: true }),
  ).toBeVisible();
  // The cached reply can show while history is still loading. Leaving then keeps the dot.
  await expect
    .poll(() =>
      page.evaluate(
        (key) => JSON.parse(localStorage.getItem("clawtrate.seen") ?? "{}")[key]?.marker,
        key,
      ),
    )
    .toBe(10);
  await open("Disk almost full on the media box");
  await expect(row.locator(".unread-dot")).toHaveCount(0);
});

test("F-022: leaving a task whose opening read the gateway refused keeps its dot and the badge, also with an explicit unread mark", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  const key = "agent:otto:backup-check";
  await page.evaluate((key) => {
    const bridge = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    bridge.setState((state) => {
      const tasksByBot = state.tasksByBot as Record<string, Array<Record<string, unknown>>>;
      return {
        ...state,
        tasksByBot: {
          ...tasksByBot,
          otto: tasksByBot.otto!.map((task) =>
            task.key === key ? { ...task, unread: true, unreadMarker: Date.now() } : task,
          ),
        },
      };
    });
    bridge.refuse("markTask");
  }, key);
  const badge = () =>
    page.evaluate(
      () => (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.badge,
    );
  await expect.poll(badge).not.toBeNull();
  const before = await badge();
  await taskRow(page, "Weekly backup check").click();
  await expect(page.locator(".title-pill-task")).toHaveText("Weekly backup check");
  await expect
    .poll(
      async () =>
        (await sent(page, "markTask")).filter((command) => "key" in command && command.key === key)
          .length,
    )
    .toBe(1);
  // The refusal is answered while the task is still open; only then is it left.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 200)));
  await taskRow(page, "Disk almost full on the media box").click();
  await expect(page.locator(".title-pill-task")).toHaveText("Disk almost full on the media box");
  await expect(taskRow(page, "Weekly backup check").locator(".unread-dot")).toHaveCount(1);
  await expect.poll(badge).toBe(before);
});

test("F-023: the open task counts while the window is minimized and leaves the badge on restore", async ({
  page,
}) => {
  await openFixture(page, "scene=rail-waiting&engine=on&bot=pip&task=agent:pip:birthday", "light");
  const badge = () =>
    page.evaluate(
      () => (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.badge,
    );
  await expect.poll(badge).not.toBeNull();
  const before = (await badge())!;
  const visibility = (value: DocumentVisibilityState) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value });
      document.dispatchEvent(new Event("visibilitychange"));
    }, value);
  const sessions = () => Promise.all([sent(page, "openSession"), sent(page, "closeSession")]);
  const followed = await sessions();
  await visibility("hidden");
  await expect.poll(badge).toBe(before + 1);
  expect(await sessions()).toEqual(followed);
  await visibility("visible");
  await expect.poll(badge).toBe(before);
  expect(await sessions()).toEqual(followed);
});

test("F-022 F-023: a reply that comes while the read made on leaving a task is on its way keeps the task unread", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  const key = "agent:otto:backup-check";
  const badge = () =>
    page.evaluate(
      () => (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture.badge,
    );
  await taskRow(page, "Weekly backup check").click();
  await expect(page.locator(".title-pill-task")).toHaveText("Weekly backup check");
  const before = await badge();
  // The new reply reaches the gateway after the leaving read was sent and before it is
  // answered: the fixture records a command once it has taken it.
  await page.evaluate((key) => {
    const bridge = (window as unknown as { clawtrateFixture: Fixture & { sent: BridgeCommand[] } })
      .clawtrateFixture;
    const push = bridge.sent.push.bind(bridge.sent);
    bridge.sent.push = (...commands: BridgeCommand[]) => {
      const length = push(...commands);
      if (commands.some((command) => command.type === "markTask" && command.key === key)) {
        bridge.sent.push = push;
        bridge.setState((state) => {
          const tasksByBot = state.tasksByBot as Record<string, Array<Record<string, unknown>>>;
          return {
            ...state,
            tasksByBot: {
              ...tasksByBot,
              otto: tasksByBot.otto!.map((task) =>
                task.key === key
                  ? { ...task, unread: true, updatedAt: (task.updatedAt as number) + 60_000 }
                  : task,
              ),
            },
          };
        });
      }
      return length;
    };
  }, key);
  await taskRow(page, "Disk almost full on the media box").click();
  await expect(page.locator(".title-pill-task")).toHaveText("Disk almost full on the media box");
  // Past the time the fixture takes to answer the read.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
  await expect(taskRow(page, "Weekly backup check").locator(".unread-dot")).toHaveCount(1);
  await expect.poll(badge).toBe((before ?? 0) + 1);
});

test("#505: a task row's Settle and Delete send the stamp of the list it came from, not the identity now connected", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  type Stamped = {
    clawtrateFixture: {
      getState(): {
        discovery: { tasksRead: { gatewayId: string | null; target: number } | null };
      };
      setState(change: (state: { connection: object }) => { connection: object }): void;
    };
  };
  const read = await page.evaluate(() => {
    const { gatewayId, target } = (window as unknown as Stamped).clawtrateFixture.getState()
      .discovery.tasksRead!;
    return { gatewayId, target };
  });
  expect(read.gatewayId).not.toBeNull();
  // A reconnect answered by another gateway at the same address: it names itself before its
  // task list arrives, so the rows shown are still the ones read before.
  await page.evaluate(() =>
    (window as unknown as Stamped).clawtrateFixture.setState((state) => ({
      ...state,
      connection: { ...state.connection, gatewayId: "another-gateway" },
    })),
  );
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  await expect.poll(() => sentStamp(page, "archiveTask")).toEqual(read);
  await taskMenu(page, "Router firmware");
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => sentStamp(page, "deleteTask")).toEqual(read);
});

test("F-277: a task reopened from the Settled group and settled again shows in the group again", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  await expect(taskRow(page, "Certificate renewal")).toHaveCount(0);
  await page.getByRole("button", { name: "Settled", exact: true }).click();
  const archived = page.getByRole("list", { name: "Otto's settled tasks" });
  await archived.getByTestId("archived-task").filter({ hasText: "Certificate renewal" }).click();
  await expect(taskRow(page, "Certificate renewal")).toBeVisible();
  await expect(
    archived.getByTestId("archived-task").filter({ hasText: "Certificate renewal" }),
  ).toHaveCount(0);
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  await expect(
    archived.getByTestId("archived-task").filter({ hasText: "Certificate renewal" }),
  ).toHaveCount(1);
});

test("F-056: double-click or F2 renames in place; Enter renames, Escape keeps the name, and focus returns to the row", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  // F2 from the keyboard, Escape keeps the name.
  await page.locator(".show-all").click();
  await taskRow(page, "Certificate renewal").focus();
  await page.keyboard.press("F2");
  const field = page.getByRole("textbox", { name: "Rename Certificate renewal warning" });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("Certificate renewal warning");
  await page.keyboard.type("Nope");
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(taskRow(page, "Certificate renewal warning")).toBeFocused();
  expect(await sent(page, "renameTask")).toEqual([]);

  // Double-click, type, Enter: the row and the conversation's header take the name.
  await taskRow(page, "Router firmware").dblclick();
  await page.getByRole("textbox", { name: "Rename Router firmware" }).fill("Router update");
  await page.keyboard.press("Enter");
  await expect(taskRow(page, "Router update")).toBeFocused();
  await expect(page.getByRole("heading", { level: 1, name: "Router update" })).toBeVisible();
  expect(await sent(page, "renameTask")).toEqual([
    {
      type: "renameTask",
      key: "agent:otto:router-firmware",
      label: "Router update",
      seen: "Router firmware",
      stamp: expect.any(Object),
    },
  ]);

  // The menu's Rename; a taken name stays in the field with the gateway's reason.
  await taskMenu(page, "Router update");
  // Its letters move in it and choose nothing, also to the row whose own key is F2 (#5148).
  await page.keyboard.type("ma");
  await expect(page.getByRole("menuitem", { name: /^Mark as / })).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.type("ren");
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeFocused();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "Rename Router update" }).fill("Taken");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "already called" })).toHaveText(
    'Another task of this bot is already called "Taken".',
  );
  await expect(page.getByRole("textbox", { name: "Rename Router update" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(taskRow(page, "Router update")).toBeFocused();
});

test("#7422: after a rename, what is typed in the message box stays there", async ({ page }) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  // The answer comes once the person is typing.
  await page.evaluate(() => {
    const { clawtrateFixture } = window as unknown as {
      clawtrateFixture: { invoke(command: BridgeCommand): Promise<unknown> };
    };
    const invoke = clawtrateFixture.invoke.bind(clawtrateFixture);
    clawtrateFixture.invoke = async (command) => {
      if (command.type === "renameTask")
        await new Promise<void>((resolve) =>
          document.addEventListener("input", () => resolve(), { once: true }),
        );
      return invoke(command);
    };
  });
  await page.locator(".show-all").click();
  await taskRow(page, "Router firmware").dblclick();
  await page.getByRole("textbox", { name: "Rename Router firmware" }).fill("Router update");
  const box = page.locator(".composer-input");
  await box.click();
  await page.keyboard.type("Is it");
  await expect(taskRow(page, "Router update")).toBeVisible();
  await expect(box).toBeFocused();
  await page.keyboard.type(" done?");
  await expect(box).toHaveValue("Is it done?");
});

test("F-056: Enter or Escape that ends a text composition keeps a rename open, in place and in the dialog", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await page.locator(".show-all").click();
  await taskRow(page, "Router firmware").dblclick();
  const field = page.getByRole("textbox", { name: "Rename Router firmware" });
  await field.fill("ルーター");
  for (const key of ["Enter", "Escape"]) {
    await field.dispatchEvent("keydown", { key, isComposing: true, bubbles: true });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("ルーター");
  }
  expect(await sent(page, "renameTask")).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(taskRow(page, "ルーター")).toBeFocused();

  await bot(page, "Marlow").focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Rename task…" }).click();
  const named = page.getByRole("dialog").getByRole("textbox", { name: "Name" });
  await named.fill("メイン");
  for (const key of ["Enter", "Escape"]) {
    await named.dispatchEvent("keydown", { key, isComposing: true, bubbles: true });
    await expect(named).toHaveValue("メイン");
  }
  expect(await sent(page, "renameTask")).toHaveLength(1);
});

test("F-056: a rename in place sends where its row was listed when the rename began, though the list is read again on another gateway before Enter", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  type Listed = { gatewayId: string | null; target: number; connectedAt: number | null };
  const listed = () =>
    page.evaluate(
      () =>
        (
          window as unknown as {
            clawtrateFixture: { getState: () => { discovery: { tasksRead: Listed } } };
          }
        ).clawtrateFixture.getState().discovery.tasksRead,
    );
  const before = await listed();
  await page.locator(".show-all").click();
  await taskRow(page, "Router firmware").focus();
  await page.keyboard.press("F2");
  const field = page.getByRole("textbox", { name: "Rename Router firmware" });
  await expect(field).toBeFocused();
  await field.fill("Router update");
  // Another gateway answers at the same address and lists the same bot and task: the field and
  // its draft stay.
  await page.evaluate(() => {
    const fixture = (window as unknown as { clawtrateFixture: Fixture }).clawtrateFixture;
    fixture.setState((state) => {
      const discovery = state.discovery as { tasksRead: Listed };
      return {
        ...state,
        discovery: {
          ...discovery,
          tasksRead: {
            gatewayId: "gateway-b",
            target: discovery.tasksRead.target,
            connectedAt: (discovery.tasksRead.connectedAt ?? 0) + 1,
          },
        },
      };
    });
  });
  await expect.poll(async () => (await listed()).gatewayId).toBe("gateway-b");
  await expect(field).toHaveValue("Router update");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => sentStamp(page, "renameTask"))
    .toEqual({ gatewayId: before.gatewayId, target: before.target });
});

test("F-277: Settle moves a task into the Settled group with focus on the next row; Reopen brings it back", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Settle" }).click();
  await expect(taskRow(page, "Certificate renewal")).toHaveCount(0);
  await expect(taskRow(page, "Router firmware")).toBeFocused();
  await page.getByRole("button", { name: "Settled" }).click();
  const archived = page.getByRole("list", { name: "Otto's settled tasks" });
  await expect(archived.getByTestId("archived-task").first()).toHaveAccessibleName(
    "Reopen Certificate renewal warning",
  );
  // A settled row's menu, from the menu key: Reopen and Delete.
  await archived.getByTestId("archived-task").first().focus();
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu", { name: "Certificate renewal warning" });
  await expect(menu.getByRole("menuitem")).toHaveText(["Reopen", "Delete…"]);
  await menu.getByRole("menuitem", { name: "Reopen" }).click();
  await expect(tasksOf(page, "Otto").filter({ hasText: "Certificate renewal" })).toHaveCount(1);
  await expect(taskRow(page, "Certificate renewal")).toBeFocused();
  await expect(archived.getByTestId("archived-task")).toHaveCount(2);
});

test("F-277: a task whose run is active asks Stop and settle or Cancel; Cancel changes nothing and gives focus back", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await taskMenu(page, "Rotate the logs");
  await page.getByRole("menuitem", { name: "Stop and settle…" }).click();
  const dialog = page.getByRole("dialog", { name: /Stop and settle/ });
  await expect(dialog).toContainText("Settling it will stop this run.");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(taskRow(page, "Rotate the logs")).toBeFocused();
  expect(await sent(page, "archiveTask")).toEqual([]);
  await taskMenu(page, "Rotate the logs");
  await page.getByRole("menuitem", { name: "Stop and settle…" }).click();
  // The host is pointed at a gateway anew while the dialog is open: it keeps the row's stamp.
  const before = await moveTarget(page);
  await dialog.getByRole("button", { name: "Stop and settle" }).click();
  await expect(taskRow(page, "Rotate the logs")).toHaveCount(0);
  expect(await sentStamp(page, "archiveTask")).toEqual(before);
  expect(await sent(page, "archiveTask")).toEqual([
    { type: "archiveTask", key: "agent:otto:rotate-logs", stop: true, stamp: expect.any(Object) },
  ]);
});

test("F-278: Delete asks first, with Cancel focused; Delete removes the task and focus goes to the next row", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete “Certificate renewal warning”?" });
  await expect(dialog).toContainText(
    "with Clawtrate's copies of the files sent in it. It can't be undone. Anything else Otto saved to its memory or folder stays.",
  );
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  // Tab stays inside the dialog.
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(taskRow(page, "Certificate renewal")).toBeFocused();
  expect(await sent(page, "deleteTask")).toEqual([]);

  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  // The host is pointed at a gateway anew while the dialog is open: it keeps the row's target.
  const before = await moveTarget(page);
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await sentStamp(page, "deleteTask")).toEqual(before);
  await expect(taskRow(page, "Certificate renewal")).toHaveCount(0);
  await expect(taskRow(page, "Router firmware")).toBeFocused();
  expect(await sent(page, "deleteTask")).toEqual([
    {
      ...{ type: "deleteTask", key: "agent:otto:cert-renewal", stamp: expect.any(Object), seen: 0 },
      reviewedApps: 0,
    },
  ]);
  // A running task says its run is stopped first.
  await taskMenu(page, "Rotate the logs");
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await expect(page.getByRole("dialog")).toContainText("Its run is stopped first.");
});

test("F-424: settling a bot's last task makes its main conversation and opens it; a bot's main session offers neither", async ({
  page,
}) => {
  // Juniper has no main session in the fixture: three tasks of its own.
  await openFixture(page, "scene=rail-write&bot=clawtrate-main-bot", "light");
  for (const title of ["Heat pump", "Library e-book"]) {
    await taskMenu(page, title);
    await page.getByRole("menuitem", { name: "Settle" }).click();
    await expect(taskRow(page, title)).toHaveCount(0);
  }
  // One left: the bot's own menu settles it, and its main conversation is made and opens.
  await expect(bot(page, "Juniper")).toHaveAccessibleName(/^Juniper, 1 task/);
  await bot(page, "Juniper").focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Settle task" }).click();
  await expect.poll(async () => (await sent(page, "newMainTask")).length).toBe(1);
  await expect(page.locator(".title-pill")).toHaveAccessibleName("Juniper. Show details.");
  await expect(page.locator(".title-pill-task")).toHaveCount(0);
  // No task is listed under it now, so its name gives no count.
  await expect(bot(page, "Juniper")).not.toHaveAccessibleName(/\d+ tasks?\b/);
  await expect(bot(page, "Juniper")).toBeFocused();
  // The main conversation is the gateway's own: the bot's menu offers neither for it.
  await page.keyboard.press("Shift+F10");
  const mainItems = await page.getByRole("menu").getByRole("menuitem").allTextContents();
  expect(mainItems).not.toContain("Settle task");
  expect(mainItems).not.toContain("Delete task…");
  await page.keyboard.press("Escape");

  // Marlow's one task is its main session, which the gateway never archives or deletes.
  await bot(page, "Marlow").focus();
  await page.keyboard.press("Shift+F10");
  const items = await page.getByRole("menu").getByRole("menuitem").allTextContents();
  expect(items).toContain("Rename task…");
  // Its Rename dialog takes the 512 characters the gateway and the field in place take.
  await page.getByRole("menuitem", { name: "Rename task…" }).click();
  await expect(page.getByRole("dialog").getByRole("textbox", { name: "Name" })).toHaveAttribute(
    "maxlength",
    "512",
  );
  await page.keyboard.press("Escape");
  expect(items).not.toContain("Settle task");
  expect(items).not.toContain("Delete task…");
});

test("removing a bot's last listed task leaves its main conversation open and focus on the bot's row", async ({
  page,
}) => {
  await openFixture(page, "scene=rail-write&bot=marlow", "light");
  // Marlow has its main conversation; one task of its own is added beside it.
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState(change: (state: Record<string, unknown>) => Record<string, unknown>): void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const tasksByBot = state.tasksByBot as Record<string, Array<Record<string, unknown>>>;
      const transcripts = state.transcripts as Record<string, Record<string, unknown>>;
      const main = tasksByBot.marlow![0]!;
      const extra = {
        ...main,
        key: "agent:marlow:extra",
        sessionId: "marlow-extra",
        title: "Extra notes",
        isMain: undefined,
        updatedAt: (main.updatedAt as number) + 60_000,
      };
      return {
        ...state,
        tasksByBot: { ...tasksByBot, marlow: [extra, main] },
        transcripts: {
          ...transcripts,
          "agent:marlow:extra": {
            ...transcripts["agent:marlow:main"],
            sessionKey: "agent:marlow:extra",
          },
        },
      };
    });
  });
  await taskRow(page, "Extra notes").click();
  await expect(page.locator(".title-pill")).toHaveAccessibleName(
    "Marlow, Extra notes. Show details.",
  );
  await taskMenu(page, "Extra notes");
  await page.getByRole("menuitem", { name: "Settle" }).click();
  await expect(taskRow(page, "Extra notes")).toHaveCount(0);
  // No task is listed under Marlow now: its main conversation opens, and its row takes focus.
  await expect(page.locator(".title-pill")).toHaveAccessibleName("Marlow. Show details.");
  await expect(bot(page, "Marlow")).toBeFocused();
  expect(await sent(page, "newMainTask")).toHaveLength(0);

  // #2907: Settled stays under Marlow (closed by default) and reopens the task.
  const marlowList = page.getByRole("list", { name: "Marlow's tasks" });
  const archivedBtn = marlowList.getByRole("button", { name: "Settled" });
  await expect(archivedBtn).toHaveAttribute("aria-expanded", "false");
  await archivedBtn.click();
  const archived = marlowList.getByRole("list", { name: "Marlow's settled tasks" });
  await expect(archived.getByTestId("archived-task")).toHaveCount(1);
  await archived.getByTestId("archived-task").filter({ hasText: "Extra notes" }).click();
  await expect(taskRow(page, "Extra notes")).toBeVisible();
});

test("a message sent from a main conversation the gateway has no session for yet lands there", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await bot(page, "Pip").click();
  await expect(page.locator(".title-pill")).toHaveAccessibleName("Pip. Show details.");
  const field = page.getByTestId("composer-input");
  await field.fill("Is Saturday still free?");
  await field.press("Enter");
  await expect
    .poll(
      async () => ((await sent(page, "sendMessage")).at(-1) as { key?: string } | undefined)?.key,
    )
    .toBe("agent:pip:main");
  await expect(page.getByTestId("transcript")).toContainText("Is Saturday still free?");
  // Not in the task that was open before.
  await bot(page, "Otto").click();
  await taskRow(page, "Disk almost full").click();
  await expect(page.getByTestId("transcript")).not.toContainText("Is Saturday still free?");
});

test("F-022: Mark as unread and Mark as read in a task's menu, sent to the host; opening a task reads it", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Mark as unread" }).click();
  await expect(taskRow(page, "Certificate renewal")).toHaveAccessibleName(
    "Certificate renewal warning, unread",
  );
  await expect(taskRow(page, "Certificate renewal")).toBeFocused();
  await taskMenu(page, "Certificate renewal");
  await page.getByRole("menuitem", { name: "Mark as read" }).click();
  await expect(taskRow(page, "Certificate renewal")).toHaveAccessibleName(
    "Certificate renewal warning",
  );
  expect(await sent(page, "markTask")).toEqual(
    expect.arrayContaining([
      {
        type: "markTask",
        key: "agent:otto:cert-renewal",
        unread: true,
        opened: false,
        stamp: expect.any(Object),
      },
      {
        type: "markTask",
        key: "agent:otto:cert-renewal",
        unread: false,
        opened: false,
        stamp: expect.any(Object),
      },
    ]),
  );
  // Opening an unread task reads it on the gateway too.
  await taskRow(page, "Weekly backup check").click();
  await expect
    .poll(async () =>
      (await sent(page, "markTask")).some(
        (command) =>
          "opened" in command && command.opened && command.key === "agent:otto:backup-check",
      ),
    )
    .toBe(true);
  await expect(taskRow(page, "Weekly backup check").locator(".unread-dot")).toHaveCount(0);
});

test("F-014 F-016: Pin and Move to change the gateway's arrangement; sections are small grey words; Remove from takes a bot out", async ({
  page,
}) => {
  await openFixture(page, `gateway=on&scene=rail-write&${OTTO}`, "light");
  await bot(page, "Juniper").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Pin" }).click();
  await expect(page.getByRole("list", { name: "Pinned bots" }).locator(".bot")).toHaveCount(1);
  await expect(bot(page, "Juniper")).toBeFocused();
  expect(await sent(page, "changeSidebar")).toEqual([
    expect.objectContaining({ change: { op: "pin", botId: "clawtrate-main-bot", pinned: true } }),
  ]);

  // Move to a new section: the dialog names it.
  await bot(page, "Quartermaster").focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await expect(page.getByRole("menu", { name: /^Move Quartermaster .* to$/ })).toBeVisible();
  await page.getByRole("menuitem", { name: "New section…" }).click();
  const dialog = page.getByRole("dialog", { name: "Move to a new section" });
  await expect(dialog.getByRole("textbox", { name: "Section name" })).toBeFocused();
  await page.keyboard.type("Work");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  const section = page.getByRole("list", { name: "Work" });
  await expect(section.getByTestId("bot")).toHaveCount(1);
  await expect(bot(page, "Quartermaster")).toBeFocused();
  const word = page.locator(".rail-section", { hasText: "Work" });
  expect(await word.evaluate((el) => getComputedStyle(el).fontSize)).toBe("13px");
  // Move another bot into it, then take it out again.
  await bot(page, "Pip").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await page.getByRole("menuitem", { name: "Work" }).click();
  await expect(section.getByTestId("bot")).toHaveCount(2);
  await bot(page, "Pip").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await page.getByRole("menuitem", { name: "Remove from Work" }).click();
  await expect(section.getByTestId("bot")).toHaveCount(1);
});

test("Main offers Pin, Mark and a link only after the bot lists it", async ({ page }) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  const main = page.getByTestId("main-task");
  await expect(main).toHaveAttribute("draggable", "false");
  await main.press("Shift+F10");
  const items = page.getByRole("menuitem");
  await expect(items).toHaveCount(1);
  await expect(items).toBeDisabled();
  await page.keyboard.press("Escape");
  await bot(page, "Marlow").click();
  await page
    .getByRole("list", { name: "Marlow's tasks" })
    .getByTestId("main-task")
    .press("Shift+F10");
  await expect(items).toHaveText(["Pin", /Mark as/, "Copy link"]);
});

test("F-014: a task's Pin puts it first under its bot with a pin, and Unpin puts it back", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-write&${OTTO}`, "light");
  await taskMenu(page, "Router firmware");
  await page.getByRole("menuitem", { name: "Pin" }).click();
  await expect(tasksOf(page, "Otto").first()).toHaveAccessibleName(/^Router firmware, pinned/);
  await expect(tasksOf(page, "Otto").first()).toBeFocused();
  await page.getByRole("button", { name: "Show less" }).click();
  await taskMenu(page, "Router firmware");
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await expect(taskRow(page, "Router firmware")).toHaveCount(0);
  await expect(bot(page, "Otto")).toBeFocused();
});

test("F-021 F-057: a waiting creature asks with a question beside it, with no words on its row, its waiting task says it needs you, and a stopped or queued task its own mark", async ({
  page,
}) => {
  await openFixture(page, `scene=rail-waiting&${OTTO}`, "light");
  const marlow = bot(page, "Marlow");
  await expect(marlow).toHaveAccessibleName(/^Marlow, waiting for you/);
  await expect(marlow.locator(".bot-line")).not.toContainText("Waiting");
  await expect(marlow.locator(".presence")).toHaveAttribute("data-state", "waiting");
  // The question stands in for the badge, which would cover it.
  await expect(marlow.locator('.presence [data-part="question"]')).toBeVisible();
  await expect(marlow.locator(".presence > .glyph")).toBeHidden();
  await expect(bot(page, "Pip")).toHaveAccessibleName(/^Pip, waiting for you/);

  await bot(page, "Pip").focus();
  await page.keyboard.press("ArrowRight");
  const pip = tasksOf(page, "Pip");
  await page.getByRole("list", { name: "Pip's tasks" }).locator(".show-all").click();
  await expect(pip.filter({ hasText: "Reading list" })).toHaveAccessibleName(/, stopped$/);
  await expect(pip.filter({ hasText: "Reading list" }).locator(".glyph")).toHaveAttribute(
    "data-state",
    "stopped",
  );
  await expect(pip.filter({ hasText: "Birthday" })).toHaveAccessibleName(/, needs you$/);
  // A queued run: its own hollow ring and word; the bot's avatar counts it as idle.
  await bot(page, "Quartermaster").focus();
  await page.keyboard.press("ArrowRight");
  const errands = page
    .getByRole("list", { name: /^Quartermaster .*'s tasks$/ })
    .getByTestId("task")
    .filter({ hasText: "dry cleaning" });
  await expect(errands).toHaveAccessibleName(/, queued$/);
  await expect(errands.locator(".glyph")).toHaveAttribute("data-state", "queued");
  await expect(bot(page, "Quartermaster").locator(".presence")).toHaveAttribute(
    "data-state",
    "idle",
  );

  // Nothing pending: the state clears.
  await page.evaluate(() => {
    const fixture = (
      window as unknown as {
        clawtrateFixture: {
          setState: (change: (state: Record<string, unknown>) => Record<string, unknown>) => void;
        };
      }
    ).clawtrateFixture;
    fixture.setState((state) => {
      const tasksByBot = state.tasksByBot as Record<string, Array<Record<string, unknown>>>;
      return {
        ...state,
        tasksByBot: {
          ...tasksByBot,
          marlow: tasksByBot.marlow!.map((task) => ({
            ...task,
            status: "done",
            waitingFor: undefined,
          })),
        },
      };
    });
  });
  await expect(marlow).not.toHaveAccessibleName(/waiting for you/);
  await expect(marlow.locator(".presence")).toHaveAttribute("data-state", "idle");
});

test("on a read-only connection the rail offers none of the task actions", async ({ page }) => {
  for (const scene of ["main", "rail-read"]) {
    await openFixture(page, `scene=${scene}&${OTTO}&access=read`, "light");
    await settle(page);
    await expect(page.getByTestId("plus")).toHaveCount(0);
    await expect(page.getByTestId("new-task-row")).toHaveCount(0);
    await expect(page.getByTestId("archived-group")).toHaveCount(0);
    // A task's menu offers only Copy link.
    await taskMenu(page, "Certificate renewal");
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Copy link"]);
    await page.keyboard.press("Escape");
    // Double-click and F2 open the task, not a field.
    await taskRow(page, "Certificate renewal").dblclick();
    await page.keyboard.press("F2");
    await expect(page.getByTestId("task-rename")).toHaveCount(0);
    // A bot's menu: no New task, no marks, no Move to, no task actions.
    await bot(page, "Marlow").focus();
    await page.keyboard.press("Shift+F10");
    const items = await page.getByRole("menu").getByRole("menuitem").allTextContents();
    for (const absent of [
      "New task",
      "Mark as unread",
      "Mark as read",
      "Move to…",
      "Rename task…",
      "Settle task",
      "Delete task…",
    ])
      expect(items).not.toContain(absent);
    await page.keyboard.press("Escape");
    // ⌥T does nothing.
    await page.keyboard.press("Alt+KeyT");
    expect(await sent(page, "newTask")).toEqual([]);
  }
  // On the gateway's arrangement, read-only: no Pin or Hide either.
  await bot(page, "Marlow").focus();
  await page.keyboard.press("Shift+F10");
  const items = await page.getByRole("menu").getByRole("menuitem").allTextContents();
  expect(items).not.toContain("Pin");
  expect(items).not.toContain("Hide from sidebar");
});

test.describe("on a phone", () => {
  const PHONE = SIZES.find((size) => size.phone)!;
  test.use(contextFor(PHONE, "light"));

  test("F-054 F-025: every row with a menu shows a 44 px control for it, its menu has no shortcut hints, New task focuses the composer, and the open bot's tasks are in view under the bots", async ({
    page,
  }) => {
    await openFixture(page, `scene=rail-write&${OTTO}`, "light");
    await page.getByRole("button", { name: "Back to bots" }).tap();
    // Otto is open: its tasks under the bots, the first of them in view.
    await expect(tasksOf(page, "Otto").first()).toBeVisible();
    const first = (await tasksOf(page, "Otto").first().boundingBox())!;
    expect(first.y + first.height).toBeLessThanOrEqual(PHONE.height);
    expect(first.y).toBeGreaterThan((await bot(page, "Otto").boundingBox())!.y);
    // A visible control for every bot's and every task's menu, at least 44 px, read once the task
    // block's own entrance is over: a box read through a moving transform comes back a hair short.
    for (const moving of await page.locator(".bot-chats").all())
      await moving.evaluate((element) =>
        Promise.all(element.getAnimations().map((animation) => animation.finished)),
      );
    for (const control of await page.locator(".row-more").all()) {
      const size = (await control.boundingBox())!;
      expect(size.width).toBeGreaterThanOrEqual(44);
      expect(size.height).toBeGreaterThanOrEqual(44);
      await expect(control).toBeVisible();
    }
    await expect(page.locator(".bot-head > .row-more")).toHaveCount(5);
    const rows = page.getByTestId("task-list").first().locator(".task:not(.task-more)");
    await expect(page.getByTestId("task-list").first().locator(".row-more")).toHaveCount(
      await rows.count(),
    );
    // A tap opens the task's menu, with no keyboard shortcuts in it.
    await page.getByRole("button", { name: "More for Weekly backup check" }).tap();
    const menu = page.getByRole("menu", { name: "Weekly backup check" });
    await expect(menu.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(menu.locator(".menu-hint")).toBeHidden();
    await page.getByRole("button", { name: "More for Weekly backup check" }).tap();
    await expect(menu).toHaveCount(0);
    // And a bot's.
    await page.getByRole("button", { name: "More for Juniper" }).tap();
    await expect(
      page.getByRole("menu", { name: "Juniper" }).getByRole("menuitem", { name: "New task" }),
    ).toBeVisible();
    // New task from the row: the conversation shows with the composer focused.
    await page.getByRole("menuitem", { name: "New task" }).tap();
    await expect(page.locator(".composer-input")).toBeFocused();
    await expect(page.locator(".title-pill-task")).toHaveText("New task");
  });

  test("a task's full title opens for the person's own keys or pointer, never for focus the app moved itself", async ({
    page,
  }) => {
    await openFixture(page, `scene=rail-waiting&${OTTO}`, "light");
    // Every title clipped, so a tip has something to show on any system.
    await page.addStyleTag({ content: ".task-title { max-width: 70px !important; }" });
    const tip = page.getByTestId("rail-tooltip");
    // Back to the list by a press: the app puts focus on the open task's row, and no tip opens.
    await page.getByRole("button", { name: "Back to bots" }).click();
    await expect(tasksOf(page, "Otto").and(page.locator('[aria-current="true"]'))).toBeFocused();
    await expect(tip).toHaveCount(0);
    // An arrow key onto a row: its tip.
    await page.keyboard.press("ArrowDown");
    await expect(tip).toHaveCount(1);
    // The pointer over a row: its tip.
    await page.mouse.click(5, 5);
    await expect(tip).toHaveCount(0);
    await tasksOf(page, "Otto").first().hover();
    await expect(tip).toHaveCount(1);
  });
});

test("Regenerate name (#1673): offered only on a task Clawtrate made; the row works until the answer, a name that fits is said once, and so is a refusal", async ({
  page,
}) => {
  await openFixture(page, `gateway=on&scene=rail-write&${OTTO}`, "light");
  // Another tool's task: Rename, and no Regenerate.
  await taskMenu(page, "Certificate renewal");
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Regenerate name" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "New task with Otto" }).click();
  await expect(page.locator(".title-pill-task")).toHaveText("New task");
  const fixture = (call: "holdRail" | "releaseRail" | "refuse") =>
    page.evaluate((call) => {
      const { clawtrateFixture } = window as unknown as {
        clawtrateFixture: Record<"holdRail" | "releaseRail" | "refuse", (type?: string) => void>;
      };
      clawtrateFixture[call]("regenerateTaskName");
    }, call);
  const row = taskRow(page, "New task");
  await fixture("holdRail");
  await taskMenu(page, "New task");
  await page.getByRole("menuitem", { name: "Regenerate name" }).click();
  await expect(row).toHaveAttribute("aria-busy", "true");
  await expect(page.getByTestId("rail-notice")).toHaveCount(0);
  await fixture("releaseRail");
  await expect(row).not.toHaveAttribute("aria-busy", "true");
  await expect(page.getByTestId("rail-notice")).toHaveText("The name already fits this task.");
  expect(await sent(page, "regenerateTaskName")).toEqual([
    expect.objectContaining({
      type: "regenerateTaskName",
      key: expect.stringMatching(/^agent:otto:dashboard:/) as unknown as string,
      // The session the row was pressed on goes with the press.
      sessionId: expect.stringMatching(/^new-/) as unknown as string,
    }),
  ]);
  await fixture("refuse");
  await taskMenu(page, "New task");
  await page.getByRole("menuitem", { name: "Regenerate name" }).click();
  await expect(page.getByTestId("rail-notice")).toHaveText(
    "Couldn't regenerate the name. The gateway refused the change.",
  );
  await expect(page.getByTestId("rail-notice")).toHaveCount(1);
  await expect(row).toContainText("New task");
});
