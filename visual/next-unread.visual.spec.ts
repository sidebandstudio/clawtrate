import { test } from "@playwright/test";
import type { BridgeCommand, ClawtrateState, Task } from "../packages/core/src/index.ts";
import {
  contextFor,
  escapeSettings,
  expect,
  openFixture,
  settingsPage,
  settle,
  SIZES,
} from "./fixture.ts";

type Fixture = {
  clawtrateChatOnScreen(): string | null;
  clawtrateFixture: {
    sent: BridgeCommand[];
    hold(): void;
    release(): void;
    send(command: BridgeCommand): Promise<void>;
    getState(): ClawtrateState;
    setState(change: (state: ClawtrateState) => ClawtrateState): void;
  };
};

test.use(contextFor(SIZES.find((size) => size.name === "1440")!));

test("#6366: Unread opens only the chosen folded task, keeping each draft and leaving the decision in Needs you", async ({
  page,
}) => {
  const home = "agent:quartermaster:school-supplies";
  const answers = [
    [
      "agent:clawtrate-main-bot:ebook-apps",
      "Most public libraries use one of three lending platforms.",
    ],
    ["agent:otto:old-tickets", "Closed 19 that were already done."],
    ["agent:pip:week", "Here is the week, with Thursday kept clear."],
  ] as const;
  const keys = answers.map(([key]) => key);
  const decision = "agent:marlow:main";
  await openFixture(page, `scene=rail-write&bot=quartermaster&task=${home}&panel=closed`);
  const draft = page.getByTestId("composer-input");
  await draft.fill("Unsent at home");
  await page.getByRole("button", { name: "Fold all bots" }).click();
  await page.evaluate(
    ({ keys, decision }: { keys: string[]; decision: string }) => {
      const { clawtrateFixture: host } = window as unknown as Fixture;
      host.setState((state) => ({
        ...state,
        tasksByBot: Object.fromEntries(
          Object.entries(state.tasksByBot).map(([bot, tasks]) => [
            bot,
            tasks.map((task): Task =>
              task.key === decision
                ? {
                    ...task,
                    unread: true,
                    status: "waiting",
                    waitingFor: "approval",
                    asking: {
                      kind: "approval",
                      requestId: "hold",
                      prompt: "Change the draft?",
                      createdAt: 1,
                    },
                  }
                : { ...task, unread: keys.includes(task.key) },
            ),
          ]),
        ),
      }));
      host.sent.length = 0;
    },
    { keys, decision },
  );
  const waiting = page.getByTestId("rail-need");
  await expect(waiting).toContainText("Change the draft?");
  const trigger = page.getByRole("button", { name: "Unread", exact: true });
  const menu = page.getByRole("group", { name: /Unread/ });
  const unread = () =>
    page.evaluate(() =>
      Object.values((window as unknown as Fixture).clawtrateFixture.getState().tasksByBot)
        .flat()
        .filter((task) => task.unread)
        .map((task) => task.key)
        .sort(),
    );
  const search = page.getByRole("button", { name: "Search", exact: true });
  for (const [i, [key, words]] of answers.entries()) {
    await expect(page.locator(`[data-testid="task"][data-key="${key}"]`)).toHaveCount(0);
    if (i === 0) {
      await draft.press("ControlOrMeta+k");
      const field = page.getByRole("combobox", { name: "Search" });
      await expect(field).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByRole("option")).toHaveCount(0);
      await field.press("Tab");
      await expect(trigger).toBeFocused();
      await page.keyboard.down("Enter");
      await page.keyboard.down("Enter");
      await page.keyboard.up("Enter");
      await expect(menu.getByRole("option")).toHaveText([
        /^Old tickets cleanupOtto · /,
        /^Library e-book apps comparedJuniper · /,
        /^Plan the weekPip · /,
      ]);
      await expect(menu.getByRole("option", { selected: true })).toHaveCount(0);
      expect(
        await page.evaluate(() => (window as unknown as Fixture).clawtrateChatOnScreen()),
      ).toBeNull();
      await page.keyboard.press("Enter");
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(field).toBeFocused();
      await expect(draft).toHaveValue("Unsent at home");
      await field.press("ArrowDown");
      await trigger.press("Enter");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("option", { selected: true })).toContainText("Juniper");
      await page.keyboard.press("Enter");
    } else {
      await search.click();
      await trigger.click();
      await menu.getByRole("option", { name: i === 1 ? /Otto/ : /Pip/ }).click();
    }
    await expect(page.getByTestId("transcript")).toContainText(words);
    await expect.poll(unread).toEqual([decision, ...keys.slice(i + 1)].sort());
    await expect(draft).toHaveValue("");
    await draft.fill(`Unsent ${i}`);
  }
  await search.click();
  await expect(trigger).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(draft).toHaveValue("Unsent 2");
  await expect(waiting).toContainText("Change the draft?");
  const sent = await page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.sent);
  const opens = sent.filter((command) => command.type === "openSession");
  expect(opens.map((c) => c.key)).toEqual(keys);
  expect(await page.evaluate(() => (window as unknown as Fixture).clawtrateChatOnScreen())).toBe(
    keys.at(-1),
  );
  expect(sent.filter((c) => c.type === "closeSession").map((c) => c.key)).toEqual([
    home,
    ...keys.slice(0, -1),
  ]);
  expect(
    sent.filter((command) =>
      /^(send|answer|resolve|restoreTask|newTask|useBotHome)/.test(command.type),
    ),
  ).toEqual([]);
  for (const text of ["Unsent 1", "Unsent 0", "Unsent at home"]) {
    await draft.blur();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+[" : "Alt+ArrowLeft");
    await expect(draft).toHaveValue(text);
  }
});

test("#6366: Unread follows hidden bots on this device until the shared sidebar takes over", async ({
  page,
}) => {
  await openFixture(
    page,
    "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&hidden=otto&panel=closed",
  );
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  const options = page.getByRole("option");
  await expect(options).toHaveText([/Juniper/, /Pip/]);
  await page.evaluate(() => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      sidebar: {
        status: "ok",
        prefs: { pins: [], sections: [], hidden: ["pip"], order: [] },
      },
    }));
  });
  await expect(options).toHaveText([/Otto/, /Juniper/]);
});

test("#6366: Unread keeps matching task keys on different computers apart and drops a removed bot", async ({
  page,
}) => {
  await openFixture(
    page,
    "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&panel=closed",
  );
  await page.evaluate(() => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => {
      const bot = state.bots.find((bot) => bot.id === "pip")!;
      const task = state.tasksByBot.pip!.find((task) => task.key === "agent:pip:week")!;
      const other = {
        id: "studio",
        name: "Studio",
        current: false,
        connected: true,
        tasksRead: true as const,
        gatewayId: "studio",
        bots: [bot],
        tasksByBot: { pip: [task] },
      };
      return {
        ...state,
        botHomeId: "here",
        botHomes: [
          {
            ...other,
            id: "here",
            current: true,
            name: "This Mac",
            gatewayId: state.connection.gatewayId,
            bots: state.bots,
            tasksByBot: state.tasksByBot,
          },
          other,
          { ...other, id: "away", name: "Away", connected: false },
        ],
      };
    });
  });
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  const plans = page.getByRole("option", { name: /Plan the week/ });
  await expect(plans).toHaveCount(2);
  await expect(plans.filter({ hasText: "Studio" })).toHaveCount(1);
  await page.evaluate(() => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      botHomes: state.botHomes!.map((home) => (home.current ? home : { ...home, bots: [] })),
    }));
  });
  await expect(plans).toHaveCount(1);
  await expect(plans).toContainText("This Mac");
});

test("#6366: two routine runs with the same name show when each ran", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 690 });
  await openFixture(
    page,
    "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&panel=closed",
  );
  await page.evaluate(() => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      bots: state.bots.map((bot) =>
        bot.id === "otto"
          ? { ...bot, name: "Otto for all three garden centres and the warehouse" }
          : bot,
      ),
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((task, i) => ({
          ...task,
          title: "Daily inventory",
          routine: {
            id: "count",
            name: "Daily inventory",
            at: Date.now() - 86_400_000 - i * 3_600_000,
          },
          unread: true,
          status: "done",
        })),
      },
    }));
  });
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  const runs = page.getByRole("option", { name: /Otto/ }).filter({ hasText: "Daily inventory" });
  const labels = await runs.allTextContents();
  expect(labels.length).toBeGreaterThan(1);
  expect(new Set(labels).size).toBe(labels.length);
  const visible = await runs
    .locator(".s-second .s-meta")
    .evaluateAll((times) => times.filter((time) => time.scrollWidth <= time.clientWidth).length);
  expect(visible).toBe(labels.length);
});

test("#6366: Enter never follows a replacement, and typing leaves Unread for Search", async ({
  page,
}) => {
  await openFixture(
    page,
    "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&panel=closed",
  );
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByTestId("search-palette");
  const trigger = palette.getByRole("button", { name: "Unread" });
  await trigger.click();
  await page.keyboard.press("ArrowDown");
  await expect(palette.getByRole("option", { selected: true })).toContainText(
    "Weekly backup check",
  );
  await page.evaluate(() => {
    const host = (window as unknown as Fixture).clawtrateFixture;
    host.sent.length = 0;
    host.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((task) => ({
          ...task,
          readThrough: (task.readThrough ?? 0) + 1,
        })),
      },
    }));
  });
  await expect(palette.getByRole("option", { selected: true })).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(palette.getByRole("group", { name: "Unread · 3" })).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(palette.getByRole("option", { selected: true })).toContainText(
    "Weekly backup check",
  );
  await page.evaluate(() => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((task) => ({ ...task, unread: false })),
      },
    }));
  });
  await expect(palette.getByRole("option", { selected: true })).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(palette.getByRole("group", { name: "Unread · 2" })).toBeVisible();
  const field = palette.getByRole("combobox");
  await field.fill("Weekly backup check");
  await expect(trigger).toHaveCount(0);
  await expect(palette.getByRole("option", { name: /Task Weekly backup check/ })).toBeVisible();
  await field.clear();
  await trigger.click();
  await page.evaluate(() => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      discovery: { ...state.discovery, tasksRead: null },
    }));
  });
  await expect(field).toHaveAttribute("aria-expanded", "false");
  await expect(trigger).toHaveCount(0);
  await page.keyboard.press("Enter");
  expect(
    await page.evaluate(() =>
      (window as unknown as Fixture).clawtrateFixture.sent.filter(
        (c) => c.type === "openSession" || c.type === "markTask",
      ),
    ),
  ).toEqual([]);
});

test("#6366: opening an unread reply leaves a stopped task seen", async ({ page }) => {
  await openFixture(page, "scene=rail-waiting&bot=pip&task=agent:pip:reading-list&panel=closed");
  await expect(page.getByTestId("transcript")).toContainText("Twelve books, shortest first.");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  await page.getByRole("option", { name: /Plan the week, Pip/ }).click();
  await expect(page.locator(".title-pill-task")).toHaveText("Plan the week");
  const old = page.getByTestId("task").filter({ hasText: "Reading list" });
  await expect(old).toBeVisible();
  await expect(old).not.toHaveAccessibleName(/, stopped$/);
});

test("#6366: on a read-only connection a reply seen before opening Search stays read here", async ({
  page,
}) => {
  await openFixture(
    page,
    "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&panel=closed",
  );
  await page.evaluate(() => {
    const host = (window as unknown as Fixture).clawtrateFixture;
    host.setState((state) => ({
      ...state,
      connection: { ...state.connection, onlyReads: true, canOperate: false },
    }));
    host.sent.length = 0;
  });
  const unread = async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("button", { name: "Unread", exact: true }).click();
  };
  const week = page.getByRole("option", { name: /Plan the week, Pip/ });
  await unread();
  await week.click();
  await expect(page.getByTestId("transcript")).toContainText(
    "Here is the week, with Thursday kept clear.",
  );
  await unread();
  await page.getByRole("option", { name: /Weekly backup check/ }).click();
  await expect(page.locator(".title-pill-task")).toHaveText("Weekly backup check");
  await unread();
  await expect(week).toHaveCount(0);
  const change = (kind: "mark" | "reply") =>
    page.evaluate((kind) => {
      const host = (window as unknown as Fixture).clawtrateFixture;
      host.setState((state) => ({
        ...state,
        tasksByBot: {
          ...state.tasksByBot,
          pip: state.tasksByBot.pip!.map((task) => {
            if (task.key !== "agent:pip:week") return task;
            return kind === "mark"
              ? { ...task, unreadMarker: (task.updatedAt ?? 0) + 1 }
              : { ...task, updatedAt: task.unreadMarker! };
          }),
        },
      }));
    }, kind);
  await change("mark");
  await expect(week).toBeVisible();
  await week.click();
  await expect(page.getByTestId("transcript")).toContainText(
    "Here is the week, with Thursday kept clear.",
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const key = "agent:pip:week";
        const state = (window as unknown as Fixture).clawtrateFixture.getState();
        const task = state.tasksByBot.pip!.find((task) => task.key === key)!;
        const read = JSON.parse(localStorage.getItem("clawtrate.seen") ?? "{}")[key];
        return read?.at === task.updatedAt && read?.marker === task.unreadMarker;
      }),
    )
    .toBe(true);
  await unread();
  await expect(week).toHaveCount(0);
  await change("reply");
  await expect(week).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as Fixture).clawtrateFixture.sent.filter((cmd) => cmd.type === "markTask"),
    ),
  ).toEqual([]);
});

test("#6366: a manually marked empty task can be read", async ({ page }) => {
  await openFixture(
    page,
    "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&panel=closed",
  );
  const key = "agent:otto:old-tickets";
  await page.evaluate((key) => {
    (window as unknown as Fixture).clawtrateFixture.setState((state) => ({
      ...state,
      transcripts: { ...state.transcripts, [key]: { ...state.transcripts[key]!, items: [] } },
      tasksByBot: {
        ...state.tasksByBot,
        otto: state.tasksByBot.otto!.map((task): Task =>
          task.key === key
            ? {
                ...task,
                unread: true,
                status: "idle",
                noMessages: true,
                preview: null,
                unreadMarker: 123,
              }
            : task,
        ),
      },
    }));
  }, key);
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("button", { name: "Unread", exact: true }).click();
  await page.getByRole("option", { name: /Old tickets cleanup, Otto/ }).click();
  await expect(page.locator(".title-pill-task")).toHaveText("Old tickets cleanup");
  await expect
    .poll(() =>
      page.evaluate(
        (key) =>
          (window as unknown as Fixture).clawtrateFixture
            .getState()
            .tasksByBot.otto!.find((task) => task.key === key)?.unread,
        key,
      ),
    )
    .toBe(false);
  expect(
    await page.evaluate(
      (key) =>
        (window as unknown as Fixture).clawtrateFixture.sent.find(
          (command) => command.type === "markTask" && command.key === key,
        ),
      key,
    ),
  ).toMatchObject({ opened: true, unreadMarker: 123 });
});

for (const scenario of [
  "loading",
  "refused",
  "refused cached",
  "behind",
  "marked again",
  "marked again before Settings",
  "marked again with read-only access",
]) {
  test(`#6366: leaving an unread chat (${scenario}) preserves it until a successful reopen`, async ({
    page,
  }) => {
    const key = "agent:otto:old-tickets";
    await openFixture(
      page,
      "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&panel=closed",
    );
    await page.evaluate(
      ({ key, scenario }) => {
        const { clawtrateFixture: host } = window as unknown as Fixture;
        host.hold();
        if (scenario.startsWith("refused")) {
          const send = host.send;
          host.send = async (command) => {
            if (command.type === "openSession" && command.key === key) {
              host.send = send;
              throw new Error("At most 8 tasks can be open at once.");
            }
            return send(command);
          };
        }
        host.setState((state) => {
          const transcripts = { ...state.transcripts };
          if (scenario === "loading")
            transcripts[key] = { ...transcripts[key]!, status: "loading", items: [] };
          else if (scenario === "behind")
            transcripts[key] = { ...transcripts[key]!, status: "ready", behind: true };
          else if (scenario !== "refused cached") delete transcripts[key];
          return {
            ...state,
            ...(scenario === "marked again with read-only access" && {
              connection: { ...state.connection, onlyReads: true, canOperate: false },
            }),
            transcripts,
            tasksByBot: {
              ...state.tasksByBot,
              otto: state.tasksByBot.otto!.map((task) =>
                task.key === key
                  ? {
                      ...task,
                      unread: true,
                      ...(scenario === "marked again before Settings" && { unreadMarker: 10 }),
                    }
                  : task,
              ),
            },
          };
        });
      },
      { key, scenario },
    );
    const choose = async () => {
      await page.keyboard.press("ControlOrMeta+k");
      await page.getByRole("button", { name: "Unread", exact: true }).click();
      await page
        .getByRole("option", { name: /Otto/ })
        .filter({ hasText: "Old tickets cleanup" })
        .click();
    };
    await choose();
    await expect(page.locator(".title-pill-task")).toHaveText("Old tickets cleanup");
    if (scenario === "refused")
      await expect(page.getByText("Could not load this conversation")).toBeVisible();
    if (scenario.startsWith("marked again")) {
      await page.evaluate((key) => {
        const host = (window as unknown as Fixture).clawtrateFixture;
        host.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            otto: state.tasksByBot.otto!.map((task) =>
              task.key === key ? { ...task, unreadMarker: 20 } : task,
            ),
          },
        }));
      }, key);
      if (scenario === "marked again before Settings") {
        await page.keyboard.press("ControlOrMeta+,");
        await expect(settingsPage(page).first()).toBeVisible();
        await escapeSettings(page);
      }
      await page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.release());
      await expect
        .poll(() =>
          page.evaluate(
            (key) =>
              (window as unknown as Fixture).clawtrateFixture.getState().transcripts[key]?.status,
            key,
          ),
        )
        .toBe("ready");
      await settle(page);
    }
    const reads = () =>
      page.evaluate((key) => {
        const host = (window as unknown as Fixture).clawtrateFixture;
        return host.sent.filter((c) => c.type === "markTask" && c.key === key);
      }, key);
    expect(await reads()).toEqual([]);
    await page.keyboard.press(process.platform === "darwin" ? "Meta+[" : "Alt+ArrowLeft");
    await expect(page.locator(".title-pill-task")).not.toHaveText("Old tickets cleanup");
    await page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.release());
    expect(await reads()).toEqual([]);
    if (!scenario.startsWith("marked again") || scenario === "marked again with read-only access")
      expect(await page.evaluate(() => localStorage.getItem("clawtrate.seen") ?? "")).not.toContain(
        key,
      );
    await choose();
    await expect(page.getByTestId("transcript")).toContainText("Closed 19 that were already done.");
    if (scenario === "behind") {
      await page.waitForFunction(
        (key) =>
          (window as unknown as Fixture).clawtrateFixture.getState().transcripts[key]?.status ===
          "ready",
        key,
      );
      // The fixture keeps the last ready history, including its pending follow, across a close.
      expect(await reads()).toEqual([]);
      await page.evaluate((key) => {
        (window as unknown as Fixture).clawtrateFixture.setState((state) => {
          const { behind, ...current } = state.transcripts[key]!;
          if (!behind) throw new Error("Expected a pending follow");
          return { ...state, transcripts: { ...state.transcripts, [key]: current } };
        });
      }, key);
    }
    if (scenario === "marked again with read-only access") {
      expect(await reads()).toEqual([]);
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem("clawtrate.seen")))
        .toContain(key);
    } else await expect.poll(reads).toHaveLength(1);
  });
}

test.describe("phone", () => {
  test.use(contextFor(SIZES.find((size) => size.phone)!));

  for (const cover of ["Back to bots", "Settings", "Work drawer", "Search", "Hidden tab"]) {
    test(`#6366: ${cover} before history arrives leaves the task unread until it is shown again`, async ({
      page,
    }) => {
      const key = "agent:pip:week";
      await openFixture(
        page,
        "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&panel=closed",
      );
      const back = page.getByRole("button", { name: "Back to bots" });
      const search = page.getByRole("button", { name: "Search", exact: true });
      const choose = async () => {
        await search.tap();
        await page.getByRole("button", { name: "Unread", exact: true }).tap();
        await page.getByRole("option", { name: /Plan the week, Pip/ }).tap();
        await expect(back).toBeVisible();
      };
      await back.tap();
      await page.evaluate((key) => {
        const host = (window as unknown as Fixture).clawtrateFixture;
        host.hold();
        host.setState((state) => {
          const transcripts = { ...state.transcripts };
          delete transcripts[key];
          return { ...state, transcripts };
        });
      }, key);
      const history = () =>
        page.evaluate((key) => {
          const host = (window as unknown as Fixture).clawtrateFixture;
          return {
            status: host.getState().transcripts[key]?.status,
            reads: host.sent.filter((c) => c.type === "markTask" && c.key === key),
            seen: localStorage.getItem("clawtrate.seen")?.includes(key) ?? false,
          };
        }, key);
      const showTab = (value: DocumentVisibilityState) =>
        page.evaluate((value) => {
          Object.defineProperty(document, "visibilityState", { configurable: true, value });
          document.dispatchEvent(new Event("visibilitychange"));
        }, value);
      await choose();
      await expect.poll(history).toMatchObject({ status: "loading" });
      if (cover === "Search") {
        await page.keyboard.press("ControlOrMeta+k");
        await expect(page.getByTestId("search-palette")).toBeVisible();
      } else if (cover === "Hidden tab") {
        await showTab("hidden");
      } else if (cover === "Settings") {
        await page.keyboard.press("ControlOrMeta+,");
        await expect(settingsPage(page).first()).toBeVisible();
      } else if (cover === "Work drawer") {
        await page.getByRole("button", { name: "Show work panel" }).tap();
        await expect(page.getByTestId("work-panel")).toHaveAttribute("role", "dialog");
      } else {
        await back.tap();
        await expect(search).toBeVisible();
      }
      await page.evaluate(() => (window as unknown as Fixture).clawtrateFixture.release());
      await settle(page);
      expect(await history()).toEqual({ status: "ready", reads: [], seen: false });
      if (cover === "Settings") await escapeSettings(page);
      else if (cover === "Hidden tab") await showTab("visible");
      else if (cover === "Work drawer" || cover === "Search") await page.keyboard.press("Escape");
      else {
        await expect(page.getByRole("button", { name: "Plan the week, unread" })).toBeVisible();
        await choose();
      }
      await expect(page.getByTestId("transcript")).toContainText(
        "Here is the week, with Thursday kept clear.",
      );
      await expect
        .poll(history)
        .toMatchObject({ reads: [{ type: "markTask", key, unread: false, opened: true }] });
    });
  }
});

for (const size of SIZES.filter((each) => each.phone || each.name === "1440")) {
  test.describe(size.name, () => {
    test.use(contextFor(size));
    test(`#6366: reopening the selected task from ${size.phone ? "Unread" : "the rail"} reads its manual mark`, async ({
      page,
    }) => {
      const key = "agent:pip:week";
      await openFixture(page, `scene=rail-write&bot=pip&task=${key}&panel=closed`);
      await expect(page.getByTestId("transcript")).toContainText("Here is the week");
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).tap();
      const row = page.locator(`[data-testid="task"][data-key="${key}"]`);
      await expect(row).toHaveAccessibleName("Plan the week");
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Mark as unread" }).click();
      await expect(row).toHaveAccessibleName("Plan the week, unread");
      await page.evaluate((key) => {
        const host = (window as unknown as Fixture).clawtrateFixture;
        host.sent.length = 0;
        host.setState((state) => ({
          ...state,
          tasksByBot: {
            ...state.tasksByBot,
            pip: state.tasksByBot.pip!.map((task) =>
              task.key === key ? { ...task, unreadMarker: 10 } : task,
            ),
          },
        }));
      }, key);
      if (size.phone) {
        await page.getByRole("button", { name: "Search", exact: true }).tap();
        await page.getByRole("button", { name: "Unread", exact: true }).tap();
        await page.getByRole("option", { name: /Plan the week, Pip/ }).tap();
      } else await row.click();
      await expect
        .poll(() =>
          page.evaluate(
            (key) =>
              (window as unknown as Fixture).clawtrateFixture.sent.filter(
                (c) => c.type === "markTask" && c.key === key,
              ),
            key,
          ),
        )
        .toEqual([{ type: "markTask", key, unread: false, opened: true, unreadMarker: 10 }]);
    });

    test("#6366: Search on the bots list opens Unread and the chosen chat", async ({ page }) => {
      await openFixture(
        page,
        "scene=rail-write&bot=quartermaster&task=agent:quartermaster:school-supplies&panel=closed",
      );
      if (size.phone) await page.getByRole("button", { name: "Back to bots" }).tap();
      await page.getByRole("button", { name: "Search", exact: true }).click();
      const palette = page.getByTestId("search-palette");
      const trigger = palette.getByRole("button", { name: "Unread", exact: true });
      await expect(trigger).toBeVisible();
      await settle(page);
      await expect(palette).toHaveScreenshot(`search-unread-idle-dark-${size.name}.png`);
      await trigger.click();
      const menu = palette.getByRole("group", { name: /Unread/ });
      await expect(menu).toBeInViewport({ ratio: 1 });
      await settle(page);
      await expect(palette).toHaveScreenshot(`search-unread-dark-${size.name}.png`);
      const task = menu.getByRole("option", { name: /Plan the week, Pip/ });
      if (size.phone) await task.tap();
      else await task.click();
      await expect(page.getByTestId("transcript")).toContainText(
        "Here is the week, with Thursday kept clear.",
      );
    });
  });
}
