import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import * as wire from "@clawtrate/engine/wire";
import * as text from "@clawtrate/agents/text";
import * as engine from "../src/index.ts";
import { sendFile } from "../src/tools/send-file.ts";

const LIMITS = [
  "MAX_SENT_FILE_BYTES",
  "MAX_TASK_FILE_BYTES",
  "MAX_PUT_PIECE_BYTES",
  "MAX_MESSAGE_FILES",
  "MAX_FILE_NAME_BYTES",
  "TOO_MUCH_WAITING",
] as const;

const SOURCE = fileURLToPath(new URL("../src/", import.meta.url));
const sources = (folder: string): string[] =>
  readdirSync(folder).flatMap((entry) => {
    const path = join(folder, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith(".ts") ? [path] : [];
  });

describe("the limits a client must know", () => {
  it("come from the wire entry, and the engine's own modules define none of them again", () => {
    for (const name of LIMITS) {
      expect(wire[name], name).toBeDefined();
      expect(engine[name], name).toBe(wire[name]);
    }
    const defined = sources(SOURCE)
      .filter((path) => !path.endsWith(join("wire", "frames.ts")))
      .flatMap((path) => {
        const text = readFileSync(path, "utf8");
        return LIMITS.filter((name) => new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`).test(text));
      });
    expect(defined).toEqual([]);
  });

  it("#7025: a chat holds 1 GB of files, one message of a bot 256 MB, and send_file says so", () => {
    expect(wire.MAX_TASK_FILE_BYTES).toBe(1024 ** 3);
    expect(wire.MAX_MESSAGE_FILE_BYTES).toBe(256 * 1024 ** 2);
    expect(sendFile.description).toContain("At most 32 MB a file and 1 GB in one task.");
  });
});

describe("what is not one line", () => {
  it("is one pattern, the agents' own, that the wire takes", () => {
    expect(wire.NOT_ONE_LINE).toBe(text.NOT_ONE_LINE);
    const agents = join(SOURCE, "..", "..", "agents", "src");
    const written = [...sources(SOURCE), ...sources(agents)].filter((path) =>
      readFileSync(path, "utf8").includes(String.raw`[\p{Cc}\p{Zl}\p{Zp}]`),
    );
    expect(written).toEqual([join(agents, "text.ts")]);
  });
});

const LINK_REFUSALS = [
  "LINK_NOT_A_LIST",
  "LINK_TOO_MANY",
  "LINK_TWICE",
  "LINK_OWN_TASK",
  "LINK_ARCHIVED",
  "LINK_GONE",
  "LINK_NOT_YOURS",
  "LINK_UNLINKED",
] as const;

describe("why a message's links are refused", () => {
  it("is said by the wire entry alone: no other module defines or writes a sentence again", () => {
    expect(wire.LINK_TOO_MANY).toBe(`A message links at most ${wire.MAX_MESSAGE_LINKS} threads.`);
    const sentences = LINK_REFUSALS.map((name) => {
      expect(typeof wire[name], name).toBe("string");
      return wire[name];
    });
    expect(new Set(sentences).size).toBe(sentences.length);
    const written = sources(SOURCE)
      .filter((path) => !path.endsWith(join("wire", "frames.ts")))
      .flatMap((path) => {
        const text = readFileSync(path, "utf8");
        return [
          ...LINK_REFUSALS.filter((name) =>
            new RegExp(`\\b(?:const|let|var)\\s+${name}\\b`).test(text),
          ),
          ...sentences.filter((sentence) => text.includes(sentence.slice(0, 24))),
        ].map((found) => `${path}: ${found}`);
      });
    expect(written).toEqual([]);
  });
});

const BOT_CONTENT = [
  "INSTRUCTIONS_MAX_BYTES",
  "SOUL_MAX_BYTES",
  "BOT_CREATE_CONTENT_MAX_BYTES",
  "BOT_LABEL_MAX_CHARS",
  "PICTURE_FILES",
  "hasForbiddenControlCharacter",
  "INSTRUCTIONS_CONTROL_REFUSED",
  "SOUL_CONTROL_REFUSED",
  "BOT_CONTENT_TOO_LARGE",
] as const;

describe("what a bot's content may hold", () => {
  it("is the wire entry's: the engine refuses with its sentences and defines none again", () => {
    for (const name of BOT_CONTENT) expect(wire[name], name).toBeDefined();
    expect([wire.INSTRUCTIONS_MAX_BYTES, wire.SOUL_MAX_BYTES]).toEqual([1024 * 1024, 1024 * 1024]);
    expect(wire.BOT_LABEL_MAX_CHARS).toBe(40);
    expect(wire.PICTURE_FILES).toEqual(["picture.png", "picture.jpg", "picture.webp"]);
    expect(["a\tb\r\n", "plain"].map(wire.hasForbiddenControlCharacter)).toEqual([false, false]);
    expect(["\u0000", "\u0007", "\u007f", "\u0085"].map(wire.hasForbiddenControlCharacter)).toEqual(
      [true, true, true, true],
    );

    const record = engine.openRecord(join(tempDir("engine-"), "record.sqlite"));
    onTestFinished(() => record.close());
    let n = 0;
    const refusal = (payload: Record<string, unknown>) =>
      record.commit({ id: `create-${++n}`, kind: "bot.create", payload, at: 1 }).receipt.error;
    const bot = { name: "Notes", agent: "codex" };
    expect(refusal({ ...bot, job: "", instructions: "a\u0085b" })).toBe(
      wire.INSTRUCTIONS_CONTROL_REFUSED,
    );
    expect(refusal({ ...bot, soul: "a\u0007b" })).toBe(wire.SOUL_CONTROL_REFUSED);
    const picture = new Uint8Array(engine.PICTURE_MAX_BYTES);
    picture.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const bytes = Buffer.from(picture).toString("base64");
    const left = wire.BOT_CREATE_CONTENT_MAX_BYTES - bytes.length;
    expect(
      refusal({ ...bot, job: "", picture: { bytes }, instructions: "x".repeat(left + 1) }),
    ).toBe(wire.BOT_CONTENT_TOO_LARGE);

    const defined = sources(SOURCE)
      .filter((path) => !path.endsWith(join("wire", "frames.ts")))
      .flatMap((path) => {
        const text = readFileSync(path, "utf8");
        return [
          ...BOT_CONTENT.filter((name) =>
            new RegExp(`\\b(?:const|let|var|function)\\s+${name}\\b`).test(text),
          ),
          ...[
            wire.INSTRUCTIONS_CONTROL_REFUSED,
            wire.SOUL_CONTROL_REFUSED,
            wire.BOT_CONTENT_TOO_LARGE,
          ].filter((sentence) => text.includes(sentence.slice(1, 30))),
        ].map((found) => `${path}: ${found}`);
      });
    expect(defined).toEqual([]);
  });
});
