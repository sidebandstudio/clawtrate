import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import plugins from "expo/config-plugins";

const { withEntitlementsPlist, withInfoPlist, withXcodeProject } = plugins;

/**
 * The build-time switch for notifications that show a bot's own words (docs/design/push.md, option
 * B): "1" adds the Notification Service Extension, its entitlements and the keychain group it
 * shares with the app, and Expo's bundler writes it into the app, which then offers the switch
 * (`src/host/index.ts`). It needs the extension's signing set up, so it is off unless set; off,
 * the build is as before.
 */
export const BRIEFS_FLAG = "EXPO_PUBLIC_CLAWTRATE_BRIEFS";
export const EXTENSION = "ClawtrateNotifications";

const plist = (entries) =>
  [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    entries,
    "</plist>",
    "",
  ].join("\n");

export default function withBriefs(config) {
  if (process.env[BRIEFS_FLAG] !== "1") return config;
  const app = config.ios.bundleIdentifier;
  const group = `$(AppIdentifierPrefix)${app}.briefs`;
  config = withInfoPlist(config, (config) => {
    config.modResults.ClawtrateBriefsGroup = group;
    return config;
  });
  config = withEntitlementsPlist(config, (config) => {
    // The app's own group first: it stays the default for every other item the app keeps, so the
    // extension can read none of them.
    config.modResults["keychain-access-groups"] = [`$(AppIdentifierPrefix)${app}`, group];
    return config;
  });
  return withExtension(
    config,
    EXTENSION,
    "notifications",
    "16.4",
    {
      "NotificationService.swift": "./briefs/NotificationService.swift",
      "Brief.swift": "./briefs/Brief.swift",
      "BriefKeychain.swift": "../modules/clawtrate-briefs/ios/BriefKeychain.swift",
    },
    `<key>NSExtensionPointIdentifier</key><string>com.apple.usernotifications.service</string>
    <key>NSExtensionPrincipalClass</key><string>$(PRODUCT_MODULE_NAME).NotificationService</string>`,
  );
}

export function withExtension(config, name, suffix, minimum, files, extension, fonts = []) {
  const app = config.ios.bundleIdentifier;
  const group = `$(AppIdentifierPrefix)${app}.briefs`;
  return withXcodeProject(config, (config) => {
    const project = config.modResults;
    const folder = join(config.modRequest.platformProjectRoot, name);
    mkdirSync(folder, { recursive: true });
    for (const [file, path] of Object.entries(files))
      copyFileSync(new URL(path, import.meta.url), join(folder, file));
    const sources = Object.keys(files);
    for (const font of fonts)
      copyFileSync(
        new URL(
          `../node_modules/@expo-google-fonts/figtree/${font.slice(8, -4)}/${font}`,
          import.meta.url,
        ),
        join(folder, font),
      );
    writeFileSync(
      join(folder, "Info.plist"),
      plist(`<dict>
  <key>CFBundleDevelopmentRegion</key><string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key><string>${name}</string>
  <key>CFBundleExecutable</key><string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key><string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key><string>$(PRODUCT_BUNDLE_PACKAGE_TYPE)</string>
  <key>CFBundleShortVersionString</key><string>${config.version}</string>
  <key>CFBundleVersion</key><string>${config.ios.buildNumber ?? "1"}</string>
  <key>ClawtrateBriefsGroup</key><string>${group}</string>
  ${fonts.length ? `<key>UIAppFonts</key><array>${fonts.map((font) => `<string>${font}</string>`).join("")}</array>\n  ` : ""}<key>NSExtension</key>
  <dict>
    ${extension}
  </dict>
</dict>`),
    );
    writeFileSync(
      join(folder, `${name}.entitlements`),
      plist(`<dict>
  <key>keychain-access-groups</key>
  <array><string>${group}</string></array>${suffix === "widgets" ? "\n  <key>aps-environment</key><string>development</string>" : ""}
</dict>`),
    );
    if (project.pbxTargetByName(`"${name}"`)) return config;
    // The xcode package can't add a target dependency to a project that has none yet.
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    const groupFiles = project.addPbxGroup(
      [...sources, ...fonts, ...(name === EXTENSION ? ["Info.plist"] : []), `${name}.entitlements`],
      name,
      name,
    );
    const main = project.getFirstProject().firstProject.mainGroup;
    project.getPBXGroupByKey(main).children.push({ value: groupFiles.uuid, comment: name });
    const target = project.addTarget(name, "app_extension", name, `${app}.${suffix}`);
    project.addBuildPhase(sources, "PBXSourcesBuildPhase", "Sources", target.uuid);
    project.addBuildPhase(fonts, "PBXResourcesBuildPhase", "Resources", target.uuid);
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
    for (const each of Object.values(project.pbxXCBuildConfigurationSection())) {
      if (each.buildSettings?.PRODUCT_NAME !== `"${name}"`) continue;
      Object.assign(each.buildSettings, {
        CODE_SIGN_ENTITLEMENTS: `${name}/${name}.entitlements`,
        INFOPLIST_FILE: `${name}/Info.plist`,
        IPHONEOS_DEPLOYMENT_TARGET: minimum,
        ...(name !== EXTENSION && { PRODUCT_MODULE_NAME: `${name}Extension` }),
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: "1",
      });
    }
    return config;
  });
}
