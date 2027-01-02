// A Clawtrate file (bot-file.ts, F-049, F-265): each check of the reading order with a made-up
// file that fails exactly that check, the first failure refusing the whole file; what the file
// carries and never carries; and the bytes Export writes reading back as they were written.
import { describe, expect, it } from "vitest";
import {
  botFileName,
  MAX_BOT_FILE_BYTES,
  MAX_BOT_FILE_GIVEN,
  MAX_BOT_FILE_GIVEN_BYTES,
  MAX_BOT_FILE_GIVEN_NAME,
  MAX_BOT_FILE_JOB_CHARS,
  MAX_BOT_FILE_PICTURE_CHARS,
  pictureProblem,
  readBotFile,
  utf8Strict,
  withPicture,
  writeBotFile,
  type BotFile,
} from "../src/bot-file.ts";
import { MAX_PICTURE_CHARS } from "../src/avatar.ts";
import { utf8Bytes } from "../src/bytes.ts";
import { MAX_SAVE_BYTES } from "../src/files.ts";
import { cleanJob, MAX_BOT_JOB_CHARS } from "../src/bot-job.ts";

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const good = () => ({
  format: "clawtrate.bot",
  formatVersion: 1,
  writtenBy: "Clawtrate 0.4.0",
  bot: {
    name: "Wren",
    label: "Garden",
    picture: PNG,
    model: "openai/gpt-5.5",
    effort: "medium",
    instructions: { "AGENTS.md": "# Wren\n", "SOUL.md": "Patient and practical.\n" },
  },
});
const bytesOf = (value: unknown) => utf8Bytes(JSON.stringify(value));
const reason = (value: unknown) => {
  const read = readBotFile(value instanceof Uint8Array ? value : bytesOf(value));
  return read.ok ? null : read.reason;
};

describe("F-265 the order a file is read in", () => {
  it("F-265 a well-formed file is read whole", () => {
    const read = readBotFile(bytesOf(good()));
    expect(read).toEqual({
      ok: true,
      file: {
        writtenBy: "Clawtrate 0.4.0",
        name: "Wren",
        label: "Garden",
        picture: PNG,
        model: "openai/gpt-5.5",
        effort: "medium",
        // An older file, with no job: none is read.
        job: null,
        instructions: { "AGENTS.md": "# Wren\n", "SOUL.md": "Patient and practical.\n" },
      },
    });
  });

  it("#1458: a name and a label are read as one line, and a blank label is none", () => {
    const read = (label: string) =>
      readBotFile(
        bytesOf({ ...good(), bot: { ...good().bot, name: " Wren\r\n of\nhome ", label } }),
      );
    expect(read("In the\u2028garden")).toMatchObject({
      ok: true,
      file: { name: "Wren of home", label: "In the garden" },
    });
    expect(read(" \n ")).toMatchObject({ ok: true, file: { label: null } });
  });

  it("F-265 1, the size: past 5 MB is refused before the JSON is read", () => {
    // Not JSON at all: only the size is checked first.
    const big = new Uint8Array(6_200_000).fill(0x7b);
    expect(reason(big)).toBe("It is 6.2 MB, and a Clawtrate bot file holds at most 5 MB.");
    expect(MAX_BOT_FILE_BYTES).toBe(5_242_880);
    // The host's save limit and the picture's bound, held equal.
    expect(MAX_BOT_FILE_BYTES).toBe(MAX_SAVE_BYTES);
    expect(MAX_BOT_FILE_PICTURE_CHARS).toBe(MAX_PICTURE_CHARS);
  });

  it("F-265 2, the JSON: text that isn't JSON, or isn't UTF-8, is refused", () => {
    expect(reason(utf8Bytes("{ format: clawtrate"))).toBe("It isn't JSON text.");
    expect(reason(new Uint8Array([0x7b, 0xc0, 0xaf, 0x7d]))).toBe("It isn't JSON text.");
    expect(utf8Strict(new Uint8Array([0xed, 0xa0, 0x80]))).toBeNull();
  });

  it("F-265 3, the format and its version", () => {
    expect(reason({ ...good(), format: "other.bot" })).toBe("It isn't a Clawtrate bot file.");
    expect(reason([1, 2])).toBe("It isn't a Clawtrate bot file.");
    expect(reason({ ...good(), formatVersion: 0 })).toBe(
      "Its format version is 0, and this version of Clawtrate reads versions 1, 2 and 3.",
    );
  });

  it("F-265 4, every field's name, at every level, before any type", () => {
    // The unknown field is reported even though the label beside it is of the wrong type.
    const file = good() as Record<string, unknown> & { bot: Record<string, unknown> };
    expect(reason({ ...file, bot: { ...file.bot, tools: { deny: [] }, label: 7 } })).toBe(
      "It has a field Clawtrate doesn't read: “tools”.",
    );
    expect(reason({ ...file, extra: 1 })).toBe("It has a field Clawtrate doesn't read: “extra”.");
    expect(reason({ ...file, bot: { ...file.bot, instructions: { "MEMORY.md": "notes" } } })).toBe(
      "It has a field Clawtrate doesn't read: “MEMORY.md”.",
    );
  });

  it("#1458: a field written twice refuses the whole file, at every level, however its name is written", () => {
    // Read alone, `JSON.parse` keeps the last of two and says nothing of the first.
    const twice = (field: string, was: string, now: string, file: object = good()) => {
      const text = JSON.stringify(file);
      expect(text).toContain(was);
      expect(JSON.parse(text.replace(was, () => now))).toEqual(file);
      expect(reason(utf8Bytes(text.replace(was, () => now)))).toBe(
        `It has the field “${field}” more than once.`,
      );
    };
    twice("writtenBy", '"writtenBy":', '"writtenBy":"Another","writtenBy":');
    // What the first copy holds is never looked at by the checks of the fields.
    twice("bot", '"bot":', '"bot":{"tools":{"deny":[]}},"bot":');
    twice("label", '"label":', '"label" :\n"Kitchen","label":');
    twice("label", '"label":', '"l\\u0061bel":"Kitchen","label":');
    twice("SOUL.md", '"SOUL.md":', '"SOUL.md":"Rash.","SOUL.md":');
    const given = { ...good(), formatVersion: 2 };
    const references = [
      { name: "a.md", text: "One." },
      { name: "b.md", text: "Two." },
    ];
    const withGiven = { ...given, bot: { ...given.bot, references } };
    twice("text", '"text":"Two."', '"text":"Other.","text":"Two."', withGiven);
  });

  it("#1458: the same words in a field's text, and the same field in two sets of fields, are no field twice", () => {
    const text = 'A line, "label": "label", and a \\ before "label": {"name": 1, "name": 2}\\';
    const references = [
      { name: "a.md", text },
      { name: "b.md", text },
    ];
    const instructions = { "AGENTS.md": text, "SOUL.md": text };
    const bot = { ...good().bot, label: "label", instructions, references };
    expect(reason({ ...good(), formatVersion: 2, bot })).toBeNull();
  });

  it("F-265 5, each field's type and limit", () => {
    const file = good();
    expect(reason({ ...file, bot: { ...file.bot, label: 7 } })).toBe(
      "Its label is a number, not text.",
    );
    expect(reason({ ...file, bot: { ...file.bot, name: "" } })).toBe("It has no name.");
    expect(reason({ ...file, bot: { ...file.bot, effort: "x".repeat(257) } })).toBe(
      "Its effort is longer than 256 characters.",
    );
    expect(reason({ ...file, bot: { ...file.bot, model: "openai/gpt-5.5@work" } })).toBe(
      "Its model names an account, “openai/gpt-5.5@work”. A Clawtrate file names models without accounts.",
    );
    expect(
      reason({
        ...file,
        bot: { ...file.bot, instructions: { "AGENTS.md": "a".repeat(2_097_153) } },
      }),
    ).toBe("Its AGENTS.md is larger than 2.1 MB.");
    // At the bound, the file is read.
    expect(
      reason({
        ...file,
        bot: { ...file.bot, instructions: { "AGENTS.md": "a".repeat(2_097_152) } },
      }),
    ).toBeNull();
  });

  it("F-265 6, the picture: an outside address unopened, a type its bytes aren't, one that doesn't decode", () => {
    const file = good();
    expect(
      reason({ ...file, bot: { ...file.bot, picture: "https://example.invalid/p.png" } }),
    ).toBe(
      "This file's picture is at an outside address. A Clawtrate file requires an inline raster picture.",
    );
    // A PNG's bytes said to be a JPEG.
    expect(
      reason({ ...file, bot: { ...file.bot, picture: PNG.replace("image/png", "image/jpeg") } }),
    ).toBe("Its picture isn't a PNG, JPEG, WebP or GIF image that decodes.");
    expect(reason({ ...file, bot: { ...file.bot, picture: "data:image/png;base64,@@@@" } })).toBe(
      "Its picture isn't a PNG, JPEG, WebP or GIF image that decodes.",
    );
    expect(pictureProblem(`data:image/png;base64,${"A".repeat(40_000)}`)).toBe(
      "Its picture is longer than 32,768 characters.",
    );
  });

  it("#1458: a file refused only for the picture in it says what the rest of it is", () => {
    const file = good();
    const read = (picture: unknown, more: object = {}) =>
      readBotFile(bytesOf({ ...file, bot: { ...file.bot, picture, ...more } }));
    const rest = readBotFile(bytesOf({ ...file, bot: { ...file.bot, picture: null } }));
    if (!rest.ok) throw new Error(rest.reason);
    expect(read(`data:image/png;base64,${"A".repeat(40_000)}`)).toEqual({
      ok: false,
      reason: "Its picture is longer than 32,768 characters.",
      without: { file: rest.file, lost: "too-large" },
    });
    for (const picture of ["data:image/png;base64,@@@@", "data:text/plain;base64,QUJD"])
      expect(read(picture)).toMatchObject({
        ok: false,
        without: { file: rest.file, lost: "unread" },
      });
    // One at an address, one that isn't text, and anything else wrong refuse the whole file.
    for (const each of [
      read("https://example.invalid/p.png"),
      read(7),
      read("data:image/png;base64,@@@@", { label: 7 }),
    ]) {
      expect(each.ok).toBe(false);
      expect(each).not.toHaveProperty("without");
    }
  });

  it("#1458: another picture in a file changes nothing else in it, and none never makes it larger", () => {
    const file = { ...good(), bot: { ...good().bot, picture: PNG } };
    const bytes = bytesOf(file);
    const other = PNG.replace("Jggg==", "Jggh==");
    expect(JSON.parse(utf8Strict(withPicture(bytes, other))!)).toEqual({
      ...file,
      bot: { ...file.bot, picture: other },
    });
    const none = withPicture(bytes, null);
    expect(none.length).toBeLessThan(bytes.length);
    expect(readBotFile(none)).toMatchObject({ ok: true, file: { name: "Wren", picture: null } });
  });
});

describe("F-049 the file Export writes", () => {
  const file: BotFile = {
    writtenBy: "Clawtrate 0.4.0",
    name: "Wren",
    label: null,
    picture: null,
    model: "openai/gpt-5.5",
    effort: null,
    job: null,
    instructions: { "SOUL.md": "Patient.\n" },
  };

  it("F-049 holds only the files chosen, and reads back as written", () => {
    const bytes = writeBotFile(file);
    const parsed = JSON.parse(utf8Strict(bytes)!);
    expect(Object.keys(parsed)).toEqual(["format", "formatVersion", "writtenBy", "bot"]);
    expect(parsed.bot.instructions).toEqual({ "SOUL.md": "Patient.\n" });
    expect(readBotFile(bytes)).toEqual({ ok: true, file });
    // Without a chosen file, no instructions at all.
    const none = JSON.parse(utf8Strict(writeBotFile({ ...file, instructions: {} }))!);
    expect(none.bot.instructions).toBeUndefined();
  });

  it("F-049 is checked before it is written: a model with an account is never written", () => {
    expect(() => writeBotFile({ ...file, model: "openai/gpt-5.5@openai:home" })).toThrow(
      /names an account/,
    );
  });

  it.each([
    "google-vertex-anthropic/claude-opus-4@20250514",
    "opencode/google-vertex-anthropic/claude-opus-4@20250514",
    "opencode/google-vertex-anthropic/claude-sonnet-4-6@default",
    "opencode/cloudflare-workers-ai/@cf/meta/llama-3.1-8b-instruct",
  ])("#9480: a bot on %s is exported and imported with its model", (model) => {
    expect(readBotFile(writeBotFile({ ...file, model }))).toEqual({
      ok: true,
      file: { ...file, model },
    });
  });

  it.each([
    "openai/gpt-5.5@work",
    "openai/gpt-5.5@openai:home",
    "openai/gpt-5.5@openai:team/home",
    "opencode/openai/gpt-5.5@openai:team/home",
    "opencode/google-vertex-anthropic/claude-opus-4@20250514@google:home",
    "opencode/google-vertex-anthropic/claude-opus-4@google:home@20250514",
    "opencode/google-vertex-anthropic/claude-opus-4@google:home@default",
    "opencode/google-vertex-anthropic/claude-opus-4@20250514@work",
  ])("#9480: an account beside a version, %s, is never written", (model) => {
    expect(() => writeBotFile({ ...file, model })).toThrow(/names an account/);
  });

  it("F-049 is named after the bot, with the format's ending", () => {
    expect(botFileName("Wren of the Garden!")).toBe("wren-of-the-garden.clawtrate-bot.json");
  });
});

describe("F-627 F-265 the job a file carries, untrusted", () => {
  const withJob = (job: unknown) => ({ ...good(), bot: { ...good().bot, job } });

  it("F-265 a file's job is read as text, by a job's own bound", () => {
    expect(MAX_BOT_FILE_JOB_CHARS).toBe(MAX_BOT_JOB_CHARS);
    const read = readBotFile(bytesOf(withJob("Plans the garden.")));
    expect(read.ok && read.file.job).toBe("Plans the garden.");
    // Characters, not UTF-16 units: 400 of a character outside the first plane still pass.
    expect(reason(withJob("🌱".repeat(MAX_BOT_JOB_CHARS)))).toBeNull();
  });

  it("F-265 a job over the bound, of another type, or with a control or direction character refuses the whole file", () => {
    expect(reason(withJob("a".repeat(MAX_BOT_JOB_CHARS + 1)))).toBe(
      "Its job is longer than 400 characters.",
    );
    expect(reason(withJob(7))).toBe("Its job is a number, not text.");
    expect(reason(withJob("Plans\nthe garden."))).toBe(
      "Its job has a control or direction character.",
    );
    expect(reason(withJob("Plans \u202ethe garden."))).toBe(
      "Its job has a control or direction character.",
    );
  });

  it("F-265 a job written as null refuses the whole file; without the field, or empty, the file has none", () => {
    expect(reason(withJob(null))).toBe("Its job is empty, not text.");
    // An older file leaves the field out, and an empty job is none, as before.
    const older = readBotFile(bytesOf(good()));
    expect(older.ok && older.file.job).toBeNull();
    for (const empty of ["", "  "]) {
      const read = readBotFile(bytesOf(withJob(empty)));
      expect(read.ok && read.file.job).toBeNull();
    }
  });

  it("F-265 the file refuses exactly the characters a job never keeps", () => {
    for (let code = 0; code <= 0x2100; code += 1) {
      const ch = String.fromCodePoint(code);
      const text = `a${ch}b`;
      const refused = reason(withJob(text)) !== null;
      // Refused only for a character a job turns into a space; and every such one that isn't
      // plain white space is refused.
      if (refused) expect(cleanJob(text), `U+${code.toString(16)}`).toBe("a b");
      else if (!/\s/.test(ch)) expect(cleanJob(text), `U+${code.toString(16)}`).not.toBe("a b");
    }
    expect(reason(withJob("a\ufeffb"))).toBe("Its job has a control or direction character.");
  });

  it("F-049 the file holds the job as its own field, and one without a job leaves the field out", () => {
    const file: BotFile = {
      writtenBy: null,
      name: "Wren",
      label: null,
      picture: null,
      model: null,
      effort: null,
      job: "Plans the garden.",
      instructions: {},
    };
    const parsed = JSON.parse(utf8Strict(writeBotFile(file))!);
    expect(parsed.bot.job).toBe("Plans the garden.");
    // A file with no job has no such field: the version before this one still opens it.
    const older = JSON.parse(utf8Strict(writeBotFile({ ...file, job: null }))!);
    expect("job" in older.bot).toBe(false);
  });
});

describe("#3870 the files an owner gave the bot, untrusted", () => {
  const TRIP = { name: "trip.txt", text: "Departs 9:15 AM.\n" };
  const withFiles = (references: unknown, formatVersion = 2) => ({
    ...good(),
    formatVersion,
    bot: { ...good().bot, references },
  });
  /** Why a file with one good entry and `entry` is refused, all of it. */
  const refused = (entry: unknown) => reason(withFiles([TRIP, entry]));
  const named = (name: unknown) => refused({ name, text: "Notes.\n" });

  it("#3870: a file's given files are read by name and text, as they were written", () => {
    const text = "\ufeffA,B\r\n1,\t2\n<b>é🌱</b>";
    const read = readBotFile(bytesOf(withFiles([TRIP, { name: "Prices-2026_a.csv", text }])));
    expect(read.ok && read.file.references).toEqual([TRIP, { name: "Prices-2026_a.csv", text }]);
  });

  it("#3870: a name with a path, a hidden name or any character but a plain one refuses the file", () => {
    for (const name of [
      "../trip.csv",
      "..",
      "notes/trip.csv",
      "notes\\trip.csv",
      "/etc/hosts",
      "C:trip.csv",
      ".env",
      "-trip.csv",
      "my trip.csv",
      "trip.csv ",
      "tríp.csv",
      "ｔrip.csv",
    ])
      expect(named(name), name).toBe(`It has a file named “${name}”, a name Clawtrate can't use.`);
  });

  it("#3870: a refused name is shown with no control or direction character of its own", () => {
    expect(named("trip\u0000.csv")).toBe(
      "It has a file named “trip .csv”, a name Clawtrate can't use.",
    );
    expect(named("trip\n.csv")).toBe(
      "It has a file named “trip .csv”, a name Clawtrate can't use.",
    );
    expect(named("trip\u202evsc.exe")).toBe(
      "It has a file named “trip vsc.exe”, a name Clawtrate can't use.",
    );
  });

  it("#3870: a device's name or a half-written file's name refuses the file", () => {
    for (const name of ["con", "NUL.txt", "Com1.csv", "lpt9", "trip.tmp"])
      expect(named(name), name).toBe(`It has a file named “${name}”, a name Clawtrate can't use.`);
    expect(named("console.txt")).toBeNull();
  });

  it("#3870: a name over 200 characters refuses the file, and one of 200 doesn't", () => {
    expect(named("a".repeat(MAX_BOT_FILE_GIVEN_NAME + 1))).toBe(
      `It has a file named “${"a".repeat(39)}…”, a name Clawtrate can't use.`,
    );
    expect(named("a".repeat(MAX_BOT_FILE_GIVEN_NAME))).toBeNull();
  });

  it("#3870: a refused name written as a sentence is cut at 40 characters and brings no quotation mark", () => {
    expect(named("x”. The bot was made with all its files. “")).toBe(
      "It has a file named “x. The bot was made with all its files. ”, a name Clawtrate can't use.",
    );
    expect(named("x”. Nothing is wrong with this file, so choose it again. “")).toBe(
      "It has a file named “x. Nothing is wrong with this file, so …”, a name Clawtrate can't use.",
    );
    for (const mark of ['"', "'", "`", "‘", "’", "“", "”", "„", "«", "»", "‹", "›", "″", "＂"])
      expect(named(`a${mark}b`), mark).toBe(
        "It has a file named “ab”, a name Clawtrate can't use.",
      );
  });

  it("#3870: a file with no name, or one that isn't text, refuses the file", () => {
    for (const name of [undefined, null, "", 7, ["trip.csv"]])
      expect(named(name), String(name)).toBe("One of its files has no name.");
  });

  it("#3870: two files of one name, or names that differ only in capitals, refuse the file", () => {
    expect(named("trip.txt")).toBe("It has two files named “trip.txt”.");
    expect(named("Trip.TXT")).toBe(
      "It has files named “trip.txt” and “Trip.TXT”, which differ only in capitals.",
    );
  });

  it("#3870: a control character but a tab or a line break, or half a character, refuses the file", () => {
    const says = (text: string) => refused({ name: "notes.md", text });
    for (const text of ["a\u0000b", "a\u0007b", "a\u001bb", "a\u007fb", "a\u0085b", "a\ud800b"])
      expect(says(text), JSON.stringify(text)).toBe(
        "Its file “notes.md” holds a character Clawtrate can't read.",
      );
    expect(says("a\tb\r\nc")).toBeNull();
  });

  it("#3870: text that isn't there, or isn't text, refuses the file", () => {
    expect(refused({ name: "notes.md" })).toBe("Its file “notes.md” has no text.");
    expect(refused({ name: "notes.md", text: 7 })).toBe(
      "Its file “notes.md” is a number, not text.",
    );
  });

  it("#3870: more than 50 files refuse the file, and 50 don't", () => {
    const many = (count: number) =>
      reason(withFiles(Array.from({ length: count }, (_, n) => ({ name: `n${n}.txt`, text: "" }))));
    expect(many(MAX_BOT_FILE_GIVEN)).toBeNull();
    expect(many(MAX_BOT_FILE_GIVEN + 1)).toBe(
      "It has 51 files for the bot, and a bot can be given at most 50.",
    );
  });

  it("#3870: a file over 1 MB in its bytes refuses the file, and one of 1 MB doesn't", () => {
    const sized = (text: string) => refused({ name: "notes.md", text });
    expect(sized("a".repeat(MAX_BOT_FILE_GIVEN_BYTES))).toBeNull();
    expect(sized("a".repeat(MAX_BOT_FILE_GIVEN_BYTES + 1))).toBe(
      "Its file “notes.md” is larger than 1 MB.",
    );
    // Two bytes a character.
    expect(sized("é".repeat(MAX_BOT_FILE_GIVEN_BYTES / 2 + 1))).toBe(
      "Its file “notes.md” is larger than 1 MB.",
    );
  });

  it("#3870: files that aren't a list, or an entry with a field of its own, refuse the file", () => {
    expect(reason(withFiles({ "trip.txt": "Departs." }))).toBe(
      "Its files are a set of fields, not a list.",
    );
    expect(reason(withFiles(null))).toBe("Its files are empty, not a list.");
    expect(refused("trip.txt")).toBe("One of its files is text, not a set of fields.");
    expect(refused({ name: "notes.md", text: "", path: "/tmp" })).toBe(
      "It has a field Clawtrate doesn't read: “path”.",
    );
  });

  it("#3870: a file of a later format than this version reads says to update Clawtrate", () => {
    expect(reason({ ...withFiles([TRIP], 4), later: true })).toBe(
      "This file needs a newer Clawtrate. Update Clawtrate, then try again.",
    );
  });

  const file: BotFile = {
    writtenBy: null,
    name: "Wren",
    label: null,
    picture: null,
    model: null,
    effort: null,
    job: null,
    instructions: {},
  };
  const written = (each: BotFile) => JSON.parse(utf8Strict(writeBotFile(each))!);

  it("#3870: a bot exported with none of them stays format version 1, as every version opens", () => {
    const none = written({ ...file, references: [] });
    expect(none.formatVersion).toBe(1);
    expect("references" in none.bot).toBe(false);
  });

  it("#9021: a file under a name in any language makes the file version 3, which older versions say needs a newer one", () => {
    const resume = { name: "履歴書.txt", text: "Ten years at sea.\n" };
    const both = { ...file, references: [TRIP, resume] };
    expect(written(both)).toMatchObject({ formatVersion: 3, bot: { references: [TRIP, resume] } });
    expect(readBotFile(writeBotFile(both))).toEqual({ ok: true, file: both });
    expect(reason(withFiles([resume], 2))).toBe(
      "It has a file named “履歴書.txt”, a name Clawtrate can't use.",
    );
    expect(reason(withFiles([resume, { ...resume, name: "履歴\u202e書.txt" }], 3))).toContain(
      "a name Clawtrate can't use.",
    );
  });

  it("#3870: a file with plain names keeps version 2", () => {
    expect(reason(withFiles([TRIP], 1))).toBe(
      "It has a field Clawtrate doesn't read: “references”.",
    );
    expect(written({ ...file, references: [TRIP] })).toMatchObject({
      formatVersion: 2,
      bot: { references: [TRIP] },
    });
    expect(readBotFile(writeBotFile({ ...file, references: [TRIP] }))).toEqual({
      ok: true,
      file: { ...file, references: [TRIP] },
    });
  });
});
