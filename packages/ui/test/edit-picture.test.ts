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

  it("finds the host's refusal after Electron's own words, as the desktop app's renderer gets it", () => {
    const acrossIpc = (said: string) =>
      new Error(`Error invoking remote method 'clawtrate:command': PictureSaveRefused: ${said}`);
    // A gateway without the bots plugin, answered "unknown method", is said as such.
    expect(pictureProblem(acrossIpc(PICTURE_REFUSED.missing))).toBe(PICTURE_REFUSED.missing);
    for (const said of Object.values(PICTURE_REFUSED))
      expect(pictureProblem(acrossIpc(said))).toBe(said);
    // Without admin: the connection's words for it.
    expect(
      pictureProblem(
        new Error(
          "Error invoking remote method 'clawtrate:command': AdminNeededError: Changing a bot's picture needs admin access.",
        ),
      ),
    ).toBe(PICTURE_REFUSED.authority);
    // Words of the gateway's own that only end like a refusal are not one.
    expect(pictureProblem(new Error(`${PICTURE_REFUSED.bot} (and more)`))).toBe(PICTURE_NOT_SAVED);
    expect(
      pictureProblem(new Error(`Error invoking remote method 'x': Error: ${PICTURE_REFUSED.bot}`)),
    ).toBe(PICTURE_NOT_SAVED);
  });
});
