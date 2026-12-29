// The apps from the engine's shell, as the state lists them.
import { APP_ICONS, APP_TINTS, MAX_APPS, type AppSummary } from "@clawtrate/core";
import type { Shell } from "@clawtrate/engine/wire";

/** Undefined before an engine that keeps none. One with a look a newer engine added has a plain one. */
export const appsOf = (shell: Shell): AppSummary[] | undefined =>
  shell.apps?.slice(0, MAX_APPS).map((app) => ({
    ...app,
    icon: APP_ICONS.includes(app.icon) ? app.icon : "box",
    tint: APP_TINTS.includes(app.tint) ? app.tint : APP_TINTS[0]!,
  }));
