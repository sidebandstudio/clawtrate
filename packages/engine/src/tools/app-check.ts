// The engine's own look at an app before anyone else sees it: one browser, the app in its real
// frame at a phone's width and in a wide pane, with entries and with none, in light and in dark, all
// at once. Nothing it does touches the app's records: it runs on `sample`, in the browser's memory.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { writeRecords } from "../apps/apps.ts";
import { filled, fitting, whole } from "../apps/shape.ts";
import type { AppCollection, AppValues } from "../wire/frames.ts";
import { inTab, pageBrowser, previewsRunning, type Tab } from "./page-preview.ts";
import { runtime } from "./page.ts";
import { refuseApp } from "./app-not-made.ts";
import { refuse, type ToolContext } from "./tool.ts";

export type AppSample = Record<string, AppValues[]>;

export interface AppCheck {
  /** What has to be put right, each with where and how; none for an app that passed. */
  problems: string[];
  /** The app at 360 px, at 728 px in dark, and at 360 px with no entries. */
  png?: string;
  /** What its bot is told when nothing could look at it. */
  unchecked?: string;
}

const NARROW = 360;
const WIDE = 728;
const HEIGHT = 780;
const GAP = 16;
const VIEWS = [
  { x: 0, y: 0, width: NARROW, dark: false, empty: false },
  { x: NARROW + GAP, y: 0, width: WIDE, dark: true, empty: false },
  { x: NARROW + WIDE + 2 * GAP, y: 0, width: NARROW, dark: false, empty: true },
  { x: NARROW + GAP, y: HEIGHT + GAP, width: WIDE, dark: true, empty: true },
];
const PROBED = { x: 0, y: HEIGHT + GAP, width: NARROW, dark: false, empty: false, probed: true };
const SHOWN = { x: 0, y: 0, width: 2 * NARROW + WIDE + 2 * GAP, height: HEIGHT, scale: 1 };
/** What the host has behind an app that sets no background. */
const CANVAS = { light: "#ffffff", dark: "#101112" };
const MAX_PROBLEMS = 12;
const DAY_MS = 86_400_000;

interface Found {
  rule: string;
  what: string;
  fix: string;
  width: number;
}
interface Said {
  errors: string[];
  logs: string[];
  found: Found[];
  writes: {
    op: string;
    collection: string;
    before?: AppValues;
    count: number;
    values?: AppValues;
    set?: AppValues;
  }[];
}

/** The sample's entries as the app's page is given them, or the first that its fields refuse. */
export function sampleRecords(collections: readonly AppCollection[], sample: AppSample) {
  const records = [];
  const now = Date.now();
  for (const [key, entries] of Object.entries(sample)) {
    const collection = collections.find((each) => each.key === key);
    if (collection === undefined)
      return refuseApp(`sample: the app has no collection ${key}.`, "sample");
    for (const [at, entry] of entries.entries()) {
      const fits = fitting(collection, entry, "add");
      const made = "refused" in fits ? fits : whole(collection, fits.values);
      if ("refused" in made) return refuseApp(`sample: ${key}[${at}]: ${made.refused}`, "sample");
      const { values } = made;
      const day = Object.values(values).find((value) => /^\d{4}-\d\d-\d\d$/.test(String(value)));
      const time = day ? Date.parse(`${day}T12:00:00Z`) : now - (entries.length - at) * DAY_MS;
      records.push({
        ...{
          id: randomUUID(),
          collection: key,
          values,
          createdAt: time + at,
          updatedAt: time + at,
        },
        by: { kind: "person", name: "You", you: true },
      });
    }
  }
  return records;
}

/** What each thing wrong was seen in, said once for all the views it is in. */
function problemsOf(found: readonly Found[]): string[] {
  const seen = new Map<string, Set<number>>();
  for (const { what, fix, width } of found) {
    const said = `${what}: ${fix}`;
    seen.set(said, (seen.get(said) ?? new Set()).add(width));
  }
  return Array.from(seen, ([said, widths]) =>
    widths.size === 1 ? `At ${[...widths][0]} px: ${said}.` : `${said}.`,
  );
}

/** What the app's own fields would refuse of what `check` wrote, which the records themselves would. */
function refusedWrites(collections: AppCollection[], writes: Said["writes"]): string[] {
  return writes.flatMap(({ op, collection, before, count, values, set }) => {
    const id = "sample";
    const shape = collections.find((each) => each.key === collection);
    const was = before && shape && filled(shape, before);
    const record = before && {
      id,
      collection,
      values: before,
      revision: 1,
      mixed: false,
      createdAt: 0,
      updatedAt: 0,
      createdBy: {},
      updatedBy: {},
    };
    const result = writeRecords(
      { appRecord: () => record, removedRecord: () => false },
      { id, collections, recordCount: count },
      [{ op, id, collection, values, set, was, revision: 1 }],
      {},
      0,
    );
    return "refused" in result
      ? [`Its ${op} to ${collection ?? "a missing entry"} would be refused: ${result.refused}`]
      : [];
  });
}

export async function checkApp(
  {
    page,
    collections,
    sample,
    check,
  }: { page: string; collections: AppCollection[]; sample: AppSample; check?: string },
  signal: AbortSignal,
  log?: (line: string) => void,
  checking?: ToolContext["checkingApp"],
): Promise<AppCheck> {
  const records = sampleRecords(collections, sample);
  const browser = pageBrowser();
  if ("none" in browser) return { problems: [], unchecked: browser.app };
  const { worker, check: with_ } = await runtime();
  const views = [...VIEWS, ...(check ? [PROBED] : [])].map((view) => ({ ...view, height: HEIGHT }));
  const input = {
    ...{ frame: with_.frame, worker, page, views, records, collections, canvas: CANVAS },
    probe: check ? `${with_.page}\n${check}` : "",
  };
  const look = { width: SHOWN.width, height: 2 * HEIGHT + GAP, dark: false };
  const work = async ({ call, run }: Tab): Promise<AppCheck> => {
    const { errors, logs, found, writes } = await run<Said>(with_.host, input, "errors");
    if (errors.length > 0)
      return { problems: [...new Set([...errors, ...logs.map((log) => `Log: ${log}`)])] };
    const problems = [...refusedWrites(collections, writes), ...problemsOf(found)];
    const { data } = await call("Page.captureScreenshot", { format: "png", clip: SHOWN });
    const left = problems.length - MAX_PROBLEMS;
    return {
      problems: [...problems.slice(0, MAX_PROBLEMS), ...(left > 0 ? [`And ${left} more.`] : [])],
      png: data,
    };
  };
  let done = checking?.();
  while (done === null && !signal.aborted) {
    await sleep(100);
    if (!signal.aborted) done = checking?.();
  }
  try {
    // Turned away, its bot would write the whole app again.
    while (previewsRunning() >= 2 && !signal.aborted) await sleep(100);
    if (signal.aborted) return refuse("Canceled.");
    return await inTab(browser.path, look, signal, work, log, "app");
  } finally {
    done?.();
  }
}
