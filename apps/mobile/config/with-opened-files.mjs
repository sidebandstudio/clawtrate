import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import plugins from "expo/config-plugins";

const { IOSConfig, withDangerousMod } = plugins;
const START = "  // BEGIN Clawtrate opened files";
const END = "  // END Clawtrate opened files";
const CLASS = "class SceneDelegate: ExpoAppSceneDelegate {\n";

/** Where the scene keeps files opened in the app until each is settled. */
export const OPENED_FILE = "clawtrate.openedFile";

// On a cold launch Photos handed over the picture at connection, Files just after it.
// Both can precede JavaScript's URL listener (#6036, #8187).
const KEEP = `${START}
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    keep(connectionOptions.urlContexts)
    super.scene(scene, willConnectTo: session, options: connectionOptions)
  }

  override func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    keep(URLContexts)
    super.scene(scene, openURLContexts: URLContexts)
  }

  private func keep(_ URLContexts: Set<UIOpenURLContext>) {
    let files = URLContexts.compactMap { context -> [String: String]? in
      guard context.url.isFileURL else { return nil }
      let url = context.url.absoluteString
      let inbox = url.range(of: "/(Documents/Inbox|tmp/[^/]+-Inbox)/[^/]+$", options: .regularExpression)
      return ["id": UUID().uuidString, "uri": inbox.map { String(url[$0].dropFirst()) } ?? url]
    }
    if !files.isEmpty {
      let waiting = UserDefaults.standard.array(forKey: "${OPENED_FILE}") ?? []
      UserDefaults.standard.set(waiting + files, forKey: "${OPENED_FILE}")
    }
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
