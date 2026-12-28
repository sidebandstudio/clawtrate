// Files of one name in the message box: what each chip says so that the right one is taken off.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachedSize, refusalFor, size } from "../src/file-limits.ts";
import { toldApartFiles } from "../src/same-name-files.ts";

const day = (hour: number, minute = 0, second = 0) =>
  new Date(2026, 11, 20, hour, minute, second).getTime();
const map = (changed?: number) => ({ name: "map.txt", changed });

describe("a file's size in the message box", () => {
  it("#6484: an empty file is 0 B, and one under 1 KB is its exact bytes", () => {
    expect([0, 1, 15, 512, 1023].map(attachedSize)).toEqual([
      "0 B",
      "1 B",
      "15 B",
      "512 B",
      "1023 B",
    ]);
  });

  it("#6484: from 1 KB up a size reads as it did, and so does a limit", () => {
    const sizes = [1024, 1535, 1536, 640 * 1024, 1024 * 1024 - 1, 1024 * 1024, 8.2 * 1024 * 1024];
    expect(sizes.map(attachedSize)).toEqual([
      "1 KB",
      "1 KB",
      "2 KB",
      "640 KB",
      "1024 KB",
      "1.0 MB",
      "8.2 MB",
    ]);
    expect(sizes.map(attachedSize)).toEqual(sizes.map(size));
    expect(size(0)).toBe("1 KB");
    expect(refusalFor({ size: 6 * 1024 * 1024 + 1, type: "image/png" })).toBe(
      "6,291,457 bytes. Images can be up to 6,291,456 bytes.",
    );
  });
});

describe("files of one name", () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 11, 27, 12), toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("#6484: a file whose name no other has says nothing more", () => {
    expect(toldApartFiles([map(day(9)), { name: "Map.txt" }, { name: "seeds.txt" }])).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("#6484: each says its place among them and when it was changed", () => {
    expect(toldApartFiles([map(day(9, 14)), { name: "seeds.txt" }, map(day(16, 2))])).toEqual([
      { place: "1 of 2", changed: "Changed Dec 20, 9:14 AM" },
      null,
      { place: "2 of 2", changed: "Changed Dec 20, 4:02 PM" },
    ]);
    const today = new Date(2026, 11, 27, 8, 5).getTime();
    expect(toldApartFiles([map(today), map(day(9))])[0]!.changed).toBe("Changed 8:05 AM");
  });

  it("#6484: changed in the same minute, they say the second, and the same second or no time at all leaves their place", () => {
    expect(
      toldApartFiles([map(day(9, 14, 5)), map(day(9, 14, 40))]).map((each) => each!.changed),
    ).toEqual(["Changed Dec 20, 9:14:05 AM", "Changed Dec 20, 9:14:40 AM"]);
    for (const at of [day(9), undefined])
      expect(toldApartFiles([map(at), map(at)])).toEqual([
        { place: "1 of 2", changed: null },
        { place: "2 of 2", changed: null },
      ]);
    expect(toldApartFiles([map(), map(day(9))]).map((each) => each!.changed)).toEqual([
      null,
      "Changed Dec 20, 9:00 AM",
    ]);
  });

  it("#6484: a name written with a joined or a separate accent is one name", () => {
    const names = [{ name: "caf\u00e9.txt" }, { name: "cafe\u0301.txt" }];
    expect(toldApartFiles(names).map((each) => each?.place)).toEqual(["1 of 2", "2 of 2"]);
  });
});
