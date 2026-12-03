// What the plugin's security review found (#1737): what a caller or the log is told, the
// stream's pacing, and the byte budget of what the browser sends.

import { describe, expect, it, vi } from "vitest";
import { FRAME_INTERVAL_MS, MAX_FRAME_BASE64, withoutAddresses } from "../index.js";
import { MAX_MESSAGE_BYTES } from "../lib/cdp.js";
import {
  ATLAS,
  ATLAS_TAB,
  DEVICE,
  load,
  maskedText,
  nextTurn,
  page,
  proofOf,
  until,
} from "./harness.ts";

type Harness = ReturnType<typeof load>;
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString("base64");

async function watching(h: Harness) {
  const view = await h.call("view.open", { targetId: ATLAS_TAB });
  const socket = await h.upgrade(String(view.payload!.wsPath));
  await until(() => h.browser.sent("Page.startScreencast").length === 1);
  return { socket, cdp: h.browser.page(ATLAS_TAB) };
}
const frame = (
  cdp: { event(method: string, params: object): void },
  sessionId: number,
  data = JPEG,
) => cdp.event("Page.screencastFrame", { data, sessionId, metadata: { timestamp: sessionId } });
/** The frames written to the viewer: their header's `ts`, which is the frame's session id here. */
const written = (socket: Awaited<ReturnType<typeof watching>>["socket"]) =>
  socket
    .frames()
    .filter((f) => f.opcode === 0x2)
    .map((f) => {
      const length = f.payload.readUInt32BE(0);
      return JSON.parse(f.payload.subarray(4, 4 + length).toString()).ts as number;
    });
const acked = (h: Harness) =>
  h.browser
    .sent("Page.screencastFrameAck")
    .map((e) => (e.params as { sessionId: number }).sessionId);

const TASK = "agent:atlas:task-one";
const OTHER_TAB = "D".repeat(32);
let calls = 0;
/** The bot's `open` through both hooks, in `sessionKey` under the gateway's `sessionId`. */
async function opened(
  h: Harness,
  sessionKey: string,
  targetId: string,
  sessionId = `sid-${sessionKey}`,
) {
  calls += 1;
  const [runId, toolCallId] = [`run-${calls}`, `call-${calls}`];
  const pinned = await h.before(
    "atlas",
    runId,
    toolCallId,
    { action: "open" },
    { sessionKey, sessionId },
  );
  await h.hook(
    "after_tool_call",
    {
      toolName: "browser",
      runId,
      toolCallId,
      params: pinned?.params ?? {},
      result: { details: { targetId } },
    },
    { agentId: "atlas", runId, toolCallId, sessionKey, sessionId },
  );
}
const listed = async (h: Harness, caller: { sessionKey: string; sessionId?: string }) =>
  (
    (await h.call("tabs", {}, { agentId: "atlas", ...caller })).payload?.tabs as {
      targetId: string;
    }[]
  ).map((t) => t.targetId);

describe("a task's tabs are bound to its session and its browser (#1737, 1)", () => {
  it("a task key the gateway gives a new session owns none of the old session's tabs", async () => {
    const h = load({ opened: false });
    await opened(h, TASK, ATLAS_TAB);
    expect(await listed(h, { sessionKey: TASK })).toEqual([ATLAS_TAB]);
    const renewed = { agentId: "atlas", sessionKey: TASK, sessionId: "sid-a-new-session" };
    expect(await listed(h, renewed)).toEqual([]);
    const view = await h.call("view.open", { targetId: ATLAS_TAB }, renewed);
    expect(view.error?.details?.reason).toBe("tab_not_in_task");
  });

  it("records nothing from an open whose task has no session id", async () => {
    const h = load({ opened: false });
    await opened(h, TASK, ATLAS_TAB, "");
    expect(h.state.taskTabs.size).toBe(0);
  });

  it("a replaced browser that reuses a tab id owns nothing of the old browser's records, which retire", async () => {
    const h = load({ opened: false });
    await opened(h, TASK, ATLAS_TAB);
    h.browser.browserId = "fake-browser-0002";
    expect(await listed(h, { sessionKey: TASK })).toEqual([]);
    expect(h.state.taskTabs.size).toBe(0);
  });

  it("a tab that closed is retired, and its id coming back later is no tab of the task", async () => {
    const h = load({ opened: false });
    await opened(h, TASK, ATLAS_TAB);
    h.browser.lists.set(ATLAS, [page(ATLAS, OTHER_TAB)]);
    expect(await listed(h, { sessionKey: TASK })).toEqual([]);
    expect(h.state.taskTabs.size).toBe(0);
    h.browser.lists.set(ATLAS, [page(ATLAS, ATLAS_TAB)]);
    expect(await listed(h, { sessionKey: TASK })).toEqual([]);
  });

  it("an open recorded while a list was being read is not retired by that list", async () => {
    const h = load({ opened: false, control: false });
    h.browser.lists.set(ATLAS, []);
    // The list is read before the tab exists, and its read of the browser's id is slow; the open
    // lands, and is recorded, before that read ends.
    h.browser.versionDelays = [150, 0];
    const reading = h.call("tabs", {}, { agentId: "atlas", sessionKey: TASK });
    h.browser.lists.set(ATLAS, [page(ATLAS, ATLAS_TAB)]);
    await opened(h, TASK, ATLAS_TAB);
    expect(h.state.taskTabs.size).toBe(1);
    await reading;
    expect(await listed(h, { sessionKey: TASK })).toEqual([ATLAS_TAB]);
  });

  it("a ticket attaches only while its tab is still the task's, in the same browser", async () => {
    const h = load();
    const view = await h.call("view.open", { targetId: ATLAS_TAB });
    expect(view.ok).toBe(true);
    // The browser is replaced, keeping the tab's id, between the ticket and its use.
    h.browser.browserId = "fake-browser-0002";
    const socket = await h.upgrade(String(view.payload!.wsPath));
    expect(socket.status).toBe("HTTP/1.1 401 Unauthorized");
    expect(h.state.streams.size).toBe(0);
    expect(h.browser.attached.size).toBe(0);
  });
});

describe("what a caller and the log are told (#1737, 3)", () => {
  it("names no address: URLs, IPv4 and IPv6 endpoints and localhost become <address>", () => {
    expect(
      withoutAddresses(
        "resolves to http://192.0.2.1:19113/x, ws://[::1]:9222, 127.0.0.1:18800, [::1]:1 and localhost:9 (not https://a.example)",
      ),
    ).toBe("resolves to <address>, <address>, <address>, <address> and <address> (not <address>)");
  });

  it("an input that wasn't delivered says so in a fixed sentence, not the browser's words", async () => {
    const h = load();
    const take = await h.call("control.take", { targetId: ATLAS_TAB });
    expect(take.payload?.state).toBe("granted");
    h.browser.stalledMethods.add("Input.dispatchMouseEvent");
    h.browser.tabSockets.at(-1)!.close();
    const answer = await h.call("input", {
      targetId: ATLAS_TAB,
      generation: take.payload!.generation,
      kind: "click",
      x: 1,
      y: 1,
    });
    expect(answer.error?.details?.reason).toBe("input_not_delivered");
    expect(answer.error?.message).toMatch(
      /^(the input was not delivered|control ended before the input was confirmed)$/,
    );
  });
});

describe("pacing (#1737, 4)", () => {
  it("acknowledges every frame at once, writes at most one an interval, and the newest is the one written", async () => {
    expect(FRAME_INTERVAL_MS).toBe(100);
    const h = load({ frameIntervalMs: 200 });
    const { socket, cdp } = await watching(h);
    // Chromium keeps three frames in flight: three arrive in one turn, then a fourth.
    frame(cdp, 1);
    frame(cdp, 2);
    frame(cdp, 3);
    await nextTurn();
    frame(cdp, 4);
    await until(() => acked(h).length === 4);
    expect(acked(h)).toEqual([1, 2, 3, 4]);
    // The first at once; the others wait for the interval, and only the newest goes then.
    await until(() => written(socket).length === 2, 2000);
    expect(written(socket)).toEqual([1, 4]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(written(socket)).toEqual([1, 4]);
  });
});

describe("the byte budget (#1737, 5)", () => {
  it("a frame past the budget is acknowledged and never written", async () => {
    const h = load();
    const { socket, cdp } = await watching(h);
    frame(cdp, 1, "A".repeat(MAX_FRAME_BASE64 + 4));
    frame(cdp, 2);
    await until(() => written(socket).length === 1);
    expect([acked(h), written(socket)]).toEqual([[1, 2], [2]]);
  });

  it("a frame that would leave more than the limit unsent to the viewer is dropped, its own size counted", async () => {
    const h = load();
    const { socket, cdp } = await watching(h);
    // Just under the limit already: a small frame would pass a check of the backlog alone.
    socket.writableLength = 4 * 1024 * 1024 - 8;
    frame(cdp, 1);
    await until(() => acked(h).length === 1);
    await nextTurn();
    expect(written(socket)).toEqual([]);
  });

  it("a message from the browser past the budget is not parsed: nothing is acknowledged or written", async () => {
    const h = load();
    const { socket, cdp } = await watching(h);
    // Fewer characters than the budget, more bytes: each "é" is two bytes of UTF-8.
    const huge = JSON.stringify({
      method: "Page.screencastFrame",
      params: { data: "é".repeat(MAX_MESSAGE_BYTES / 2 + 16), sessionId: 9, metadata: {} },
      sessionId: `P-${ATLAS_TAB}`,
    });
    expect(huge.length).toBeLessThan(MAX_MESSAGE_BYTES);
    cdp.raw(huge);
    frame(cdp, 1);
    await until(() => acked(h).length === 1);
    expect([acked(h), written(socket)]).toEqual([[1], [1]]);
  });
});

// Documentation-range addresses, built from their parts so no literal address sits in the source.
const DOC_V4 = [203, 0, 113, 9].join(".");
const DOC_V6 = ["2001", "db8", "", "1"].join(":");

describe("what the review of the first fixes found (#1737)", () => {
  it("1: a browser replaced after the ticket's check, keeping the tab's id, is never reached", async () => {
    const h = load();
    const view = await h.call("view.open", { targetId: ATLAS_TAB });
    // Checked against this browser, then replaced before the page connection is made.
    const socket = await h.upgrade(String(view.payload!.wsPath), { none: true });
    h.browser.browserId = "fake-browser-0002";
    const nonce = String(socket.challenge()!.nonce);
    socket.emit(
      "data",
      maskedText(
        JSON.stringify({
          type: "proof",
          signature: proofOf(DEVICE, String(view.payload!.streamId), nonce),
        }),
      ),
    );
    await until(() => socket.closeCode() !== null);
    expect(socket.closeCode()).toEqual({ code: 1011, reason: "browser_unavailable" });
    expect(h.browser.attached.size).toBe(0);
    expect(socket.frames().filter((f) => f.opcode === 0x1 || f.opcode === 0x2)).toEqual([]);
  });

  it("1: a stream that sees its tab closed gives the task's ownership of it up at once", async () => {
    const h = load();
    const { socket, cdp } = await watching(h);
    cdp.event("Inspector.detached", { reason: "target_closed" });
    expect(socket.closeCode()).toEqual({ code: 4004, reason: "target_closed" });
    // No list read since: the task's record is gone already.
    expect(h.state.taskTabs.has("atlas\nagent:atlas:main")).toBe(false);
  });

  it("1: a browser replacement during a read retires no tab recorded while that read was under way", async () => {
    const h = load({ opened: false, control: false });
    // The read's list waits; meanwhile the browser is replaced and the bot opens a tab in the new one.
    h.browser.listDelays = [150];
    const reading = h.call("tabs", {}, { agentId: "atlas", sessionKey: TASK });
    await nextTurn();
    h.browser.browserId = "fake-browser-0002";
    await opened(h, TASK, ATLAS_TAB);
    expect(h.state.taskTabs.size).toBe(1);
    await reading;
    expect(h.state.taskTabs.get(`atlas\n${TASK}`)?.has(ATLAS_TAB)).toBe(true);
  });

  it("3: a rejected debugger address never appears in the error the plugin throws at load", () => {
    expect(() =>
      load({
        config: { bots: { atlas: { profile: "bot-atlas", cdpUrl: `http://${DOC_V4}:9222` } } },
      }),
    ).toThrow(
      /^clawtrate-computer: cdpUrl must be the literal IPv4 or IPv6 loopback address over http, with a port$/,
    );
    let message = "";
    try {
      load({
        config: { bots: { atlas: { profile: "bot-atlas", cdpUrl: `ws://[${DOC_V6}]:1/x` } } },
      });
    } catch (error) {
      message = String(error);
    }
    for (const part of [DOC_V4, DOC_V6, "ws://"]) expect(message).not.toContain(part);
  });

  it("4: a wall clock set forward between frames lets no second write through within the interval", async () => {
    let now = 1_000;
    const h = load({ frameIntervalMs: 200, clock: () => now });
    const { socket, cdp } = await watching(h);
    // The wall clock goes forward an hour every time it is read.
    let wallNow = Date.now();
    const wall = vi.spyOn(Date, "now").mockImplementation(() => (wallNow += 3_600_000));
    try {
      frame(cdp, 1);
      await until(() => written(socket).length === 1);
      // An hour later by the wall clock, a tenth of the interval by the steady one.
      now += 20;
      frame(cdp, 2);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(written(socket)).toEqual([1]);
    } finally {
      wall.mockRestore();
    }
  });

  it("5: a pong and a page's new address are not written past the viewer's budget", async () => {
    const h = load();
    const { socket, cdp } = await watching(h);
    const before = socket.frames().length;
    socket.writableLength = 4 * 1024 * 1024 - 2;
    socket.emit("data", Buffer.from([0x89, 0x82, 1, 2, 3, 4, 0x68 ^ 1, 0x69 ^ 2]));
    cdp.event("Page.frameNavigated", { frame: { id: "f", url: "http://127.0.0.1:9/next" } });
    await nextTurn();
    expect(socket.frames().length).toBe(before);
  });

  it("5: a frame waiting its turn keeps the address it was drawn at, and a navigation drops it", async () => {
    const h = load({ frameIntervalMs: 200 });
    const { socket, cdp } = await watching(h);
    frame(cdp, 1);
    await until(() => written(socket).length === 1);
    frame(cdp, 2);
    cdp.event("Page.frameNavigated", { frame: { id: "f", url: "http://127.0.0.1:9/next" } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Frame 2 was of the page before: never sent, under either address.
    expect(written(socket)).toEqual([1]);
  });
});
