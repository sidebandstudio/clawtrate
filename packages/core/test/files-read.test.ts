// A file the person gave a bot, as an answer read it (#3867): what is said of it from how the engine
// says it stands now, what a run keeps of them, and the check a screen may ask for.
import { describe, expect, it } from "vitest";
import { enforce } from "../src/bounds.ts";
import {
  fileReadState,
  MAX_FILES_READ_PER_RUN,
  MAX_TASK_FILES_READ,
  parseBridgeCommand,
  TRANSCRIPT,
  type ReferenceNow,
  type Run,
} from "../src/index.ts";

describe("how a file an answer read is said to stand", () => {
  const read = { name: "trip.txt", addedAt: 10 };
  const now = (state: ReferenceNow["now"], addedAt = 10) => ({
    name: "trip.txt",
    addedAt,
    now: state,
  });

  it("#3867: is here only while the very file it read is there", () => {
    expect(fileReadState(read, now("here"))).toBe("here");
    expect(fileReadState(read, now("changed"))).toBe("changed");
    expect(fileReadState(read, now("here", 20))).toBe("changed");
    expect(fileReadState(read, now("unread", 20))).toBe("changed");
  });

  it("#3867: is removed once the person has no file of that name, or it is gone from the folder", () => {
    expect(fileReadState(read, null)).toBe("removed");
    expect(fileReadState(read, now("gone"))).toBe("removed");
    expect(fileReadState(read, now("gone", 20))).toBe("removed");
  });

  it("#3867: is unknown until the engine says, and while it can't read the file", () => {
    expect(fileReadState(read, undefined)).toBe("unknown");
    expect(fileReadState(read, now("unread"))).toBe("unknown");
  });
});

it("#3867: a task keeps the newest runs' files first, and never cuts a name", () => {
  const files = (run: number) =>
    Array.from({ length: MAX_FILES_READ_PER_RUN }, (_, n) => ({
      name: `${run}-${n}-`.padEnd(200, "a"),
      addedAt: n,
    }));
  const runs = [1, 2, 3].map((run) => ({ id: `run-${run}`, filesRead: files(run) }));
  const kept = enforce(TRANSCRIPT, { runs } as unknown as { runs: Partial<Run>[] }).runs;
  expect(MAX_TASK_FILES_READ).toBe(2 * MAX_FILES_READ_PER_RUN);
  expect(kept.map((run) => run.filesRead!.length)).toEqual([0, 50, 50]);
  expect(kept[2]!.filesRead).toEqual(files(3));
});

it("#3867: a check names a bot and at most as many files as it can be given, each by a plain name", () => {
  const check = { type: "checkBotReferences", botId: "otto", names: ["trip.txt"] };
  expect(parseBridgeCommand(check)).toEqual(check);
  const many = Array.from({ length: MAX_FILES_READ_PER_RUN + 1 }, (_, n) => `f${n}.txt`);
  for (const names of [undefined, "trip.txt", [1], ["../trip.txt"], many])
    expect(() => parseBridgeCommand({ ...check, names })).toThrow();
});
