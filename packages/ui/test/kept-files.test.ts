// A draft's files outlive its composer only on a known engine (#2569): a gateway's draft, one keyed
// by an address alone and one with no scope keep nothing, so their files add nothing to what a
// restart would discard once the composer has left.
import { describe, expect, it } from "vitest";
import { attachedAs, keepFiles, keepsFilesAway, keptFilesOf } from "../src/kept-files.ts";

const TASK = "agent:otto:disk";
const FILE = attachedAs({
  id: "host-1",
  fileName: "photo.png",
  mimeType: "image/png",
  sizeBytes: 1,
});

describe("F-287: which drafts keep their files while the composer is away", () => {
  it("keeps an engine draft's files until they are gone", () => {
    expect(keepsFilesAway("engine:abc")).toBe(true);
    keepFiles("engine:abc", TASK, [FILE]);
    expect(keptFilesOf("engine:abc", TASK)).toEqual([FILE]);
    // Another engine, or another task, has none of them.
    expect(keptFilesOf("engine:other", TASK)).toEqual([]);
    expect(keptFilesOf("engine:abc", "agent:otto:other")).toEqual([]);
    keepFiles("engine:abc", TASK, []);
    expect(keptFilesOf("engine:abc", TASK)).toEqual([]);
  });

  it.each([
    ["a gateway's address", "ws://127.0.0.1:18789"],
    ["an engine's address alone", "ws://127.0.0.1:62055/ws"],
    ["an engine with no id", "engine:"],
    ["an empty scope", ""],
    ["no scope", null],
  ])("keeps nothing for %s, so the composer's leaving counts none", (_, scope) => {
    expect(keepsFilesAway(scope)).toBe(false);
    keepFiles(scope, TASK, [FILE, FILE]);
    // The count the composer holds for a restart once it has left.
    expect(keptFilesOf(scope, TASK)).toHaveLength(0);
  });
});
