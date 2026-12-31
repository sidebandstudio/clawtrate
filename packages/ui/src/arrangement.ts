// The gateway's arrangement: pinned bots, the list, sections and hidden bots.

import {
  activityOf,
  waitsForPerson,
  type Bot,
  type SidebarPrefs,
  type Task,
} from "@clawtrate/core";

export type SortOrder = "recent" | "name" | "manual";

export const SORT_ORDERS: Array<{ id: SortOrder; label: string }> = [
  { id: "recent", label: "Recent activity" },
  { id: "name", label: "Name" },
  { id: "manual", label: "Your order" },
];

export type RosterPrefs = {
  /** Pinned bots, in their own order. */
  pinned: string[];
  hidden: string[];
  sort: SortOrder;
  /** The manual order of the list. Bots not in it follow, in the gateway's order. */
  manual: string[];
  /** The user's sections, each a name and its bots; a bot is in at most one. */
  sections: Array<{ name: string; bots: string[] }>;
};

/** The gateway's arrangement. Until it has a manual order, keep this device's visible one. */
export function fromSidebar(
  prefs: SidebarPrefs,
  sort: SortOrder,
  fallback: string[] = [],
): RosterPrefs {
  return {
    pinned: prefs.pins,
    hidden: prefs.hidden,
    sort,
    manual: prefs.order.length ? prefs.order : fallback,
    sections: prefs.sections,
  };
}

/** A bot's latest activity across its tasks, a routine's runs left out, or null when it has none. */
export function latestActivity(tasks: Task[] | undefined): number | null {
  let latest: number | null = null;
  for (const task of tasks ?? []) {
    const at = activityOf(task);
    if (at !== null && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

export type Arrangement = {
  pinned: Bot[];
  list: Bot[];
  /** The user's sections, after the list, each in the chosen order. */
  sections: Array<{ name: string; bots: Bot[] }>;
  hidden: Bot[];
};

/**
 * Pinned bots first, in their pinned order; then the list in the chosen order;
 * then each section; hidden bots apart. By activity or name, the bots waiting on the person come
 * first; pinned bots and the person's own order stay as placed. Ties keep the gateway's order, so
 * the order is stable.
 */
export function arrange(
  bots: Bot[],
  tasksByBot: Record<string, Task[]>,
  prefs: RosterPrefs,
): Arrangement {
  const hidden = new Set(prefs.hidden);
  const pinnedIds = prefs.pinned.filter((id) => !hidden.has(id));
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const pinned = pinnedIds.flatMap((id) => byId.get(id) ?? []);
  const rest = bots.filter((bot) => !hidden.has(bot.id) && !pinnedIds.includes(bot.id));
  const gateway = new Map(bots.map((bot, index) => [bot.id, index]));
  const position = (id: string) => {
    const index = prefs.manual.indexOf(id);
    return index === -1 ? prefs.manual.length + gateway.get(id)! : index;
  };
  const waits = new Set(
    prefs.sort === "manual" ? [] : rest.filter((bot) => tasksByBot[bot.id]?.some(waitsForPerson)),
  );
  const compare = {
    recent: (a: Bot, b: Bot) =>
      (latestActivity(tasksByBot[b.id]) ?? -Infinity) -
      (latestActivity(tasksByBot[a.id]) ?? -Infinity),
    name: (a: Bot, b: Bot) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }),
    manual: (a: Bot, b: Bot) => position(a.id) - position(b.id),
  }[prefs.sort];
  const sorted = [...rest].sort(
    (a, b) =>
      Number(waits.has(b)) - Number(waits.has(a)) ||
      compare(a, b) ||
      gateway.get(a.id)! - gateway.get(b.id)!,
  );
  const sectionOf = new Map<string, string>();
  for (const section of prefs.sections)
    for (const id of section.bots) if (!sectionOf.has(id)) sectionOf.set(id, section.name);
  const sections = prefs.sections
    .map((section) => ({
      name: section.name,
      bots: sorted.filter((bot) => sectionOf.get(bot.id) === section.name),
    }))
    .filter((section) => section.bots.length > 0);
  return {
    pinned,
    list: sorted.filter((bot) => !sectionOf.has(bot.id)),
    sections,
    hidden: bots.filter((bot) => hidden.has(bot.id)),
  };
}
