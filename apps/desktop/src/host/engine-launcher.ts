import { join } from "node:path";

/** The launcher in the Mac app's Helpers (packaging/mac/engine-launcher.m). */
export const ENGINE_LAUNCHER = "ClawtrateEngineLauncher";

/**
 * Where a packaged Mac app has it. A development build has none and starts the program itself.
 */
export const engineLauncher = (resources: string, packaged: boolean): string | undefined =>
  packaged ? join(resources, "..", "Helpers", ENGINE_LAUNCHER) : undefined;
