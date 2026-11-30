// What a bot offers on Home on iPhone, apart from how it is drawn: where the arrangement lives,
// the sheet and its words, a change shown while it goes to the gateway, this phone's own
// arrangement per gateway, and when a touch is a swipe. held-bots.test.ts draws them over the
// real client.

import {
  parseSidebar,
  SidebarFullError,
  MAX_SIDEBAR_BOTS,
  type Bot,
  type ClawtrateState,
  type GatewayStamp,
  type SidebarState,
} from "@clawtrate/core";
import { initialState } from "../../../packages/core/src/types.ts";
import { describe, expect, it } from "vitest";
import { ARRANGEMENTS_KEY, createArrangements } from "../src/arrangements.ts";
import { homeModel } from "../src/lists.ts";
import {
  arrangementPlace,
  botActions,
  botSheet,
  changeFor,
  hiddenToggleWords,
  shownArrangement,
  spokenBotWords,
  stillPending,
  swipeActions,
  type PendingChange,
} from "../src/presentation/bot-actions.ts";
import { endsOpen, isSwipe, SWIPE_SLOP, swipeOffset } from "../src/presentation/swipe.ts";
import { MAX_READ_GATEWAYS } from "../src/reads.ts";

const A: GatewayStamp = { gatewayId: "gateway-a", target: 1 };
const B: GatewayStamp = { gatewayId: "gateway-b", target: 2 };
const ok = (prefs: unknown): SidebarState => ({
  status: "ok",
  prefs: prefs === null ? null : parseSidebar(prefs),
});

/** A key and value store, as the phone's settings are. */
function settings(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    get: (key: string) => data.get(key) ?? null,
    set: (key: string, v: string) => void data.set(key, v),
  };
}

describe("where the arrangement lives, as the desktop's rail decides it", () => {
  it("F-014 F-027: the gateway's where it keeps one, changed where the connection writes; a read-only connection offers neither", () => {
    expect(arrangementPlace(ok({ pins: ["otto"] }), true, "gw")).toEqual({
      synced: true,
      editable: true,
    });
    expect(arrangementPlace(ok({ pins: ["otto"] }), false, "gw")).toEqual({
      synced: true,
      editable: false,
    });
    // A writing connection on a gateway that holds none yet starts the gateway's.
    expect(arrangementPlace(ok(null), true, "gw")).toEqual({ synced: true, editable: true });
  });

  it("F-014 F-027: this phone's own where the gateway keeps none for this connection (a shared token), or holds none and this connection only reads", () => {
    const unavailable: SidebarState = { status: "unavailable", prefs: null };
    expect(arrangementPlace(unavailable, true, "gw")).toEqual({ synced: false, editable: true });
    expect(arrangementPlace(unavailable, false, "gw")).toEqual({ synced: false, editable: true });
    expect(arrangementPlace(ok(null), false, "gw")).toEqual({ synced: false, editable: true });
  });

  it("nothing to change before the gateway has answered, or named itself", () => {
    expect(arrangementPlace({ status: "unknown", prefs: null }, true, "gw").editable).toBe(false);
    expect(arrangementPlace(undefined, true, "gw").editable).toBe(false);
    expect(arrangementPlace({ status: "unavailable", prefs: null }, true, null).editable).toBe(
      false,
    );
    expect(arrangementPlace(ok({ pins: [] }), true, null).editable).toBe(false);
  });
});

describe("a held bot's choices and the sheet", () => {
  it("F-014 F-027: New task where the connection writes, Pin or Unpin, then Hide from sidebar, in the desktop's order and words; a hidden bot has Unhide and no Pin", () => {
    const shown = { pinned: false, hidden: false };
    expect(botActions({ writes: true, editable: true, ...shown })).toEqual(["new", "pin", "hide"]);
    expect(botActions({ writes: true, editable: true, pinned: true, hidden: false })).toEqual([
      "new",
      "unpin",
      "hide",
    ]);
    expect(botActions({ writes: true, editable: true, pinned: false, hidden: true })).toEqual([
      "new",
      "unhide",
    ]);
    const place = { synced: true, editable: true };
    expect(botSheet("Otto", ["new", "pin", "hide"], place)).toEqual({
      title: "Otto",
      options: ["New task", "Pin", "Hide from sidebar", "Cancel"],
      cancelButtonIndex: 3,
    });
    expect(botSheet("Otto", ["new", "unhide"], place).options).toEqual([
      "New task",
      "Unhide",
      "Cancel",
    ]);
    expect(botSheet("Otto", ["unpin", "hide"], place).options).toEqual([
      "Unpin",
      "Hide from sidebar",
      "Cancel",
    ]);
  });

  it("F-014: where the arrangement can't change, only New task, and on a read-only connection nothing", () => {
    expect(botActions({ writes: true, editable: false, pinned: true, hidden: false })).toEqual([
      "new",
    ]);
    expect(botActions({ writes: false, editable: false, pinned: false, hidden: true })).toEqual([]);
  });

  it("F-266 F-014: kept on this phone, the sheet says This device only, and so do VoiceOver's actions; New task alone says nothing of it", () => {
    const local = { synced: false, editable: true };
    expect(botSheet("Otto", ["pin", "hide"], local)).toEqual({
      title: "Otto",
      message: "This device only",
      options: ["Pin", "Hide from sidebar", "Cancel"],
      cancelButtonIndex: 2,
    });
    expect(botSheet("Otto", ["new"], local).message).toBeUndefined();
    expect(spokenBotWords("pin", local)).toBe("Pin, this device only");
    expect(spokenBotWords("new", local)).toBe("New task");
    expect(spokenBotWords("hide", { synced: true, editable: true })).toBe("Hide from sidebar");
  });

  it("F-244 F-399: a swiped row has Pin or Unpin, and Hide", () => {
    expect(swipeActions(["new", "pin", "hide"])).toEqual(["pin", "hide"]);
    expect(swipeActions(["new", "unpin", "hide"])).toEqual(["unpin", "hide"]);
    expect(swipeActions(["new"])).toEqual([]);
  });

  it("each choice is core's change", () => {
    expect(changeFor("pin", "otto")).toEqual({ op: "pin", botId: "otto", pinned: true });
    expect(changeFor("unpin", "otto")).toEqual({ op: "pin", botId: "otto", pinned: false });
    expect(changeFor("hide", "otto")).toEqual({ op: "hide", botId: "otto", hidden: true });
    expect(changeFor("unhide", "otto")).toEqual({ op: "hide", botId: "otto", hidden: false });
  });

  it("F-027: the hidden section's toggle says Show hidden bots while every bot is hidden and it is closed", () => {
    expect(hiddenToggleWords(true, false)).toBe("Show hidden bots");
    expect(hiddenToggleWords(true, true)).toBe("Hidden bots");
    expect(hiddenToggleWords(false, false)).toBe("Hidden bots");
  });
});

describe("a change on its way to the gateway", () => {
  const synced = { synced: true, editable: true };
  const pin: PendingChange = { at: A, change: { op: "pin", botId: "otto", pinned: true } };

  it("F-014: shows at once as the gateway will hold it, over the gateway's arrangement, on the gateway it was made on only", () => {
    const sidebar = ok({ pins: ["pip"], rev: 3 });
    expect(shownArrangement(synced, sidebar, null, [pin], A)?.pins).toEqual(["pip", "otto"]);
    // Another gateway is shown now: its arrangement, without the change.
    expect(shownArrangement(synced, sidebar, null, [pin], B)?.pins).toEqual(["pip"]);
    // A hide unpins, as the gateway's store does.
    const hide: PendingChange = { at: A, change: { op: "hide", botId: "pip", hidden: true } };
    expect(shownArrangement(synced, sidebar, null, [hide], A)).toMatchObject({
      pins: [],
      hidden: ["pip"],
    });
  });

  it("F-014: a gateway that holds none yet starts from this phone's own, as the first change does", () => {
    const local = parseSidebar({ hidden: ["marlow"] });
    expect(shownArrangement(synced, ok(null), local, [pin], A)).toMatchObject({
      pins: ["otto"],
      hidden: ["marlow"],
    });
  });

  it("F-014: one the gateway took stays until Home draws what it took, or newer, then goes; one from another gateway goes", () => {
    const took = ok({ pins: ["otto"], rev: 4 });
    const settled = { ...pin, settled: took };
    const pending = [settled];
    expect(stillPending(pending, ok({ pins: [], rev: 3 }), A)).toBe(pending);
    expect(stillPending(pending, took, A)).toEqual([]);
    expect(stillPending(pending, ok({ pins: [], rev: 5 }), A)).toEqual([]);
    // Not taken yet: it stays.
    expect(stillPending([pin], took, A)).toEqual([pin]);
    expect(stillPending([pin], took, B)).toEqual([]);
  });
});

describe("this phone's own arrangement, per gateway", () => {
  it("F-014 F-027: a change is kept under the gateway's name and read back at the next launch; another gateway's never shows", () => {
    const store = settings();
    const kept = createArrangements(store);
    kept.change("gateway-a", { op: "pin", botId: "otto", pinned: true });
    kept.change("gateway-a", { op: "hide", botId: "marlow", hidden: true });
    expect(kept.get("gateway-a")).toMatchObject({ pins: ["otto"], hidden: ["marlow"] });
    expect(kept.get("gateway-b")).toBeNull();
    expect(kept.get(null)).toBeNull();
    const again = createArrangements(store);
    expect(again.get("gateway-a")).toMatchObject({ pins: ["otto"], hidden: ["marlow"] });
    expect(again.get("gateway-b")).toBeNull();
  });

  it("F-014: core's rule refuses a change past its bounds, and nothing is kept", () => {
    const store = settings();
    const kept = createArrangements(store);
    for (let i = 0; i < MAX_SIDEBAR_BOTS; i += 1)
      kept.change("gw", { op: "pin", botId: `bot${i}`, pinned: true });
    const before = store.data.get(ARRANGEMENTS_KEY);
    expect(() => kept.change("gw", { op: "pin", botId: "one-more", pinned: true })).toThrow(
      SidebarFullError,
    );
    expect(store.data.get(ARRANGEMENTS_KEY)).toBe(before);
  });

  it("keeps as many gateways as the reads, the most recently changed; forgetting forgets them all; a damaged item starts over", () => {
    let now = 0;
    const store = settings();
    const kept = createArrangements(store, () => (now += 1));
    for (let i = 0; i <= MAX_READ_GATEWAYS; i += 1)
      kept.change(`gw${i}`, { op: "pin", botId: "otto", pinned: true });
    expect(kept.get("gw0")).toBeNull();
    expect(kept.get(`gw${MAX_READ_GATEWAYS}`)?.pins).toEqual(["otto"]);
    let heard = 0;
    kept.subscribe(() => (heard += 1));
    kept.forget();
    expect(heard).toBe(1);
    expect(kept.get(`gw${MAX_READ_GATEWAYS}`)).toBeNull();
    expect(createArrangements(store).get(`gw${MAX_READ_GATEWAYS}`)).toBeNull();
    expect(createArrangements(settings({ [ARRANGEMENTS_KEY]: "{oops" })).get("gw")).toBeNull();
  });
});

describe("Home's arrangement", () => {
  const bot = (id: string, name: string): Bot => ({
    id,
    name,
    emoji: null,
    avatarUrl: null,
    theme: null,
    model: null,
    isDefault: false,
  });
  const state = (sidebar: SidebarState): ClawtrateState => ({
    ...initialState,
    connection: { ...initialState.connection, status: "connected" },
    discovery: { ...initialState.discovery, status: "ready" },
    bots: [bot("otto", "Otto"), bot("pip", "Pip"), bot("marlow", "Marlow")],
    tasksByBot: { otto: [], pip: [], marlow: [] },
    sidebar,
  });

  it("F-027: hidden bots are apart, for the foot, with their rows; the arrangement shown is the one given", () => {
    const s = state(ok({ pins: ["pip"], hidden: ["marlow"] }));
    const model = homeModel(s, {}, 0);
    expect(model.pinned.map((row) => row.bot.id)).toEqual(["pip"]);
    expect(model.rows.map((row) => row.bot.id)).toEqual(["otto"]);
    expect(model.hidden.map((row) => row.bot.id)).toEqual(["marlow"]);
    const mine = homeModel(s, {}, 0, null, parseSidebar({ hidden: ["otto", "pip", "marlow"] }));
    expect(mine.rows).toEqual([]);
    expect(mine.pinned).toEqual([]);
    expect(mine.hidden.map((row) => row.bot.id)).toEqual(["otto", "pip", "marlow"]);
  });
});

describe("when a touch on a row is a swipe", () => {
  it("F-244 F-399: only once it goes far enough and mostly sideways, so a tap, a hold and Home's scrolling stay theirs", () => {
    expect(isSwipe(-(SWIPE_SLOP + 1), 0)).toBe(true);
    expect(isSwipe(SWIPE_SLOP + 1, 2)).toBe(true);
    // Still, or nearly: a tap or a hold.
    expect(isSwipe(-SWIPE_SLOP, 0)).toBe(false);
    expect(isSwipe(-4, 3)).toBe(false);
    // Up or down, or slanting: Home scrolls.
    expect(isSwipe(-20, 40)).toBe(false);
    expect(isSwipe(-20, 12)).toBe(false);
  });

  it("F-244: the row follows the finger left, never right of rest nor past its actions, and ends open past half of them or flicked", () => {
    expect(swipeOffset(-30, false, 168)).toBe(-30);
    expect(swipeOffset(40, false, 168)).toBe(0);
    expect(swipeOffset(-400, false, 168)).toBe(-168);
    expect(swipeOffset(50, true, 168)).toBe(-118);
    expect(endsOpen(-90, 0, false, 168)).toBe(true);
    expect(endsOpen(-60, 0, false, 168)).toBe(false);
    expect(endsOpen(-20, -1, false, 168)).toBe(true);
    expect(endsOpen(-150, 1, false, 168)).toBe(false);
    expect(endsOpen(30, 0, true, 168)).toBe(true);
    expect(endsOpen(100, 0, true, 168)).toBe(false);
  });
});
