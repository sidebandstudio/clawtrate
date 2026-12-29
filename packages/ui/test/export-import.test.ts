// The words of Export <Bot> and Import a bot (file-words.ts, F-049, F-265): what the file will
// hold, as written; each way a save ends as the host reported it; the review's rows, a file left
// out, the model and effort this gateway lists or doesn't; and the refusal wrapper. Made up.
import {
  madeWithout,
  removedDuringImport,
  mayBeWithout,
  type BotExportRead,
  type BotFile,
  type ImportModelCheck,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  exportFacts,
  exportFileLine,
  fileRows,
  engineNoAccountLine,
  NEVER_LINES,
  refusedRest,
  reviewLine,
  reviewTitle,
  saveView,
  settingsRow,
  shownBot,
  shownBytesKey,
  sizeRefusal,
  importUnavailable,
  instructionFileLine,
  jobLeftOut,
} from "../src/bots/file-words.ts";

const read = (over: Partial<BotExportRead> = {}): BotExportRead => ({
  stamp: { gatewayId: "gateway-a", target: 1, connectedAt: 5 },
  botId: "wren",
  name: "Wren",
  label: "Garden",
  picture: { kind: "inline", url: "data:image/png;base64,AAAA" },
  model: "openai/gpt-5.5-mini",
  account: "openai:home",
  effort: "medium",
  files: {
    "AGENTS.md": { state: "present", text: "# Wren\n\nShort.\n", lines: 3 },
    "SOUL.md": { state: "missing" },
  },
  job: "Keeps the garden notes.",
  ...over,
});
const accounts = [
  {
    id: "openai:home",
    provider: "openai",
    label: "Home",
    type: "oauth",
    status: "ok",
    expiresAt: null,
    kind: "subscription" as const,
    made: null,
    keptBy: null,
    logoutSupported: true,
  },
];

describe("F-049 what the file will hold", () => {
  it("F-049 the values as written: the account named and left out, the picture's type and size", () => {
    expect(exportFacts(read(), accounts, { type: "image/png", width: 128, height: 128 })).toEqual([
      ["Name", "Wren"],
      ["Label", "Garden"],
      ["Picture", "PNG, 128 by 128"],
      ["Model", "openai/gpt-5.5-mini · its account, Home, left out"],
      ["How hard it thinks", "medium"],
    ]);
    expect(exportFacts(read({ picture: { kind: "outside" } }), accounts, null)[2]).toEqual([
      "Picture",
      "Left out: it's an outside address",
    ]);
  });

  it("#1458: a picture that can't be read is said to be missing from the file", () => {
    const line = ["Picture", "Its picture can't be read, so it isn't in the file."];
    expect(exportFacts(read({ picture: { kind: "unfit" } }), accounts, null)[2]).toEqual(line);
    expect(
      exportFacts(read({ picture: { kind: "unfit", tooLarge: true } }), accounts, null)[2],
    ).toEqual(["Picture", "Its picture is too large, so it isn't in the file."]);
    expect(exportFacts(read(), accounts, null)[2]).toEqual(line);
  });

  it("F-049 each instruction file says what it is, and only one there can be chosen", () => {
    expect(exportFileLine("AGENTS.md", read().files["AGENTS.md"])).toBe("How it works · 3 lines");
    expect(exportFileLine("SOUL.md", { state: "missing" })).toBe(
      "Personality · not on the gateway",
    );
    expect(exportFileLine("AGENTS.md", { state: "unshown", lines: 9000 })).toBe(
      "How it works · too large to show in this window",
    );
    // The file's name only behind the "i".
    expect(instructionFileLine("AGENTS.md")).toBe("Kept in the bot's workspace as AGENTS.md.");
    expect(instructionFileLine("SOUL.md")).toBe("Kept in the bot's workspace as SOUL.md.");
  });

  it("F-049 never in a file: tools, memory, tasks, routines, approvals, routes, other files", () => {
    expect(NEVER_LINES).toEqual([
      "Tool permissions and skills",
      "Memory, notes and what the bot knows about you",
      "Tasks and their messages",
      "Routines",
      "Approvals and rules",
      "Which messages go to the bot",
      "Other files in the bot's folder",
    ]);
  });

  it("F-049 a reload that changes a chosen file's text, or a value, is told apart from one that doesn't", () => {
    const before = shownBytesKey(read(), ["AGENTS.md"]);
    expect(shownBytesKey(read(), ["AGENTS.md"])).toBe(before);
    expect(
      shownBytesKey(
        read({
          files: { ...read().files, "AGENTS.md": { state: "present", text: "new", lines: 1 } },
        }),
        ["AGENTS.md"],
      ),
    ).not.toBe(before);
    // A file not chosen doesn't count.
    expect(
      shownBytesKey(
        read({
          files: { ...read().files, "AGENTS.md": { state: "present", text: "new", lines: 1 } },
        }),
        [],
      ),
    ).toBe(shownBytesKey(read(), []));
  });
});

describe("F-049 how Export file… ends, as the host reported it", () => {
  it("F-049 only a save names a file; each failure says what the selected file holds", () => {
    expect(saveView({ status: "saved", name: "wren.clawtrate-bot.json" }, 14_200)).toEqual({
      title: "Saved wren.clawtrate-bot.json, 14 KB",
      line: null,
      done: true,
    });
    expect(saveView("download", 900)).toEqual({
      title: "Download requested",
      line: "Your browser decides where the file goes and whether it keeps it.",
      done: true,
    });
    expect(saveView({ status: "cancelled" }, 900)).toEqual({
      title: "Not saved",
      line: "You closed the save dialog. Nothing was written.",
      done: false,
    });
    const failed = (target: "unchanged" | "absent" | "saved-anyway" | "unknown") =>
      saveView({ status: "failed", message: "The disk is full.", target }, 900);
    expect(failed("unchanged").line).toBe(
      "The disk is full. The selected file still contains its previous bytes.",
    );
    expect(failed("absent").line).toBe("The disk is full. The selected file isn't there.");
    expect(failed("saved-anyway")).toEqual({
      title: "Export saved, 900 bytes",
      line: "The save reported an error, but the selected file contains the export.",
      done: true,
    });
    expect(failed("unknown").line).toBe(
      "The disk is full. Clawtrate couldn't tell what the selected file holds now.",
    );
  });
});

const file: BotFile = {
  writtenBy: "Clawtrate 0.4.0",
  name: "Wren",
  label: "Garden",
  picture: null,
  model: "openai/gpt-5.5",
  effort: "medium",
  job: "Keeps the garden notes.",
  instructions: { "AGENTS.md": "# Wren\n\nShort.\n" },
};
const check = (over: Partial<ImportModelCheck> = {}): ImportModelCheck => ({
  model: "listed",
  effort: "offered",
  defaultModel: "scripted/dev-1",
  ...over,
});

describe("F-265 the review of what Add Bot will create", () => {
  it("F-265 the label, the file and who wrote it, as text", () => {
    expect(reviewLine(file, "wren.clawtrate-bot.json")).toBe(
      "Label: Garden · wren.clawtrate-bot.json. The file says it was written by Clawtrate 0.4.0.",
    );
  });

  it("F-265 a file the file has is shown in full; one it lacks is never a write", () => {
    expect(fileRows(file)).toEqual([
      {
        name: "AGENTS.md",
        title: "How it works · 3 lines",
        text: "# Wren\n\nShort.\n",
      },
      {
        name: "SOUL.md",
        title:
          "Personality · Not in the file. Nothing is written; the new bot keeps what it starts with.",
        text: null,
      },
    ]);
  });

  it("F-265 settings: a listed model and its effort will be written", () => {
    expect(settingsRow(file, check())).toEqual({
      title: "Settings · 2 to write",
      lines: [
        { what: "Model: openai/gpt-5.5", word: "Will be written" },
        { what: "How hard it thinks: medium", word: "Will be written" },
      ],
      after: null,
    });
  });

  it("F-265 a model this gateway doesn't list is left out with its effort, and nothing is guessed", () => {
    expect(settingsRow(file, check({ model: "unlisted", effort: "refused" }))).toEqual({
      title: "Settings · 0 to write",
      lines: [
        { what: "Model: openai/gpt-5.5", word: "Not available here, left out" },
        { what: "How hard it thinks: medium", word: "Left out with the model" },
      ],
      after:
        "With its model left out, Wren uses the gateway's default model, scripted/dev-1, until you choose one, and how hard it thinks is left out with it.",
    });
  });

  it("F-265 an effort the model doesn't offer, or can't be checked, is left out", () => {
    expect(settingsRow(file, check({ effort: "refused" })).lines[1]).toEqual({
      what: "How hard it thinks: medium",
      word: "This gateway does not list that level for openai/gpt-5.5. Left out.",
    });
    expect(settingsRow(file, check({ effort: "unknown" })).lines[1]!.word).toBe(
      "Couldn't check this level. Left out.",
    );
  });

  it("#4289: every line of the review with the file's name, model or effort writes a hidden character as its code", () => {
    const hidden = { ...file, name: "Al\u202ece", model: "openai/g\u202ept", effort: "lo\u200bw" };
    expect(reviewTitle(hidden.name)).toBe("Add Al[U+202E]ce?");
    expect(reviewLine({ ...hidden, label: "Gar\u202eden", writtenBy: null }, "a\u200b.json")).toBe(
      "Label: Gar[U+202E]den · a[U+200B].json.",
    );
    expect(engineNoAccountLine(hidden.name)).toBe(
      "Nor any sign-in: Al[U+202E]ce runs on the subscription new bots start on.",
    );
    for (const engine of [true, false]) {
      const unlisted = settingsRow(hidden, check({ model: "unlisted" }), engine);
      expect(unlisted.lines.map((line) => line.what)).toEqual([
        "Model: openai/g[U+202E]pt",
        "How hard it thinks: lo[U+200B]w",
      ]);
      expect(unlisted.after).toContain("Al[U+202E]ce");
      const refused = settingsRow(hidden, check({ effort: "refused" }), engine);
      expect(refused.lines[1]!.word).toContain("openai/g[U+202E]pt");
      expect(JSON.stringify([unlisted, refused])).not.toMatch(/[\u202e\u200b]/);
    }
  });

  it("#4289: a name of only hidden characters shows as its codes, and a long one is cut short, never in a code", () => {
    expect(reviewTitle("\u200b\u200b")).toBe("Add [U+200B][U+200B]?");
    expect(shownBot("\u200b".repeat(256))).toBe("[U+200B][U+200B][U+200B][U+200B]…");
    expect(shownBot("W".repeat(40))).toBe("W".repeat(40));
    expect(shownBot("W".repeat(41))).toBe(`${"W".repeat(39)}…`);
    expect(shownBot(`${"W".repeat(38)}\u{1f426}WW`)).toBe(`${"W".repeat(38)}…`);
  });

  it("F-265 a refused file says its reason and that nothing in it was used", () => {
    expect(refusedRest(sizeRefusal(6_200_000))).toBe(
      "It is 6.2 MB, and a Clawtrate bot file holds at most 5 MB. Nothing in it was used.",
    );
  });
});

describe("F-265 Import a bot… below admin", () => {
  it("F-265 it is shown and not offered, with its reason; offered only with admin", () => {
    expect(importUnavailable("needs-admin")).toBe("Importing a bot needs admin access.");
    expect(importUnavailable("offline")).toBe(
      "Not connected to the gateway. Importing a bot needs the connection.",
    );
    expect(importUnavailable("ready")).toBeNull();
  });
});

describe("F-265 the review's settings while the models are read, and when the read failed", () => {
  const wren: BotFile = {
    writtenBy: null,
    name: "Wren",
    label: null,
    picture: null,
    model: "openai/gpt-5.5",
    effort: "medium",
    job: null,
    instructions: {},
  };
  it("F-265 the Settings row is there from the start, reading", () => {
    expect(settingsRow(wren, null)).toEqual({
      title: "Settings · Reading this gateway's models…",
      lines: [
        { what: "Model: openai/gpt-5.5", word: "Checking…" },
        { what: "How hard it thinks: medium", word: "Checking…" },
      ],
      after: null,
    });
  });
  it("#1458: with no list of models yet, the model can't be checked, never said not to be there", () => {
    const check = { model: "unknown", effort: "unknown", defaultModel: "Codex picks" } as const;
    expect(settingsRow(wren, check, true)).toEqual({
      title: "Settings · 0 to write",
      lines: [
        { what: "Model: openai/gpt-5.5", word: "Can't be checked now, left out" },
        { what: "How hard it thinks: medium", word: "Left out with the model" },
      ],
      after:
        "With its model left out, Codex picks Wren's model until you choose one, and how hard it thinks is left out with it.",
    });
  });
});

describe("F-627 F-049 the job in the file", () => {
  it("F-627 a job changed on the gateway is a change to review before saving", () => {
    expect(shownBytesKey(read(), [])).not.toBe(
      shownBytesKey(read({ job: "Waters the plants." }), []),
    );
  });
});

it("#5908: the Job row says when a longer Personality is left out, and how it comes along", () => {
  const onEngine = (soul: BotExportRead["files"]["SOUL.md"]) => {
    const files = { ...read().files, "SOUL.md": soul };
    return { defaultModel: "Codex picks", files };
  };
  const longer = onEngine({ state: "present", text: "Garden.\n\nQuiet.\n", lines: 3 });
  expect(jobLeftOut(longer, false)).toBe("Not included. Tick Personality to include it.");
  expect(jobLeftOut(longer, true)).toBe("Included with Personality.");
  // One that can't be ticked, and none at all.
  expect(jobLeftOut(onEngine({ state: "too-large" }), false)).toBe("Not included.");
  expect(jobLeftOut(onEngine({ state: "present", text: "\n", lines: 0 }), false)).toBe("None");
  expect(jobLeftOut(onEngine({ state: "missing" }), false)).toBe("None");
  expect(jobLeftOut(read(), false)).toBe("None");
});

describe("#3870 the files an owner gave the bot", () => {
  it("#3870: a reload that changes a chosen file, or the bot no longer has it, is a change to review", () => {
    const before = shownBytesKey(read(), [], [{ name: "trip.txt", text: "9:15" }]);
    expect(shownBytesKey(read(), [], [{ name: "trip.txt", text: "9:15" }])).toBe(before);
    expect(shownBytesKey(read(), [], [{ name: "trip.txt", text: "9:45" }])).not.toBe(before);
    expect(shownBytesKey(read(), [], [])).not.toBe(before);
  });

  it("#7247: a removed bot's missing files come without directions to another bot", () => {
    expect(removedDuringImport("Wren", ["trip.txt", "notes.txt"])).toBe(
      "Wren was removed during import. Clawtrate didn't add trip.txt and notes.txt.",
    );
    expect(removedDuringImport("Wren", ["trip.txt"], true)).toBe(
      "Wren was removed during import. Clawtrate couldn't confirm it added trip.txt.",
    );
  });

  it("#3870: a bot made without some of its files says which, one or several", () => {
    expect(madeWithout("Wren", ["trip.txt"])).toBe(
      "Wren was made without trip.txt. Give it again from its Knowledge page.",
    );
    expect(madeWithout("Wren", ["trip.txt", "notes.txt"])).toBe(
      "Wren was made without trip.txt and notes.txt. Give them again from its Knowledge page.",
    );
    expect(madeWithout("Wren", ["a.txt", "b.txt", "c.txt"])).toBe(
      "Wren was made without a.txt, b.txt and c.txt. Give them again from its Knowledge page.",
    );
  });

  it("#3870: a bot that may have the files after all isn't said to be without them", () => {
    expect(mayBeWithout("Wren", ["trip.txt"])).toBe(
      "Wren was made, but trip.txt may not have been added. Look on its Knowledge page.",
    );
    expect(mayBeWithout("Wren", ["trip.txt", "notes.txt"])).toBe(
      "Wren was made, but trip.txt and notes.txt may not have been added. Look on its Knowledge page.",
    );
  });
});
