// What Import a bot and Duplicate say of a new bot whose making stopped half way (#1458).
import { describe, expect, it } from "vitest";
import { CHANGED_WHILE_CHOOSING, type ConnectionState } from "@clawtrate/core";
import {
  earlierOf,
  halfWay,
  leftAt,
  leftBy,
  madeWords,
  nowOf,
  onNow,
  type HalfWayShown,
} from "../src/bots/half-way-words.ts";
import { importUnavailable } from "../src/bots/file-words.ts";

const NEEDS = importUnavailable("needs-admin")!;
const ROBIN: HalfWayShown = {
  at: "lost",
  name: "Robin",
  on: "this Mac",
  now: "here",
  needs: NEEDS,
};
const says = (shown: Partial<HalfWayShown>) => Object.values(halfWay({ ...ROBIN, ...shown }));

describe("#1458 a new bot whose making stopped half way", () => {
  it("#6247: even if another copy can't be sent, the first can still be checked", () => {
    const cannotRetry = "Air is offline.";
    expect(says({ at: "lost", cannotRetry })).toEqual(says({ at: "lost" }));
    expect(says({ at: "older", cannotRetry })).toEqual([
      "Couldn't confirm Robin was made. Air is offline.",
      null,
    ]);
    expect(says({ at: "none", cannotRetry })).toEqual([
      "Robin isn't on this Mac. Nothing was made. Air is offline.",
      null,
    ]);
  });

  it("#1458: nothing was made is said only when nothing was sent, or the engine was asked", () => {
    expect(says({ at: "offline", now: "offline" })).toEqual([
      "Nothing was made: Clawtrate isn't connected to this Mac.",
      "Try again",
    ]);
    expect(says({ at: "offline" })).toEqual(["Nothing was made.", "Try again"]);
    expect(says({ at: "no-file", file: "robin.json" })).toEqual([
      "Nothing was made: robin.json didn't get to this Mac.",
      "Try again",
    ]);
    expect(says({ at: "no-file" })).toEqual([
      "Nothing was made: a file didn't get to this Mac.",
      "Try again",
    ]);
    expect(says({ at: "none" })).toEqual([
      "Robin isn't on this Mac. Nothing was made.",
      "Try again",
    ]);
    for (const at of ["lost", "unread", "older", "making", "removed"] as const)
      for (const now of ["here", "elsewhere", "offline"] as const)
        expect(halfWay({ ...ROBIN, at, now }).line, `${at} ${now}`).not.toMatch(
          /nothing was made/i,
        );
  });

  it("#1458: a request without an answer may have made the bot, without the files that come with it", () => {
    expect(says({})).toEqual([
      "No answer came from this Mac. Robin may have been made.",
      "Check again",
    ]);
    expect(says({ files: true })).toEqual([
      "No answer came from this Mac. Robin may have been made, but without the files that come with it.",
      "Check again",
    ]);
    expect(says({ now: "offline" })).toEqual([
      "No answer came from this Mac. Robin may have been made. Clawtrate looks by itself once it's connected again.",
      "Check again",
    ]);
  });

  it("#1458: a look says what the engine knows of it, or that it isn't known yet", () => {
    expect(says({ at: "making" })).toEqual(["This Mac is still making Robin…", null]);
    expect(says({ at: "removed" })).toEqual(["Robin was made, then removed.", null]);
    expect(says({ at: "unread" })).toEqual([
      "This Mac didn't answer, so it isn't known yet whether Robin was made.",
      "Check again",
    ]);
    expect(says({ at: "older" })).toEqual([
      "Couldn't confirm Robin was made. Try again: if it was, Robin opens and no second one is made.",
      "Try again",
    ]);
    expect(madeWords("Robin")).toBe("Robin was made.");
  });

  it("#1458: from another computer it says where to look, and sends nothing more", () => {
    const away = { on: "studio", now: "elsewhere" } as const;
    expect(says(away)).toEqual([
      "Clawtrate is connected to another computer now. Robin may have been made on studio. Look there once you're back.",
      null,
    ]);
    expect(says({ ...away, files: true })[0]).toBe(
      "Clawtrate is connected to another computer now. Robin may have been made on studio, but without the files that come with it. Look there once you're back.",
    );
    for (const at of ["offline", "no-file", "none", "older", "unread", "making"] as const)
      expect(says({ ...away, at })[1], at).toBeNull();
  });

  it("#1458: without the access to make a bot it says so, and never that it isn't connected", () => {
    const needs = "Importing a bot needs admin access.";
    const now = "no-access";
    expect(says({ now })).toEqual([
      `No answer came from this Mac. Robin may have been made. ${needs}`,
      "Check again",
    ]);
    expect(says({ now, at: "making" })).toEqual([`Robin may have been made. ${needs}`, null]);
    expect(says({ now, at: "offline" })[0]).toBe(`Nothing was made. ${needs}`);
    expect(says({ now, at: "removed" })[0]).toBe("Robin was made, then removed.");
  });

  it("#1458: a character that doesn't show in a name is written as its code", () => {
    expect(says({ name: "Rob\u202ein", at: "none" })[0]).toBe(
      "Rob[U+202E]in isn't on this Mac. Nothing was made.",
    );
    expect(says({ at: "no-file", file: "a\u202eb.json" })[0]).toBe(
      "Nothing was made: a[U+202E]b.json didn't get to this Mac.",
    );
  });

  it("#1458: the app is on another computer only when its engine is another, however often it came back", () => {
    const at = {
      status: "connected",
      canManage: true,
      gatewayId: "mac",
      target: 1,
      connectedAt: 1,
    };
    const on = (change: Partial<ConnectionState>) => ({ ...at, ...change }) as ConnectionState;
    const back = on({ target: 2, connectedAt: 2 });
    expect(nowOf(back, "mac")).toBe("here");
    expect(nowOf(on({ status: "reconnecting", target: 2 }), "mac")).toBe("offline");
    expect(nowOf(on({ status: "reconnecting", gatewayId: null }), "mac")).toBe("offline");
    expect(nowOf(on({ canManage: false }), "mac")).toBe("no-access");
    expect(nowOf(on({ gatewayId: "studio" }), "mac")).toBe("elsewhere");
    // What is asked or sent goes with the connection there is now, and only to that engine.
    const press = { id: "p-1", stamp: { gatewayId: "mac", target: 1, connectedAt: 1 } };
    expect(onNow(press, back)).toEqual({
      id: "p-1",
      stamp: { gatewayId: "mac", target: 2, connectedAt: 2 },
    });
    expect(onNow(press, on({ gatewayId: "studio", target: 2 }))).toBe(press);
  });

  it("#1458: once a try went without an answer, one that never went leaves the dialog as it was", () => {
    const offline = { kind: "not-sent", message: "Not connected.", why: "offline" } as const;
    const unsent = { kind: "not-sent", message: CHANGED_WHILE_CHOOSING, why: "unsent" } as const;
    const changed = new Error(CHANGED_WHILE_CHOOSING);
    for (const earlier of ["older", "none", "lost"] as const) {
      expect(leftAt(offline, earlier)).toBe(earlier);
      expect(leftAt(unsent, earlier)).toBe(earlier);
      expect(leftBy(changed, earlier)).toBe(earlier);
      // The state it is pressed in is what the next try carries.
      expect(earlierOf(earlier, undefined)).toBe(earlier);
    }
    // With no such try before it, nothing was made: the first says so, the second goes to the review.
    expect(leftAt(offline, undefined)).toBe("offline");
    expect(leftAt(unsent, undefined)).toBeNull();
    expect(leftBy(changed, undefined)).toBe("offline");
    expect(earlierOf("offline", undefined)).toBeUndefined();
    expect(earlierOf("no-file", undefined)).toBeUndefined();
    // What the engine answered to that request holds, whatever went before it.
    expect(leftAt({ kind: "not-sent", message: "Another bot has it." }, "none")).toBeNull();
    expect(
      leftBy(
        new Error(
          "Your bots' computer didn't confirm this. Check whether it changed before you try again.",
        ),
        "none",
      ),
    ).toBe("lost");
  });
});
