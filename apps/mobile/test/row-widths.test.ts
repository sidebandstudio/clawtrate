import { expect, it } from "vitest";
import { rowWidths } from "../src/presentation/row-widths.ts";

it("F-675: shortens the tag, then drops it and the time before the name runs out of room", () => {
  const fit = (width: number) => rowWidths(width, 36, 52, 112, 29, 8);
  expect(fit(216)).toEqual({ time: true, tag: 112 });
  expect(fit(150)).toEqual({ time: true, tag: 46 });
  expect(fit(133)).toEqual({ time: true, tag: 29 });
  expect(fit(132)).toEqual({ time: true, tag: 0 });
  expect(fit(96)).toEqual({ time: true, tag: 0 });
  expect(fit(95)).toEqual({ time: false, tag: 0 });
  expect(fit(36)).toEqual({ time: false, tag: 0 });
  expect(fit(24)).toEqual({ time: false, tag: 0 });
});

it("keeps shortening a tag when the row has no time", () => {
  expect(rowWidths(120, 36, 0, 112, 29, 8)).toEqual({ time: false, tag: 76 });
});

it("F-667: drops the time from a task row when it would cut the name", () => {
  expect(rowWidths(180, 124, 48, 0, 0, 8)).toEqual({ time: true, tag: 0 });
  expect(rowWidths(179, 124, 48, 0, 0, 8)).toEqual({ time: false, tag: 0 });
});
