// A bot's own lines on the engine, the made line and its own rename: their words and when each part
// shows, as the desktop's lines draw them and the phone takes them (`line-words.ts`).
import type { EngineLine } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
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
  it("is a connected admin on a host that writes", () => {
    const admin = { status: "connected", canAdmin: true } as const;
    expect(canChangeBots(admin, false)).toBe(true);
    expect(canChangeBots(admin, undefined)).toBe(true);
    expect(canChangeBots(admin, true)).toBe(false);
    expect(canChangeBots({ ...admin, canAdmin: false }, false)).toBe(false);
    expect(canChangeBots({ ...admin, status: "reconnecting" }, false)).toBe(false);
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
