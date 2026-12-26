// The files a Codex command read, as Codex reads them out of the command's words (#3867). The items
// here are made by hand from the protocol's types: no recording of a real read has been made.
import { describe, expect, it } from "vitest";
import { workItem } from "../../src/codex/items.ts";
import type { CommandAction } from "../../src/codex/protocol/v2/CommandAction.ts";
import type { ThreadItem } from "../../src/codex/protocol/v2/ThreadItem.ts";

const command = (
  commandActions: CommandAction[],
  exitCode: number | null = 0,
  words = "cat references/trip.txt",
): ThreadItem => ({
  type: "commandExecution",
  id: "exec-1",
  pluginId: null,
  scriptPath: null,
  command: words,
  cwd: "/work/otto",
  processId: null,
  source: "agent",
  status: exitCode === null ? "inProgress" : exitCode === 0 ? "completed" : "failed",
  commandActions,
  aggregatedOutput: exitCode === null ? null : "Departs at 9:15.\n",
  exitCode,
  durationMs: exitCode === null ? null : 40,
});
const read = (path: string): CommandAction => ({
  type: "read",
  command: `cat ${path}`,
  name: path.split("/").at(-1)!,
  path,
});

describe("the files a Codex command read", () => {
  it("#3867: are those it calls reads, from the command's folder, once the command ended well", () => {
    const actions = [read("references/trip.txt"), read("/work/otto/references/seat.txt")];
    expect(workItem(command(actions), true)?.reads).toEqual([
      "/work/otto/references/trip.txt",
      "/work/otto/references/seat.txt",
    ]);
    expect(workItem(command(actions, null), false)).not.toHaveProperty("reads");
    expect(workItem(command(actions, 1), true)).not.toHaveProperty("reads");
  });

  it("#3867: never come from a search, a listing or a command it can't tell", () => {
    const path = "/work/otto/references/trip.txt";
    const others: CommandAction[] = [
      { type: "search", command: "rg platform", query: "platform", path },
      { type: "listFiles", command: "ls references", path: "references" },
      { type: "unknown", command: "make" },
    ];
    expect(workItem(command(others), true)).not.toHaveProperty("reads");
  });

  it("#3867: are only those named by a whole path when the command changes folder on its way", () => {
    const whole = "/work/otto/references/seat.txt";
    const actions = [read("references/trip.txt"), read(whole)];
    for (const words of [
      "cd /work/pip && cat references/trip.txt",
      `/bin/zsh -lc 'cd /work/pip && cat references/trip.txt'`,
      `bash -lc "pushd /work/pip; cat references/trip.txt; popd"`,
      "ls\ncd ../pip\ncat references/trip.txt",
      "(cd ../pip; cat references/trip.txt)",
    ])
      expect(workItem(command(actions, 0, words), true)?.reads, words).toEqual([whole]);
    // Those letters in another word, or in a file's name, change no folder.
    for (const words of ["cat references/trip.txt cd.txt", "abcd references/trip.txt"])
      expect(workItem(command(actions, 0, words), true)?.reads, words).toHaveLength(2);
  });

  it("#3867: keep a path's way up as it is, for the engine to refuse", () => {
    expect(workItem(command([read("../otto/references/trip.txt")]), true)?.reads).toEqual([
      "/work/otto/../otto/references/trip.txt",
    ]);
  });

  it("#5463: a command that ended well says it only read when Codex calls all it did a read, a listing or a search", () => {
    const looks: CommandAction[] = [
      read("references/trip.txt"),
      { type: "search", command: "rg platform", query: "platform", path: null },
      { type: "listFiles", command: "ls references", path: "references" },
    ];
    for (const actions of [looks, ...looks.map((each) => [each])])
      expect(workItem(command(actions), true)).toMatchObject({ onlyReads: true });
    for (const given of [
      command([]),
      command([...looks, { type: "unknown", command: "make" }]),
      command(looks, 1),
    ])
      expect(workItem(given, true)).not.toHaveProperty("onlyReads");
    expect(workItem(command(looks, null), false)).not.toHaveProperty("onlyReads");
  });
});
