// The reasons a Hermes read leaves something behind, beside the shared ones in files.ts.
import { WHY } from "../files.ts";

export const HERMES_WHY = {
  secret: "holds sign-ins or keys; never opened",
  org: "an organisation's skills",
  off: "turned off in Hermes",
  outsideHome: "outside the home",
  notProfile: "not a Hermes profile name",
  newer: "written by a newer Hermes",
  notClosed: "Hermes was not closed cleanly; open and close it once",
  notShown: "not shown in Hermes",
  changedWhileRead: "changed in Hermes while the chat was read",
  noPrompt: "no prompt",
  olderSchedule: "a schedule in an older form",
  limitedRuns: "set to run a number of times",
  unknown: "unknown kind",
} as const;

/** A database reason from the shared opener, in Hermes's words. */
export const fromDatabase = (why: string): string =>
  why === WHY.newer ? HERMES_WHY.newer : why === WHY.notClosed ? HERMES_WHY.notClosed : why;

export const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;
