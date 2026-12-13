// The notification service extension (docs/design/push.md, option B): a target of its own,
// embedded in the app, built from `notification-service/`. Both targets join one App Group, which
// is also the keychain access group the app keeps the brief key, the switch and the bots' names in
// (`src/host/push.ts`, which names the group too).
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import plugins from "expo/config-plugins";

const { withDangerousMod, withEntitlementsPlist, withXcodeProject } = plugins;

const NAME = "NotificationService";
const GROUP = "group.dev.clawtrate.mobile";
const SOURCES = ["NotificationService.swift", "BriefAlert.swift"];
const FILES = [...SOURCES, `${NAME}-Info.plist`, `${NAME}.entitlements`];

export default function withNotificationService(config) {
  config = withEntitlementsPlist(config, (config) => {
    config.modResults["com.apple.security.application-groups"] = [GROUP];
    return config;
  });
  config = withDangerousMod(config, [
    "ios",
    (config) => {
      const dir = join(config.modRequest.platformProjectRoot, NAME);
      mkdirSync(dir, { recursive: true });
      for (const file of FILES) {
        copyFileSync(new URL(`../notification-service/${file}`, import.meta.url), join(dir, file));
      }
      return config;
    },
  ]);
  return withXcodeProject(config, (config) => {
    const project = config.modResults;
    if (project.pbxTargetByName(NAME)) return config;
    // The xcode package adds to these sections and fails where the template has none yet.
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};

    const group = project.addPbxGroup(FILES, NAME, NAME);
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
    const app = project.getFirstTarget();
    const target = project.addTarget(
      NAME,
      "app_extension",
      NAME,
      `${config.ios.bundleIdentifier}.${NAME}`,
    );
    project.addBuildPhase(SOURCES, "PBXSourcesBuildPhase", "Sources", target.uuid);
    project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

    const configurations = project.pbxXCBuildConfigurationSection();
    const lists = project.pbxXCConfigurationList();
    const appSettings = (name) =>
      lists[app.firstTarget.buildConfigurationList].buildConfigurations
        .map(({ value }) => configurations[value])
        .find((each) => each.name === name).buildSettings;
    const own = lists[target.pbxNativeTarget.buildConfigurationList];
    for (const { value } of own.buildConfigurations) {
      const { name, buildSettings } = configurations[value];
      const { IPHONEOS_DEPLOYMENT_TARGET } = appSettings(name);
      Object.assign(buildSettings, {
        CODE_SIGN_ENTITLEMENTS: `${NAME}/${NAME}.entitlements`,
        CODE_SIGN_STYLE: "Automatic",
        CURRENT_PROJECT_VERSION: config.ios.buildNumber ?? "1",
        MARKETING_VERSION: config.version,
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: '"1"',
        // Else the project's, as the app's is.
        ...(IPHONEOS_DEPLOYMENT_TARGET && { IPHONEOS_DEPLOYMENT_TARGET }),
      });
    }
    return config;
  });
}
