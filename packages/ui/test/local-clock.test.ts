// The app's English words on a computer set to a region with a 24-hour clock: every time in them is on
// that clock, as the time fields and the dates the system writes are (#9014).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Before anything is loaded: the clock is read once, as the app starts.
vi.hoisted(() => {
  type Args = [locale?: string | string[], options?: Intl.DateTimeFormatOptions | undefined];
  const inGermany = ([locale, options]: Args): Args => [locale ?? "de-DE", options];
  Intl.DateTimeFormat = new Proxy(Intl.DateTimeFormat, {
    construct: (own, args) => new own(...inGermany(args as Args)),
    apply: (own, _, args) => own(...inGermany(args as Args)),
  });
});

import type { Routine } from "@clawtrate/core";
import { cronWords } from "@clawtrate/agents/schedule-words";
import { proposedWords } from "../src/brief/proposals.ts";
import { timeOf } from "../src/cards/raw-format.ts";
import { newDraft, nextRunLine } from "../src/routines/draft.ts";
import { scheduleWords, when } from "../src/routines/schedule.ts";
import { TimeScale } from "../src/routines/TimeScale.tsx";
import { whenAt } from "../src/routines/words.ts";
import { bucketName } from "../src/settings/usage-chart.ts";
import { widgetTime } from "../src/widgets/WidgetFace.tsx";

const NOON = Date.UTC(2026, 10, 9, 12);
const EVENING = Date.UTC(2026, 10, 9, 17, 30);
const MIDNIGHT = Date.UTC(2026, 10, 10);

describe("#9014: times on a 24-hour clock", () => {
  it("#9014: a routine's schedule and next run are said on it, midnight as 00:00", () => {
    const at = (expr: string) =>
      scheduleWords({ kind: "cron", expr, tz: "UTC" } as Routine["schedule"]).text;
    expect(at("0 17 * * 1-5")).toBe("Weekdays at 17:00");
    expect(at("0 0 * * *")).toBe("Every day at 00:00");
    expect(
      scheduleWords({ kind: "at", at: "2035-01-01T21:05:00Z", tz: "UTC" } as Routine["schedule"])
        .text,
    ).toBe("Once, Jan 1, 2035 at 21:05");
    expect(when(EVENING, NOON, "UTC")).toBe("today 17:30");
    expect(whenAt(MIDNIGHT, NOON, "UTC")).toBe("tomorrow at 00:00");
  });

  it("#9014: the editor's scale, a brief, a card, a widget and Usage are on it too", () => {
    const scale = renderToStaticMarkup(
      createElement(TimeScale, { time: "17:30", onChange: () => {} }),
    );
    expect(scale).toContain('aria-valuetext="17:30"');
    expect(scale).toContain("<span>18</span>");
    expect(scale).not.toMatch(/[AP]M|Noon/);
    expect(proposedWords({ days: [1], time: "07:30", timeZone: "UTC" })).toContain("07:30");
    expect(timeOf(EVENING)).not.toMatch(/[AP]M/);
    expect(widgetTime(EVENING, "clock", NOON)).not.toMatch(/[AP]M/);
    expect(bucketName(EVENING, "hour", "UTC")).toBe("17:30");
    const draft = { ...newDraft("otto", [], NOON), tz: "UTC", time: "17:30" };
    expect(nextRunLine(draft, NOON, "this Mac", true).text).toMatch(/ at 17:30/);
  });

  it("#9014: what a bot is told keeps AM and PM", () => {
    expect(cronWords("0 17 * * *")).toBe("every day at 5:00 PM");
  });
});
