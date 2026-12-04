// Expo's defaults find the workspace root and follow pnpm's links to core.
const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

execFileSync(process.execPath, [join(__dirname, "scripts/desktop-view.mjs")], { stdio: "inherit" });

module.exports = getDefaultConfig(__dirname);
