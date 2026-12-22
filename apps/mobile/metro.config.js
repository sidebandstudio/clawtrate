// Expo's defaults find the workspace root and follow pnpm's links to core.
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

execFileSync(process.execPath, [join(__dirname, "scripts/desktop-view.mjs")], { stdio: "inherit" });
execFileSync(process.execPath, [join(__dirname, "scripts/page-host.mts")], { stdio: "inherit" });

const config = getDefaultConfig(__dirname);
const resolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, name, platform) => {
  const file =
    name === "clawtrate-desktop-view"
      ? join(__dirname, "build/desktop-view.js")
      : name === "clawtrate-page-host"
        ? join(__dirname, "build/page-host.js")
        : name;
  return (resolveRequest ?? context.resolveRequest)(context, file, platform);
};

module.exports = config;
