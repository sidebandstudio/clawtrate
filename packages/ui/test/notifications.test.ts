// A bot's Notifications row and what a chosen notification opens (docs/design/notifications.md),
// by their exact words.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  computerOn,
  initialState,
  QUIET_HOURS_DEFAULT,
  type Bot,
  type ClawtrateBridge,
  type DesktopNotifications,
  type NoticeTarget,
  type NotificationsSnapshot,
  type NotifyTask,
  type Task,
  type TaskNotify,
} from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import {
  NotificationsRow,
  NotificationsSwitch,
  TaskNotificationsRow,
} from "../src/bots/NotificationsRow.tsx";
import { NotificationsPage } from "../src/settings/NotificationsPage.tsx";
import {
  arriveAtCard,
  botOnScreen,
  botRefusal,
  clockText,
  DEVICE_NOTIFY_LINE,
  DEVICE_NOTIFY_NOTE,
  listenTaskSaves,
  NOT_KEPT,
  noticeOpening,
  NOTIFICATIONS_DEVICE_LABELS,
  notificationsDeviceAnnouncement,
  notificationsDeviceHeading,
  notificationsDeviceLabel,
  notificationsNote,
  notificationsOffLine,
  onDevice,
  parseClockText,
  systemNotificationWarning,
  pendingTaskChoice,
  QUIET_HOURS_NOTE,
  saveTaskChoice,
  takeCardArrival,
  TASK_CHOICES_FULL,
  TASK_NOTIFY_NOTE,
  taskIdentity,
  taskNotifyChoice,
  taskNotifyTarget,
  taskRefusal,
  type TaskSaveEnd,
} from "../src/notify.ts";
import { shownConversation } from "../src/selection.ts";

const ON: NotificationsSnapshot = {
  enabled: true,
  off: [],
  system: "on",
  platform: "darwin",
  quiet: QUIET_HOURS_DEFAULT,
  tasks: [],
};

const row = (snapshot: NotificationsSnapshot, error: string | null = null) =>
  renderToStaticMarkup(
    createElement(NotificationsSwitch, {
      ...{ botId: "otto", snapshot, error, onToggle: () => {} },
      ...{ onPause: () => {}, onTime: async () => {}, speak: () => {} },
    }),
  );

// The choice beside a switch that is off measures its menu against the window.
beforeAll(() => void vi.stubGlobal("innerHeight", 900));
afterAll(() => void vi.unstubAllGlobals());

describe("a bot's Notifications row", () => {
  it("F-202 is a switch named Notifications, on for every bot, in a card with no label above it", () => {
    const html = row(ON);
    // One row that carries the card's name: no label above it (rule 14).
    expect(html).not.toContain('<h3 class="b-tabgroup">Notifications</h3>');
    expect(html).toContain('<span id="bot-notify-label">Notifications</span>');
    expect(html).toContain('role="switch" aria-checked="true" aria-labelledby="bot-notify-label"');
    expect(html).toContain('aria-describedby="bot-notify-note"');
    expect(html).not.toContain("system-notify-off");
  });

  it("F-202 is off only for a bot switched off on this device", () => {
    expect(row({ ...ON, off: ["otto"] })).toContain('aria-checked="false"');
    expect(row({ ...ON, off: ["pip"] })).toContain('aria-checked="true"');
  });

  it("F-202 says behind its i, and nowhere under it, that the choice is kept on this device", () => {
    expect(notificationsNote(ON)).toBe("Kept on this device.");
    expect(notificationsNote({ ...ON, system: "unknown" })).toBe("Kept on this device.");
    const html = row(ON);
    expect(html).toContain(
      '<p class="info-tip-card" id="bot-notify-note" role="note" hidden="">Kept on this device.</p>',
    );
    expect(html).not.toContain("b-hint");
  });

  it("F-204 with the system's notifications off: a warning in the row even on hosts without Turn on", () => {
    const html = row({ ...ON, system: "off" });
    expect(html).toContain('data-testid="system-notify-off"');
    expect(notificationsNote({ system: "off", platform: "darwin" })).toBe(
      "macOS has notifications off for Clawtrate. Kept on this device.",
    );
    expect(notificationsNote({ system: "off", platform: "win32" })).toBe(
      "Windows has notifications off for Clawtrate. Kept on this device.",
    );
    expect(notificationsNote({ system: "off", platform: "other" })).toBe(
      "Your system has notifications off for Clawtrate. Kept on this device.",
    );
    expect(html).toContain("macOS has notifications off for Clawtrate.");
    expect(html).not.toContain("open notification settings on this device.");
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("Turn on");
    // The switch stays as the person set it.
    expect(html).toContain('aria-checked="true"');
  });

  it("#5949: Settings reports the one notification Windows couldn't show and leaves the switch on", () => {
    const failed = { ...ON, platform: "win32", system: "failed" } as const;
    const warning = "Windows couldn't show the last notification.";
    expect(notificationsNote(failed)).toBe(`${warning} Kept on this device.`);
    expect(notificationsNote(failed, DEVICE_NOTIFY_NOTE)).toBe(`${warning} ${DEVICE_NOTIFY_NOTE}`);
    const html = row(failed);
    expect(html).toContain('data-testid="system-notify-off"');
    expect(html).toContain('aria-checked="true"');
    expect(notificationsNote({ ...failed, enabled: false })).toBe("Kept on this device.");
  });

  it("#6985: on Linux the rows name this computer, as Settings › Computers does", () => {
    expect(notificationsDeviceHeading("linux")).toBe("This computer");
    expect(notificationsDeviceLabel("linux")).toBe("Notifications on this computer");
    expect(notificationsOffLine("linux")).toBe("Notifications are off on this computer.");
    expect(notificationsDeviceAnnouncement("linux", false)).toBe(
      "Notifications off on this computer",
    );
    expect(notificationsDeviceAnnouncement("linux", true)).toBe(
      "Notifications on for this computer",
    );
    expect(onDevice("linux")).toBe(`on ${computerOn("linux")}`);
    // Settings' search finds the switch by it.
    expect(NOTIFICATIONS_DEVICE_LABELS).toContain("Notifications on this computer");
  });

  it("#6985: a system it can't tell keeps the neutral name, this computer, beside Linux's own", () => {
    expect(notificationsDeviceHeading("other")).toBe("This computer");
    expect(notificationsDeviceAnnouncement("other", false)).toBe(
      "Notifications off on this computer",
    );
    // Settings' search lists each name once.
    expect(NOTIFICATIONS_DEVICE_LABELS).toEqual([
      "Notifications on this Mac",
      "Notifications on this computer",
      "Notifications on this PC",
    ]);
  });

  it("#6985: on Linux one that failed is a mark and says the last one couldn't be shown, never that notifications are off", () => {
    const failed = { ...ON, platform: "linux", system: "failed" } as const;
    const warning =
      "Your system couldn't show the last notification. If none show, check that a notification service is running.";
    expect(notificationsNote(failed)).toBe(`${warning} Kept on this device.`);
    expect(notificationsNote(failed, DEVICE_NOTIFY_NOTE)).toBe(`${warning} ${DEVICE_NOTIFY_NOTE}`);
    const html = row(failed);
    expect(html).toContain('data-testid="system-notify-off"');
    expect(html).toContain('aria-checked="true"');
    expect(html).not.toContain("notifications off for Clawtrate");
    expect(notificationsNote({ ...failed, enabled: false })).toBe("Kept on this device.");
    // Windows keeps its own words.
    expect(notificationsNote({ ...failed, platform: "win32" })).toBe(
      "Windows couldn't show the last notification. Kept on this device.",
    );
  });

  it("#6985: on Linux without libnotify the row has a mark and says this system can't show notifications, and how to get them", () => {
    const none = { ...ON, platform: "linux", system: "unsupported" } as const;
    expect(notificationsNote(none)).toBe(
      "Your system can't show notifications from Clawtrate. Install libnotify to get them. Kept on this device.",
    );
    expect(notificationsNote({ ...none, enabled: false })).toBe("Kept on this device.");
    const html = row(none);
    expect(html).toContain('data-testid="system-notify-off"');
    // The switch stays as the person set it.
    expect(html).toContain('aria-checked="true"');
  });

  it("#6985: on Linux a bot's row says the system's words under its name and offers no button to system settings", () => {
    const opens = { ...{ botId: "otto", error: null, onToggle: () => {} } };
    const shown = (snapshot: NotificationsSnapshot) =>
      renderToStaticMarkup(
        createElement(NotificationsSwitch, {
          ...opens,
          snapshot,
          openSystem: async () => true,
          ...{ onPause: () => {}, onTime: async () => {}, speak: () => {} },
        }),
      );
    for (const system of ["off", "failed", "unsupported"] as const) {
      const snapshot = { ...ON, platform: "linux", system } as const;
      const words = systemNotificationWarning(snapshot)!;
      const html = shown(snapshot);
      // One place for the words: the line under the name and the "i" both say them.
      expect(html).toContain(`<span>${words.replaceAll("'", "&#x27;")}</span>`);
      expect(notificationsNote(snapshot)).toBe(`${words} Kept on this device.`);
      expect(html).not.toContain('<button type="button" class="button"');
      expect(html).not.toContain("Turn on");
      expect(html).not.toContain("Open notification settings");
    }
    expect(systemNotificationWarning({ platform: "linux", system: "off" })).toBe(
      "Your system has notifications off for Clawtrate. Turn them on in Settings › Notifications.",
    );
    expect(systemNotificationWarning({ platform: "linux", system: "on" })).toBeNull();
    // Windows and the Mac, which have a page to open, keep their button.
    expect(shown({ ...ON, platform: "win32", system: "failed" })).toContain(
      ">Open notification settings</button>",
    );
    expect(shown({ ...ON, system: "off" })).toContain(">Turn on</button>");
  });

  it("F-788 while notifications are off on this Mac, the bot switch keeps its value, is disabled and says why", () => {
    const htmlOn = row({ ...ON, enabled: false, system: "off" });
    expect(htmlOn).toContain('data-inactive="true"');
    expect(htmlOn).toContain('aria-checked="true"');
    expect(htmlOn).toContain("disabled");
    expect(htmlOn).toContain("Notifications are off on this Mac.");
    expect(htmlOn).not.toContain("system-notify-off");
    expect(notificationsNote({ enabled: false, system: "off", platform: "darwin" })).toBe(
      "Kept on this device.",
    );
    const htmlOff = row({ ...ON, enabled: false, off: ["otto"] });
    expect(htmlOff).toContain('aria-checked="false"');
    expect(htmlOff).toContain("disabled");
    expect(notificationsDeviceLabel("darwin")).toBe("Notifications on this Mac");
    expect(notificationsDeviceLabel("win32")).toBe("Notifications on this PC");
    expect(notificationsDeviceLabel("other")).toBe("Notifications on this computer");
    expect(notificationsOffLine("darwin")).toBe("Notifications are off on this Mac.");
    expect(notificationsOffLine("win32")).toBe("Notifications are off on this PC.");
    expect(notificationsOffLine("other")).toBe("Notifications are off on this computer.");
    expect(notificationsDeviceAnnouncement("darwin", false)).toBe("Notifications off on this Mac");
    expect(notificationsDeviceAnnouncement("darwin", true)).toBe("Notifications on for this Mac");
    expect(DEVICE_NOTIFY_LINE).toBe("Get an alert when a bot needs you or finishes.");
    expect(DEVICE_NOTIFY_NOTE).toBe(
      "Turns off system notifications here without changing your bots, tasks or quiet hours. Unread marks stay. Kept on this device.",
    );
  });

  it("F-202 a switch the host couldn't keep says so", () => {
    expect(row(ON, botRefusal(new Error("disk full")))).toContain(
      '<p class="b-field-error" role="alert">Couldn&#x27;t keep this on this device.</p>',
    );
  });

  it("#1414: a failed bot switch or pause shows only the bot limit or a plain refusal", () => {
    const limit = "Too many bots have notifications off on this device.";
    for (const method of ["set", "off-for"]) {
      const wrapped = (words: string) =>
        new Error(
          `Error invoking remote method 'clawtrate:notifications:${method}': Error: ${words}`,
        );
      for (const failure of [wrapped("EACCES: rename 'notifications.json.partial'"), "not kept"]) {
        expect(botRefusal(failure)).toBe(NOT_KEPT);
        expect(botRefusal(failure, "Otto")).toBe("Couldn't keep this for Otto.");
      }
      for (const failure of [wrapped(limit), new Error(limit)]) {
        expect(botRefusal(failure)).toBe(limit);
        expect(botRefusal(failure, "Otto")).toBe(`Couldn't keep this for Otto. ${limit}`);
      }
    }
  });

  it("F-202 where the host shows no notifications (web preview, iPhone), there is no row", () => {
    const bridge = { getState: () => initialState } as unknown as ClawtrateBridge;
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(NotificationsRow, {
          botId: "otto",
          name: "Otto",
          announce: () => {},
        }),
      }),
    );
    expect(html).toBe("");
  });
});

describe("what a chosen notification opens", () => {
  const target: NoticeTarget = {
    gatewayId: "g1",
    botId: "otto",
    taskKey: "agent:otto:disk",
    sessionId: "s-1",
    card: "question",
  };
  const on = (gatewayId: string | null, sessionId: string | null = "s-1") =>
    ({
      connection: { ...initialState.connection, gatewayId },
      tasksByBot: {
        otto: [{ key: "agent:otto:disk", botId: "otto", sessionId } as Task],
      },
    }) as Parameters<typeof noticeOpening>[1];

  it("F-207 opens its task on the gateway it came from, and nothing on another", () => {
    expect(noticeOpening(target, on("g1"))).toEqual(target);
    expect(noticeOpening(target, on("g2"))).toBeNull();
    expect(noticeOpening(target, on(null))).toBeNull();
  });

  it("F-207 opens that very task or nothing: its key now another conversation's, or gone", () => {
    expect(noticeOpening(target, on("g1", "s-2"))).toBeNull();
    expect(noticeOpening(target, on("g1", null))).toBeNull();
    expect(
      noticeOpening(target, { ...on("g1"), tasksByBot: { otto: [] } } as Parameters<
        typeof noticeOpening
      >[1]),
    ).toBeNull();
  });

  it("F-207 opened as its session: a list a moment behind never selects the key's newer conversation", () => {
    const main = { key: "agent:otto:main", botId: "otto", sessionId: "s-main" } as Task;
    const opened = { key: "agent:otto:disk", botId: "otto", sessionId: "s-1" } as Task;
    const newer = { ...opened, sessionId: "s-2" };
    // The list the click was checked against still held s-1; the next holds the key's new one.
    expect(shownConversation([main, opened], opened.key, null, main, "s-1")).toBe(opened);
    expect(shownConversation([main, newer], opened.key, null, main, "s-1")).toBe(main);
    // Opened any other way, a task is its key, as before.
    expect(shownConversation([main, newer], opened.key, null, main)).toBe(newer);
  });

  it("on the engine, where a task's session is the task itself, it opens that task", () => {
    const main = { key: "main-1", botId: "otto", sessionId: "main-1", isMain: true } as Task;
    const notes = { key: "task-1", botId: "otto", sessionId: "task-1" } as Task;
    const chosen: NoticeTarget = {
      gatewayId: "engine-1",
      botId: "otto",
      taskKey: notes.key,
      sessionId: notes.key,
      card: "question",
    };
    const state = {
      connection: { ...initialState.connection, gatewayId: "engine-1", engine: true },
      tasksByBot: { otto: [main, notes] },
    } as Parameters<typeof noticeOpening>[1];
    expect(noticeOpening(chosen, state)).toEqual(chosen);
    expect(shownConversation([main, notes], chosen.taskKey, null, main, chosen.sessionId)).toBe(
      notes,
    );
  });

  it("F-207 its card is brought into view once, and only in its own task", () => {
    arriveAtCard("agent:otto:disk");
    expect(takeCardArrival("agent:pip:other")).toBeNull();
    expect(takeCardArrival("agent:otto:disk")).toEqual({ taskKey: "agent:otto:disk" });
    expect(takeCardArrival("agent:otto:disk")).toBeNull();
    arriveAtCard("agent:otto:disk", "turn-1:call-2");
    expect(takeCardArrival("agent:otto:disk")).toEqual({
      taskKey: "agent:otto:disk",
      requestId: "turn-1:call-2",
    });
  });
});

describe("which bot the host is told is on screen", () => {
  const shown = { botId: "otto", conversationVisible: true, covered: false, listShown: false };

  it("F-204 the bot whose conversation is on screen", () => {
    expect(botOnScreen(shown)).toBe("otto");
  });

  it("F-204 none while the one-pane list, Settings or Routines stands in the conversation's place", () => {
    expect(botOnScreen({ ...shown, listShown: true })).toBeNull();
    expect(botOnScreen({ ...shown, covered: true })).toBeNull();
    expect(botOnScreen({ ...shown, conversationVisible: false })).toBeNull();
  });
});

describe("quiet hours and a task's own setting, by their exact words", () => {
  it("F-203 F-367 the words behind their i, a change not kept, and a choice refused at the bound", () => {
    expect(QUIET_HOURS_NOTE).toBe(
      "No notifications from the start to the end time, by this device's clock. When they end, you get one for what still waits for you and what your routines did. Kept on this device.",
    );
    expect(TASK_NOTIFY_NOTE).toBe(
      "For this task only. Quiet hours still apply. Kept on this device.",
    );
    expect(NOT_KEPT).toBe("Couldn't keep this on this device.");
    expect(TASK_CHOICES_FULL).toBe(
      "Only 64 tasks can have their own notification setting on this device.",
    );
  });

  it("F-203 a time field's value is a time only when it is whole and in range", () => {
    expect(clockText({ hour: 8, minute: 0 })).toBe("08:00");
    expect(clockText({ hour: 22, minute: 5 })).toBe("22:05");
    expect(parseClockText("22:00")).toEqual({ hour: 22, minute: 0 });
    expect(parseClockText("07:30:00")).toEqual({ hour: 7, minute: 30 });
    for (const text of ["", "7:30", "24:00", "07:60", "07:3", "ab:cd"])
      expect(parseClockText(text)).toBeNull();
  });

  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    gatewayId: "g1",
    target: 1,
    connectedAt: 5,
  };
  const read = { gatewayId: "g1", target: 1, connectedAt: 5 };
  const otto = { key: "agent:otto:disk", sessionId: "s-1" };

  it("F-367 a choice is offered only for a task read from the gateway connected now, by its identity", () => {
    expect(taskNotifyTarget(otto, read, connection)).toEqual({
      gatewayId: "g1",
      taskKey: "agent:otto:disk",
      sessionId: "s-1",
    });
    // Rows kept from an earlier connection, the gateway's identity not known, not connected,
    // or a task the gateway names no session for: not offered.
    expect(taskNotifyTarget(otto, { ...read, connectedAt: 4 }, connection)).toBeNull();
    expect(
      taskNotifyTarget(otto, { ...read, gatewayId: null }, { ...connection, gatewayId: null }),
    ).toBeNull();
    expect(taskNotifyTarget(otto, read, { ...connection, status: "disconnected" })).toBeNull();
    expect(taskNotifyTarget(otto, null, connection)).toBeNull();
    expect(taskNotifyTarget({ ...otto, sessionId: null }, read, connection)).toBeNull();
  });

  it("F-367 not offered for a task whose ids the host keeps no setting for", () => {
    const at = (gatewayId: string) => ({ ...connection, gatewayId });
    const readOn = (gatewayId: string) => ({ ...read, gatewayId });
    // At their longest, in plain printable characters: offered.
    const longKey = { key: "k".repeat(256), sessionId: "s".repeat(256) };
    expect(taskNotifyTarget(longKey, read, connection)).not.toBeNull();
    expect(taskNotifyTarget(otto, readOn("g".repeat(128)), at("g".repeat(128)))).not.toBeNull();
    // Longer, or with a space, a quote, a backslash, a control character or one past plain ASCII:
    // not offered, as the host would refuse it.
    expect(taskNotifyTarget({ ...longKey, key: "k".repeat(257) }, read, connection)).toBeNull();
    expect(
      taskNotifyTarget({ ...longKey, sessionId: "s".repeat(257) }, read, connection),
    ).toBeNull();
    expect(taskNotifyTarget(otto, readOn("g".repeat(129)), at("g".repeat(129)))).toBeNull();
    for (const odd of ["disk space", 'disk"space', "disk\\space", "disk\tspace", "café"]) {
      expect(taskNotifyTarget({ ...otto, key: `agent:otto:${odd}` }, read, connection)).toBeNull();
      expect(taskNotifyTarget({ ...otto, sessionId: `s-${odd}` }, read, connection)).toBeNull();
      expect(taskNotifyTarget(otto, readOn(`g-${odd}`), at(`g-${odd}`))).toBeNull();
    }
  });

  it("F-367 the choice drawn is the one kept for that gateway, task and session; else the bot's own", () => {
    const target = { gatewayId: "g1", taskKey: "agent:otto:disk", sessionId: "s-1" };
    expect(taskNotifyChoice(ON, target)).toBe("bot");
    expect(taskNotifyChoice({ tasks: [{ ...target, on: true }] }, target)).toBe("on");
    expect(taskNotifyChoice({ tasks: [{ ...target, on: false }] }, target)).toBe("off");
    for (const other of [
      { ...target, gatewayId: "g2" },
      { ...target, sessionId: "s-2" },
      { ...target, taskKey: "agent:otto:other" },
    ])
      expect(taskNotifyChoice({ tasks: [{ ...other, on: false }] }, target)).toBe("bot");
  });

  /** A host whose saves end only when the test ends them. */
  const heldHost = () => {
    const saves: { choice: TaskNotify; end(failure?: Error): void }[] = [];
    const host = {
      setTask: (_task: NotifyTask, choice: TaskNotify) =>
        new Promise((resolve, reject) =>
          saves.push({ choice, end: (failure) => (failure ? reject(failure) : resolve(ON)) }),
        ),
    } as unknown as DesktopNotifications;
    return { host, saves };
  };
  const inElectron = (words: string) =>
    new Error(`Error invoking remote method 'clawtrate:notifications:task': Error: ${words}`);

  it("F-367 the newest choice for each task is kept while its save is under way, and only its end is told", async () => {
    const { host, saves } = heldHost();
    const ends: (TaskSaveEnd | null)[] = [];
    const stop = listenTaskSaves(host, (end) => ends.push(end));
    const a = { gatewayId: "g1", taskKey: "agent:otto:a", sessionId: "s-1" };
    const b = { ...a, taskKey: "agent:otto:b" };
    saveTaskChoice(host, a, "on");
    saveTaskChoice(host, b, "off");
    saveTaskChoice(host, a, "bot");
    expect(saves.map((each) => each.choice)).toEqual(["on", "off", "bot"]);
    expect(pendingTaskChoice(host, a)).toBe("bot");
    expect(pendingTaskChoice(host, b)).toBe("off");
    // The same key and session on another gateway is another task; another host has none.
    expect(pendingTaskChoice(host, { ...a, gatewayId: "g2" })).toBeNull();
    expect(pendingTaskChoice(heldHost().host, a)).toBeNull();
    saves[0]!.end();
    saves[1]!.end(inElectron(TASK_CHOICES_FULL));
    saves[2]!.end(new Error("disk full"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ends).toEqual([
      null,
      null,
      null,
      { task: taskIdentity(b), choice: "off", refused: TASK_CHOICES_FULL },
      { task: taskIdentity(a), choice: "bot", refused: NOT_KEPT },
    ]);
    expect(pendingTaskChoice(host, a)).toBeNull();
    expect(pendingTaskChoice(host, b)).toBeNull();
    stop();
    saveTaskChoice(host, a, "on");
    expect(ends).toHaveLength(5);
  });

  it("F-367 a refused save says the bound only when the host refused it for the bound", () => {
    expect(taskRefusal(inElectron(TASK_CHOICES_FULL))).toBe(TASK_CHOICES_FULL);
    for (const other of [
      inElectron("That task isn't listed on the gateway connected now."),
      inElectron("invalid task notification setting"),
      new Error("disk full"),
      "not kept",
    ])
      expect(taskRefusal(other)).toBe(NOT_KEPT);
  });

  it("F-203 F-367 where the host shows no notifications (web preview, iPhone), neither row is drawn", () => {
    const bridge = { getState: () => initialState } as unknown as ClawtrateBridge;
    const bot = { id: "otto", name: "Otto" } as Bot;
    const task = { key: "agent:otto:disk", botId: "otto", sessionId: "s-1" } as Task;
    // A task read from the gateway connected now, so offered a choice; still not drawn.
    const target = taskNotifyTarget(task, read, connection);
    expect(target).not.toBeNull();
    for (const child of [
      createElement(NotificationsPage, {
        bots: [bot],
        connection: initialState.connection,
        announce: () => {},
      }),
      createElement(TaskNotificationsRow, { bot, target, announce: () => {} }),
    ])
      expect(renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: child }))).toBe(
        "",
      );
  });
});
