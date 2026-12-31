import plugins from "expo/config-plugins";
import { BRIEFS_FLAG, withExtension } from "./with-briefs.mjs";

const { withInfoPlist, withPodfile } = plugins;

export default function withWidgets(config) {
  if (process.env[BRIEFS_FLAG] !== "1" || process.env.EXPO_PUBLIC_CLAWTRATE_WIDGETS !== "1")
    return config;
  config = withInfoPlist(config, (config) => {
    config.modResults.NSSupportsLiveActivities = true;
    return config;
  });
  // Keep the module out of Expo's autolinking search on builds without widgets.
  config = withPodfile(config, (config) => {
    config.modResults.contents = config.modResults.contents.replace(
      /^  use_expo_modules!$/m,
      "  use_expo_modules! :searchPaths => [File.expand_path('../config/widgets', __dir__)]",
    );
    return config;
  });
  return withExtension(
    config,
    "ClawtrateWidgets",
    "widgets",
    "17.0",
    {
      "ShownWidget.swift": "./widgets/ShownWidget.swift",
      "WidgetBlocks.swift": "./widgets/WidgetBlocks.swift",
      "PickWidget.swift": "./widgets/clawtrate-widgets/ios/PickWidget.swift",
      "Widgets.swift": "./widgets/Widgets.swift",
      "WidgetRefresh.swift": "./widgets/WidgetRefresh.swift",
      "BotFace.swift": "./widgets/BotFace.swift",
      "RunViews.swift": "./widgets/RunViews.swift",
      "Working.swift": "./widgets/Working.swift",
      "BotActivity.swift": "./widgets/clawtrate-widgets/ios/BotActivity.swift",
      "WidgetKeychain.swift": "../modules/clawtrate-briefs/ios/BriefKeychain.swift",
      "WidgetBrief.swift": "./briefs/Brief.swift",
    },
    "<key>NSExtensionPointIdentifier</key><string>com.apple.widgetkit-extension</string>",
    ["Figtree_400Regular.ttf", "Figtree_500Medium.ttf", "Figtree_600SemiBold.ttf"],
  );
}
