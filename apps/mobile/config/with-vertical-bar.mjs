import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import plugins from "expo/config-plugins";

const { IOSConfig, withDangerousMod } = plugins;
const SCENE = "class SceneDelegate: ExpoAppSceneDelegate {";
const START = "  // BEGIN Clawtrate vertical bar";
const END = "  // END Clawtrate vertical bar";

export default function withVerticalBar(config) {
  return withDangerousMod(config, [
    "ios",
    (config) => {
      const file = join(
        IOSConfig.Paths.getSourceRoot(config.modRequest.projectRoot),
        "SceneDelegate.swift",
      );
      const source = readFileSync(file, "utf8");
      if (!source.includes(SCENE)) throw new Error("Expo's SceneDelegate template changed.");
      const original = source.replace(new RegExp(`\n${START}[\\s\\S]*?${END}`), "");
      const imports = original.includes("import ClawtrateLayout")
        ? original
        : `internal import ClawtrateLayout\n${original}`;
      writeFileSync(
        file,
        imports.replace(
          SCENE,
          `${SCENE}
${START}
  override func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    super.scene(scene, willConnectTo: session, options: connectionOptions)
    ClawtrateVerticalBar.install(in: window)
  }
${END}`,
        ),
      );
      return config;
    },
  ]);
}
