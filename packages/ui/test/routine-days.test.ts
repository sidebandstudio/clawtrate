// The days Routines names, for a person and a routine that aren't in the same time zone.
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { draftOf, nextRunLine, schedulePreview } from "../src/routines/draft.ts";
import { ROUTINES_HOME, RoutinesView } from "../src/routines/RoutinesView.tsx";
import { nextRunZoneWords } from "../src/routines/words.ts";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";
import { at, bridgeOf, daily, stateOf } from "./schedule-harness.ts";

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
