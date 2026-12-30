import { hashText } from "../bots/files.ts";
import type { From } from "../turns/speaker.ts";
import type { Command, Payload } from "../types.ts";

// The original owner has no person row. Their local account id may not even exist yet.
const viewer = (from: From | undefined) =>
  from?.owner ? ["owner"] : from?.person ? ["person", from.person] : ["device", from?.device];

/** A lost reply can be retried, but a different message or review must never inherit its success. */
export function teamCreateHash({ kind, from, payload }: Command): string {
  const sorted = (value: Payload) =>
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]);
  const { schedule, ...rest } = payload;
  const when =
    schedule && typeof schedule === "object" && !Array.isArray(schedule)
      ? Object.fromEntries(sorted(schedule as Payload))
      : schedule;
  return hashText(JSON.stringify([kind, viewer(from), sorted(rest), when]));
}
