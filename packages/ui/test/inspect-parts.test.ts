import { expect, it } from "vitest";
import { partColors } from "../src/appearance/inspect/parts.ts";
import { paintToken } from "../src/appearance/paint-tokens.ts";
const accent = paintToken("--accent")!;
const background = paintToken("--bg")!;
it("#3457: a tag shows each swatch once, choosing a part's own fill or the ink over its parent's fill", () => {
  const fill = { kind: "token", token: "--bg", via: [] } as const;
  const ink = { kind: "token", token: "--accent", via: ["--link"] } as const;
  expect(partColors(fill, true, ink)).toEqual({ colors: [background, accent], choice: background });
  expect(partColors(fill, false, ink)).toEqual({ colors: [background, accent], choice: accent });
  expect(partColors(fill, false, fill)).toEqual({ colors: [background], choice: background });
  expect(partColors({ kind: "fixed", value: "#000" }, true, ink)).toEqual({
    colors: [],
    note: "Fixed color",
  });
});
