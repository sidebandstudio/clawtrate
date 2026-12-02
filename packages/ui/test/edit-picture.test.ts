// Edit picture's foot (bots.md section 8): a refusal the host names in the person's words
// (`PICTURE_REFUSED`) is said as it is; anything else, the gateway's own words included, gets
// fixed words.
import { PICTURE_REFUSED } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { PICTURE_NOT_SAVED, pictureProblem } from "../src/bots/EditPicture.tsx";

describe("Edit picture's words for a save that didn't land", () => {
  it("says the host's refusal as it is, and fixed words for anything else", () => {
    for (const said of Object.values(PICTURE_REFUSED))
      expect(pictureProblem(new Error(said))).toBe(said);
    expect(pictureProblem(new Error("refused: picture-changed"))).toBe(PICTURE_NOT_SAVED);
    expect(pictureProblem(new Error("agents.update: INVALID_REQUEST"))).toBe(PICTURE_NOT_SAVED);
    expect(pictureProblem("not an error")).toBe(PICTURE_NOT_SAVED);
  });
});
