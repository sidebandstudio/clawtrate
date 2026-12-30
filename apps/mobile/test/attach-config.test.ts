// What the app's configuration asks iOS for, for files from "+" (F-284; docs/decisions.md, The
// iOS app, "Files a person sends"): the camera alone, in plain words, and the reason the file
// picker reads a file's date. The pickers themselves are checked in attachments.test.ts.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";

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

  it("#8187: iPhone offers Clawtrate as an alternate viewer for pictures, PDFs, text and other files", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8"));
    expect(app.expo.ios.infoPlist.CFBundleDocumentTypes).toContainEqual({
      CFBundleTypeName: "File",
      CFBundleTypeRole: "Viewer",
      LSHandlerRank: "Alternate",
      LSItemContentTypes: ["public.image", "com.adobe.pdf", "public.text", "public.data"],
    });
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

  async function openedScene() {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8"));
    expect(app.expo.plugins).toContain("./config/with-opened-files.mjs");
    type Mod = (config: object) => Promise<unknown>;
    const PLUGIN = "../config/with-opened-files.mjs";
    const { default: withOpenedFiles, OPENED_FILE } = (await import(PLUGIN)) as {
      default: (config: object) => { mods: { ios: { dangerous: Mod } } };
      OPENED_FILE: string;
    };
    const projectRoot = tempDir("opened-files-");
    const sources = join(projectRoot, "ios", "Clawtrate");
    mkdirSync(sources, { recursive: true });
    writeFileSync(join(sources, "AppDelegate.swift"), "");
    // Expo's template, as `expo prebuild` writes it.
    const template =
      "internal import Expo\n\n@objc(SceneDelegate)\nclass SceneDelegate: ExpoAppSceneDelegate {\n  // Extension point for config plugins.\n}\n";
    const scene = join(sources, "SceneDelegate.swift");
    writeFileSync(scene, template);
    const prebuild = () =>
      withOpenedFiles({ name: "Clawtrate", slug: "clawtrate" }).mods.ios.dangerous({
        name: "Clawtrate",
        slug: "clawtrate",
        modRequest: { projectRoot, platform: "ios", introspect: false },
        modResults: {},
      });
    await prebuild();
    // Run again, as a second prebuild does: still one override.
    await prebuild();
    return { written: readFileSync(scene, "utf8"), OPENED_FILE };
  }

  it("#6036: the scene keeps a file that launches the app, which comes before JavaScript listens", async () => {
    const { written, OPENED_FILE } = await openedScene();
    expect(written.match(/openURLContexts URLContexts/g)).toHaveLength(1);
    expect(written).toContain(
      `UserDefaults.standard.set(waiting + files, forKey: "${OPENED_FILE}")`,
    );
    expect(written).toContain("super.scene(scene, openURLContexts: URLContexts)");
    expect(written).toContain("  // Extension point for config plugins.\n}\n");
  });

  it("#8187: a photo in the connecting scene is kept before Expo starts JavaScript", async () => {
    const { written } = await openedScene();
    expect(written.match(/willConnectTo session/g)).toHaveLength(1);
    expect(written).toContain(
      "keep(connectionOptions.urlContexts)\n    super.scene(scene, willConnectTo: session, options: connectionOptions)",
    );
    expect(written).toContain("keep(URLContexts)");
  });

  it("#8325: reading the scene queue leaves every file in order until its own delivery is finished", async () => {
    const { written, OPENED_FILE } = await openedScene();
    expect(written).toContain("URLContexts.compactMap");
    expect(written).toContain(`array(forKey: "${OPENED_FILE}")`);
    expect(written).toContain('"id": UUID().uuidString');
    expect(written).toContain("set(waiting + files,");
    const share = readFileSync(
      join(import.meta.dirname, "../modules/clawtrate-share/ios/ClawtrateShareModule.swift"),
      "utf8",
    );
    expect(share).toContain(`let key = "${OPENED_FILE}"`);
    const [read, finish] = share.split('AsyncFunction("finishOpenedFile")');
    expect(read).toContain('AsyncFunction("openedFiles")');
    expect(read).not.toContain("removeObject(forKey: key)");
    expect(finish).toContain('files.filter { $0["id"] != id }');
    expect(finish).toContain("if waiting.isEmpty { defaults.removeObject(forKey: key) }");
    expect(finish).toContain("defaults.set(waiting, forKey: key)");
  });

  it("#8325: the scene stores relative Inbox paths and the share module excludes waiting copies from backup", async () => {
    const { written } = await openedScene();
    expect(written).toContain("Documents/Inbox|tmp/[^/]+-Inbox");
    expect(written).toContain("String(url[$0].dropFirst())");
    const share = readFileSync(
      join(import.meta.dirname, "../modules/clawtrate-share/ios/ClawtrateShareModule.swift"),
      "utf8",
    );
    expect(share).toContain('URL.applicationSupportDirectory.appending(path: "Opened")');
    expect(share).toContain("values.isExcludedFromBackup = true");
    expect(share).toContain("try directory.setResourceValues(values)");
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
