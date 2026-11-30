// A bot's Notifications row and what a chosen notification opens (docs/design/notifications.md),
// by their exact words.
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  initialState,
  type ClawtrateBridge,
  type NoticeTarget,
  type NotificationsSnapshot,
  type Task,
} from "@clawtrate/core";
import { BridgeProvider } from "../src/bridge.tsx";
import { NotificationsRow, NotificationsSwitch } from "../src/bots/NotificationsRow.tsx";
import {
  arriveAtCard,
  botOnScreen,
  noticeOpening,
  notificationsNote,
  takeCardArrival,
} from "../src/notify.ts";
import { shownConversation } from "../src/selection.ts";

const ON: NotificationsSnapshot = { off: [], system: "on", platform: "darwin" };

const row = (snapshot: NotificationsSnapshot, error: string | null = null) =>
  renderToStaticMarkup(
    createElement(NotificationsSwitch, { botId: "otto", snapshot, error, onToggle: () => {} }),
  );

describe("a bot's Notifications row", () => {
  it("F-202 is a switch named Notifications, on for every bot, under its own heading", () => {
    const html = row(ON);
    expect(html).toContain('<h3 class="b-tabgroup">Notifications</h3>');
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

  it("F-204 with the system's notifications off: a mark, and where to turn them on behind the i", () => {
    const html = row({ ...ON, system: "off" });
    expect(html).toContain('data-testid="system-notify-off"');
    expect(notificationsNote({ system: "off", platform: "darwin" })).toBe(
      "Your system has notifications off for Clawtrate. Turn them on in System Settings › Notifications › Clawtrate. Kept on this device.",
    );
    expect(notificationsNote({ system: "off", platform: "win32" })).toBe(
      "Your system has notifications off for Clawtrate. Turn them on in Settings › System › Notifications › Clawtrate. Kept on this device.",
    );
    expect(notificationsNote({ system: "off", platform: "other" })).toBe(
      "Your system has notifications off for Clawtrate. Turn them on in your system's settings. Kept on this device.",
    );
    // The switch stays as the person set it.
    expect(html).toContain('aria-checked="true"');
  });

  it("F-202 a switch the host couldn't keep says so", () => {
    expect(row(ON, "Couldn't keep this: disk full")).toContain(
      '<p class="b-field-error" role="alert">Couldn&#x27;t keep this: disk full</p>',
    );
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

  it("F-207 its card is brought into view once, and only in its own task", () => {
    arriveAtCard("agent:otto:disk");
    expect(takeCardArrival("agent:pip:other")).toBe(false);
    expect(takeCardArrival("agent:otto:disk")).toBe(true);
    expect(takeCardArrival("agent:otto:disk")).toBe(false);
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
