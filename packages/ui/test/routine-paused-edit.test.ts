// Edit on a paused routine: saving leaves it paused, so its form promises no next run.
import { fieldsOf, type Routine } from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { draftOf, nextRunLine, type Draft } from "../src/routines/draft.ts";
import { Editor } from "../src/routines/Editor.tsx";
import { daily, html, NOW, stateOf } from "./schedule-harness.ts";

// The server renderer can't draw a portal: draw it in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));

const PAUSED = "Paused. It won't run until resumed.";
const paused = daily({ enabled: false, nextRunAt: null });
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubEnv("TZ", "America/New_York");
  // A dialog notes what had focus as it opens.
  vi.stubGlobal("document", { activeElement: null });
  return () => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  };
});

/** The line under the schedule, once the person changed `over` in the form. */
const line = (routine: Routine, over: Partial<Draft>, current = routine) =>
  nextRunLine({ ...draftOf(routine, NOW), ...over }, NOW, "this Mac", true, {
    original: fieldsOf(routine),
    current,
  }).text.replaceAll("\u202f", " ");

it("#7399: a new time or day for a paused routine says that it's paused, not when it runs next", () => {
  expect(line(paused, { time: "09:30" })).toBe(PAUSED);
  expect(line(paused, { when: "every", count: "2", unit: "hours" })).toBe(PAUSED);
  expect(line(paused, { when: "once", date: "2026-11-20", time: "09:30" })).toBe(PAUSED);
  // Changed back, it's paused still.
  expect(line(paused, {})).toBe(PAUSED);
});

it("#7399: a routine that is on says its next run, and so does one resumed while the form is open", () => {
  const on = daily();
  expect(line(on, { time: "09:30" })).toBe("Next run · Mon Nov 16 at 9:30 AM");
  expect(line(paused, { time: "09:30" }, on)).toBe("Next run · Mon Nov 16 at 9:30 AM");
  // Paused while the form is open.
  expect(line(on, { time: "09:30" }, paused)).toBe(PAUSED);
});

it("#7399: a new routine started from a paused one says its next run: it will be on", () => {
  const draft = draftOf(paused, NOW);
  expect(nextRunLine(draft, NOW, "this Mac", true).text.replaceAll("\u202f", " ")).toBe(
    "Next run · Tue Nov 17 at 8:15 AM",
  );
});

it("#7399: the form of a paused routine says so under its schedule", () => {
  const preview = (listed: Routine) => {
    const state = stateOf([listed]);
    const target = { mode: "edit", routine: paused } as const;
    const form = html(
      state,
      createElement(Editor, { state, target, onClose: () => {}, onSaved: () => {} }),
    );
    return /data-testid="preview">.*?<span>([^<]*)<\/span>/u
      .exec(form)![1]!
      .replaceAll("&#x27;", "'")
      .replaceAll("\u202f", " ");
  };
  expect(preview(paused)).toBe(PAUSED);
  // Resumed on another device since it was opened.
  expect(preview(daily())).toBe("Next run · Tue Nov 17 at 8:15 AM");
});
