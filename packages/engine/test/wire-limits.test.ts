import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as wire from "@clawtrate/engine/wire";
import * as text from "@clawtrate/agents/text";
import * as engine from "../src/index.ts";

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
