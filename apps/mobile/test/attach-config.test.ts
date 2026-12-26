// What the app's configuration asks iOS for, for files from "+" (F-284; docs/decisions.md, The
// iOS app, "Files a person sends"): the camera alone, in plain words, and the reason the file
// picker reads a file's date. The pickers themselves are checked in attachments.test.ts.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("the app's configuration for files", () => {
  it("#3718: storing pairing credentials does not add a Face ID prompt", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8"));
    expect(app.expo.plugins).toContainEqual(["expo-secure-store", { faceIDPermission: false }]);
  });

  it("#3718: the local network prompt explains which computer this iPhone pairs with", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8"));
    expect(app.expo.ios.infoPlist.NSLocalNetworkUsageDescription).toBe(
      "Clawtrate uses your local network to connect to the computer running your bots when you pair this iPhone.",
    );
  });

  it("#1936: Save Image asks only to add a picture to Photos, in plain words", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8"));
    expect(app.expo.ios.infoPlist.NSPhotoLibraryAddUsageDescription).toBe(
      "Clawtrate adds a picture to Photos when you choose Save Image.",
    );
  });

  it("#6036: offers Clawtrate for a JSON file, such as a shared bot file, and opens a copy of it", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8"));
    // iOS types a file by the last part of its name: a `.clawtrate-bot.json` file is JSON to it.
    expect(app.expo.ios.infoPlist.CFBundleDocumentTypes).toContainEqual({
      CFBundleTypeName: "JSON",
      CFBundleTypeRole: "Viewer",
      LSHandlerRank: "Alternate",
      LSItemContentTypes: ["public.json"],
    });
    expect(app.expo.ios.infoPlist.LSSupportsOpeningDocumentsInPlace).toBe(false);
  });

  it('#6036: a .clawtratebot file is a "Clawtrate bot" that Clawtrate opens as its own', () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8"));
    const { UTExportedTypeDeclarations, CFBundleDocumentTypes } = app.expo.ios.infoPlist;
    // One part after the dot, since iOS reads only the last: what's inside is still the bot's JSON.
    expect(UTExportedTypeDeclarations).toEqual([
      {
        UTTypeIdentifier: "dev.clawtrate.bot",
        UTTypeDescription: "Clawtrate bot",
        UTTypeConformsTo: ["public.json"],
        UTTypeTagSpecification: { "public.filename-extension": ["clawtratebot"] },
      },
    ]);
    expect(CFBundleDocumentTypes).toContainEqual({
      CFBundleTypeName: "Clawtrate bot",
      CFBundleTypeRole: "Viewer",
      LSHandlerRank: "Owner",
      LSItemContentTypes: ["dev.clawtrate.bot"],
    });
  });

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
        "Clawtrate uses the camera to scan a setup code or take a photo to send in a task.",
    });
    expect(
      Object.keys(app.expo.ios.infoPlist).filter((key) => key.endsWith("UsageDescription")),
    ).toEqual(["NSLocalNetworkUsageDescription", "NSPhotoLibraryAddUsageDescription"]);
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
