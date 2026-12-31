import { readFileSync } from "node:fs";
import plugins from "expo/config-plugins";

const { withAppDelegate } = plugins;
const START = "// BEGIN Clawtrate shortcuts";
const END = "// END Clawtrate shortcuts";
const INSTALL =
  "    ClawtrateShortcutsModule.refresh = { BotShortcuts.updateAppShortcutParameters() }";
const LAUNCH = "    let delegate = ReactNativeDelegate()";

// Xcode extracts intents from a static library, but only the app target's
// AppShortcutsProvider supplies phrases to Siri.
export default function withShortcuts(config) {
  return withAppDelegate(config, (config) => {
    const original = config.modResults.contents
      .replace(new RegExp(`\\n${START}[\\s\\S]*?${END}\\n`), "")
      .replace(`${INSTALL}\n`, "");
    if (!original.includes(LAUNCH))
      throw new Error("Expo's AppDelegate template changed. Update the shortcuts plugin.");
    const intents = readFileSync(new URL("./shortcuts.swift", import.meta.url), "utf8");
    config.modResults.contents =
      original.replace(LAUNCH, `${INSTALL}\n${LAUNCH}`) + `\n${START}\n${intents}${END}\n`;
    return config;
  });
}
