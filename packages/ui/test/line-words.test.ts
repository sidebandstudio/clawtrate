// A bot's own lines on the engine, the made line and its own rename: their words and when each part
// shows, as the desktop's lines draw them and the phone takes them (`line-words.ts`).
import type { EngineLine } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  addedLineShows,
  canChangeBots,
  madeJobWords,
  madeLineShows,
  renameLineShows,
  undoBackWords,
  undoRefusedWords,
} from "../src/bots/line-words.ts";

const made: Extract<EngineLine, { kind: "bot-made" }> = {
  kind: "bot-made",
  botId: "pip",
  name: "Pip",
  makeId: "m1",
  job: "Finds flights",
  jobCut: false,
  undone: false,
};
const renamed: Extract<EngineLine, { kind: "bot-renamed" }> = {
  kind: "bot-renamed",
  botId: "otto",
  renameId: "r1",
  from: "Disk Bot",
  to: "Otto",
  undone: false,
};

describe("the words", () => {
  it("says the rename's Undo, a refused Undo and the made line's job", () => {
    expect(undoBackWords("Disk Bot")).toBe("Undo: back to Disk Bot");
    expect(undoRefusedWords("The bot was written to.")).toBe(
      "Undo didn't go through: The bot was written to.",
    );
    expect(madeJobWords(made)).toBe("Finds flights");
    expect(madeJobWords({ ...made, jobCut: true })).toBe("Finds flights…");
  });
});

describe("who may change bots", () => {
  it("is a connected admin", () => {
    const admin = { status: "connected", canManage: true } as const;
    expect(canChangeBots(admin)).toBe(true);
    expect(canChangeBots({ ...admin, canManage: false })).toBe(false);
    expect(canChangeBots({ ...admin, status: "reconnecting" })).toBe(false);
  });
});

describe("the made line", () => {
  const listed = [{ id: "pip" }];

  it("shows its job, Open while the new bot is listed and Undo where bots can change", () => {
    expect(madeLineShows(made, null, listed, true)).toEqual({
      removing: false,
      refused: null,
      job: true,
      open: true,
      undo: true,
    });
    // #3873: a copy was given no job of its own.
    expect(madeLineShows({ ...made, copyOf: "Kit" }, null, listed, true)).toMatchObject({
      ...{ job: false, open: true, undo: true },
    });
    expect(madeLineShows(made, null, [], true)).toMatchObject({ open: false, undo: true });
    expect(madeLineShows(made, null, listed, false)).toMatchObject({ open: true, undo: false });
  });

  it("while Undo runs, says it is removing and shows no job or button", () => {
    expect(madeLineShows(made, { refused: null }, listed, true)).toEqual({
      removing: true,
      refused: null,
      job: false,
      open: false,
      undo: false,
    });
  });

  it("after a refused Undo, says why and keeps Open and the job, without Undo", () => {
    expect(madeLineShows(made, { refused: "No." }, listed, true)).toEqual({
      removing: false,
      refused: "No.",
      job: true,
      open: true,
      undo: false,
    });
  });

  it("once the record says it was undone, shows nothing more, whatever was pressed here", () => {
    for (const pressed of [null, { refused: null }, { refused: "No." }])
      expect(madeLineShows({ ...made, undone: true }, pressed, listed, true)).toEqual({
        removing: false,
        refused: null,
        job: false,
        open: false,
        undo: false,
      });
  });
});

describe("the rename line", () => {
  const latest = [{ id: "otto", renameId: "r1" }];

  it("offers Undo only for the bot's latest rename, where bots can change", () => {
    expect(renameLineShows(renamed, null, latest, true)).toEqual({
      undoing: false,
      refused: null,
      undo: true,
    });
    expect(renameLineShows(renamed, null, latest, false).undo).toBe(false);
    expect(renameLineShows(renamed, null, [{ id: "otto", renameId: "r2" }], true).undo).toBe(false);
    expect(renameLineShows(renamed, null, [{ id: "otto" }], true).undo).toBe(false);
    expect(renameLineShows(renamed, null, [], true).undo).toBe(false);
  });

  it("while Undo runs, says it is putting the name back, without Undo", () => {
    expect(renameLineShows(renamed, { refused: null }, latest, true)).toEqual({
      undoing: true,
      refused: null,
      undo: false,
    });
  });

  it("after a refused Undo, says why, without Undo", () => {
    expect(renameLineShows(renamed, { refused: "No." }, latest, true)).toEqual({
      undoing: false,
      refused: "No.",
      undo: false,
    });
  });

  it("once the record says it was undone, offers nothing and says no refusal", () => {
    expect(renameLineShows({ ...renamed, undone: true }, { refused: "No." }, latest, true)).toEqual(
      { undoing: false, refused: null, undo: false },
    );
  });
});

describe("a bot's added subscription's line", () => {
  const added: Extract<EngineLine, { kind: "subscription-added" }> = {
    kind: "subscription-added",
    subscriptionId: "s1",
    addId: "a1",
    agent: "codex",
    name: "Work",
    undone: false,
  };
  const unused = { ownSignIn: "not-signed-in" } as const;

  it("#7464: an added account that needs a paid plan has finished signing in", () => {
    expect(
      addedLineShows(added, null, { ownSignIn: "needs-plan" }, true, 0, true, true),
    ).toMatchObject({
      undo: false,
      signIn: false,
    });
  });

  it("#4119: offers Undo until Settings' list says it is signed in, a bot is on it or it is gone", () => {
    expect(addedLineShows(added, null, unused, true, 0, true, false).undo).toBe(true);
    expect(addedLineShows(added, null, { ownSignIn: "unchecked" }, true, 0, true, false).undo).toBe(
      true,
    );
    // Not read yet: the engine decides, and says why when it refuses.
    expect(addedLineShows(added, null, undefined, false, 0, true, false).undo).toBe(true);
    expect(addedLineShows(added, null, { ownSignIn: "ready" }, true, 0, true, false).undo).toBe(
      false,
    );
    expect(addedLineShows(added, null, unused, true, 1, true, false).undo).toBe(false);
    expect(addedLineShows(added, null, undefined, true, 0, true, false).undo).toBe(false);
    // Only where this connection may change bots.
    expect(addedLineShows(added, null, unused, true, 0, false, false).undo).toBe(false);
  });

  it("#4119: while Undo runs, after a refusal and once undone, offers no Undo", () => {
    expect(addedLineShows(added, { refused: null }, unused, true, 0, true, false)).toEqual({
      undoing: true,
      refused: null,
      undo: false,
      signIn: false,
    });
    expect(addedLineShows(added, { refused: "No." }, unused, true, 0, true, false)).toEqual({
      undoing: false,
      refused: "No.",
      undo: false,
      signIn: false,
    });
    expect(
      addedLineShows({ ...added, undone: true }, { refused: "No." }, unused, true, 0, true, false),
    ).toEqual({ undoing: false, refused: null, undo: false, signIn: false });
  });

  it("#4119: offers Sign in until it is signed in, removed or undone, only where this connection may", () => {
    const signIn = (
      account: Parameters<typeof addedLineShows>[2],
      { pressed = null, undone = false, change = true, start = true, bots = 0 } = {} as {
        pressed?: Parameters<typeof addedLineShows>[1];
        undone?: boolean;
        change?: boolean;
        start?: boolean;
        bots?: number;
      },
    ) => addedLineShows({ ...added, undone }, pressed, account, true, bots, change, start).signIn;
    expect(signIn(unused)).toBe(true);
    expect(signIn({ ownSignIn: "unchecked" })).toBe(true);
    // A bot on it still waits for its sign-in; a refused Undo leaves it there to sign in.
    expect(signIn(unused, { bots: 1 })).toBe(true);
    expect(signIn(unused, { pressed: { refused: "No." } })).toBe(true);
    expect(signIn({ ownSignIn: "ready" })).toBe(false);
    expect(signIn(undefined)).toBe(false);
    expect(signIn(unused, { undone: true })).toBe(false);
    expect(signIn(unused, { pressed: { refused: null } })).toBe(false);
    // This connection may not, or the engine can't start that agent's sign-in here.
    expect(signIn(unused, { change: false })).toBe(false);
    expect(signIn(unused, { start: false })).toBe(false);
    // Its folder needs confirming first, on the same page.
    expect(signIn({ ...unused, homeChanged: true })).toBe(false);
  });
});
