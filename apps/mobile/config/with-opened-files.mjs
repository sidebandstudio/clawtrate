import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import plugins from "expo/config-plugins";

const { IOSConfig, withDangerousMod } = plugins;
const START = "  // BEGIN Clawtrate opened files";
const END = "  // END Clawtrate opened files";
const CLASS = "class SceneDelegate: ExpoAppSceneDelegate {\n";

/** Where the scene keeps files opened in the app until ClawtrateShare takes them. */
export const OPENED_FILE = "clawtrate.openedFile";

// iOS connects the scene of a file that launches the app with no URL, and hands the file over just
// after, before JavaScript listens: React Native's `url` event drops it, and
// `Linking.getInitialURL()` never sees it (#6036).
const KEEP = `${START}
  override func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    let files = URLContexts.compactMap { $0.url.isFileURL ? $0.url.absoluteString : nil }
    if !files.isEmpty {
      let waiting = UserDefaults.standard.stringArray(forKey: "${OPENED_FILE}") ?? []
      UserDefaults.standard.set(waiting + files, forKey: "${OPENED_FILE}")
    }
    super.scene(scene, openURLContexts: URLContexts)
  }
${END}
`;

export default function withOpenedFiles(config) {
  return withDangerousMod(config, [
    "ios",
    (config) => {
      const file = join(
        IOSConfig.Paths.getSourceRoot(config.modRequest.projectRoot),
        "SceneDelegate.swift",
      );
      const source = readFileSync(file, "utf8").replace(
        new RegExp(`${START}[\\s\\S]*?${END}\n`),
        "",
      );
      if (!source.includes(CLASS)) {
        throw new Error("Expo's SceneDelegate template changed. Update the opened files plugin.");
      }
      writeFileSync(file, source.replace(CLASS, CLASS + KEEP));
      return config;
    },
  ]);
}
