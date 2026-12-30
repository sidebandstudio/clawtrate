import {
  MAX_WIDGET_DATA_BYTES,
  MAX_WIDGET_POINTS,
  MAX_WIDGET_ROWS,
  WIDGET_TEXT_MAX_CHARS,
  WidgetProblem,
  type WidgetData,
  type WidgetDesign,
  type WidgetValue,
  type WidgetValues,
} from "@clawtrate/core";
import { z } from "zod";
import type { AppCollection, AppValues } from "../wire/frames.ts";
import { filled, fitting, isObject } from "./shape.ts";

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
  const count = Object.keys(parsed.data.values).length;
  if (!count || count > 12) throw new WidgetProblem("Give 1 to 12 questions in app.values.");
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_WIDGET_DATA_BYTES)
    throw new WidgetProblem("Use fewer or shorter app questions.");
  return parsed.data;
}

const EARLIEST = -8.64e15;
export function midnight(now: number, offset: number) {
  const day = new Date(now);
  return day.setHours(24 * offset, 0, 0, 0);
}

type Entry = { createdAt: number; values: AppValues };
export type SharedRecords = Map<string, { rows: Entry[]; limited: boolean }>;
type Records = (collection: string, since: number, limit: number) => Entry[];

function shownText(value: string) {
  if (value.length <= WIDGET_TEXT_MAX_CHARS) return value;
  const letters = Array.from(value);
  return letters.length > WIDGET_TEXT_MAX_CHARS
    ? letters.slice(0, WIDGET_TEXT_MAX_CHARS - 1).join("") + "…"
    : value;
}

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
  const label = each && new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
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
        if (typeof value === "string") return shownText(value);
        return typeof value === "number" ? Number(value.toFixed(2)) : (value ?? null);
      }
      if (!n && take !== "sum") return null;
      return Number((take === "average" ? total / n : total).toFixed(2));
    }
    if (!label) return takeUntil(from);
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
  shared?: SharedRecords,
): WidgetData {
  const values = { ...fixed.values };
  // A chart and a total often read the same entries.
  const loaded = new Map<string, { since: number; rows: Entry[] }>();
  const readRecords: Records = (key, since, limit) => {
    if (shared) {
      let batch = shared.get(key);
      if (!batch || (limit < 0 && batch.limited)) {
        const rows = records(key, EARLIEST, limit < 0 ? -1 : MAX_WIDGET_ROWS);
        batch = { rows, limited: limit >= 0 && rows.length === MAX_WIDGET_ROWS };
        shared.set(key, batch);
      }
      return limit < 0 ? batch.rows : batch.rows.slice(0, limit);
    }
    const prior = loaded.get(key);
    if (prior && prior.since <= since) return prior.rows;
    const rows = records(key, since, limit);
    if (limit < 0) loaded.set(key, { since, rows });
    return rows;
  };
  const answered = new Map<string, WidgetValue[]>();
  const later: { at: number; values: WidgetValues }[] = [];
  for (const [key, q] of Object.entries(questions)) {
    if (Object.hasOwn(values, key) || fixed.later?.some((m) => Object.hasOwn(m.values, key)))
      throw new WidgetProblem(`Use ${key} only in app.values, not in values or later.`);
    const collection = collections.find((c) => c.key === q.in);
    if (!collection) throw new WidgetProblem(`Choose a collection in the app instead of ${q.in}.`);
    const signature = JSON.stringify({ ...q, where: Object.entries(q.where ?? {}).sort() });
    let results = answered.get(signature);
    if (!results) {
      const read = answer(q, collection, readRecords, now);
      results = [read(now)];
      if (q.days || q.each) {
        for (let i = 1; i <= 7; i++) results.push(read(midnight(now, i)));
      }
      answered.set(signature, results);
    }
    values[key] = results[0]!;
    for (let i = 1; i < results.length; i++) {
      const moment = (later[i - 1] ??= { at: midnight(now, i), values: {} });
      moment.values[key] = results[i]!;
    }
  }
  return { values, later };
}

// Inspect paths even in hidden buttons and empty lists. A future entry can make them visible.
export function fitAppValues(
  design: WidgetDesign,
  questions: WidgetApp["values"],
  collections: AppCollection[],
  data: WidgetData,
) {
  const lists = new Map<string, Set<string>>();
  const unsafe = new Set<string>();
  for (const [key, q] of Object.entries(questions)) {
    if (q.take === "list") lists.set(key, new Set());
    if (q.take === "latest") {
      const type = collections
        .find((c) => c.key === q.in)
        ?.fields.find((f) => f.key === q.field)?.type;
      if (!["number", "date", "time"].includes(type ?? "")) unsafe.add(key);
    }
  }

  function visit(block: unknown, rows: string[]) {
    if (Array.isArray(block)) return block.forEach((child) => visit(child, rows));
    if (!isObject(block)) return;
    for (const [key, value] of Object.entries(block)) {
      if (key === "row" && block.type === "list") {
        const name = String(block.each)
          .replace(/^\{([^{}]+)\}$/, "$1")
          .trim();
        visit(value, lists.has(name) ? [...rows, name] : rows);
      } else if (typeof value === "string") {
        const paths = key === "when" ? "{" + value.replace(/^!/, "") + "}" : value;
        for (const [, path] of paths.matchAll(/\{([^{}]+)\}/g)) {
          const [root, , field] = path!.trim().split(".");
          const list = lists.get(root!);
          if (list && field) list.add(field);
          let rowField = false;
          for (const row of rows) {
            const collection = collections.find((c) => c.key === questions[row]!.in);
            if (collection?.fields.some((f) => f.key === root)) {
              lists.get(row)!.add(root!);
              rowField = true;
            }
          }
          if (key === "say" && (list || rowField || unsafe.has(root!)))
            throw new WidgetProblem(
              "Use only numbers and dates from the App in say, or write fixed words.",
            );
        }
      } else visit(value, rows);
    }
  }
  visit(design.sizes, []);
  if (!lists.size) return;

  for (const moment of [{ values: data.values }, ...(data.later ?? [])]) {
    const { values } = moment;
    const shown: WidgetValues[][] = [];
    for (const [key, fields] of lists) {
      const rows = values[key];
      if (!Array.isArray(rows)) continue;
      const kept = rows.map((row) =>
        Object.fromEntries(
          Object.entries(row as WidgetValues).filter(([name]) => fields.has(name)),
        ),
      );
      values[key] = kept;
      shown.push(kept);
    }
    if (!shown.length) continue;
    let excess = Buffer.byteLength(JSON.stringify(moment)) - MAX_WIDGET_DATA_BYTES;
    while (excess > 0) {
      const longest = shown.reduce((a, b) => (a.length > b.length ? a : b));
      if (longest.length <= 1) {
        for (const [row] of shown) {
          if (!row) continue;
          for (const [key, value] of Object.entries(row))
            if (typeof value === "string") row[key] = shownText(value);
        }
        break;
      }
      excess -= Buffer.byteLength(JSON.stringify(longest.pop())) + 1;
    }
  }
}
