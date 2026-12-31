// The bots a person left out as they pressed Bring over, kept on this device for each computer (its
// engine's id) by the bot's source: they start unticked, after a Stop, a restart of the app and once
// more is new, until the person ticks one and brings it over.
import { readPreference, writePreference } from "../preferences.ts";

const key = (computer: string) => `bring-left-out:${computer}`;

// The same in this window, only where storage didn't take them: then they last until the app quits.
const memory = new Map<string, string>();

export function leftOutOn(computer: string | null | undefined): ReadonlySet<string> {
  if (!computer) return new Set();
  try {
    const kept: unknown = JSON.parse(memory.get(computer) ?? readPreference(key(computer)) ?? "[]");
    return new Set(Array.isArray(kept) ? kept.filter((each) => typeof each === "string") : []);
  } catch {
    return new Set();
  }
}

/** Keeps `left` as left out, and `brought` as not, beside what was kept for the computer before. */
export function keepLeftOut(
  computer: string | null | undefined,
  left: readonly string[],
  brought: readonly string[],
): void {
  if (!computer) return;
  const previous = leftOutOn(computer);
  const now = new Set([...previous, ...left]);
  for (const source of brought) now.delete(source);
  if (left.length === 0 && now.size === previous.size) return;
  const value = now.size === 0 ? null : JSON.stringify([...now]);
  writePreference(key(computer), value);
  if (readPreference(key(computer)) === value) memory.delete(computer);
  else memory.set(computer, value ?? "[]");
}
