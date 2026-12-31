import type { AppSummary, ClawtrateState } from "@clawtrate/core";
import { useCallback, useEffect, useState } from "react";
import { readPreference, writePreference } from "../preferences.ts";

/** Where Apps is: the app open in it, or its library (null), and whether its bot's chat is with it. */
export type AppsNav = { app: string | null; chat: boolean };

export const APPS_HOME: AppsNav = { app: null, chat: false };

/** The apps the sidebar lists before "Apps" itself is the way to the rest. */
export const RAIL_APPS = 5;

/** The apps a person kept, as the library lists them: the pinned first, in the order they were pinned. */
export function keptApps(apps: readonly AppSummary[]): AppSummary[] {
  return apps
    .filter((app) => app.saved)
    .sort(
      (a, b) => (a.pinnedAt ?? Infinity) - (b.pinnedAt ?? Infinity) || a.name.localeCompare(b.name),
    );
}

/**
 * The apps in the sidebar: the pinned, then those opened last. Only which ones they are follows
 * what was opened; each half keeps the library's order, so no row moves as it is pressed.
 */
export function railApps(apps: readonly AppSummary[]): AppSummary[] {
  const kept = keptApps(apps);
  const opened = kept
    .filter((app) => app.pinnedAt === null && app.openedAt !== null)
    .sort((a, b) => b.openedAt! - a.openedAt!);
  const pinned = kept.filter((app) => app.pinnedAt !== null).slice(0, RAIL_APPS);
  const recent = new Set(opened.slice(0, RAIL_APPS - pinned.length));
  return [...pinned, ...kept.filter((app) => recent.has(app))];
}

/** The task an app was made in while its bot still has it, for its chat; else its bot's own. */
export function appTask(app: AppSummary, tasks: ClawtrateState["tasksByBot"]): string | null {
  return tasks[app.botId]?.some((task) => task.key === app.taskId) ? app.taskId : null;
}

type Held = { on: string | null; nav: AppsNav };

function readHeld(): Held | null {
  const [on, app] = (readPreference("app") ?? "").split("\n");
  return on && app ? { on, nav: { app, chat: false } } : null;
}

/**
 * Where Apps is in this window, null while something else is. The open app is kept on the device,
 * by its engine, for when the window opens again. On another engine, or one from before apps, it
 * closes.
 */
export function useAppsNav(state: ClawtrateState) {
  const { status, gatewayId, apps: keeps } = state.connection;
  const [held, setHeld] = useState(readHeld);
  if (
    held !== null &&
    status === "connected" &&
    gatewayId !== null &&
    (!keeps || (held.on !== null && held.on !== gatewayId))
  )
    setHeld(null);
  else if (held?.nav.chat && state.apps?.some((app) => app.id === held.nav.app && !app.botId))
    setHeld({ ...held, nav: { ...held.nav, chat: false } });
  const set = useCallback(
    (nav: AppsNav | null) => setHeld(nav && { on: gatewayId, nav }),
    [gatewayId],
  );
  const kept = held?.on && held.nav.app ? `${held.on}\n${held.nav.app}` : null;
  useEffect(() => writePreference("app", kept), [kept]);
  return [held?.nav ?? null, set] as const;
}
