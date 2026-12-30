// The days Routines, a brief and a plan's reset name: across time zones, when the clocks change, and a week away.
import { createElement } from "react";
import type { RoutineRun } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { resetWords } from "../src/bots/runs-on-words.ts";
import { pastDayWords } from "../src/brief/Repeat.tsx";
import { draftOf, newDraft, nextRunLine, schedulePreview } from "../src/routines/draft.ts";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { nextRunZoneWords, previewTime, skippedTime, skipMenuTime } from "../src/routines/words.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { dayHeading } from "../src/routines/Schedule.tsx";
import { resetWhen } from "../src/usage/words.ts";
import { at, bridgeOf, daily, list, stateOf } from "./schedule-harness.ts";

setUpRailWorld();
const plain = (words: string | null) => words?.replaceAll("\u202f", " ");
const livesIn = (zone: string) => vi.stubEnv("TZ", zone);
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const cron = (tz: string, expr: string, nextRunAt: string) =>
  daily({ schedule: { ...daily().schedule, tz, expr }, nextRunAt: at(nextRunAt) });

describe("your own day beside a routine's", () => {
  // Tuesday 8:00 AM in Tokyo is Monday 6:00 PM in New York.
  const tokyo = cron("Asia/Tokyo", "0 8 * * 2", "2027-01-11T23:00:00Z");
  const aWeekAhead = at("2027-01-04T23:30:00Z");

  it("#7240: Edit names Monday for a Tuesday morning in Tokyo", () => {
    livesIn("America/New_York");
    const draft = draftOf(tokyo, aWeekAhead);
    expect(plain(nextRunLine(draft, aWeekAhead, "this Mac", true).text)).toBe(
      "Next run · Tue Jan 12 at 8:00 AM (Mon 6:00 PM your time)",
    );
    expect(plain(schedulePreview(draft, aWeekAhead, "this Mac", true).text)).toContain(
      "Next: Tue Jan 12, 8:00 AM (Mon 6:00 PM your time), then Tue Jan 19",
    );
  });

  it("#8018: Skip and Undo keep the local weekday when it differs, including across a clock change", () => {
    livesIn("America/New_York");
    const skipped = tokyo.nextRunAt!;
    expect(plain(skipMenuTime(tokyo, skipped, aWeekAhead))).toContain("(Mon 6:00 PM your time)");
    expect(plain(skippedTime(tokyo, skipped, aWeekAhead))).toContain("(Mon 6:00 PM your time)");
    expect(plain(previewTime(tokyo, skipped, aWeekAhead))).toContain("(Mon 6:00 PM your time)");

    // Saturday at 1 PM in Tokyo is Friday night in New York. Monday is midnight there.
    const now = at("2027-03-12T04:00:00Z");
    const job = {
      ...cron("Asia/Tokyo", "0 13 * * 1,6", "2027-03-15T04:00:00Z"),
      skipAt: at("2027-03-13T04:00:00Z"),
    };
    expect(plain(previewTime(job, job.skipAt, now))).toContain("(Fri 11:00 PM your time)");
    expect(plain(previewTime(job, job.nextRunAt!, now))).toContain("(12:00 AM your time)");
    expect(previewTime(daily(), skipped, now)).not.toContain("your time");
  });

  it("#7240: the routine's page says a whole day, a week ahead and the day before", async () => {
    livesIn("America/New_York");
    for (const now of [aWeekAhead, at("2027-01-11T15:00:00Z")]) {
      vi.setSystemTime(now);
      const state = stateOf([tokyo]);
      const children = createElement(RoutinesView, {
        ...{ state, owner: state.connection.gatewayId, onNav: () => {}, onClose: () => {} },
        ...{ nav: { ...ROUTINES_HOME, routine: tokyo.id }, onOpenTask: () => {} },
        ...{ narrow: false, phone: false },
        reading: { shown: true, kept: new Set<string>(), read: () => {} },
      });
      let tree!: Renderer;
      await act(async () => {
        tree = create(createElement(BridgeProvider, { bridge: bridgeOf(state), children }));
      });
      const next = tree.root.findAllByProps({ "data-testid": "routine-next" })[0]!;
      expect(plain(textOf(next))).toMatch(/Tue Jan 12, 8:00 AM\s*Mon 6:00 PM your time$/u);
      await act(async () => tree.unmount());
    }
  });

  it("#7240: only the time is said where the day is the same", () => {
    const london = cron("Europe/London", "0 8 * * *", "2027-01-12T08:00:00Z");
    const toronto = cron("America/Toronto", "0 8 * * *", "2027-01-12T13:00:00Z");
    const now = at("2027-01-11T15:00:00Z");
    livesIn("America/New_York");
    expect(plain(nextRunZoneWords(london, now))).toBe("3:00 AM your time");
    expect(plain(nextRunLine(draftOf(london, now), now, "this Mac", true).text)).toBe(
      "Next run · Tue Jan 12 at 8:00 AM (3:00 AM your time)",
    );
    expect(nextRunZoneWords(toronto, now)).toBe("Toronto time");
  });

  it("#7240: your day follows the clock changes, a half-hour zone and the date line", () => {
    const cases = [
      // New York goes forward on March 14: 1:00 PM in Tokyo moves from 11:00 PM to midnight.
      ["America/New_York", "Asia/Tokyo", "2027-03-13T04:00:00Z", "Fri 11:00 PM your time"],
      ["America/New_York", "Asia/Tokyo", "2027-03-15T04:00:00Z", "12:00 AM your time"],
      // And back on November 7.
      ["America/New_York", "Asia/Tokyo", "2027-11-07T04:00:00Z", "12:00 AM your time"],
      ["America/New_York", "Asia/Tokyo", "2027-11-08T04:00:00Z", "Sun 11:00 PM your time"],
      // Midnight in Kolkata is 18:30 the evening before in London.
      ["Asia/Kolkata", "Europe/London", "2027-01-11T18:29:00Z", "11:59 PM your time"],
      ["Asia/Kolkata", "Europe/London", "2027-01-11T18:30:00Z", "Tue 12:00 AM your time"],
      // Either side of the date line, a day apart, and two days for one hour.
      ["Pacific/Pago_Pago", "Pacific/Auckland", "2027-01-11T20:00:00Z", "Mon 9:00 AM your time"],
      ["Pacific/Pago_Pago", "Pacific/Kiritimati", "2027-01-12T10:30:00Z", "Mon 11:30 PM your time"],
    ] as const;
    for (const [viewer, tz, due, words] of cases) {
      livesIn(viewer);
      const now = at(due) - 3_600_000;
      expect(plain(nextRunZoneWords(cron(tz, "0 8 * * *", due), now)), `${viewer} ${due}`).toBe(
        words,
      );
    }
  });
});

describe("Tomorrow and Yesterday when the clocks change", () => {
  // New York: Sunday, March 14, 2027 has 23 hours and Sunday, November 7 has 25.
  const saturdayNight = at("2027-03-14T04:30:00Z"); // Saturday 11:30 PM
  const mondayMidnight = at("2027-03-15T04:30:00Z"); // Monday 12:30 AM

  it("#7241: on the Saturday night before, Sunday is Tomorrow and Monday has its date", () => {
    livesIn("America/New_York");
    const monday = cron("America/New_York", "15 0 * * *", "2027-03-15T04:15:00Z");
    const sunday = { ...monday, id: "r2", nextRunAt: at("2027-03-14T15:00:00Z") };
    expect(list([sunday], saturdayNight).labels).toContain("Tomorrow");
    const drawn = list([monday], saturdayNight).labels;
    expect(drawn).toContain("Mon, Mar 15");
    expect(drawn).not.toContain("Tomorrow");
  });

  it("#7241: just after midnight on Monday, History calls Sunday Yesterday and Saturday by its date", async () => {
    livesIn("America/New_York");
    vi.setSystemTime(mondayMidnight);
    const routine = daily();
    const run = (runId: string, ran: string) =>
      ({
        ...{ jobId: routine.id, runId, runAt: at(ran), status: "ok", turn: "done" },
        ...{ completion: null, error: null, summary: null, durationMs: null, sessionKey: null },
        ...{ model: null, provider: null, manual: false },
        ...{ inputTokens: null, outputTokens: null, totalTokens: null },
        ...{ name: routine.name, botId: routine.botId },
      }) as unknown as RoutineRun;
    // Sunday noon, and Saturday 11:45 PM: 23 and three quarter hours before.
    const runs = [run("sun", "2027-03-14T16:00:00Z"), run("sat", "2027-03-14T04:45:00Z")];
    const state = stateOf([routine]);
    const bridge = bridgeOf(state, ({ type }) =>
      type === "readRoutineHistory" ? { runs, nextOffset: null } : new Promise(() => {}),
    );
    const children = createElement(RoutinesView, {
      ...{ state, owner: state.connection.gatewayId, onNav: () => {}, onClose: () => {} },
      ...{ nav: { ...ROUTINES_HOME, mode: "history" as const }, onOpenTask: () => {} },
      ...{ narrow: false, phone: false },
      reading: { shown: true, kept: new Set<string>(), read: () => {} },
    });
    let tree!: Renderer;
    await act(async () => {
      tree = create(createElement(BridgeProvider, { bridge, children }));
    });
    const rows = tree.root.findAllByProps({ "data-testid": "history-row" });
    const names = rows.map((row) => plain(String(row.props["aria-label"])));
    expect(names[0]).toContain("Yesterday 12:00 PM");
    expect(names[1]).toContain("Sat, Mar 13 11:45 PM");
    await act(async () => tree.unmount());
  });

  it("#7241: a missed brief's day goes by the calendar of its own zone", () => {
    const NY = "America/New_York";
    livesIn("Asia/Tokyo");
    expect(pastDayWords(at("2027-03-14T16:00:00Z"), mondayMidnight, NY)).toBe("yesterday");
    expect(pastDayWords(at("2027-03-14T04:45:00Z"), mondayMidnight, NY)).toBe("Saturday");
    // Sunday 11:45 PM in November is 25 hours after Saturday 11:45 PM.
    const lateSunday = at("2027-11-08T04:45:00Z");
    expect(pastDayWords(at("2027-11-07T03:45:00Z"), lateSunday, NY)).toBe("yesterday");
    expect(pastDayWords(at("2027-11-07T04:15:00Z"), lateSunday, NY)).toBe("today");
  });

  it("#7241: the days hold in autumn, in a half-hour zone and across the date line", () => {
    const cases = [
      // Just after midnight on the 25-hour Sunday, all of Monday is Tomorrow.
      ["America/New_York", "2027-11-07T04:15:00Z", "2027-11-08T14:00:00Z", "Tomorrow"],
      ["America/New_York", "2027-11-07T04:15:00Z", "2027-11-08T04:00:00Z", "Today"],
      ["America/New_York", "2027-11-08T04:45:00Z", "2027-11-07T03:45:00Z", "Yesterday"],
      // Lord Howe's clocks move by half an hour: that Sunday has 23 and a half.
      ["Australia/Lord_Howe", "2027-10-02T13:15:00Z", "2027-10-03T13:10:00Z", "Mon, Oct 4"],
      ["Australia/Lord_Howe", "2027-10-02T13:15:00Z", "2027-10-03T12:50:00Z", "Tomorrow"],
      ["Asia/Kolkata", "2027-01-11T18:29:00Z", "2027-01-11T18:30:00Z", "Tomorrow"],
      ["Asia/Kolkata", "2027-01-11T18:30:00Z", "2027-01-11T18:29:00Z", "Yesterday"],
      // The same two instants either side of the date line.
      ["Pacific/Kiritimati", "2027-01-11T09:30:00Z", "2027-01-11T10:30:00Z", "Tomorrow"],
      ["Pacific/Pago_Pago", "2027-01-11T09:30:00Z", "2027-01-11T10:30:00Z", "Today"],
    ] as const;
    for (const [zone, now, ms, words] of cases) {
      livesIn(zone);
      expect(dayHeading(at(ms), at(now)), `${zone} ${now}`).toBe(words);
    }
  });

  it("#7241: a new one-time routine suggests tomorrow's date on both nights", () => {
    livesIn("America/New_York");
    expect(newDraft("otto", [], saturdayNight).date).toBe("2027-03-14");
    expect(newDraft("otto", [], at("2027-11-07T04:15:00Z")).date).toBe("2027-11-08");
    expect(newDraft("otto", [], at("2027-01-01T04:59:00Z")).date).toBe("2027-01-01");
  });

  it("#7241: a plan that resets on Monday isn't said to reset tomorrow on Saturday night", () => {
    livesIn("America/New_York");
    expect(resetWhen(at("2027-03-15T04:15:00Z"), saturdayNight)).toBe("Mar 15");
    expect(resetWhen(at("2027-03-05T17:00:00Z"), mondayMidnight)).toBe("Mar 5");
    expect(plain(resetWhen(at("2027-03-14T16:00:00Z"), saturdayNight))).toBe(
      "tomorrow at 12:00 PM",
    );
    expect(plain(resetWhen(at("2027-03-14T04:45:00Z"), saturdayNight))).toBe("today at 11:45 PM");
  });
});

it("#7241: a plan that resets in almost a week says the date, not today's weekday alone", () => {
  livesIn("America/New_York");
  // Tuesday, December 29, 2026, 9:00 AM.
  const tuesday = at("2026-12-29T14:00:00Z");
  expect(resetWords(at("2027-01-05T13:00:00Z"), tuesday)).toBe("resets Tue Jan 5");
  expect(resetWords(at("2027-01-05T04:59:00Z"), tuesday)).toBe("resets Monday");
  expect(resetWords(at("2027-01-20T14:00:00Z"), tuesday)).toBe("resets Wed Jan 20");
  // Late on the Saturday before the clocks go forward, a week of hours ends eight days on.
  const saturdayNight = at("2027-03-14T04:30:00Z");
  expect(resetWords(at("2027-03-21T04:15:00Z"), saturdayNight)).toBe("resets Sun Mar 21");
  expect(resetWords(at("2027-03-20T03:30:00Z"), saturdayNight)).toBe("resets Friday");
});
