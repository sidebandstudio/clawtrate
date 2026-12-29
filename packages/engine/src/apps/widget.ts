import {
  MAX_WIDGET_DATA_BYTES,
  MAX_WIDGET_POINTS,
  MAX_WIDGET_ROWS,
  WidgetProblem,
  type WidgetData,
  type WidgetValue,
  type WidgetValues,
} from "@clawtrate/core";
import { z } from "zod";
import type { AppCollection, AppValues } from "../wire/frames.ts";
import { filled, fitting } from "./shape.ts";

const question = z.strictObject({
  in: z.string(),
  take: z.enum(["count", "sum", "average", "most", "least", "latest", "list"]),
  field: z.string().optional(),
  where: z.record(z.string(), z.unknown()).optional(),
  days: z.int().positive().max(100_000).optional(),
  on: z.string().optional(),
  each: z.enum(["day", "week"]).optional(),
  last: z.int().positive().max(MAX_WIDGET_POINTS).optional(),
});
const source = z.strictObject({
  id: z.string(),
  values: z.record(
    z
      .string()
      .regex(/^[A-Za-z_][\w-]*$/)
      .refine((key) => !(key in Object.prototype)),
    question,
  ),
});
export type WidgetApp = z.infer<typeof source>;
type Question = z.infer<typeof question>;

export function widgetApp(input: unknown): WidgetApp {
  const parsed = source.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new WidgetProblem(`Check app.${issue.path.join(".")}: ${issue.message}`);
  }
  if (!Object.keys(parsed.data.values).length)
    throw new WidgetProblem("Give at least one question in app.values.");
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_WIDGET_DATA_BYTES)
    throw new WidgetProblem("Use fewer or shorter app questions.");
  return parsed.data;
}

const EARLIEST = -8.64e15;
const label = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
export function midnight(now: number, offset: number) {
  const day = new Date(now);
  return day.setHours(24 * offset, 0, 0, 0);
}

type Entry = { createdAt: number; values: AppValues };
type Records = (collection: string, since: number, limit: number) => Entry[];

function answer(q: Question, collection: AppCollection, records: Records, now: number) {
  const { take, field, where = {}, days, on, each, last } = q;
  const named = (key?: string) => collection.fields.find((f) => f.key === key);
  if (take === "count" || take === "list") {
    if (field !== undefined) throw new WidgetProblem(`Leave field out for ${take}.`);
  } else {
    const type = named(field)?.type;
    if (!type) throw new WidgetProblem(`Give a field in ${q.in} for ${take}.`);
    if (type !== "number" && (take !== "latest" || each))
      throw new WidgetProblem(`Choose a number field in ${q.in} for ${take}.`);
  }
  if (on !== undefined && !["date", "time"].includes(named(on)?.type ?? ""))
    throw new WidgetProblem(`Use a date or time field in ${q.in} for on.`);
  if (each && (!last || take === "list"))
    throw new WidgetProblem("Give last with each and take a number for the chart.");
  if (take === "list" && last && last > MAX_WIDGET_ROWS)
    throw new WidgetProblem(`Use last of at most ${MAX_WIDGET_ROWS} for a list.`);
  if (last && !each && take !== "list") throw new WidgetProblem("Use last with each or list.");
  const checked = fitting(collection, where, "update");
  if ("refused" in checked) throw new WidgetProblem(`Check where: ${checked.refused}`);
  const defaults = collection.fields.some((f) => f.default !== undefined);
  const matches = Object.entries(where);
  const step = each === "week" ? 7 : 1;
  const first = (day: number) =>
    midnight(day, -(step === 7 ? (new Date(day).getDay() + 6) % 7 : 0) - ((last ?? 1) - 1) * step);
  const since = Math.max(days ? midnight(now, 1 - days) : EARLIEST, each ? first(now) : EARLIEST);
  const limit = take === "list" ? (last ?? MAX_WIDGET_ROWS) : take === "latest" && !each ? 1 : -1;
  const rows: { at: number; values: AppValues }[] = [];
  for (const entry of records(
    q.in,
    on ? EARLIEST : since,
    on || matches.length || days ? -1 : limit,
  )) {
    const values = defaults ? filled(collection, entry.values) : entry.values;
    if (matches.some(([key, value]) => (values[key] ?? null) !== value)) continue;
    const time = on ? values[on] : entry.createdAt;
    const at = typeof time === "string" ? Date.parse(time + "T00:00:00") : time;
    if (typeof at === "number" && at >= since) rows.push({ at, values });
  }
  rows.sort((a, b) => b.at - a.at);

  return (day: number): WidgetValue => {
    const end = midnight(day, 1);
    const from = days ? midnight(day, 1 - days) : -Infinity;
    let index = 0;
    if (days || each) {
      while (index < rows.length && rows[index]!.at >= end) index++;
    }
    function takeUntil(min: number): WidgetValue {
      const begin = index;
      let n = 0;
      let total = 0;
      while (index < rows.length && rows[index]!.at >= min) {
        const row = rows[index++]!;
        const value = field && row.values[field];
        if (typeof value !== "number") continue;
        if (take === "most") total = n ? Math.max(total, value) : value;
        else if (take === "least") total = n ? Math.min(total, value) : value;
        else total += value;
        n++;
      }
      if (take === "count") return index - begin;
      if (take === "list")
        return rows
          .slice(begin, Math.min(index, begin + limit))
          .map((r) => filled(collection, r.values));
      if (take === "latest") {
        const value = begin < index ? rows[begin]!.values[field!] : null;
        return typeof value === "number" ? Number(value.toFixed(2)) : (value ?? null);
      }
      if (!n && take !== "sum") return null;
      return Number((take === "average" ? total / n : total).toFixed(2));
    }
    if (!each) return takeUntil(from);
    const points: WidgetValue[] = [];
    const oldest = first(day);
    for (let i = last! - 1; i >= 0; i--) {
      const at = midnight(oldest, i * step);
      const value = takeUntil(Math.max(at, from));
      if (value !== null) points.push([label.format(at), value]);
    }
    return points.reverse();
  };
}

export function appWidgetData(
  collections: AppCollection[],
  records: Records,
  questions: WidgetApp["values"],
  fixed: WidgetData,
  now: number,
): WidgetData {
  const values = { ...fixed.values };
  // A chart and a total often read the same entries.
  const loaded = new Map<string, { since: number; rows: Entry[] }>();
  const readRecords: Records = (key, since, limit) => {
    const prior = loaded.get(key);
    if (prior && prior.since <= since) return prior.rows;
    const rows = records(key, since, limit);
    if (limit < 0) loaded.set(key, { since, rows });
    return rows;
  };
  const later: { at: number; values: WidgetValues }[] = [];
  for (const [key, q] of Object.entries(questions)) {
    if (Object.hasOwn(values, key) || fixed.later?.some((m) => Object.hasOwn(m.values, key)))
      throw new WidgetProblem(`Use ${key} only in app.values, not in values or later.`);
    const collection = collections.find((c) => c.key === q.in);
    if (!collection) throw new WidgetProblem(`Choose a collection in the app instead of ${q.in}.`);
    const read = answer(q, collection, readRecords, now);
    values[key] = read(now);
    if (!q.days && !q.each) continue;
    for (let i = 0; i < 7; i++) {
      const moment = (later[i] ??= { at: midnight(now, i + 1), values: {} });
      moment.values[key] = read(moment.at);
    }
  }
  return { values, later: [...(fixed.later ?? []), ...later] };
}
