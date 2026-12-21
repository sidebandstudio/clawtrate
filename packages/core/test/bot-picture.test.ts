// Changing a bot's picture (bots.md section 8; #864): the bots plugin's `picture.set` with the
// picture and the one Edit picture showed, never `agents.update` (which rewrites IDENTITY.md);
// saved only once the gateway's bot list shows it, and only on admin.

import { describe, expect, it } from "vitest";
import { parseBridgeCommand } from "../src/bridge.ts";
import { pictureWithChoice } from "../src/avatar.ts";
import { pictureDigest } from "../src/bot-picture.ts";

/** A 2×2 PNG, a person's own picture. */
const PLAIN =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP4z8DAAMIM/4EAAB/uBfsL2WiLAAAAAElFTkSuQmCC";
/** The same PNG carrying a creature choice, as New bot and Edit picture send it. */
const PICTURE = pictureWithChoice(PLAIN, { family: "shellfolk", shell: "turret", color: "pink" })!;

describe("F-037: changing a bot's picture", () => {
  it("takes from a viewer only a picture digest it could have read, or null for none", () => {
    const command = (expected: unknown) => ({
      type: "setBotPicture",
      botId: "otto",
      avatar: PICTURE,
      expected,
      stamp: { gatewayId: "gateway-a", target: 1 },
    });
    expect(parseBridgeCommand(command(null))).toMatchObject({ expected: null });
    expect(parseBridgeCommand(command(pictureDigest(PLAIN)))).toMatchObject({
      expected: pictureDigest(PLAIN),
    });
    for (const expected of ["abc", pictureDigest(PLAIN)!.toUpperCase(), 7, undefined])
      expect(() => parseBridgeCommand(command(expected))).toThrow("invalid picture digest");
  });
});
