// What the app's configuration asks iOS for, for files from "+" (F-284; docs/decisions.md, The
// iOS app, "Files a person sends"): the camera alone, in plain words, and the reason the file
// picker reads a file's date. The pickers themselves are checked in attachments.test.ts.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("the app's configuration for files", () => {
  it("F-284: asks only for the camera, in plain words, and gives the reason the file picker reads a file's date", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8")) as {
      expo: {
        plugins: Array<string | [string, Record<string, unknown>]>;
        ios: { infoPlist: Record<string, unknown>; privacyManifests: unknown };
      };
    };
    const picker = app.expo.plugins.find(
      (each): each is [string, Record<string, unknown>] =>
        Array.isArray(each) && each[0] === "expo-image-picker",
    );
    // Listed, so Expo doesn't apply it by itself with its generic words for all three.
    expect(picker?.[1]).toEqual({
      photosPermission: false,
      microphonePermission: false,
      cameraPermission:
        "Clawtrate uses the camera when you choose Camera, to take a photo to send in a task.",
    });
    expect(
      Object.keys(app.expo.ios.infoPlist).filter((key) => key.endsWith("UsageDescription")),
    ).toEqual(["NSLocalNetworkUsageDescription"]);
    expect(app.expo.ios.privacyManifests).toEqual({
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryFileTimestamp",
          NSPrivacyAccessedAPITypeReasons: ["3B52.1"],
        },
      ],
    });
  });
});
