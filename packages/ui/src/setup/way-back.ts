// The way back for an install that connected to an OpenClaw gateway: the last version that still
// does, kept for two weeks after the engine's merge. Both values are set in the pull request that
// merges the engine.

/** The last version that connects to an OpenClaw gateway. */
export const WAY_BACK_VERSION = "0.1.1-beta.20261209.1";

/** The day the engine merges, as YYYY-MM-DD. The way back stays two weeks from it. */
export const ENGINE_MERGE_DAY = "2026-12-16";

const KEPT_DAYS = 14;

/** The last day of the way back, as the person's locale writes a month and day: "December 30". */
export function wayBackUntil(locale?: string): string {
  const [year, month, day] = ENGINE_MERGE_DAY.split("-").map(Number);
  const until = new Date(Date.UTC(year!, month! - 1, day! + KEPT_DAYS));
  return new Intl.DateTimeFormat(locale, { month: "long", day: "numeric", timeZone: "UTC" }).format(
    until,
  );
}

/** That version's release page. */
export const wayBackLink = (version = WAY_BACK_VERSION) =>
  `https://github.com/sidebandstudio/clawtrate/releases/tag/v${version}`;
