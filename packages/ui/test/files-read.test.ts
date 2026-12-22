// How the lines under answers ask the engine about the files they name (#3867): together, one read
// for a bot, and never for more files than one read may name. What a line says of them, and where a
// press on one leads.
import type { BridgeCommand, ClawtrateBridge, ReferenceNow } from "@clawtrate/core";
import { expect, it } from "vitest";
import { settlement } from "../src/bots/settings-request.ts";
import { checkFilesRead, FILES_READ_WORDS, filesReadLine } from "../src/files-read.ts";

/** A bridge that keeps each check it is asked for and answers that every file is there. */
function bridge() {
  const asked: { botId: string; names: string[] }[] = [];
  const invoke = async (command: BridgeCommand) => {
    if (command.type !== "checkBotReferences") throw new Error(command.type);
    asked.push({ botId: command.botId, names: command.names });
    return { files: command.names.map((name) => ({ name, addedAt: 1, now: "here" })) };
  };
  return { asked, bridge: { invoke } as unknown as ClawtrateBridge };
}

it("#3867: lines drawn together ask in one read for each bot, naming each file once", async () => {
  const { asked, bridge: on } = bridge();
  const [first, second] = await Promise.all([
    checkFilesRead(on, "otto", ["trip.txt"]),
    checkFilesRead(on, "otto", ["trip.txt", "seat.txt"]),
    checkFilesRead(on, "pip", ["hotel.txt"]),
  ]);
  expect(asked).toEqual([
    { botId: "otto", names: ["trip.txt", "seat.txt"] },
    { botId: "pip", names: ["hotel.txt"] },
  ]);
  expect(first).toBe(second);
  // One drawn later asks again: what was said before may not hold.
  await checkFilesRead(on, "otto", ["trip.txt"]);
  expect(asked.at(-1)).toEqual({ botId: "otto", names: ["trip.txt"] });
  expect(asked).toHaveLength(3);
});

it("#3867: more files than one read may name go in another", async () => {
  const { asked, bridge: on } = bridge();
  const names = (from: number, count: number) =>
    Array.from({ length: count }, (_, n) => `f${from + n}.txt`);
  const answers = await Promise.all([
    checkFilesRead(on, "otto", names(0, 30)),
    checkFilesRead(on, "otto", names(30, 30)),
  ]);
  expect(asked.map((each) => each.names.length)).toEqual([30, 30]);
  expect(answers.map((files) => files[0]!.name)).toEqual(["f0.txt", "f30.txt"]);
});

it("#4472: one line that names more files than one read may name asks in groups and hears of all", async () => {
  const { asked, bridge: on } = bridge();
  const names = Array.from({ length: 120 }, (_, n) => `f${n}.txt`);
  const files = await checkFilesRead(on, "otto", names);
  expect(asked.map((each) => each.names.length)).toEqual([50, 50, 20]);
  expect(files.map((file) => file.name)).toEqual(names);
});

it("#3867: a press on a file settles once the Knowledge page is drawn, which moves the focus itself", () => {
  const request = { botId: "otto", part: "knowledge", file: "trip.txt", seq: 1 } as const;
  expect(settlement(request, "otto", () => null)).toBeNull();
  expect(settlement(request, "pip", () => "usable")).toBeNull();
  expect(settlement(request, "otto", () => "usable")).toEqual({ focus: null, press: false });
});

it("#3867: files still there come first, and those removed and those changed are each said together", () => {
  const read = ["a", "b", "c", "d", "e", "f"].map((name) => ({ name, addedAt: 2 }));
  const now = (name: string, state: ReferenceNow["now"], addedAt = 2) =>
    [name, { name, addedAt, now: state }] as const;
  const known = new Map<string, ReferenceNow | null>([
    ["a", null],
    now("b", "unread"),
    now("c", "here", 3),
    now("d", "here"),
    now("e", "gone"),
    now("f", "changed"),
  ]);
  expect(filesReadLine(read, known)).toEqual({
    there: [
      { name: "d", state: "here" },
      { name: "b", state: "unknown" },
    ],
    removed: ["a", "e"],
    changed: ["c", "f"],
  });
});

it("#3867: one sentence names up to five files removed or changed, then says how many more", () => {
  const { removed, changed } = FILES_READ_WORDS;
  expect(removed(["a.txt"])).toBe("Read a.txt. It has since been removed.");
  expect(changed(["a.txt"])).toBe("Read a.txt. It has changed since.");
  expect(changed(["a.txt", "b.txt"])).toBe("Read a.txt and b.txt. They have changed since.");
  expect(removed(["trip.txt", "seat.txt", "hotel.txt"])).toBe(
    "Read trip.txt, seat.txt and hotel.txt. They have since been removed.",
  );
  expect(removed(["a", "b", "c", "d", "e"])).toBe(
    "Read a, b, c, d and e. They have since been removed.",
  );
  expect(removed(["a", "b", "c", "d", "e", "f", "g"])).toBe(
    "Read a, b, c, d, e and 2 more. They have since been removed.",
  );
});
