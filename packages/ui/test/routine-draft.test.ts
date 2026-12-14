import { changedFields, fieldsOf, type Routine } from "@clawtrate/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  draftOf,
  fieldsOfDraft,
  forBot,
  isoAt,
  newDraft,
  nextRuns,
  openingDraft,
  problems,
  schedulePreview,
  shortestGap,
  usualZone,
  zoneOf,
  type Draft,
} from "../src/routines/draft.ts";
import { zonedTime } from "../src/routines/schedule.ts";

const NY = "America/New_York";
const NOW = zonedTime(2026, 11, 18, 10, 0, NY);
const routine = (over: Partial<Routine> = {}): Routine => ({
  id: "r",
  botId: "marlow",
  name: "Morning digest",
  enabled: true,
  schedule: { kind: "cron", expr: "0 8 * * 1-5", tz: NY, everyMs: null, at: null, name: null },
  payload: "agentTurn",
  text: "Summarise yesterday's notes.",
  textCut: false,
  target: "isolated",
  delivery: "none",
  deliveryChannel: null,
  nextRunAt: null,
  lastRunAt: null,
  lastStatus: null,
  lastError: null,
  runningAt: null,
  deleteAfterRun: false,
  gated: false,
  updatedAt: null,
  ...over,
});
const draft = (over: Partial<Draft>): Draft => ({
  ...newDraft("marlow", [], NOW),
  name: "Check",
  text: "Do it.",
  ...over,
});

describe("F-195: at least five minutes apart", () => {
  it("is Clawtrate's floor for a repeating schedule", () => {
    expect(
      problems(draft({ when: "every", count: "4", unit: "minutes" }), NOW, "this Mac").when,
    ).toBe("Routines run at least 5 minutes apart.");
    expect(
      problems(draft({ when: "every", count: "5", unit: "minutes" }), NOW, "this Mac"),
    ).toEqual({});
    expect(problems(draft({ when: "every", count: "1", unit: "hours" }), NOW, "this Mac")).toEqual(
      {},
    );
  });

  it("holds for a cron expression by the real spacing of its runs, across hours and days, as the gateway reads it", () => {
    const floor = (cron: string) => problems(draft({ cron }), NOW, "this Mac").cron;
    for (const cron of ["*/5 * * * *", "0-1/4 * * * *", "0,59 8 * * *", "0 8 * * 1-5", "0 9 1 * *"])
      expect(floor(cron), cron).toBeUndefined();
    // 56 → 0 across the hour; 1, 8, … 57 → 1; 5 and 7 a minute apart.
    for (const cron of [
      "*/7 * * * *",
      "1-59/7 * * * *",
      "*/5,*/7 * * * *",
      "58,59 * * * *",
      "*/30 * * * * *",
    ])
      expect(floor(cron), cron).toBe("Routines run at least 5 minutes apart.");
    // Past midnight only when the next day runs too.
    expect(shortestGap("1,58 0,23 * * *", NY, NOW)).toBe(3);
    expect(shortestGap("1,58 0,23 * * 1", NY, NOW)).toBe(57);
    expect(floor("99 * * * *")).toMatch(/^This Mac can't read this: .*minute/u);
    expect(floor("0 9 * * MON")).toBeUndefined();
  });

  it("reads `?` in a day field as the gateway does: every value, so 23:59 to 0:00 every day", () => {
    // `?` lists every day of the week but is not `*`, so the 1st or any day of the week fires.
    expect(problems(draft({ cron: "0,59 0,23 1 * ?", tz: NY }), NOW, "this Mac").cron).toBe(
      "Routines run at least 5 minutes apart.",
    );
  });

  it("holds across the eight years from today, for a schedule whose first run is years away", () => {
    const floor = (cron: string) => problems(draft({ cron }), NOW, "this Mac").cron;
    expect(floor("0 0,1 8 * * * 2031")).toBe("Routines run at least 5 minutes apart.");
    expect(floor("0 0,1 8 * * * 2034")).toBe("Routines run at least 5 minutes apart.");
    expect(floor("0 0,10 8 * * * 2034")).toBeUndefined();
    // 23:59 on Jan 3 to 0:00 on Jan 4; Jan 1 and Jan 3 are not consecutive.
    expect(shortestGap("0 0,59 0,23 1,3,4 1 * 2033", NY, NOW)).toBe(1);
    expect(shortestGap("0 0,59 0,23 1,3 1 * 2033", NY, NOW)).toBe(59);
  });

  it("refuses a schedule that never runs in the eight years from today", () => {
    // From Nov 20, 2026 the window ends as Nov 20, 2034 begins.
    const now = zonedTime(2026, 11, 20, 15, 0, NY);
    const cron = (expr: string) => problems(draft({ cron: expr, tz: NY }), now, "this Mac").cron;
    for (const expr of [
      "0 0 8 1 1 * 2036",
      "0 0 0 1 1 * 2040",
      "0 0 0 20 11 * 2034",
      "0 0 8 20 11 * 2026",
    ])
      expect(cron(expr), expr).toBe("This never runs in the next eight years.");
  });

  it("accepts a schedule that runs once in the eight years from today", () => {
    const now = zonedTime(2026, 11, 20, 15, 0, NY);
    for (const expr of ["0 0 8 1 1 * 2030", "0 59 23 19 11 * 2034"]) {
      expect(problems(draft({ cron: expr, tz: NY }), now, "this Mac"), expr).toEqual({});
      expect(nextRuns(draft({ cron: expr, tz: NY }), now), expr).toHaveLength(1);
    }
  });
});

describe("F-189: the draft", () => {
  it("reads a weekday schedule into the choice list, and keeps one the list can't say as written", () => {
    expect(draftOf(routine(), NOW)).toMatchObject({
      when: "weekdays",
      time: "08:00",
      tz: NY,
      locked: null,
    });
    const monthly = routine({
      schedule: {
        kind: "cron",
        expr: "0 9 1 * *",
        tz: "Europe/Berlin",
        everyMs: null,
        at: null,
        name: null,
      },
    });
    expect(draftOf(monthly, NOW).locked).toEqual(monthly.schedule);
    expect(fieldsOfDraft(draftOf(monthly, NOW)).schedule).toEqual(monthly.schedule);
  });

  it("previews a far-off Once schedule at the stored instant", () => {
    const at = "2035-01-01T08:00:37.000Z";
    const saved = routine({
      schedule: { kind: "at", at, expr: null, tz: null, everyMs: null, name: null },
    });
    expect(nextRuns(draftOf(saved, NOW), NOW)).toEqual([Date.parse(at)]);
  });

  it("previews three distinct cron instants across the spring gap", () => {
    const schedule = draft({ cron: "0 0,30 2,3 14 3 *", tz: NY });
    expect(nextRuns(schedule, NOW).map((ms) => new Date(ms).toISOString())).toEqual([
      "2027-03-14T07:00:00.000Z",
      "2027-03-14T07:30:00.000Z",
      "2028-03-14T06:00:00.000Z",
    ]);
  });

  it("previews a daily time the clocks skip as the gateway runs it: not that day", () => {
    const daily = draft({ when: "daily", time: "02:30", tz: NY });
    const before = zonedTime(2027, 3, 12, 12, 0, NY);
    expect(nextRuns(daily, before).map((ms) => new Date(ms).toISOString())).toEqual([
      "2027-03-13T07:30:00.000Z",
      "2027-03-15T06:30:00.000Z",
      "2027-03-16T06:30:00.000Z",
    ]);
  });

  it("previews `?` in a day field as the gateway runs it: every day, not only the named weekday", () => {
    // NOW is a Wednesday, after 9:00. `?` lists every day of the month, so any day fires.
    expect(
      nextRuns(draft({ cron: "0 9 ? * MON", tz: NY }), NOW).map((ms) => new Date(ms).toISOString()),
    ).toEqual(["2026-11-19T14:00:00.000Z", "2026-11-20T14:00:00.000Z", "2026-11-21T14:00:00.000Z"]);
  });

  it("previews the hour an autumn clock change repeats as the gateway runs it: once", () => {
    // New York's clocks go back from 2:00 to 1:00 on Nov 7, 2027; 1:00 and 1:30 run in the first pass.
    const before = zonedTime(2027, 11, 6, 12, 0, NY);
    expect(
      nextRuns(draft({ cron: "0,30 1 * * *", tz: NY }), before).map((ms) =>
        new Date(ms).toISOString(),
      ),
    ).toEqual(["2027-11-07T05:00:00.000Z", "2027-11-07T05:30:00.000Z", "2027-11-08T06:00:00.000Z"]);
  });

  it("writes Once as a time with its zone's offset", () => {
    expect(isoAt("2035-01-01", "09:00", NY)).toBe("2035-01-01T09:00:00-05:00");
    expect(isoAt("2035-07-01", "09:00", NY)).toBe("2035-07-01T09:00:00-04:00");
    expect(isoAt("2035-07-01", "09:00", "Asia/Kolkata")).toBe("2035-07-01T09:00:00+05:30");
    const once = draft({ when: "once", date: "2035-01-01", time: "09:00", tz: NY });
    // Once is read in this device's zone, whatever the draft's zone.
    expect(fieldsOfDraft(once).schedule).toMatchObject({
      kind: "at",
      at: isoAt("2035-01-01", "09:00", Intl.DateTimeFormat().resolvedOptions().timeZone),
    });
    expect(problems({ ...once, date: "2020-01-01" }, NOW, "this Mac").when).toBe(
      "Pick a time in the future.",
    );
    // A cleared date or time is said, not thrown.
    expect(problems({ ...once, date: "" }, NOW, "this Mac").when).toBe("Choose a date.");
    expect(problems({ ...once, time: "" }, NOW, "this Mac").when).toBe("Choose a time.");
    expect(fieldsOfDraft({ ...once, date: "" }).schedule.at).toBeNull();
  });

  it("gives back a saved one-time schedule exactly when only the name changed", () => {
    const at = "2035-01-01T14:00:30.000Z";
    const saved = routine({
      schedule: { kind: "at", at, expr: null, tz: null, everyMs: null, name: null },
    });
    const opened = draftOf(saved, NOW);
    expect(fieldsOfDraft({ ...opened, name: "Renamed" }).schedule.at).toBe(at);
    // Changing its time writes the new one.
    expect(fieldsOfDraft({ ...opened, time: "23:59" }).schedule.at).not.toBe(at);
  });

  it("keeps a reminder's text and where it runs, and the time zone most of the bot's routines use", () => {
    const reminder = routine({ payload: "systemEvent", target: "main", text: "Stretch" });
    expect(fieldsOfDraft(draftOf(reminder, NOW))).toMatchObject({
      text: "Stretch",
      target: "main",
    });
    expect(
      usualZone(
        [
          routine(),
          routine({ id: "b", schedule: { ...routine().schedule, tz: "Europe/Paris" } }),
          routine({ id: "c" }),
        ],
        "marlow",
      ),
    ).toBe(NY);
  });

  it("asks for a name, an instruction and a day", () => {
    expect(
      problems(draft({ name: " ", text: "", when: "days", days: [] }), NOW, "this Mac"),
    ).toEqual({
      name: "Give it a name.",
      text: "Say what it should do.",
      when: "Choose at least one day.",
    });
  });
});

describe("F-189: editing keeps a routine's own time zone", () => {
  const LONDON = "Europe/London";
  const london = routine({
    name: "Evening wrap-up",
    schedule: {
      kind: "cron",
      expr: "0 17 * * 1-5",
      tz: LONDON,
      everyMs: null,
      at: null,
      name: null,
    },
  });
  /** A viewer in New York, whatever zone the tests run in. */
  const inNewYork = () => {
    const options = Intl.DateTimeFormat.prototype.resolvedOptions;
    vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockImplementation(function (
      this: Intl.DateTimeFormat,
    ) {
      return { ...options.call(this), timeZone: NY };
    });
  };
  afterEach(() => void vi.restoreAllMocks());
  const sent = (each: Draft) => changedFields(fieldsOf(london), fieldsOfDraft(each));

  it("F-189: a rename by a viewer in another zone sends only the name, with the schedule as it was", () => {
    inNewYork();
    const opened = openingDraft(london, "marlow", [], NOW);
    expect(opened.tz).toBe(LONDON);
    const renamed = { ...opened, name: "Evening summary" };
    expect(sent(renamed)).toEqual(["name"]);
    expect(fieldsOfDraft(renamed).schedule).toEqual(london.schedule);
  });

  it("F-189: a changed time sends the schedule in the zone the person sees", () => {
    inNewYork();
    const later = { ...openingDraft(london, "marlow", [], NOW), time: "18:00" };
    expect(sent(later)).toEqual(["schedule"]);
    expect(fieldsOfDraft(later).schedule).toMatchObject({ expr: "0 18 * * 1-5", tz: LONDON });
  });

  it("F-189 F-196: a new routine starts in its bot's usual zone, and in the viewer's when it has none", () => {
    inNewYork();
    const made = openingDraft(undefined, "marlow", [london], NOW);
    expect(made.tz).toBe(LONDON);
    expect(fieldsOfDraft({ ...made, name: "New" }).schedule.tz).toBe(LONDON);
    const first = openingDraft(undefined, "marlow", [], NOW);
    expect(first.tz).toBe("auto");
    expect(fieldsOfDraft({ ...first, name: "New" }).schedule.tz).toBe(NY);
  });
});

describe("F-196: a new routine's time zone", () => {
  const PARIS = "Europe/Paris";
  const LONDON = "Europe/London";
  const zoned = (id: string, tz: string | null, botId = "marlow") =>
    routine({ id, botId, schedule: { ...routine().schedule, tz } });

  it("F-196: is the zone the bot's routines use more than any other", () => {
    const routines = [
      zoned("a", LONDON),
      zoned("b", PARIS),
      zoned("c", LONDON),
      zoned("d", NY, "pip"),
    ];
    expect(usualZone(routines, "marlow")).toBe(LONDON);
    expect(newDraft("marlow", routines, NOW).tz).toBe(LONDON);
  });

  it("F-196: is Auto-detect when two zones share the most, in either order", () => {
    const tied = [zoned("a", LONDON), zoned("b", PARIS)];
    expect(usualZone(tied, "marlow")).toBeNull();
    expect(usualZone([...tied].reverse(), "marlow")).toBeNull();
    expect(newDraft("marlow", tied, NOW).tz).toBe("auto");
  });

  it("F-196: is Auto-detect when the bot has no zone, or its list is incomplete", () => {
    expect(usualZone([], "marlow")).toBeNull();
    expect(usualZone([zoned("a", null), zoned("b", LONDON, "pip")], "marlow")).toBeNull();
    expect(usualZone([zoned("a", LONDON)], "marlow", false)).toBeNull();
    expect(openingDraft(undefined, "marlow", [zoned("a", LONDON)], NOW, false).tz).toBe("auto");
  });

  it("F-196: leaves out a zone this device doesn't know", () => {
    const routines = [zoned("a", "Mars/Base"), zoned("b", "Mars/Base"), zoned("c", PARIS)];
    expect(usualZone(routines, "marlow")).toBe(PARIS);
  });

  it("F-196: follows a bot switch while untouched, and keeps a chosen zone", () => {
    const routines = [zoned("a", LONDON), zoned("b", PARIS, "pip")];
    const opened = openingDraft(undefined, "marlow", routines, NOW);
    expect(opened.tz).toBe(LONDON);
    expect(forBot(opened, "pip", routines).tz).toBe(PARIS);
    expect(forBot(opened, "juniper", routines).tz).toBe("auto");
    const chosen = { ...opened, tz: NY, tzChosen: true };
    expect(forBot(chosen, "pip", routines)).toMatchObject({ botId: "pip", tz: NY });
  });

  it("F-196: a typed expression is in the draft's zone on Once and Every, and clearing it brings the kind back", () => {
    const opened = openingDraft(undefined, "marlow", [zoned("a", LONDON)], NOW);
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const when of ["once", "every"] as const) {
      const typed = { ...opened, when, cron: "0 8 15 * *" };
      expect(zoneOf(typed)).toBe(LONDON);
      expect(fieldsOfDraft(typed).schedule).toMatchObject({
        kind: "cron",
        expr: "0 8 15 * *",
        tz: LONDON,
      });
      // A zone changed while the expression is typed is the one saved.
      const moved = { ...typed, tz: PARIS, tzChosen: true };
      expect(fieldsOfDraft(moved).schedule).toMatchObject({ kind: "cron", tz: PARIS });
      // Cleared, or left as spaces: the kind it was, Once in this device's zone, Every with none.
      for (const cron of ["", "   "]) {
        const cleared = fieldsOfDraft({
          ...moved,
          cron,
          date: "2026-12-01",
          time: "09:00",
        }).schedule;
        expect(cleared).toMatchObject(
          when === "once" ? { kind: "at", tz: null } : { kind: "every", tz: null },
        );
        if (when === "once") expect(cleared.at).toBe(isoAt("2026-12-01", "09:00", here));
      }
    }
  });

  it("F-196: leaves Once in this device's zone and Every with none", () => {
    const opened = openingDraft(undefined, "marlow", [zoned("a", LONDON)], NOW);
    const once = fieldsOfDraft({ ...opened, when: "once", date: "2026-12-01", time: "09:00" });
    expect(once.schedule).toMatchObject({ kind: "at", tz: null });
    expect(once.schedule.at).toBe(
      isoAt("2026-12-01", "09:00", Intl.DateTimeFormat().resolvedOptions().timeZone),
    );
    const every = fieldsOfDraft({ ...opened, when: "every", count: "2", unit: "hours" });
    expect(every.schedule).toMatchObject({ kind: "every", tz: null });
  });

  it("F-189: refuses a nonexistent calendar date and an out-of-range clock time", () => {
    expect(
      problems(draft({ when: "once", date: "2026-02-30", time: "09:00" }), NOW, "this Mac").when,
    ).toBe("Choose a date.");
    expect(
      problems(draft({ when: "once", date: "2026-12-01", time: "24:00" }), NOW, "this Mac").when,
    ).toBe("Choose a time.");
    expect(problems(draft({ when: "daily", time: "24:00" }), NOW, "this Mac").when).toBe(
      "Choose a time.",
    );
    expect(problems(draft({ when: "weekdays", time: "12:60" }), NOW, "this Mac").when).toBe(
      "Choose a time.",
    );
    expect(
      problems(draft({ when: "once", date: "2026-12-01", time: "23:59" }), NOW, "this Mac"),
    ).toEqual({});
  });

  it("F-195: schedulePreview shows clock times for later runs on the same day or at another time", () => {
    const start = zonedTime(2026, 11, 18, 10, 0, NY);
    const sameDay = schedulePreview(
      draft({ when: "every", count: "15", unit: "minutes" }),
      start,
      "this Mac",
    ).text;
    expect(sameDay).toMatch(
      /^Runs every 15 minutes\. Next: .+, then \d{1,2}:\d{2}\s[AP]M, \d{1,2}:\d{2}\s[AP]M\.$/u,
    );

    const acrossDays = schedulePreview(
      draft({ when: "weekdays", time: "08:00", tz: NY }),
      start,
      "this Mac",
    ).text;
    expect(acrossDays).toContain("then Fri Nov 20, Mon Nov 23.");

    const multiTimeCron = schedulePreview(
      draft({ cron: "0 8,16 * * *", tz: NY }),
      zonedTime(2026, 11, 18, 15, 0, NY),
      "this Mac",
    ).text;
    expect(multiTimeCron).toContain("Next: Wed Nov 18, 4:00 PM");
    expect(multiTimeCron).toContain("then Thu Nov 19 8:00 AM, 4:00 PM.");
  });
});
