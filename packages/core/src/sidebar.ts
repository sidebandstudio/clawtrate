// The rail's arrangement: pinned bots, sections, hidden bots and the manual order,
// and the changes a person makes to it.

import { asRecord } from "./mapping.ts";
/** Bots any list in the arrangement names (the state's `MAX_BOTS`). */
export const MAX_SIDEBAR_BOTS = 32;
export const MAX_SIDEBAR_SECTIONS = 16;
export const MAX_SECTION_NAME_CHARS = 64;
/** The longest bot id kept: the bridge's own bot id bound. */
export const MAX_SIDEBAR_ID_CHARS = 128;

/** A change the gateway would refuse as too large, or a list already full: said in plain words. */
export class SidebarFullError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SidebarFullError";
  }
}

export type SidebarSection = { name: string; bots: string[] };

export type SidebarPrefs = {
  /** Pinned bots, in their own order. */
  pins: string[];
  /** Named sections; a bot is in at most one. */
  sections: SidebarSection[];
  hidden: string[];
  /** The manual order of the list. */
  order: string[];
  /**
   * The arrangement's revision on the gateway: every write raises it by one under the
   * compare-and-set, so it orders the values the gateway held. The gateway's protocol
   * gives no version of a preference (`users.prefs.get` answers entries, and
   * `users.prefs.changed` names keys), so the arrangement carries its own. Absent is 0.
   */
  rev?: number;
};

export type SidebarState = {
  /**
   * `unknown` until read, and while a read fails; `ok` when the gateway keeps
   * the user's preferences (`prefs` null while it holds no arrangement yet);
   * `unavailable` when this connection has no durable user
   * (`no_durable_identity`).
   */
  status: "unknown" | "ok" | "unavailable";
  prefs: SidebarPrefs | null;
};

/** Reorder just these visible bots in their existing group. Other groups keep their places. */
export type SidebarOrderGroup = {
  /** Omitted for pinned bots, null for the main list, or the section name. */
  section?: string | null;
  from: string[];
  to: string[];
};

/** One change to the arrangement, applied to whatever the gateway holds. */
export type SidebarChange =
  | { op: "edit-order"; groups: SidebarOrderGroup[]; shown: string[] }
  | { op: "pin"; botId: string; pinned: boolean }
  | { op: "hide"; botId: string; hidden: boolean }
  /**
   * Move one bot in the manual order: before `before`, or to the end when null.
   * `shown` is the order this device shows, which places the bots the stored
   * order does not name yet; every other bot keeps the place the gateway holds,
   * so another device's moves made meanwhile survive.
   * `pinned`: the move is among the pinned bots, in their own order (F-624).
   * `restart`: the order starts again from `shown`, as another sort showed it, and the stored
   * order follows for the bots `shown` leaves out.
   * `known`: the gateway's bots now; a bot no longer among them leaves the order.
   */
  | {
      op: "move";
      botId: string;
      before: string | null;
      shown: string[];
      pinned?: boolean;
      restart?: boolean;
      known?: string[];
    }
  /**
   * A named move creates its destination unless requireExisting is set. Null removes the bot.
   * When fromSection is set the bot must still belong to that section at the time of the write.
   */
  | {
      op: "section";
      botId: string;
      section: string | null;
      requireExisting?: boolean;
      fromSection?: string;
    };

const BOT_ID = /^[\w.-]{1,128}$/;

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && BOT_ID.test(item) && !out.includes(item)) out.push(item);
    if (out.length >= MAX_SIDEBAR_BOTS) break;
  }
  return out;
}

/** A section's name as kept: one line, trimmed, at most `MAX_SECTION_NAME_CHARS`. */
export function sectionName(value: string): string {
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) throw new Error("A section needs a name.");
  if (name.length > MAX_SECTION_NAME_CHARS)
    throw new Error(`A section's name can be at most ${MAX_SECTION_NAME_CHARS} characters.`);
  return name;
}

/**
 * What the gateway holds, read as an arrangement: unknown fields dropped,
 * every list bounded, a bot in at most one section, empty sections removed.
 * Anything that is not an arrangement reads as an empty one.
 */
export function parseSidebar(value: unknown): SidebarPrefs {
  const record = asRecord(value) ?? {};
  const sections: SidebarSection[] = [];
  const placed = new Set<string>();
  for (const entry of Array.isArray(record.sections) ? record.sections : []) {
    const section = asRecord(entry);
    if (!section || typeof section.name !== "string") continue;
    let name: string;
    try {
      name = sectionName(section.name);
    } catch {
      continue;
    }
    if (sections.some((other) => other.name === name)) continue;
    const bots = ids(section.bots).filter((id) => !placed.has(id));
    bots.forEach((id) => placed.add(id));
    if (bots.length > 0) sections.push({ name, bots });
    if (sections.length >= MAX_SIDEBAR_SECTIONS) break;
  }
  const rev =
    typeof record.rev === "number" && Number.isSafeInteger(record.rev) && record.rev > 0
      ? record.rev
      : 0;
  return {
    pins: ids(record.pins),
    sections,
    hidden: ids(record.hidden),
    order: ids(record.order),
    ...(rev > 0 ? { rev } : {}),
  };
}

/** The revision an arrangement carries; none held is below every revision. */
export function sidebarRev(prefs: SidebarPrefs | null | undefined): number {
  return prefs ? (prefs.rev ?? 0) : -1;
}

/** A list with one bot moved, as a `move` change says (`applySidebarChange`). */
export function movedIn(
  list: readonly string[],
  change: Extract<SidebarChange, { op: "move" }>,
): string[] {
  const order = change.restart
    ? [...change.shown, ...list.filter((id) => !change.shown.includes(id))]
    : [...list];
  for (const id of change.shown) if (!order.includes(id)) order.push(id);
  const known = change.known ? new Set([...change.known, change.botId]) : null;
  const without = order.filter((id) => id !== change.botId && (known === null || known.has(id)));
  const at = change.before === null ? -1 : without.indexOf(change.before);
  without.splice(at === -1 ? without.length : at, 0, change.botId);
  return without;
}

/** Apply one change. Pure; the result is within every bound. */
export function applySidebarChange(
  prefs: SidebarPrefs,
  change: SidebarChange,
  listed?: ReadonlySet<string>,
): SidebarPrefs {
  const without = (list: string[], id: string) => list.filter((other) => other !== id);
  switch (change.op) {
    case "pin":
      if (
        change.pinned &&
        !prefs.pins.includes(change.botId) &&
        prefs.pins.length >= MAX_SIDEBAR_BOTS
      )
        throw new SidebarFullError(`At most ${MAX_SIDEBAR_BOTS} bots can be pinned.`);
      // A hidden bot is not pinned; an Unpin still clears a pin it kept.
      if (change.pinned && prefs.hidden.includes(change.botId))
        throw new Error("A hidden bot can't be pinned.");
      return parseSidebar({
        ...prefs,
        pins: change.pinned
          ? [...without(prefs.pins, change.botId), change.botId]
          : without(prefs.pins, change.botId),
      });
    case "hide":
      // Past the bound the Hide would be dropped and only the pin taken away.
      if (
        change.hidden &&
        !prefs.hidden.includes(change.botId) &&
        prefs.hidden.length >= MAX_SIDEBAR_BOTS
      )
        throw new SidebarFullError(`At most ${MAX_SIDEBAR_BOTS} bots can be hidden.`);
      return parseSidebar({
        ...prefs,
        hidden: change.hidden
          ? [...without(prefs.hidden, change.botId), change.botId]
          : without(prefs.hidden, change.botId),
        // A hidden bot is not pinned.
        pins: change.hidden ? without(prefs.pins, change.botId) : prefs.pins,
      });
    case "move": {
      // Pinned bots are ordered among themselves: a bot not pinned is not moved there.
      if (change.pinned && !prefs.pins.includes(change.botId)) return prefs;
      const next = movedIn(change.pinned ? prefs.pins : prefs.order, change);
      return parseSidebar(change.pinned ? { ...prefs, pins: next } : { ...prefs, order: next });
    }
    case "edit-order": {
      let pins = prefs.pins;
      // Only a fresh, complete gateway roster can establish which saved positions are obsolete.
      // A device-only edit keeps the positions of bots the phone may not be showing.
      const initialOrder = change.groups.some((group) => group.section !== undefined)
        ? [...new Set([...prefs.order, ...change.shown])].filter((id) => !listed || listed.has(id))
        : prefs.order;
      let order = initialOrder;
      for (const { section, from, to } of change.groups) {
        const pinned = section === undefined;
        const members = new Set(from);
        const list = pinned ? pins : order;
        const current = list.filter((id) => members.has(id));
        const sameGroup = (id: string) =>
          (!listed || listed.has(id)) &&
          !prefs.hidden.includes(id) &&
          prefs.pins.includes(id) === pinned &&
          (pinned || (prefs.sections.find((s) => s.bots.includes(id))?.name ?? null) === section);
        if (
          current.length !== from.length ||
          !current.every((id, index) => id === from[index] && sameGroup(id))
        )
          throw new Error(
            "The bots changed while you were editing. Open Edit order and try again.",
          );
        let index = 0;
        const next = list.map((id) => (members.has(id) ? to[index++]! : id));
        if (pinned) pins = next;
        else order = next;
      }
      if (order.length > MAX_SIDEBAR_BOTS) {
        // Unchanged trailing bots that had no saved position already follow the manual order.
        const overflow = order.slice(MAX_SIDEBAR_BOTS);
        if (
          overflow.some(
            (id, i) => prefs.order.includes(id) || id !== initialOrder[MAX_SIDEBAR_BOTS + i],
          )
        )
          throw new SidebarFullError(`The order can hold at most ${MAX_SIDEBAR_BOTS} bots.`);
        order = order.slice(0, MAX_SIDEBAR_BOTS);
      }
      return { ...prefs, pins, order };
    }
    case "section": {
      if (change.fromSection !== undefined) {
        const from = sectionName(change.fromSection);
        if (!prefs.sections.some((s) => s.name === from && s.bots.includes(change.botId)))
          throw new Error("The bot is no longer in that section.");
      }
      const sections = prefs.sections.map((section) => ({
        name: section.name,
        bots: without(section.bots, change.botId),
      }));
      if (change.section !== null) {
        const name = sectionName(change.section);
        const existing = sections.find((section) => section.name === name);
        if (existing) {
          if (existing.bots.length >= MAX_SIDEBAR_BOTS)
            throw new SidebarFullError(`A section can hold at most ${MAX_SIDEBAR_BOTS} bots.`);
          existing.bots.push(change.botId);
        } else {
          if (change.requireExisting) throw new Error("That section no longer exists.");
          if (sections.filter((section) => section.bots.length > 0).length >= MAX_SIDEBAR_SECTIONS)
            throw new Error(`There can be at most ${MAX_SIDEBAR_SECTIONS} sections.`);
          sections.push({ name, bots: [change.botId] });
        }
      }
      return parseSidebar({ ...prefs, sections });
    }
  }
}
